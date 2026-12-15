import { randomInt, randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { PhonePilotError, type JsonObject, type ToolName } from '@phonepilot/protocol';
import type { CallContext, DeviceInfo, Driver, Foreground } from '../driver.js';
import { assertSize } from '../files.js';
import type { AdbClient } from './client.js';
import {
  hasPasswordInput,
  looksLikePassword,
  parseDevices,
  parseForeground,
  parseNotifications,
  parseUiDump,
  passwordKeyboardOpen,
  type AdbDevice,
  type UiDump,
  type UiNode,
} from './parse.js';

const MAX_ELEMENTS = 400;
const MAX_TEXT = 500;
const APP_SERVICE = 'app.phonepilot/.service.ConnectionService';

const KEYS: Record<string, string> = {
  home: 'KEYCODE_HOME',
  back: 'KEYCODE_BACK',
  recents: 'KEYCODE_APP_SWITCH',
  enter: 'KEYCODE_ENTER',
  delete: 'KEYCODE_DEL',
  tab: 'KEYCODE_TAB',
  up: 'KEYCODE_DPAD_UP',
  down: 'KEYCODE_DPAD_DOWN',
  left: 'KEYCODE_DPAD_LEFT',
  right: 'KEYCODE_DPAD_RIGHT',
  wake: 'KEYCODE_WAKEUP',
  volume_up: 'KEYCODE_VOLUME_UP',
  volume_down: 'KEYCODE_VOLUME_DOWN',
};

interface Snapshot {
  id: number;
  app: string;
  nodes: UiNode[];
}

/** Controls a phone with adb only, so the PhonePilot Android app is not needed. */
export class AdbDriver implements Driver {
  /** adb serial -> hardware serial, so one phone on USB and Wi-Fi is one device. */
  private readonly hardwareIds = new Map<string, string>();
  /** device ID -> the adb serial of its best connection. */
  private readonly routes = new Map<string, string>();
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly linkedPhones = new Map<string, string>();
  private readonly linkChecked = new Map<string, number>();

  constructor(
    private readonly adb: AdbClient,
    /** Random, so that element IDs from before a restart are never mistaken for new ones. */
    private snapshotCount = randomInt(1_000_000_000),
  ) {}

  async listDevices(signal: AbortSignal): Promise<DeviceInfo[]> {
    const output = await this.adb.adb(['devices', '-l'], signal);
    if (output.code !== 0) {
      throw new PhonePilotError(
        'action_failed',
        'adb could not list devices.',
        'Run "adb kill-server", then try again.',
      );
    }
    const connections = new Map<string, AdbDevice[]>();
    for (const device of parseDevices(output.stdout.toString('utf8'))) {
      const id = await this.hardwareId(device, signal);
      connections.set(id, [...(connections.get(id) ?? []), device]);
    }
    this.routes.clear();
    return [...connections].map(([id, devices]) => {
      const rank = (d: AdbDevice) =>
        (d.state === 'ready' ? 0 : 2) + (d.transport === 'usb' ? 0 : 1);
      const [best, ...others] = devices.sort((a, b) => rank(a) - rank(b)) as [
        AdbDevice,
        ...AdbDevice[],
      ];
      this.routes.set(id, best.serial);
      return {
        id,
        name: best.model,
        state: best.state,
        transport: best.transport,
        otherTransports: others.filter((d) => d.state === 'ready').map((d) => d.transport),
      };
    });
  }

  /** The name to pass to adb for this phone. */
  serialOf(deviceId: string): string | undefined {
    return this.routes.get(deviceId);
  }

  unsupported(_deviceId: string, tool: ToolName): string | undefined {
    switch (tool) {
      case 'get_clipboard':
      case 'set_clipboard':
        return 'Android does not let adb use the clipboard. This needs the PhonePilot Android app.';
      case 'send_sms':
        return 'adb has no reliable way to send messages. This needs the PhonePilot Android app.';
      default:
        return undefined;
    }
  }

  /** Asks the PhonePilot app, through Android's service dump, which paired phone this is. */
  async linkedPhone(deviceId: string, signal: AbortSignal): Promise<string | undefined> {
    const known = this.linkedPhones.get(deviceId);
    if (known !== undefined) return known;
    if (Date.now() - (this.linkChecked.get(deviceId) ?? 0) < 5000) return undefined;
    const command = ['dumpsys', 'activity', 'service', APP_SERVICE] as const;
    const { stdout } = await this.adb.shell(this.route(deviceId), command, signal);
    const id = /\bphonepilot-id=(phone-[0-9a-f]{16})\b/.exec(stdout)?.[1];
    if (id === undefined) this.linkChecked.set(deviceId, Date.now());
    else this.linkedPhones.set(deviceId, id);
    return id;
  }

  async foreground(deviceId: string, signal: AbortSignal): Promise<Foreground> {
    const serial = this.route(deviceId);
    // Focus is briefly empty while Android switches screens, so look again before giving up.
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) await delay(300, undefined, { signal });
      const [activities, windows] = await Promise.all([
        this.adb.shell(serial, ['dumpsys', 'activity', 'activities'], signal),
        this.adb.shell(serial, ['dumpsys', 'window', 'displays'], signal),
      ]);
      const result =
        activities.code === 0 && windows.code === 0
          ? parseForeground(activities.stdout, windows.stdout)
          : undefined;
      if (result) return result;
    }
    throw new PhonePilotError(
      'foreground_unknown',
      'PhonePilot could not tell which app is on screen, so it did nothing.',
      'Wake the phone with press_key wake, wait a moment and try again.',
    );
  }

  async call(
    deviceId: string,
    tool: ToolName,
    params: JsonObject,
    context: CallContext,
  ): Promise<JsonObject> {
    const serial = this.route(deviceId);
    const { signal } = context;
    const text = (name: string) => params[name] as string;
    switch (tool) {
      case 'device_info':
        return this.deviceInfo(serial, signal);
      case 'get_ui_tree':
        return this.uiTree(deviceId, serial, signal);
      case 'screenshot':
        return this.screenshot(serial, signal);
      case 'get_notifications': {
        const dump = await this.adb.shell(
          serial,
          ['dumpsys', 'notification', '--noredact'],
          signal,
        );
        if (dump.code !== 0) throw failed('Android did not return the notifications.');
        return { notifications: parseNotifications(dump.stdout) };
      }
      case 'tap': {
        const [x, y] =
          params['elementId'] === undefined
            ? [params['x'], params['y']]
            : await this.findElement(deviceId, serial, text('elementId'), signal);
        await this.refusePasswordKeyboard(serial, signal);
        return this.input(serial, ['tap', String(x), String(y)], context);
      }
      case 'swipe': {
        await this.refusePasswordKeyboard(serial, signal);
        const points = ['x1', 'y1', 'x2', 'y2'].map((name) => String(params[name]));
        const duration = String((params['durationMs'] as number | undefined) ?? 300);
        return this.input(serial, ['swipe', ...points, duration], context);
      }
      case 'press_key': {
        const key = KEYS[text('key')];
        if (!key) throw new PhonePilotError('unsupported', 'That key is not supported.');
        return this.input(serial, ['keyevent', key], context);
      }
      case 'type_text':
        return this.typeText(serial, text('text'), context);
      case 'open_app':
        return this.openApp(deviceId, serial, text('package'), context);
      case 'pull_file':
        return this.pullFile(serial, text('remotePath'), context);
      case 'push_file':
        return this.pushFile(serial, text('remotePath'), context);
      case 'delete_file':
        return this.deleteFile(serial, text('remotePath'), context);
      case 'make_call':
        context.dispatched = true;
        return this.start(
          serial,
          ['-a', 'android.intent.action.CALL', '-d', `tel:${text('to')}`],
          signal,
        );
      case 'install_app': {
        context.dispatched = true;
        const result = await this.adb.on(serial, ['install', localPath(context)], signal);
        if (result.code !== 0 || !/^Success/m.test(result.stdout.toString('utf8'))) {
          const reason = /INSTALL_[A-Z_]+/.exec(
            `${result.stdout.toString('utf8')}${result.stderr}`,
          );
          throw failed(`Android refused the install${reason ? ` (${reason[0]})` : ''}.`);
        }
        return { installed: true };
      }
      default:
        throw new PhonePilotError('unsupported', `${tool} is not supported over adb.`);
    }
  }

  private route(deviceId: string): string {
    const serial = this.routes.get(deviceId);
    if (serial === undefined) {
      throw new PhonePilotError('no_device', 'That phone is no longer connected.');
    }
    return serial;
  }

  private async hardwareId(device: AdbDevice, signal: AbortSignal): Promise<string> {
    // All emulators report the same hardware serial.
    if (device.serial.startsWith('emulator-')) return device.serial;
    const known = this.hardwareIds.get(device.serial);
    if (known !== undefined) return known;
    if (device.state !== 'ready') return device.serial;
    const result = await this.adb
      .shell(device.serial, ['getprop', 'ro.serialno'], signal)
      .catch(() => undefined);
    const id = result?.stdout.trim();
    if (result?.code !== 0 || !id) return device.serial;
    this.hardwareIds.set(device.serial, id);
    return id;
  }

  private async deviceInfo(serial: string, signal: AbortSignal): Promise<JsonObject> {
    const prop = async (name: string) =>
      (await this.adb.shell(serial, ['getprop', name], signal)).stdout.trim();
    const [manufacturer, model, version, sdk, size, battery] = await Promise.all([
      prop('ro.product.manufacturer'),
      prop('ro.product.model'),
      prop('ro.build.version.release'),
      prop('ro.build.version.sdk'),
      this.adb.shell(serial, ['wm', 'size'], signal),
      this.adb.shell(serial, ['dumpsys', 'battery'], signal),
    ]);
    const screen = [...size.stdout.matchAll(/(\d+)x(\d+)/g)].at(-1);
    const level = /^\s*level: (\d+)/m.exec(battery.stdout)?.[1];
    return {
      manufacturer,
      model,
      androidVersion: version,
      sdk: Number(sdk),
      ...(screen ? { screen: { width: Number(screen[1]), height: Number(screen[2]) } } : {}),
      ...(level === undefined ? {} : { batteryPercent: Number(level) }),
    };
  }

  private async dump(serial: string, signal: AbortSignal): Promise<UiDump> {
    // This folder is private to adb, so other apps cannot read the screen contents from it.
    const path = `/data/local/tmp/phonepilot-${randomUUID()}.xml`;
    try {
      const result = await this.adb.shell(serial, ['uiautomator', 'dump', path], signal);
      if (result.code === 0 && result.stdout.includes('dumped to')) {
        const file = await this.adb.shell(serial, ['cat', path], signal);
        const dump = file.code === 0 ? parseUiDump(file.stdout) : undefined;
        if (dump) return dump;
      }
      throw failed(
        'Android could not read the screen layout.',
        'This happens while something on screen keeps moving, such as a video. Pause it and try again, or use screenshot.',
      );
    } finally {
      // Clean up even when the call was cancelled.
      await this.adb
        .shell(serial, ['rm', '-f', path], AbortSignal.timeout(5000))
        .catch(() => undefined);
    }
  }

  private async uiTree(deviceId: string, serial: string, signal: AbortSignal): Promise<JsonObject> {
    const dump = await this.dump(serial, signal);
    const id = ++this.snapshotCount;
    const nodes = dump.nodes.slice(0, MAX_ELEMENTS);
    this.snapshots.set(deviceId, { id, app: dump.app, nodes });
    return {
      app: dump.app,
      truncated: dump.nodes.length > nodes.length,
      elements: nodes.map((node, index) => ({
        id: `s${id}:${index}`,
        role: node.role,
        ...(node.text === '' ? {} : { text: node.text.slice(0, MAX_TEXT) }),
        ...(node.description === '' ? {} : { description: node.description.slice(0, MAX_TEXT) }),
        ...(node.resource === '' ? {} : { resource: node.resource }),
        bounds: node.bounds,
        ...(node.flags.length === 0 ? {} : { flags: node.flags }),
      })),
    };
  }

  /** Looks at the screen again, so a tap can never land on something that moved or changed. */
  private async findElement(
    deviceId: string,
    serial: string,
    elementId: string,
    signal: AbortSignal,
  ): Promise<[number, number]> {
    const stale = () =>
      new PhonePilotError(
        'stale_element',
        'That element is no longer on screen in the same place.',
        'Call get_ui_tree again and use a new ID.',
      );
    const [, snapshotId, index] = /^s(\d+):(\d+)$/.exec(elementId) ?? [];
    const snapshot = this.snapshots.get(deviceId);
    const wanted = snapshot?.nodes[Number(index)];
    if (!snapshot || !wanted || snapshot.id !== Number(snapshotId)) throw stale();
    const now = await this.dump(serial, signal);
    const key = (node: UiNode) =>
      JSON.stringify([node.role, node.text, node.description, node.resource, node.bounds]);
    const match = now.nodes.find((node) => key(node) === key(wanted));
    if (now.app !== snapshot.app || !match) throw stale();
    const [x1, y1, x2, y2] = match.bounds;
    return [Math.floor((x1 + x2) / 2), Math.floor((y1 + y2) / 2)];
  }

  /** Tapping keys on the on-screen keyboard would be a way to type into a password field. */
  private async refusePasswordKeyboard(serial: string, signal: AbortSignal): Promise<void> {
    const result = await this.adb.shell(serial, ['dumpsys', 'input_method'], signal);
    if (passwordKeyboardOpen(result.stdout)) {
      throw new PhonePilotError(
        'password_field',
        'The keyboard is open for a password field, so PhonePilot will not touch the screen.',
        'Let the owner type the password on the phone, or use press_key back to close the keyboard.',
      );
    }
  }

  private async typeText(serial: string, text: string, context: CallContext): Promise<JsonObject> {
    if (!/^[\x20-\x7e]+$/.test(text)) {
      throw new PhonePilotError(
        'unsupported',
        'adb can only type plain English letters, digits and symbols, on one line.',
        'Remove accents, emoji and line breaks. Use press_key enter for a new line.',
      );
    }
    const { signal } = context;
    const { focused } = await this.dump(serial, signal);
    if (!focused) {
      throw failed('No text field has focus.', 'Tap a text field first, then call type_text.');
    }
    const keyboard = await this.adb.shell(serial, ['dumpsys', 'input_method'], signal);
    if (looksLikePassword(focused) || hasPasswordInput(keyboard.stdout)) {
      throw new PhonePilotError(
        'password_field',
        'A password field has focus. PhonePilot never types passwords.',
        'Let the owner type it on the phone.',
      );
    }
    if (!focused.flags.includes('editable')) {
      throw failed('No text field has focus.', 'Tap a text field first, then call type_text.');
    }
    // "input text" turns "%s" into a space, so never send a real "%s" in one piece.
    for (const part of text.split(/(?<=%)(?=s)/)) {
      await this.input(serial, ['text', part.replaceAll(' ', '%s')], context);
    }
    return { sent: true, characters: text.length };
  }

  private async input(
    serial: string,
    command: string[],
    context: CallContext,
  ): Promise<JsonObject> {
    context.signal.throwIfAborted();
    context.dispatched = true;
    const result = await this.adb.shell(serial, ['input', ...command], context.signal);
    if (result.code !== 0 || /exception|^error/im.test(`${result.stdout}${result.stderr}`)) {
      throw failed(
        'Android refused the input.',
        'On Xiaomi, Oppo and similar phones, also turn on "USB debugging (Security settings)" in Developer options.',
      );
    }
    return { sent: true };
  }

  private async openApp(
    deviceId: string,
    serial: string,
    app: string,
    context: CallContext,
  ): Promise<JsonObject> {
    const { signal } = context;
    const found = await this.adb.shell(
      serial,
      [
        'cmd',
        'package',
        'resolve-activity',
        '--brief',
        '-a',
        'android.intent.action.MAIN',
        '-c',
        'android.intent.category.LAUNCHER',
        app,
      ],
      signal,
    );
    const component = found.stdout.trim().split('\n').at(-1) ?? '';
    if (!component.startsWith(`${app}/`)) {
      throw new PhonePilotError(
        'not_found',
        `${app} is not installed or cannot be opened.`,
        'Check the package name.',
      );
    }
    signal.throwIfAborted();
    context.dispatched = true;
    await this.start(serial, ['-n', component], signal);
    for (let attempt = 0; attempt < 10; attempt++) {
      await delay(300, undefined, { signal });
      const { apps } = await this.foreground(deviceId, signal);
      if (apps.includes(app)) return { opened: true };
    }
    return {
      opened: false,
      note: 'Android accepted the request, but the app is not in front. Check the screen.',
    };
  }

  private async start(serial: string, args: string[], signal: AbortSignal): Promise<JsonObject> {
    const result = await this.adb.shell(serial, ['am', 'start', ...args], signal);
    if (result.code !== 0 || /^Error|Exception/m.test(`${result.stdout}${result.stderr}`)) {
      throw failed('Android refused to start that.');
    }
    return { sent: true };
  }

  /** Returns undefined if nothing exists at the path. */
  private async remoteStat(
    serial: string,
    path: string,
    signal: AbortSignal,
  ): Promise<{ isFile: boolean; size: number } | undefined> {
    const result = await this.adb.shell(serial, ['stat', '-c', '%F|%s', path], signal);
    const match = /^(.+)\|(\d+)\s*$/.exec(result.stdout);
    if (result.code === 0 && match) {
      return { isFile: /^regular/.test(match[1] ?? ''), size: Number(match[2]) };
    }
    if (/No such file/i.test(result.stderr)) return undefined;
    throw failed('Android would not give access to that path.');
  }

  private async requireFile(serial: string, path: string, signal: AbortSignal) {
    const info = await this.remoteStat(serial, path, signal);
    if (!info?.isFile) {
      throw new PhonePilotError('not_found', 'There is no file at that path on the phone.');
    }
    return info;
  }

  private async pullFile(serial: string, path: string, context: CallContext): Promise<JsonObject> {
    const { signal, maxFileBytes } = context;
    const { size } = await this.requireFile(serial, path, signal);
    assertSize(size, maxFileBytes);
    const local = localPath(context);
    const result = await this.adb.on(serial, ['pull', path, local], signal);
    const written = (await stat(local)).size;
    if (result.code !== 0 || written !== size) throw failed('The file was not copied completely.');
    return { size };
  }

  private async pushFile(serial: string, path: string, context: CallContext): Promise<JsonObject> {
    const { signal } = context;
    if (await this.remoteStat(serial, path, signal)) {
      throw failed(
        'Something already exists at that path on the phone.',
        'Choose another name, and make sure the path ends in a file name.',
      );
    }
    const local = localPath(context);
    const { size } = await stat(local);
    signal.throwIfAborted();
    context.dispatched = true;
    const result = await this.adb.on(serial, ['push', local, path], signal);
    const written = await this.remoteStat(serial, path, signal);
    if (result.code !== 0 || written?.size !== size) {
      throw failed('The file was not copied completely. A partial file may be on the phone.');
    }
    return { size, remotePath: path };
  }

  private async deleteFile(
    serial: string,
    path: string,
    context: CallContext,
  ): Promise<JsonObject> {
    const { signal } = context;
    await this.requireFile(serial, path, signal);
    signal.throwIfAborted();
    context.dispatched = true;
    await this.adb.shell(serial, ['rm', '-f', '--', path], signal);
    if (await this.remoteStat(serial, path, signal)) throw failed('Android kept the file.');
    return { deleted: true };
  }

  private async screenshot(serial: string, signal: AbortSignal): Promise<JsonObject> {
    const { stdout } = await this.adb.on(serial, ['exec-out', 'screencap', '-p'], signal);
    // Phones with several displays print a warning before the image.
    const start = stdout.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (start < 0 || stdout.length < start + 24) {
      throw failed(
        'Android did not return an image.',
        'Some apps forbid screenshots. Try get_ui_tree instead.',
      );
    }
    const image = stdout.subarray(start);
    return {
      mimeType: 'image/png',
      width: image.readUInt32BE(16),
      height: image.readUInt32BE(20),
      data: image.toString('base64'),
    };
  }
}

function failed(message: string, hint?: string): PhonePilotError {
  return new PhonePilotError('action_failed', message, hint);
}

function localPath(context: CallContext): string {
  if (context.localPath === undefined) throw new Error('Core did not provide a file path.');
  return context.localPath;
}
