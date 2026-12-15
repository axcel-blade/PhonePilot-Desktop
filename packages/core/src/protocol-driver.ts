import {
  MAX_TIMEOUT_MS,
  PhonePilotError,
  TOOLS,
  type JsonObject,
  type ToolName,
} from '@phonepilot/protocol';
import type { CallContext, DeviceInfo, Driver, Foreground, TransportKind } from './driver.js';
import { RpcClient } from './rpc.js';
import type { Transport } from './transport.js';

/** Controls the mock phone, which speaks the PhonePilot protocol. Real phones use PhoneHub. */
export class ProtocolDriver implements Driver {
  private readonly rpc: RpcClient;
  private connected = false;

  constructor(
    private readonly transport: Transport,
    private readonly device: { id: string; name: string; transport: TransportKind },
  ) {
    this.rpc = new RpcClient(transport);
    transport.onClose(() => (this.connected = false));
  }

  async connect(): Promise<void> {
    await this.transport.connect();
    this.connected = true;
  }

  listDevices(): Promise<DeviceInfo[]> {
    return Promise.resolve([
      { ...this.device, state: this.connected ? 'ready' : 'offline', otherTransports: [] },
    ]);
  }

  unsupported(_deviceId: string, tool: ToolName): string | undefined {
    return tool === 'push_file' || tool === 'pull_file' || tool === 'install_app'
      ? 'file transfer over the PhonePilot protocol is not available yet.'
      : undefined;
  }

  async foreground(_deviceId: string, signal: AbortSignal): Promise<Foreground> {
    const value = await this.rpc.request('get_foreground', {}, { timeoutMs: 10_000, signal });
    const { apps, systemSurface, screen } = value as Partial<Foreground>;
    if (!Array.isArray(apps) || typeof systemSurface !== 'boolean') {
      throw new PhonePilotError('foreground_unknown', 'The phone did not report its current app.');
    }
    return { apps, systemSurface, ...(screen ? { screen } : {}) };
  }

  call(
    _deviceId: string,
    tool: ToolName,
    params: JsonObject,
    context: CallContext,
  ): Promise<JsonObject> {
    if (TOOLS[tool].category !== 'read') context.dispatched = true;
    // The service's signal carries the real deadline.
    const options = { timeoutMs: MAX_TIMEOUT_MS, signal: context.signal };
    return this.rpc.request(tool, params, options);
  }
}
