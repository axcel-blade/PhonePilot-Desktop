import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { connect as tlsConnect } from 'node:tls';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BluetoothLink,
  certFingerprint,
  createIdentity,
  FramedTransport,
  identityFingerprint,
  parseConfig,
  PhoneServer,
  PhoneService,
  phoneId,
  PhoneStore,
  Policy,
  type BluetoothStatus,
  type CallResult,
  type HelperProcess,
  type Identity,
} from '@phonepilot/core';

const frame = (type: number, id: number, payload: Buffer = Buffer.alloc(0)) => {
  const header = Buffer.alloc(9);
  header.writeUInt8(type, 0);
  header.writeUInt32BE(id, 1);
  header.writeUInt32BE(payload.length, 5);
  return Buffer.concat([header, payload]);
};

/** Behaves like the Windows helper, with streams in memory instead of a radio. */
class FakeHelper implements HelperProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  largestWrite = 0;
  private readonly radios = new Map<number, Duplex>();
  private exit: () => void = () => undefined;

  constructor() {
    let pending = Buffer.alloc(0);
    this.stdin.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 9 && pending.length >= 9 + pending.readUInt32BE(5)) {
        const [type, id, length] = [pending[0], pending.readUInt32BE(1), pending.readUInt32BE(5)];
        const radio = this.radios.get(id);
        if (type === 2) {
          this.largestWrite = Math.max(this.largestWrite, length);
          radio?.push(Buffer.from(pending.subarray(9, 9 + length)));
          this.stdout.write(frame(4, id));
        } else radio?.destroy();
        pending = pending.subarray(9 + length);
      }
    });
  }
  status(value: object) {
    this.stdout.write(frame(0, 0, Buffer.from(JSON.stringify(value))));
  }
  /** Returns the phone's end of a new connection. */
  connect(id: number): Duplex {
    const radio: Duplex = new Duplex({
      read: () => undefined,
      write: (chunk: Buffer, _encoding, done) => {
        // Odd sizes, because a radio link does not keep messages together.
        for (let i = 0; i < chunk.length; i += 997) {
          this.stdout.write(frame(2, id, chunk.subarray(i, i + 997)));
        }
        done();
      },
      destroy: (_error, done) => {
        if (this.radios.delete(id)) this.stdout.write(frame(3, id));
        done(null);
      },
    });
    this.radios.set(id, radio);
    this.stdout.write(frame(1, id));
    return radio;
  }
  kill() {
    this.exit();
  }
  onExit(handler: () => void) {
    this.exit = handler;
  }
}

let pc: Identity;
let phoneKey: Identity;
let strangerKey: Identity;
beforeAll(async () => {
  [pc, phoneKey, strangerKey] = await Promise.all([
    createIdentity(),
    createIdentity('phone'),
    createIdentity('stranger'),
  ]);
});

let dir: string;
let store: PhoneStore;
let server: PhoneServer;
let link: BluetoothLink;
let helpers: FakeHelper[];
let statuses: BluetoothStatus[];
let nextId = 0;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'phonepilot-'));
  store = await new PhoneStore().load();
  server = await PhoneServer.start({
    identity: pc,
    store,
    usbPort: 0,
    bluetoothMaxFileBytes: 200_000,
  });
  helpers = [];
  statuses = [];
  link = new BluetoothLink(
    {
      onConnection: (stream) => server.acceptBluetooth(stream),
      onStatus: (status) => {
        statuses.push(status);
        if (status.state === 'ready') server.setBluetoothAddress(status.address);
      },
    },
    () => {
      const helper = new FakeHelper();
      helpers.push(helper);
      return helper;
    },
    20,
  );
  link.start();
});
afterEach(async () => {
  link.close();
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

type Wire = Record<string, unknown>;
const fingerprint = () => identityFingerprint(phoneKey);
const id = () => phoneId(fingerprint());
const code = (result: CallResult) => (result.ok ? 'ok' : result.error.code);
const connected = (want = true) =>
  vi.waitFor(() => expect(server.hub.isConnected(id())).toBe(want), 3000);

/** Connects like the app: TLS inside the Bluetooth stream, then length-prefixed messages. */
async function connect(identity: Identity | undefined) {
  const radio = helpers.at(-1)!.connect(++nextId);
  const socket = tlsConnect({
    socket: radio,
    rejectUnauthorized: false,
    ...(identity ? { cert: identity.cert, key: identity.key } : {}),
  });
  const transport = new FramedTransport(socket, 10_000_000);
  const messages: Wire[] = [];
  transport.onMessage((text) => messages.push(JSON.parse(text) as Wire));
  let closed = false;
  transport.onClose(() => (closed = true));
  await vi.waitFor(() => expect(closed || messages.length > 0).toBe(true), 3000);
  return { socket, radio, transport, messages, isClosed: () => closed };
}

async function phone(files = new Map<string, Buffer>()) {
  const app = await connect(phoneKey);
  const received: string[] = [];
  app.transport.onMessage((text) => {
    const message = JSON.parse(text) as Wire;
    if (message['type'] !== 'request') return;
    const method = message['method'] as string;
    const params = message['params'] as Wire;
    received.push(method);
    const path = params['remotePath'] as string;
    const offset = params['offset'] as number;
    let result: object = { sent: true };
    if (method === 'get_foreground') result = { apps: ['com.example.notes'], systemSurface: false };
    if (method === 'file_stat') result = { size: files.get(path)!.length };
    if (method === 'file_read') {
      const part = files.get(path)!.subarray(offset, offset + (params['length'] as number));
      result = { data: part.toString('base64') };
    }
    if (method === 'file_write') {
      const before = offset === 0 ? Buffer.alloc(0) : files.get(path)!;
      files.set(path, Buffer.concat([before, Buffer.from(params['data'] as string, 'base64')]));
      result = {};
    }
    const reply = { v: 1, type: 'response', id: message['id'], ok: true, result };
    void app.transport.send(JSON.stringify(reply));
  });
  const data = {
    name: 'Pixel',
    model: 'Pixel 9',
    androidVersion: '17',
    appVersion: '1',
    status: { stopped: false, unavailable: {} },
  };
  await app.transport.send(JSON.stringify({ v: 1, type: 'event', event: 'hello', data }));
  return { ...app, received, files };
}
const service = () =>
  new PhoneService({
    drivers: [server.hub],
    policy: new Policy(),
    log: { write: () => Promise.resolve() },
    transferDir: dir,
    maxFileBytes: 2_000_000,
  });

describe('Bluetooth connections', () => {
  it('presents the pinned certificate and runs tools', async () => {
    await store.add(fingerprint(), 'Pixel');
    const app = await phone();
    expect(certFingerprint(app.socket.getPeerCertificate().raw)).toBe(identityFingerprint(pc));
    expect(app.socket.getProtocol()).toBe('TLSv1.3');
    expect(app.messages[0]).toMatchObject({ event: 'welcome', data: { paired: true } });
    await connected();
    expect(code(await service().call({ tool: 'tap', params: { x: 1, y: 1 } }))).toBe('ok');
    expect(await server.hub.listDevices()).toMatchObject([{ transport: 'bluetooth' }]);
    app.radio.destroy();
    await connected(false);
  });
  it('tells an unknown phone so, and never lets it in', async () => {
    const app = await connect(strangerKey);
    expect(app.messages).toMatchObject([{ data: { paired: false, pairing: false } }]);
    await vi.waitFor(() => expect(app.isClosed()).toBe(true), 4000);
  });
  it('refuses a phone without a certificate, and data that is not TLS', async () => {
    const app = await connect(undefined);
    expect(app.messages).toEqual([]);
    const radio = helpers[0]!.connect(++nextId);
    radio.write('GET / HTTP/1.1\r\n\r\n');
    await vi.waitFor(() => expect(radio.destroyed).toBe(true), 3000);
  });
  it('can pair a phone, once', async () => {
    helpers[0]!.status({ state: 'ready', address: 'AA:BB:CC:DD:EE:FF' });
    await vi.waitFor(() => expect(statuses).toHaveLength(1));
    const qr = JSON.parse(server.beginPairing().text) as Wire;
    expect(qr['bluetooth']).toBe('AA:BB:CC:DD:EE:FF');
    const app = await connect(phoneKey);
    expect(app.messages).toMatchObject([{ data: { paired: false, pairing: true } }]);
    const params = { secret: qr['secret'], name: 'Pixel' };
    const request = { v: 1, type: 'request', id: 'p', method: 'pair', params, timeoutMs: 1000 };
    await app.transport.send(JSON.stringify(request));
    await vi.waitFor(() => expect(app.messages[1]).toMatchObject({ ok: true }));
    expect(store.list()).toMatchObject([{ id: id() }]);
  });
  it('drops an unknown phone that sends a large message', async () => {
    server.beginPairing();
    const app = await connect(strangerKey);
    void app.transport.send('x'.repeat(5000)).catch(() => undefined);
    await vi.waitFor(() => expect(app.isClosed()).toBe(true), 3000);
  });
  it('copies small files and refuses large ones', async () => {
    const small = randomBytes(150_000);
    const files = new Map([
      ['/sdcard/small', small],
      ['/sdcard/large', Buffer.alloc(200_001)],
    ]);
    await store.add(fingerprint(), 'Pixel');
    const app = await phone(files);
    await connected();
    const core = service();
    const pull = (remotePath: string) => core.call({ tool: 'pull_file', params: { remotePath } });
    expect(code(await pull('/sdcard/small'))).toBe('ok');
    expect(await readFile(join(dir, 'small'))).toEqual(small);
    expect(code(await pull('/sdcard/large'))).toBe('too_large');
    await writeFile(join(dir, 'big.bin'), Buffer.alloc(200_001));
    const push = (localName: string) =>
      core.call({
        tool: 'push_file',
        params: { localName, remotePath: `/sdcard/to-${localName}` },
      });
    expect(code(await push('big.bin'))).toBe('too_large');
    expect(code(await push('small'))).toBe('ok');
    expect(app.files.get('/sdcard/to-small')).toEqual(small);
    expect(helpers[0]!.largestWrite).toBeLessThanOrEqual(16 * 1024);
  });
  it('tells connected phones about a new address', async () => {
    await store.add(fingerprint(), 'Pixel');
    const app = await phone();
    await connected();
    helpers[0]!.status({ state: 'ready', address: 'AA:BB:CC:DD:EE:01' });
    await vi.waitFor(() =>
      expect(app.messages.at(-1)).toMatchObject({ data: { bluetooth: 'AA:BB:CC:DD:EE:01' } }),
    );
  });
  it('starts the helper again after it stops, and the phone can return', async () => {
    await store.add(fingerprint(), 'Pixel');
    await phone();
    await connected();
    helpers[0]!.kill();
    await connected(false);
    expect(statuses.at(-1)).toMatchObject({ state: 'off' });
    await vi.waitFor(() => expect(helpers).toHaveLength(2));
    await phone();
    await connected();
  });
});

describe('length-prefixed messages', () => {
  function raw(options = {}) {
    const written: Buffer[] = [];
    const stream = new Duplex({
      read: () => undefined,
      write: (chunk: Buffer, _encoding, done) => {
        written.push(chunk);
        done();
      },
    });
    const transport = new FramedTransport(stream, 100, options);
    const messages: string[] = [];
    let closed = false;
    transport.onMessage((text) => messages.push(text));
    transport.onClose(() => (closed = true));
    return { stream, transport, messages, written, isClosed: () => closed };
  }
  it('puts split and joined messages back together', async () => {
    const sender = raw();
    await sender.transport.send('{"a":"é😀"}');
    await sender.transport.send('two');
    const bytes = Buffer.concat([Buffer.alloc(4), ...sender.written]);
    for (const step of [1, 3, bytes.length]) {
      const { stream, messages } = raw();
      for (let i = 0; i < bytes.length; i += step) stream.push(bytes.subarray(i, i + step));
      await vi.waitFor(() => expect(messages).toEqual(['{"a":"é😀"}', 'two']));
    }
  });
  it('closes on a message that is too long, before reading it', async () => {
    const { stream, isClosed } = raw();
    stream.push(Buffer.from([0xff, 0xff, 0xff, 0xff]));
    await vi.waitFor(() => expect(isClosed()).toBe(true));
  });
  it('keeps the link alive and notices when the other side is gone', async () => {
    const { stream, written, isClosed, transport } = raw({ keepAliveMs: 10, silenceMs: 100 });
    for (let i = 0; i < 15; i++) {
      stream.push(Buffer.alloc(4));
      await delay(15);
    }
    expect(isClosed()).toBe(false);
    expect(written[0]).toEqual(Buffer.alloc(4));
    await vi.waitFor(() => expect(isClosed()).toBe(true));
    await expect(transport.send('x')).rejects.toThrow('not connected');
  });
});

it('reads the Bluetooth settings', () => {
  expect(parseConfig('{"bluetooth":false}')).toMatchObject({ bluetooth: false, wifi: true });
  expect(() => parseConfig('{"bluetooth":1}')).toThrow('true or false');
});
