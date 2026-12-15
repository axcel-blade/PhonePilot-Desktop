import { randomUUID } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import {
  checkPhoneData,
  MAX_TIMEOUT_MS,
  PhonePilotError,
  TOOLS,
  type JsonObject,
  type PhoneMethod,
  type ToolName,
} from '@phonepilot/protocol';
import type { CallContext, DeviceInfo, Driver, Foreground, TransportKind } from '../driver.js';
import { assertSize } from '../files.js';
import { RpcClient } from '../rpc.js';
import type { Transport } from '../transport.js';
import type { PhoneStore } from './pairing.js';

const CHUNK = 256 * 1024;
/** Smaller over Bluetooth, so a cancelled copy stops quickly. */
const BLUETOOTH_CHUNK = 32 * 1024;
const PRIORITY: TransportKind[] = ['usb', 'wifi', 'bluetooth', 'mock'];

interface PhoneStatus {
  stopped: boolean;
  /** Tool name -> what the owner has to do on the phone to make it work. */
  unavailable: Record<string, string>;
}
interface Connection {
  kind: TransportKind;
  transport: Transport;
  rpc: RpcClient;
}

/** Controls paired phones that run the PhonePilot Android app, over any transport. */
export class PhoneHub implements Driver {
  private readonly connections = new Map<string, Map<TransportKind, Connection>>();
  private readonly statuses = new Map<string, PhoneStatus>();

  constructor(
    private readonly store: PhoneStore,
    private readonly pcInfo: () => JsonObject,
    private readonly helloTimeoutMs = 10_000,
    private readonly bluetoothMaxFileBytes = 5 * 1024 * 1024,
  ) {}

  /** Takes over a connection whose certificate already matched a paired phone. */
  async attach(id: string, kind: TransportKind, transport: Transport): Promise<void> {
    let greeted: (() => void) | undefined;
    const hello = new Promise<void>((resolve) => (greeted = resolve));
    const connection: Connection = {
      kind,
      transport,
      rpc: new RpcClient(transport, (event, data) => {
        if (event !== 'hello' && event !== 'status') return;
        try {
          checkPhoneData('event', event, data);
        } catch {
          void transport.close();
          return;
        }
        const status = event === 'hello' ? data['status'] : data;
        this.statuses.set(id, status as PhoneStatus);
        if (event === 'hello') greeted?.();
      }),
    };
    const timer = setTimeout(() => void transport.close(), this.helloTimeoutMs);
    const closed = new Promise<'closed'>((resolve) => {
      transport.onClose(() => {
        clearTimeout(timer);
        const links = this.connections.get(id);
        if (links?.get(kind) === connection) links.delete(kind);
        resolve('closed');
      });
    });
    await transport.connect();
    if ((await Promise.race([hello, closed])) === 'closed') return;
    clearTimeout(timer);

    const links = this.connections.get(id) ?? new Map<TransportKind, Connection>();
    this.connections.set(id, links);
    const previous = links.get(kind);
    links.set(kind, connection);
    await previous?.transport.close();
    await connection.rpc.notify('pc_info', this.pcInfo()).catch(() => undefined);
  }

  /** Tells every connected phone about changed addresses. */
  async announce(): Promise<void> {
    const all = [...this.connections.values()].flatMap((links) => [...links.values()]);
    await Promise.allSettled(all.map(({ rpc }) => rpc.notify('pc_info', this.pcInfo())));
  }

  /** Closes every connection to a phone, for example after unpairing it. */
  async disconnect(id: string): Promise<void> {
    const links = [...(this.connections.get(id)?.values() ?? [])];
    this.connections.delete(id);
    this.statuses.delete(id);
    await Promise.all(links.map(({ transport }) => transport.close()));
  }

  isConnected(id: string): boolean {
    return this.best(id) !== undefined;
  }

  /** True if STOP was pressed on the phone, as far as is known, even after it disconnected. */
  isStopped(id: string): boolean {
    return this.statuses.get(id)?.stopped ?? false;
  }

  listDevices(): Promise<DeviceInfo[]> {
    return Promise.resolve(
      this.store.list().map(({ id, name }) => {
        const links = PRIORITY.filter((kind) => this.connections.get(id)?.has(kind));
        const [transport = 'wifi', ...otherTransports] = links;
        const state = links.length > 0 ? 'ready' : 'offline';
        const stopped = this.isStopped(id) ? { stoppedOnPhone: true as const } : {};
        return { id, name, state, transport, otherTransports, ...stopped };
      }),
    );
  }

  unsupported(id: string, tool: ToolName): string | undefined {
    if (tool === 'install_app') {
      return 'Android makes the owner confirm installs on the phone. Connect with USB debugging to use it.';
    }
    return this.statuses.get(id)?.unavailable[tool];
  }

  async foreground(id: string, signal: AbortSignal): Promise<Foreground> {
    const options = { timeoutMs: 10_000, signal };
    const value = await this.connection(id).rpc.request('get_foreground', {}, options);
    return checkPhoneData('result', 'get_foreground', value) as unknown as Foreground;
  }

  async call(
    id: string,
    tool: ToolName,
    params: JsonObject,
    context: CallContext,
  ): Promise<JsonObject> {
    // Everything belonging to one call uses one connection. It never moves to another halfway.
    const connection = this.connection(id);
    const { rpc } = connection;
    if (tool === 'pull_file') return this.pull(connection, params, context);
    if (tool === 'push_file') return this.push(connection, params, context);
    context.signal.throwIfAborted();
    if (TOOLS[tool].category !== 'read') context.dispatched = true;
    // The service's signal carries the real deadline.
    return rpc.request(tool, params, { timeoutMs: MAX_TIMEOUT_MS, signal: context.signal });
  }

  private best(id: string): Connection | undefined {
    const links = this.connections.get(id);
    return PRIORITY.map((kind) => links?.get(kind)).find((link) => link !== undefined);
  }

  private connection(id: string): Connection {
    const best = this.best(id);
    if (!best) {
      throw new PhonePilotError(
        'connection_lost',
        'The phone is not connected.',
        'Open PhonePilot on the phone and check that it says Connected.',
      );
    }
    return best;
  }

  private checkSize({ kind }: Connection, size: number, context: CallContext): void {
    assertSize(size, context.maxFileBytes);
    if (kind === 'bluetooth' && size > this.bluetoothMaxFileBytes) {
      throw new PhonePilotError(
        'too_large',
        `The file is ${size} bytes; the limit over Bluetooth is ${this.bluetoothMaxFileBytes}.`,
        'Connect by USB or Wi-Fi for larger files. The owner can change bluetoothMaxFileBytes in config.json.',
      );
    }
  }

  private async pull(connection: Connection, params: JsonObject, context: CallContext) {
    const ask = request(connection.rpc, context.signal);
    const chunk = connection.kind === 'bluetooth' ? BLUETOOTH_CHUNK : CHUNK;
    const { remotePath } = params;
    const size = (await ask('file_stat', { remotePath }))['size'] as number;
    this.checkSize(connection, size, context);
    const file = await open(localPath(context), 'w');
    try {
      for (let offset = 0; offset < size;) {
        const length = Math.min(chunk, size - offset);
        const reply = await ask('file_read', { remotePath, offset, length });
        const data = Buffer.from(reply['data'] as string, 'base64');
        if (data.length !== length) {
          throw new PhonePilotError('action_failed', 'The file changed while it was being copied.');
        }
        await file.write(data);
        offset += length;
      }
    } finally {
      await file.close();
    }
    return { size };
  }

  private async push(connection: Connection, params: JsonObject, context: CallContext) {
    const ask = request(connection.rpc, context.signal);
    const chunk = connection.kind === 'bluetooth' ? BLUETOOTH_CHUNK : CHUNK;
    const { remotePath } = params;
    const path = localPath(context);
    const { size } = await stat(path);
    this.checkSize(connection, size, context);
    const uploadId = randomUUID();
    const file = await open(path, 'r');
    try {
      let offset = 0;
      do {
        const buffer = Buffer.alloc(Math.min(chunk, size - offset));
        const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
        if (bytesRead !== buffer.length) {
          throw new PhonePilotError('action_failed', 'The file changed while it was being copied.');
        }
        const last = offset + bytesRead >= size;
        // The phone writes to a temporary file. Only the last piece makes the real file appear.
        if (last) context.dispatched = true;
        const data = buffer.toString('base64');
        await ask('file_write', { remotePath, uploadId, offset, data, last });
        offset += bytesRead;
      } while (offset < size);
    } finally {
      await file.close();
    }
    return { size, remotePath };
  }
}

function request(rpc: RpcClient, signal: AbortSignal) {
  return async (method: PhoneMethod, params: JsonObject): Promise<JsonObject> =>
    checkPhoneData(
      'result',
      method,
      await rpc.request(method, params, { timeoutMs: 30_000, signal }),
    );
}

function localPath(context: CallContext): string {
  if (context.localPath === undefined) throw new Error('Core did not provide a file path.');
  return context.localPath;
}
