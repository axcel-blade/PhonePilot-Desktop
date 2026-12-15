import { XMLParser } from 'fast-xml-parser';
import type { Foreground } from '../driver.js';

export interface AdbDevice {
  serial: string;
  state: 'ready' | 'unauthorized' | 'offline';
  transport: 'usb' | 'wifi';
  model: string;
  /** Changes every time the phone is plugged in. */
  connectionId: string;
}

export function parseDevices(output: string): AdbDevice[] {
  const devices: AdbDevice[] = [];
  for (const line of output.split(/\r?\n/)) {
    // Wireless serials can contain spaces, so match the state word rather than splitting.
    const match =
      /^(\S.*?)\s+(device|offline|unauthorized|authorizing|connecting|recovery|sideload|no permissions)\b(.*)$/.exec(
        line,
      );
    const [, serial, state, rest] = match ?? [];
    if (serial === undefined || rest === undefined || line.startsWith('List of devices')) continue;
    devices.push({
      serial,
      state:
        state === 'device'
          ? 'ready'
          : state === 'unauthorized' || state === 'authorizing'
            ? 'unauthorized'
            : 'offline',
      transport: /:\d+$|\._adb-tls-connect\._tcp/.test(serial) ? 'wifi' : 'usb',
      model: /\bmodel:(\S+)/.exec(rest)?.[1]?.replaceAll('_', ' ') ?? 'Android phone',
      connectionId: /\btransport_id:(\d+)/.exec(rest)?.[1] ?? '',
    });
  }
  return devices;
}

/** Returns undefined when Android's answer does not clearly say what is on screen. */
export function parseForeground(activities: string, windows: string): Foreground | undefined {
  const apps = new Set<string>();
  const activity =
    /(?:topResumedActivity|mResumedActivity|ResumedActivity|Resumed|mFocusedApp)\s*[=:]\s*ActivityRecord\{\S+ u\d+ ([\w.]+)\//g;
  for (const match of `${activities}\n${windows}`.matchAll(activity)) {
    if (match[1]) apps.add(match[1]);
  }
  let systemSurface = false;
  let focused = false;
  for (const match of windows.matchAll(/mCurrentFocus=Window\{\S+ u\d+ ([^}]+)\}/g)) {
    const title = match[1] ?? '';
    focused = true;
    if (/NotificationShade|StatusBar|Keyguard|Bouncer/i.test(title)) systemSurface = true;
    const app = /^([\w.]+)\//.exec(title)?.[1];
    if (app) apps.add(app);
  }
  if (!focused || (!systemSurface && apps.size === 0)) return undefined;
  const size = /\bcur=(\d+)x(\d+)/.exec(windows);
  return {
    apps: [...apps],
    systemSurface,
    ...(size ? { screen: { width: Number(size[1]), height: Number(size[2]) } } : {}),
  };
}

/** True if the on-screen keyboard is open for a password or PIN field. */
export function passwordKeyboardOpen(inputMethod: string): boolean {
  return /\bmInputShown=true/.test(inputMethod) && hasPasswordInput(inputMethod);
}

export function hasPasswordInput(inputMethod: string): boolean {
  for (const match of inputMethod.matchAll(/\binputType=0x([0-9a-f]+)/gi)) {
    const type = parseInt(match[1] ?? '0', 16);
    const variation = type & 0xff0;
    const isText = (type & 0xf) === 1;
    const isNumber = (type & 0xf) === 2;
    if (isText && (variation === 0x80 || variation === 0x90 || variation === 0xe0)) return true;
    if (isNumber && variation === 0x10) return true;
  }
  return false;
}

export interface UiNode {
  role: string;
  text: string;
  description: string;
  resource: string;
  bounds: [number, number, number, number];
  flags: string[];
}

export interface UiDump {
  app: string;
  /** Only the nodes worth showing, in screen order. */
  nodes: UiNode[];
  focused: UiNode | undefined;
}

type XmlNode = Record<string, unknown>;

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  parseAttributeValue: false,
  trimValues: false,
  processEntities: false, // decoded below; the built-in decoder has limits big screens can hit
  isArray: (name) => name === 'node',
});

function decodeEntities(value: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return value.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi,
    (all: string, dec?: string, hex?: string, name?: string) => {
      if (name !== undefined) return named[name] ?? all;
      const code = dec === undefined ? parseInt(hex ?? '', 16) : parseInt(dec, 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    },
  );
}

export function parseUiDump(source: string): UiDump | undefined {
  const root = (xml.parse(source) as { hierarchy?: XmlNode }).hierarchy;
  if (!root) return undefined;
  const nodes: UiNode[] = [];
  let focused: UiNode | undefined;
  let app = '';
  const visit = (raw: XmlNode): void => {
    const attribute = (name: string) => {
      const value = raw[`@${name}`];
      return typeof value === 'string' ? decodeEntities(value) : '';
    };
    const is = (name: string) => attribute(name) === 'true';
    app ||= attribute('package');
    const className = attribute('class').split('.').at(-1) ?? '';
    const editable = /EditText|AutoCompleteTextView/.test(className);
    const flags = [
      is('clickable') && 'clickable',
      editable && 'editable',
      is('scrollable') && 'scrollable',
      is('checked') && 'checked',
      is('selected') && 'selected',
      is('focused') && 'focused',
      attribute('enabled') === 'false' && 'disabled',
      is('password') && 'password',
    ].filter((flag) => flag !== false);
    const numbers = (attribute('bounds').match(/-?\d+/g) ?? []).map(Number);
    const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = numbers;
    const hidden = is('password');
    const node: UiNode = {
      role: roleOf(className),
      text: hidden ? '' : attribute('text'),
      description: hidden ? '' : attribute('content-desc'),
      resource: attribute('resource-id').split('/').at(-1) ?? '',
      bounds: [x1, y1, x2, y2],
      flags,
    };
    if (is('focused')) focused = node;
    const useful =
      node.text !== '' ||
      node.description !== '' ||
      hidden ||
      editable ||
      is('clickable') ||
      is('scrollable');
    if (useful && x2 > x1 && y2 > y1) nodes.push(node);
    for (const child of (raw['node'] as XmlNode[] | undefined) ?? []) visit(child);
  };
  for (const node of (root['node'] as XmlNode[] | undefined) ?? []) visit(node);
  return app === '' ? undefined : { app, nodes, focused };
}

function roleOf(className: string): string {
  const roles: [RegExp, string][] = [
    [/EditText|AutoCompleteTextView/, 'textbox'],
    [/Switch|ToggleButton/, 'switch'],
    [/CheckBox/, 'checkbox'],
    [/RadioButton/, 'radio'],
    [/Button/, 'button'],
    [/Image/, 'image'],
    [/TextView/, 'text'],
    [/RecyclerView|ListView|GridView/, 'list'],
    [/ScrollView|ViewPager/, 'scroll'],
    [/WebView/, 'web'],
    [/SeekBar/, 'slider'],
    [/ProgressBar/, 'progress'],
  ];
  return roles.find(([pattern]) => pattern.test(className))?.[1] ?? 'group';
}

/**
 * Catches password fields that are not marked as such, for example after "show password" is used.
 */
export function looksLikePassword(node: UiNode): boolean {
  return (
    node.flags.includes('password') ||
    /passw|passcode|passphrase|(^|[^a-z])(pin|otp|cvv|cvc)([^a-z]|$)/i.test(
      `${node.resource} ${node.description}`,
    )
  );
}

export interface PhoneNotification {
  app: string;
  title?: string;
  text?: string;
}

export function parseNotifications(dump: string): PhoneNotification[] {
  const found = new Map<string, PhoneNotification>();
  // The same record can be printed under more than one heading, so keep one for each key.
  for (const block of dump.split(/^ {4}(?=NotificationRecord\()/m).slice(1)) {
    const header = /^NotificationRecord\(\S+ pkg=([\w.]+) .*? key=(.+?): /.exec(block);
    const [, app, key] = header ?? [];
    if (app === undefined || key === undefined || found.has(key)) continue;
    const title = extra(block, 'title');
    const text = extra(block, 'bigText') ?? extra(block, 'text');
    found.set(key, {
      app,
      ...(title === undefined ? {} : { title }),
      ...(text === undefined ? {} : { text }),
    });
  }
  return [...found.values()];
}

function extra(block: string, name: string): string | undefined {
  // Values look like `android.text=String (hello)` and may span several lines.
  const pattern = new RegExp(
    `^ +android\\.${name}=[\\w.]+ \\(([\\s\\S]*?)\\)$(?=\\n +(?:android\\.|\\w[\\w.]*=|\\}))`,
    'm',
  );
  return pattern.exec(block)?.[1]?.slice(0, 1000);
}
