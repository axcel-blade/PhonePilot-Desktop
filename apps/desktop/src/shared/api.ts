import type { DeviceInfo, LogEntry, Permission } from '@phonepilot/core';
import type { JsonObject, ToolName } from '@phonepilot/protocol';

export type { DeviceInfo, JsonObject, LogEntry, Permission, ToolName };

export interface Phone extends DeviceInfo {
  /** Paired through the PhonePilot app, so it can be unpaired. Others are only known to adb. */
  paired: boolean;
  mirroring: boolean;
  /** Why live mirroring is not possible now. */
  mirrorProblem?: string;
}

export interface UpdateState {
  /** The version that is running. */
  version: string;
  /** A newer version, if there is one. */
  available?: string;
  /** False when run from source. */
  canInstall: boolean;
  /** Look for new versions once a day. */
  automatic: boolean;
  activity: 'idle' | 'checking' | 'downloading' | 'installing';
  /** How much is downloaded. */
  percent: number;
  /** When GitHub last answered. */
  checkedAt?: number;
  problem?: string;
}

export interface State {
  stopped: boolean;
  phones: Phone[];
  /** Why the phones could not be listed. */
  problem?: string;
  /** What happened while starting, such as "Bluetooth is off". */
  notices: string[];
  mock: boolean;
  update: UpdateState;
}

export interface ToolSetting {
  tool: ToolName;
  description: string;
  category: 'read' | 'act' | 'sensitive';
  permission: Permission;
}

export interface Settings {
  tools: ToolSetting[];
  blockedApps: string[];
  allowedApps: string[];
}

/** An AI app on this PC that can use PhonePilot. */
export interface AiClient {
  id: string;
  name: string;
  /** Where it keeps its MCP settings. */
  file: string;
  /** "outdated" means that it starts a PhonePilot in another place, or an older one. */
  status: 'connected' | 'outdated' | 'disconnected' | 'problem';
  problem?: string;
}

export interface PairingCode {
  /** The QR code as a data: URL. */
  image: string;
  expiresInMs: number;
}
export type PairingStatus = { state: 'idle' | 'waiting' } | { state: 'paired'; name: string };

export interface PendingApproval {
  id: string;
  tool: ToolName;
  deviceName: string;
  params: JsonObject;
  /** How long the owner still has. */
  remainingMs: number;
  /** How many more are waiting behind this one. */
  waiting: number;
}

/** Everything the windows may ask of the main process. Nothing else crosses over. */
export interface Api {
  state(): Promise<State>;
  setStopped(stopped: boolean): Promise<void>;
  beginPairing(): Promise<PairingCode>;
  pairingStatus(): Promise<PairingStatus>;
  cancelPairing(): Promise<void>;
  unpair(id: string): Promise<void>;
  settings(): Promise<Settings>;
  setPermission(tool: ToolName, permission: Permission): Promise<Settings>;
  setApps(blockedApps: string[], allowedApps: string[]): Promise<Settings>;
  isBlocked(app: string): Promise<boolean>;
  log(query: string): Promise<LogEntry[]>;
  mcpConfig(): Promise<string>;
  copyMcpConfig(): Promise<void>;
  aiClients(): Promise<AiClient[]>;
  connectClient(id: string): Promise<AiClient[]>;
  disconnectClient(id: string): Promise<AiClient[]>;
  openTransferFolder(): Promise<void>;
  startMirror(id: string): Promise<void>;
  stopMirror(id: string): Promise<void>;
  checkForUpdate(): Promise<void>;
  installUpdate(): Promise<void>;
  setAutomaticUpdates(automatic: boolean): Promise<void>;
  openReleasePage(): Promise<void>;
}

/** Only for the approval window. */
export interface ApprovalApi {
  current(): Promise<PendingApproval | undefined>;
  answer(id: string, allow: boolean): Promise<void>;
  onChange(handler: () => void): void;
}

export const API_METHODS = [
  'state',
  'setStopped',
  'beginPairing',
  'pairingStatus',
  'cancelPairing',
  'unpair',
  'settings',
  'setPermission',
  'setApps',
  'isBlocked',
  'log',
  'mcpConfig',
  'copyMcpConfig',
  'aiClients',
  'connectClient',
  'disconnectClient',
  'openTransferFolder',
  'startMirror',
  'stopMirror',
  'checkForUpdate',
  'installUpdate',
  'setAutomaticUpdates',
  'openReleasePage',
] as const satisfies readonly (keyof Api)[];
