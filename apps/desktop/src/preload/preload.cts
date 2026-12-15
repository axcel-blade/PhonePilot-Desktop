import { contextBridge, ipcRenderer } from 'electron';

// The main process decides which window may call what. This only passes messages on.

// Kept in step with API_METHODS by a test: a sandboxed preload script cannot import other files.
const METHODS = [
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
];

contextBridge.exposeInMainWorld(
  'phonepilot',
  Object.fromEntries(
    METHODS.map((name) => [
      name,
      (...args: unknown[]): Promise<unknown> => ipcRenderer.invoke(`api:${name}`, ...args),
    ]),
  ),
);
contextBridge.exposeInMainWorld('approvals', {
  current: (): Promise<unknown> => ipcRenderer.invoke('approval:current'),
  answer: (id: string, allow: boolean): Promise<unknown> =>
    ipcRenderer.invoke('approval:answer', id, allow),
  onChange: (handler: () => void): void => {
    ipcRenderer.on('approval:changed', () => handler());
  },
});
