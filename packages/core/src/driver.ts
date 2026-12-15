import type { JsonObject, ToolName } from '@phonepilot/protocol';

export type TransportKind = 'usb' | 'wifi' | 'bluetooth' | 'mock';

export interface DeviceInfo {
  id: string;
  name: string;
  state: 'ready' | 'unauthorized' | 'offline';
  /** Set when the owner pressed STOP on the phone itself. */
  stoppedOnPhone?: true;
  /** The transport that will be used, best first: USB, Wi-Fi, Bluetooth. */
  transport: TransportKind;
  otherTransports: TransportKind[];
}

export interface Foreground {
  /** Every app visible in the foreground, including split screen. */
  apps: string[];
  /** The lock screen or notification shade covers the screen. */
  systemSurface: boolean;
  screen?: { width: number; height: number };
}

export interface CallContext {
  signal: AbortSignal;
  /** The driver sets this just before anything that changes the phone. */
  dispatched: boolean;
  /** Checked by core: the PC file to send, or the reserved file to write to. */
  localPath?: string;
  maxFileBytes: number;
}

/** A way of controlling phones. Drivers do not decide what is permitted: the service does. */
export interface Driver {
  listDevices(signal: AbortSignal): Promise<DeviceInfo[]>;
  /** Returns why a tool cannot work here, or undefined if it can. */
  unsupported(deviceId: string, tool: ToolName): string | undefined;
  /** The transport a tool will really use, when that can differ from the device's best one. */
  transportFor?(deviceId: string, tool: ToolName): TransportKind;
  foreground(deviceId: string, signal: AbortSignal): Promise<Foreground>;
  call(
    deviceId: string,
    tool: ToolName,
    params: JsonObject,
    context: CallContext,
  ): Promise<JsonObject>;
}
