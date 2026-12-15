import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  Notification,
  screen,
  session,
  shell,
  Tray,
  type IpcMainInvokeEvent,
} from 'electron';
import {
  homePaths,
  mcpConfig,
  mcpServer,
  startCore,
  type Core,
  type Permission,
} from '@phonepilot/core';
import { isToolName, TOOL_NAMES, TOOLS } from '@phonepilot/protocol';
import QRCode from 'qrcode';
import type { Api, Phone, Settings, State } from '../shared/api.js';
import { ApprovalQueue } from './approvals.js';
import { AiClients } from './clients.js';
import { findScrcpy, Mirrors } from './mirror.js';
import { releasePage, Updates } from './updates.js';

const file = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const PAGE = file('dist/renderer/index.html');
const mock = process.argv.includes('--mock');
const paths = homePaths();
/** Programs inside an installed PhonePilot. When run from source, each has its own place. */
const shipped = app.isPackaged
  ? {
      adb: join(process.resourcesPath, 'scrcpy', 'adb.exe'),
      bluetoothHelper: join(process.resourcesPath, 'bluetooth', 'phonepilot-bluetooth.exe'),
      scrcpy: join(process.resourcesPath, 'scrcpy', 'scrcpy.exe'),
    }
  : undefined;
/** The installer uses this to close a running PhonePilot in an orderly way. */
const QUIT = '--quit';

/** Electron can run as plain Node, so AI clients do not need a separate Node.js. */
const server = mcpServer(process.execPath, { ELECTRON_RUN_AS_NODE: '1' });
const clients = new AiClients(
  {
    home: homedir(),
    roaming: app.getPath('appData'),
    local: process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'),
    programFiles: process.env['ProgramFiles'] ?? 'C:\\Program Files',
    path: process.env['PATH'] ?? '',
  },
  server,
);

let core: Core;
let tray: Tray;
let updates: Updates;
let mainWindow: BrowserWindow | undefined;
let approvalWindow: BrowserWindow | undefined;
let quitting = false;
let toldAboutTray = false;
const notices: string[] = [];
const mirrors = new Mirrors();
const approvals = new ApprovalQueue((pending) => {
  if (!pending) {
    approvalWindow?.hide();
    return;
  }
  showApproval();
});

function createWindow(options: Electron.BrowserWindowConstructorOptions): BrowserWindow {
  const window = new BrowserWindow({
    ...options,
    show: false,
    autoHideMenuBar: true,
    icon: file('assets/icon.png'),
    webPreferences: {
      preload: file('dist/preload/preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      devTools: !app.isPackaged,
    },
  });
  // The pages are part of the app. Nothing may lead anywhere else.
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // A page that crashed is opened fresh the next time.
  window.webContents.on('render-process-gone', () => window.destroy());
  return window;
}

function showMain(): void {
  if (!mainWindow) {
    const window = createWindow({ width: 980, height: 720, minWidth: 640, minHeight: 480 });
    mainWindow = window;
    window.once('ready-to-show', () => window.show());
    window.on('close', (event) => {
      if (quitting) return;
      // Core keeps running, so say where it went. It is never hidden without a tray icon.
      event.preventDefault();
      window.hide();
      core.phones?.cancelPairing();
      if (toldAboutTray) return;
      toldAboutTray = true;
      new Notification({
        title: 'PhonePilot is still running',
        body: 'Use its icon in the taskbar corner to open it, press STOP or quit.',
      }).show();
    });
    window.on('closed', () => {
      mainWindow = undefined;
    });
    void window.loadFile(PAGE);
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function showApproval(): void {
  if (!approvalWindow) {
    const window = createWindow({
      width: 460,
      height: 480,
      resizable: false,
      minimizable: false,
      maximizable: false,
      alwaysOnTop: true,
      title: 'PhonePilot asks',
    });
    approvalWindow = window;
    window.on('close', (event) => {
      if (quitting) return;
      // Closing the window is a no.
      event.preventDefault();
      const current = approvals.current();
      if (current) approvals.answer(current.id, false);
    });
    window.on('closed', () => {
      approvalWindow = undefined;
      // The owner can no longer see the question, so the answer is no.
      const current = approvals.current();
      if (current && !quitting) approvals.answer(current.id, false);
    });
    void window.loadFile(PAGE, { hash: 'approval' });
  }
  const window = approvalWindow;
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const [width = 0, height = 0] = window.getSize();
  window.setPosition(
    Math.round(workArea.x + workArea.width - width - 24),
    Math.round(workArea.y + workArea.height - height - 24),
  );
  window.webContents.send('approval:changed');
  window.setAlwaysOnTop(true, 'screen-saver');
  // Without taking the keyboard, so something being typed elsewhere cannot answer it.
  if (!window.isVisible()) window.showInactive();
  window.flashFrame(true);
}

function updateTray(): void {
  const { stopped } = core.service;
  tray.setImage(nativeImage.createFromPath(file(`assets/tray${stopped ? '-stopped' : ''}.png`)));
  tray.setToolTip(stopped ? 'PhonePilot: STOPPED' : 'PhonePilot is running');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open PhonePilot', click: showMain },
      { type: 'separator' },
      stopped
        ? { label: 'Allow actions again...', click: () => void confirmResume() }
        : { label: 'STOP all phone actions', click: () => void setStopped(true) },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
}

async function setStopped(stopped: boolean): Promise<void> {
  try {
    await core.setStopped(stopped);
  } catch (error) {
    dialog.showErrorBox('PhonePilot', `STOP could not be saved: ${(error as Error).message}`);
  }
}

async function confirmResume(): Promise<void> {
  const { response } = await dialog.showMessageBox({
    type: 'question',
    title: 'PhonePilot',
    message: 'Allow AI clients to act on your phone again?',
    buttons: ['Stay stopped', 'Allow'],
    defaultId: 0,
    cancelId: 0,
  });
  if (response === 1) await setStopped(false);
}

async function getState(): Promise<State> {
  const base = { stopped: core.service.stopped, notices, mock, update: updates.state };
  const paired = new Map((core.phones?.paired ?? []).map(({ id, name }) => [id, name]));
  try {
    const { devices } = await core.service.status();
    const phones = devices.map((device): Phone => {
      const problem = mirrorProblem(device.id);
      return {
        ...device,
        paired: paired.has(device.id),
        mirroring: mirrors.isRunning(device.id),
        ...(problem === undefined ? {} : { mirrorProblem: problem }),
      };
    });
    return { ...base, phones };
  } catch (error) {
    return { ...base, phones: [], problem: (error as Error).message };
  }
}

function mirrorProblem(id: string): string | undefined {
  if (mock) return 'Not possible with the pretend phone.';
  if (core.adbTarget(id)) return undefined;
  return 'Live mirroring needs USB debugging or wireless debugging. It does not work over Bluetooth.';
}

function getSettings(): Settings {
  const { blockedApps, allowedApps } = core.policy.changes;
  return {
    tools: TOOL_NAMES.map((tool) => ({
      tool,
      description: TOOLS[tool].description,
      category: TOOLS[tool].category,
      permission: core.policy.permission(tool),
    })),
    blockedApps,
    allowedApps,
  };
}

const isText = (value: unknown): value is string => typeof value === 'string';
const isPackages = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length <= 1000 &&
  value.every((item) => isText(item) && /^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(item));

function phones() {
  if (!core.phones) throw new Error('Pairing does not work with the pretend phone.');
  return core.phones;
}

/** Arguments come from a window, so their types are checked here even though they are declared. */
const api: Api = {
  state: getState,
  setStopped: (stopped) => core.setStopped(stopped),
  beginPairing: async () => {
    const { text, expiresInMs } = phones().beginPairing();
    return { image: await QRCode.toDataURL(text, { margin: 2, width: 360 }), expiresInMs };
  },
  pairingStatus: () => {
    const status = phones().pairingState;
    return Promise.resolve(
      status.state === 'paired'
        ? { state: 'paired', name: status.phone.name }
        : { state: status.state },
    );
  },
  cancelPairing: () => Promise.resolve(core.phones?.cancelPairing()),
  unpair: async (id) => {
    mirrors.stop(id);
    await phones().unpair(id);
  },
  settings: () => Promise.resolve(getSettings()),
  setPermission: async (tool, permission) => {
    const known: readonly unknown[] = ['allow', 'ask', 'deny'] satisfies Permission[];
    if (!isToolName(tool) || !known.includes(permission)) throw new Error('Unknown setting.');
    await core.updatePolicy((current) => ({
      permissions: { ...current.changes.permissions, [tool]: permission },
    }));
    return getSettings();
  },
  setApps: async (blockedApps, allowedApps) => {
    if (!isPackages(blockedApps) || !isPackages(allowedApps)) {
      throw new Error('Use a full package name, such as com.example.app.');
    }
    await core.updatePolicy({ blockedApps, allowedApps });
    return getSettings();
  },
  isBlocked: (name) => Promise.resolve(core.policy.isBlocked(name)),
  log: (query) => core.log.search(query, 300),
  mcpConfig: () => Promise.resolve(mcpConfig(server)),
  copyMcpConfig: () => Promise.resolve(clipboard.writeText(mcpConfig(server))),
  aiClients: () => clients.list(),
  connectClient: async (id) => {
    await clients.connect(id);
    return clients.list();
  },
  disconnectClient: async (id) => {
    await clients.disconnect(id);
    return clients.list();
  },
  openTransferFolder: async () => {
    const problem = await shell.openPath(paths.transfer);
    if (problem) throw new Error(problem);
  },
  startMirror: async (id) => {
    const target = core.adbTarget(id);
    if (!target) throw new Error(mirrorProblem(id));
    const scrcpy = await findScrcpy(core.config.scrcpyPath, shipped?.scrcpy);
    if (scrcpy === undefined) {
      throw new Error(
        'scrcpy was not found. Get it from github.com/Genymobile/scrcpy, then set scrcpyPath in config.json.',
      );
    }
    const { devices } = await core.service.status();
    const name = devices.find((device) => device.id === id)?.name ?? 'Phone';
    await mirrors.start(id, name, scrcpy, target);
  },
  stopMirror: (id) => {
    mirrors.stop(id);
    return Promise.resolve();
  },
  checkForUpdate: () => updates.check(),
  // Not waited for: the window shows the progress from the state.
  installUpdate: () => {
    void updates.install();
    return Promise.resolve();
  },
  setAutomaticUpdates: async (automatic) => {
    await core.saveUpdates(automatic);
    updates.automatic = automatic;
  },
  openReleasePage: () => {
    const { available, version } = updates.state;
    return shell.openExternal(releasePage(available ?? version));
  },
};

const ARGUMENT_TYPES: Partial<Record<keyof Api, string[]>> = {
  setStopped: ['boolean'],
  unpair: ['string'],
  isBlocked: ['string'],
  log: ['string'],
  startMirror: ['string'],
  stopMirror: ['string'],
  setAutomaticUpdates: ['boolean'],
  connectClient: ['string'],
  disconnectClient: ['string'],
};

function registerIpc(): void {
  /** Each window can only use its own calls, so the main window cannot approve anything. */
  const from = (window: () => BrowserWindow | undefined, event: IpcMainInvokeEvent) => {
    if (event.senderFrame === null || event.senderFrame !== window()?.webContents.mainFrame) {
      throw new Error('This window may not do that.');
    }
  };
  for (const name of Object.keys(api) as (keyof Api)[]) {
    ipcMain.handle(`api:${name}`, async (event, ...args: unknown[]) => {
      from(() => mainWindow, event);
      ARGUMENT_TYPES[name]?.forEach((type, index) => {
        if (typeof args[index] !== type) throw new Error('Wrong kind of value.');
      });
      return (api[name] as (...values: unknown[]) => Promise<unknown>)(...args);
    });
  }
  ipcMain.handle('approval:current', (event) => {
    from(() => approvalWindow, event);
    return approvals.current();
  });
  ipcMain.handle('approval:answer', (event, id: unknown, allow: unknown) => {
    from(() => approvalWindow, event);
    approvals.answer(String(id), allow === true);
  });
}

async function run(): Promise<void> {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, answer) =>
    answer(false),
  );
  registerIpc();
  core = await startCore({
    paths,
    mock,
    approver: approvals,
    ...(shipped ? { bundled: shipped } : {}),
    onNotice: (message) => {
      console.log(message);
      notices.push(message);
      if (notices.length > 20) notices.shift();
    },
    onStopChanged: (stopped) => {
      if (stopped) mirrors.stopAll();
      updateTray();
    },
  });
  updates = new Updates({
    version: app.getVersion(),
    canInstall: app.isPackaged,
    automatic: core.config.updates,
    folder: join(app.getPath('userData'), 'update'),
    fetch: (url, init) => net.fetch(url, init),
    onFound: (version) => {
      const note = new Notification({
        title: `PhonePilot ${version} is available`,
        body: 'Open PhonePilot to update. Nothing is installed until you choose to.',
      });
      note.on('click', showMain);
      note.show();
    },
  });
  if (!mock) updates.start();
  tray = new Tray(nativeImage.createFromPath(file('assets/tray.png')));
  tray.on('click', showMain);
  updateTray();
  showMain();
}

// Windows remembers one name and icon for each ID. Run from source, the program is electron.exe, so
// with the same ID an installed PhonePilot would get the name and icon of Electron too.
app.setAppUserModelId(app.isPackaged ? 'app.phonepilot.desktop' : 'app.phonepilot.desktop.source');
if (!app.requestSingleInstanceLock() || process.argv.includes(QUIT)) {
  app.quit();
} else {
  app.on('second-instance', (_event, args) => {
    if (args.includes(QUIT)) app.quit();
    else if (app.isReady()) showMain();
  });
  app.on('window-all-closed', () => undefined); // it lives in the tray
  app.on('before-quit', (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    mirrors.stopAll();
    // Not set when startup failed.
    (updates as Updates | undefined)?.stop();
    void Promise.resolve((core as Core | undefined)?.close())
      .catch((error: unknown) => console.error('Could not close cleanly:', error))
      .finally(() => app.quit());
  });
  app
    .whenReady()
    .then(run)
    .catch((error: unknown) => {
      dialog.showErrorBox('PhonePilot could not start', (error as Error).message);
      app.quit();
    });
}
