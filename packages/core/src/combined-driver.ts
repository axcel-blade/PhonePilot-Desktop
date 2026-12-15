import { PhonePilotError, type JsonObject, type ToolName } from '@phonepilot/protocol';
import type { AdbDriver } from './adb/driver.js';
import type { CallContext, DeviceInfo, Driver, Foreground, TransportKind } from './driver.js';
import type { PhoneHub } from './phone/hub.js';

interface Route {
  /** Set when the PhonePilot app on this phone is paired. */
  app?: DeviceInfo;
  adb?: DeviceInfo;
}

/**
 * Shows a phone that is reachable through both its app and adb as one device. The app is preferred.
 * adb is used for what the app cannot do, but never to get around STOP on the phone.
 */
export class CombinedDriver implements Driver {
  private routes = new Map<string, Route>();

  constructor(
    private readonly hub: PhoneHub,
    private readonly adb: AdbDriver,
  ) {}

  async listDevices(signal: AbortSignal): Promise<DeviceInfo[]> {
    const apps = await this.hub.listDevices();
    const found = await this.adb.listDevices(signal).catch((error: unknown) => {
      // The app does not need adb, so a broken adb must not stop it from working.
      if (apps.some(({ state }) => state === 'ready')) return [];
      throw error;
    });
    const routes = new Map<string, Route>(apps.map((app) => [app.id, { app }]));
    for (const adb of found) {
      const linked =
        apps.length > 0 && adb.state === 'ready'
          ? await this.adb.linkedPhone(adb.id, signal)
          : undefined;
      const route = linked === undefined ? undefined : routes.get(linked);
      if (route) route.adb = adb;
      else routes.set(adb.id, { adb });
    }
    this.routes = routes;
    return [...routes].map(([id, { app, adb }]) => {
      if (!app) return adb as DeviceInfo;
      if (!adb) return app;
      const links = app.state === 'ready' ? [app, adb] : [adb];
      const all = new Set(links.flatMap((link) => [link.transport, ...link.otherTransports]));
      const [transport = adb.transport, ...otherTransports] = all;
      return { ...app, id, state: 'ready', transport, otherTransports };
    });
  }

  /** What adb calls this phone, if adb can use it right now. */
  adbSerial(deviceId: string): string | undefined {
    const adb = this.routes.get(deviceId)?.adb;
    return adb?.state === 'ready' ? this.adb.serialOf(adb.id) : undefined;
  }

  unsupported(deviceId: string, tool: ToolName): string | undefined {
    const { app, adb } = this.route(deviceId);
    if (app?.state === 'ready') {
      const reason = this.hub.unsupported(app.id, tool);
      if (reason === undefined) return undefined;
      return adb && this.adb.unsupported(adb.id, tool) === undefined ? undefined : reason;
    }
    return adb ? this.adb.unsupported(adb.id, tool) : undefined;
  }

  transportFor(deviceId: string, tool: ToolName): TransportKind {
    return this.choose(deviceId, tool).info.transport;
  }

  foreground(deviceId: string, signal: AbortSignal): Promise<Foreground> {
    // Any tool that reads the screen tells whether the app can see what is in front.
    const { driver, info } = this.choose(deviceId, 'get_ui_tree');
    return driver.foreground(info.id, signal);
  }

  async call(
    deviceId: string,
    tool: ToolName,
    params: JsonObject,
    context: CallContext,
  ): Promise<JsonObject> {
    const { driver, info } = this.choose(deviceId, tool);
    return driver.call(info.id, tool, params, context);
  }

  private route(deviceId: string): Route {
    const route = this.routes.get(deviceId);
    if (!route) throw new PhonePilotError('no_device', 'That phone is no longer connected.');
    return route;
  }

  private choose(deviceId: string, tool: ToolName): { driver: Driver; info: DeviceInfo } {
    const { app, adb } = this.route(deviceId);
    if (app && this.hub.isStopped(app.id)) {
      throw new PhonePilotError(
        'stopped',
        'STOP was pressed on the phone: all actions are blocked.',
        'Only the owner can lift it, in the PhonePilot app on the phone.',
      );
    }
    const viaApp =
      app && this.hub.isConnected(app.id) && this.hub.unsupported(app.id, tool) === undefined;
    if (viaApp) return { driver: this.hub, info: app };
    if (adb) return { driver: this.adb, info: adb };
    if (app) return { driver: this.hub, info: app };
    throw new PhonePilotError('no_device', 'That phone is no longer connected.');
  }
}
