import { access, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { AdbClient, adbRunner, findAdb } from './adb/client.js';
import { AdbDriver } from './adb/driver.js';
import { CombinedDriver } from './combined-driver.js';
import { loadConfig, saveConfig, type Config } from './config.js';
import type { Driver } from './driver.js';
import { secureHome, writeEndpoint, type HomePaths } from './home.js';
import { FileLog } from './log.js';
import { MockPhone } from './mock/mock-phone.js';
import {
  BLUETOOTH_HELPER,
  BluetoothLink,
  launchHelper,
  type BluetoothEvents,
} from './phone/bluetooth-link.js';
import { dpapi, loadIdentity } from './phone/identity.js';
import { PhoneStore } from './phone/pairing.js';
import { PhoneServer } from './phone/phone-server.js';
import { UsbLink } from './phone/usb-link.js';
import { Policy, type PolicyConfig } from './policy.js';
import { ProtocolDriver } from './protocol-driver.js';
import { startServer } from './server.js';
import { PhoneService, type Approver } from './service.js';
import { MemoryTransport } from './transport.js';

export interface CoreOptions {
  paths: HomePaths;
  /** Use a pretend phone. */
  mock?: boolean;
  /** Programs that ship with an installed PhonePilot. */
  bundled?: { adb: string; bluetoothHelper: string };
  /** Who to ask about sensitive tools. Without one, they are always denied. */
  approver?: Approver;
  /** Receives short messages for the owner, such as "Bluetooth is off". */
  onNotice?: (message: string) => void;
  /** STOP was pressed or lifted, here or with the command line. */
  onStopChanged?: (stopped: boolean) => void;
}

/** A phone as adb knows it, which is what scrcpy needs. */
export interface AdbTarget {
  adbPath: string;
  serial: string;
}

/** The running core service. The command line and the desktop app both host it this way. */
export interface Core {
  readonly service: PhoneService;
  readonly policy: Policy;
  readonly log: FileLog;
  readonly config: Config;
  readonly port: number;
  /** Missing with a mock phone. */
  readonly phones: PhoneServer | undefined;
  setStopped(stopped: boolean): Promise<void>;
  /** Saves permissions or app lists, and applies them at once. */
  updatePolicy(change: PolicyConfig | ((current: Policy) => PolicyConfig)): Promise<void>;
  /** Saves whether the desktop app looks for new versions by itself. */
  saveUpdates(automatic: boolean): Promise<void>;
  /** Undefined when adb cannot reach this phone. */
  adbTarget(deviceId: string): AdbTarget | undefined;
  close(): Promise<void>;
}

export async function startCore(options: CoreOptions): Promise<Core> {
  const { paths } = options;
  const notice = options.onNotice ?? (() => undefined);
  await secureHome(paths);
  const config = await loadConfig(paths.config);
  const policy = new Policy(config);

  // Closed in reverse order, also when a later step fails.
  const cleanup: (() => unknown)[] = [];
  const closeAll = async () => {
    for (const step of cleanup.splice(0).reverse()) await step();
  };
  try {
    let driver: Driver;
    let phones: PhoneServer | undefined;
    let adbPath: string | undefined;
    let combined: CombinedDriver | undefined;
    if (options.mock) {
      driver = await mockDriver();
    } else {
      const adb = await startAdb(config.adbPath, options.bundled?.adb, notice);
      adbPath = adb?.path;
      const server = await PhoneServer.start({
        identity: await loadIdentity(paths.identity, dpapi),
        store: await new PhoneStore(paths.phones).load(),
        usbPort: config.usbPort,
        bluetoothMaxFileBytes: config.bluetoothMaxFileBytes,
        ...(config.wifi ? { wifi: { port: config.wifiPort } } : {}),
      }).catch((error: unknown) => {
        const ports = `Port ${config.usbPort} (usbPort) or ${config.wifiPort} (wifiPort) is`;
        return portInUse(error, ports, paths);
      });
      phones = server;
      cleanup.push(() => server.close());
      if (adb) {
        const usb = new UsbLink(adb.client, server.usbPort, () => server.expectsPhones);
        usb.start();
        cleanup.push(() => usb.close());
        combined = new CombinedDriver(server.hub, new AdbDriver(adb.client));
      }
      driver = combined ?? server.hub;
      if (config.wifi) notice(`Accepting paired phones over Wi-Fi on port ${server.wifiPort}`);
      if (config.bluetooth) {
        const bluetooth = await startBluetooth(
          server,
          options.bundled?.bluetoothHelper ?? BLUETOOTH_HELPER,
          notice,
        );
        if (bluetooth) cleanup.push(() => bluetooth.close());
      }
    }

    const log = new FileLog(paths.log);
    const service = new PhoneService({
      drivers: [driver],
      policy,
      log,
      transferDir: paths.transfer,
      maxFileBytes: config.maxFileBytes,
      stopped: await exists(paths.stopMarker),
      ...(options.approver ? { approver: options.approver } : {}),
    });

    // Stop first and save second; save first and resume second. A failed save stays stopped.
    const setStopped = async (stopped: boolean) => {
      if (stopped) {
        service.stop();
        options.onStopChanged?.(true);
        await markStopped(paths);
      } else {
        await rm(paths.stopMarker, { force: true });
        service.resume();
        options.onStopChanged?.(false);
      }
    };
    const server = await startServer(service, config.port, {
      setStopped,
      ...(phones ? { phones } : {}),
    }).catch((error: unknown) => portInUse(error, `Port ${config.port} (port) is`, paths));
    cleanup.push(() => server.close());
    await writeEndpoint(paths.client, { port: server.port, token: server.clientToken });
    await writeEndpoint(paths.admin, { port: server.port, token: server.adminToken });

    // One at a time, so two quick changes cannot overwrite each other.
    let saving: Promise<unknown> = Promise.resolve();
    const inTurn = (save: () => Promise<void>) => {
      const next = saving.then(save);
      saving = next.catch(() => undefined);
      return next;
    };
    return {
      service,
      policy,
      log,
      config,
      port: server.port,
      phones,
      setStopped,
      updatePolicy: (change) =>
        inTurn(async () => {
          const wanted = typeof change === 'function' ? change(policy) : change;
          policy.update(await saveConfig(paths.config, wanted));
        }),
      saveUpdates: (updates) =>
        inTurn(async () => {
          await saveConfig(paths.config, { updates });
        }),
      adbTarget: (deviceId) => {
        const serial = combined?.adbSerial(deviceId);
        return adbPath === undefined || serial === undefined ? undefined : { adbPath, serial };
      },
      close: async () => {
        service.stop();
        await closeAll();
        await Promise.all([paths.client, paths.admin].map((file) => rm(file, { force: true })));
      },
    };
  } catch (error) {
    await closeAll();
    throw error;
  }
}

/** The settings an AI client needs to start the MCP server with this program. */
export interface McpServer {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/** How an AI client starts the MCP server. */
export function mcpServer(command: string, env?: Record<string, string>): McpServer {
  const script = fileURLToPath(new URL('../../mcp-server/dist/main.js', import.meta.url));
  return { command, args: [script], ...(env ? { env } : {}) };
}

/** The same, as settings that most AI clients understand. */
export const mcpConfig = (server: McpServer): string =>
  JSON.stringify({ mcpServers: { phonepilot: server } }, null, 2);

export function markStopped(paths: HomePaths): Promise<void> {
  return writeFile(paths.stopMarker, 'Run "pnpm core resume" to allow phone actions again.\n');
}

async function mockDriver(): Promise<Driver> {
  const [pc, phone] = MemoryTransport.pair();
  await new MockPhone(phone).connect();
  const driver = new ProtocolDriver(pc, { id: 'mock', name: 'Mock phone', transport: 'mock' });
  await driver.connect();
  return driver;
}

function portInUse(error: unknown, ports: string, paths: HomePaths): never {
  if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
  throw new Error(
    `${ports} in use. PhonePilot may already be running; otherwise change it in ${paths.config}.`,
    { cause: error },
  );
}

/** adb is needed for USB and for phones without the app, but not for the app over Wi-Fi. */
async function startAdb(
  configured: string | undefined,
  bundled: string | undefined,
  notice: (message: string) => void,
): Promise<{ path: string; client: AdbClient } | undefined> {
  try {
    const path = await findAdb(configured, bundled);
    const client = new AdbClient(adbRunner(path));
    await client.adb(['start-server'], AbortSignal.timeout(30_000));
    notice(`Using ${path}`);
    return { path, client };
  } catch (error) {
    if (configured !== undefined) throw error;
    notice(`USB is off: ${(error as Error).message}`);
    return undefined;
  }
}

async function startBluetooth(
  phones: PhoneServer,
  helper: string,
  notice: (message: string) => void,
): Promise<BluetoothLink | undefined> {
  if (!(await exists(helper))) {
    notice('Bluetooth is off: build its helper with "pnpm build:bluetooth".');
    return undefined;
  }
  const events: BluetoothEvents = {
    onConnection: (stream) => phones.acceptBluetooth(stream),
    onStatus: (status) => {
      if (status.state === 'ready') {
        phones.setBluetoothAddress(status.address);
        notice('Accepting paired phones over Bluetooth');
      } else if (status.state === 'off') {
        notice(`Bluetooth is off. ${status.message ?? 'Turn it on in Windows Settings.'}`);
      } else {
        notice('Bluetooth is not available on this PC.');
      }
    },
  };
  const link = new BluetoothLink(events, () => launchHelper(helper));
  link.start();
  return link;
}

function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}
