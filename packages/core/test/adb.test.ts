import { describe, expect, it } from 'vitest';
import {
  AdbClient,
  AdbDriver,
  hasPasswordInput,
  parseDevices,
  parseForeground,
  parseNotifications,
  parseUiDump,
  passwordKeyboardOpen,
  quoteForPhone,
  type CallContext,
} from '@phonepilot/core';

// Formats below were captured from a real Android 17 (API 37) emulator.
const ACTIVITIES = `    topResumedActivity=ActivityRecord{146160942 u0 com.android.settings/.Settings t114}
  Resumed activities in task display areas (from top to bottom):
    Resumed: ActivityRecord{146160942 u0 com.android.settings/.Settings t114}`;
const WINDOWS = `    init=1080x2424 420dpi mMinSizeOfResizeableTaskDp=220 cur=1080x2424 app=1080x2424
  mCurrentFocus=Window{f3a9dc5 u0 com.android.settings/com.android.settings.Settings}`;
const attributes = (values: Record<string, string>) =>
  Object.entries({
    text: '',
    'resource-id': '',
    class: 'android.widget.TextView',
    package: 'com.android.settings',
    'content-desc': '',
    clickable: 'false',
    enabled: 'true',
    focused: 'false',
    scrollable: 'false',
    password: 'false',
    bounds: '[0,0][100,50]',
    ...values,
  })
    .map(([name, value]) => `${name}="${value}"`)
    .join(' ');
const screen = (...nodes: Record<string, string>[]) =>
  `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0"><node ${attributes({ class: 'android.widget.FrameLayout' })}>${nodes.map((node) => `<node ${attributes(node)} />`).join('')}</node></hierarchy>`;
const EDIT = { class: 'android.widget.EditText', focused: 'true', clickable: 'true' };

/** A pretend adb that answers from a table and records what it was asked to do. */
class FakeAdb {
  devices = 'List of devices attached\nUSB1    device usb:1-1 product:x model:Pixel_9 device:y\n';
  ui = screen({ text: 'Hello' });
  inputMethod = 'mInputShown=false\n inputType=0x0';
  replies: [RegExp, { code?: number; stdout?: string; stderr?: string }][] = [];
  readonly commands: string[] = [];
  readonly client = new AdbClient((args) => {
    const command = args.join(' ').replaceAll("'", '');
    this.commands.push(args.join(' '));
    const custom = this.replies.find(([pattern]) => pattern.test(command))?.[1];
    const stdout =
      custom?.stdout ??
      (command === 'devices -l'
        ? this.devices
        : command.includes('ro.serialno')
          ? 'HW1\n'
          : command.includes('dumpsys activity')
            ? ACTIVITIES
            : command.includes('dumpsys window')
              ? WINDOWS
              : command.includes('dumpsys input_method')
                ? this.inputMethod
                : command.includes('uiautomator dump')
                  ? 'UI hierchary dumped to: x'
                  : command.includes('shell cat')
                    ? this.ui
                    : '');
    return Promise.resolve({
      code: custom?.code ?? 0,
      stdout: Buffer.from(stdout),
      stderr: custom?.stderr ?? '',
    });
  });

  inputs(): string[] {
    return this.commands.flatMap((command) => /shell ('input' .*)/.exec(command)?.[1] ?? []);
  }
}

const signal = new AbortController().signal;
async function setUp(change?: (adb: FakeAdb) => void) {
  const adb = new FakeAdb();
  change?.(adb);
  const driver = new AdbDriver(adb.client, 0);
  await driver.listDevices(signal);
  const context: CallContext = { signal, dispatched: false, maxFileBytes: 1000 };
  const call = (tool: Parameters<AdbDriver['call']>[1], params = {}) =>
    driver.call('HW1', tool, params, context);
  return { adb, driver, context, call };
}
const withCode = (code: string): unknown => expect.objectContaining({ code });

describe('quoting for the phone shell', () => {
  it.each([
    ['plain', "'plain'"],
    ['$(reboot) `id` ; | & > "x" \\', `'$(reboot) \`id\` ; | & > "x" \\'`],
    ["it's", `'it'\\''s'`],
    ["';reboot;'", `''\\'';reboot;'\\'''`],
  ])('quotes %s', (input, expected) => expect(quoteForPhone(input)).toBe(expected));
  it.each(['a\nb', 'a\0b', 'a\rb'])('refuses control characters', (input) => {
    expect(() => quoteForPhone(input)).toThrow('Control characters');
  });
});

describe('parsing', () => {
  it('reads every kind of device line', () => {
    const list = parseDevices(`List of devices attached
emulator-5554          device product:sdk model:sdk_gphone16k transport_id:1
R5CT unauthorized usb:1-4
192.168.1.5:41234      offline
adb-R5CT-ab12 (2)._adb-tls-connect._tcp device product:a model:SM_S911B device:b
`);
    expect(list.map(({ serial, state, transport }) => [serial, state, transport])).toEqual([
      ['emulator-5554', 'ready', 'usb'],
      ['R5CT', 'unauthorized', 'usb'],
      ['192.168.1.5:41234', 'offline', 'wifi'],
      ['adb-R5CT-ab12 (2)._adb-tls-connect._tcp', 'ready', 'wifi'],
    ]);
  });
  it('finds the foreground app and screen size', () => {
    expect(parseForeground(ACTIVITIES, WINDOWS)).toEqual({
      apps: ['com.android.settings'],
      systemSurface: false,
      screen: { width: 1080, height: 2424 },
    });
  });
  it('finds both apps in split screen', () => {
    const second = '\n    Resumed: ActivityRecord{1 u0 com.example.mybank/.Main t9}';
    expect(parseForeground(ACTIVITIES + second, WINDOWS)?.apps).toContain('com.example.mybank');
  });
  it('recognises the notification shade and refuses to guess', () => {
    const shade = '  mCurrentFocus=Window{93d24f9 u0 NotificationShade}';
    expect(parseForeground('', shade)).toEqual({ apps: [], systemSurface: true });
    expect(parseForeground(ACTIVITIES, '  mCurrentFocus=null')).toBeUndefined();
    expect(parseForeground('', '')).toBeUndefined();
  });
  it('recognises password keyboards', () => {
    expect(passwordKeyboardOpen('mInputShown=true\n inputType=0x200081 x')).toBe(true);
    expect(passwordKeyboardOpen('mInputShown=false\n inputType=0x81')).toBe(false);
    expect(passwordKeyboardOpen('mInputShown=true\n inputType=0x1')).toBe(false);
    for (const type of ['0x91', '0xe1', '0x12']) {
      expect(hasPasswordInput(`inputType=${type}`)).toBe(true);
    }
  });
  it('reads the screen, decodes text once and hides passwords', () => {
    const dump = parseUiDump(
      screen(
        { text: 'A &amp;lt; B&#10;C &#128512;' },
        { ...EDIT, text: 'hunter2', 'content-desc': 'hunter2', password: 'true' },
        {},
      ),
    );
    expect(dump?.nodes).toHaveLength(2);
    expect(dump?.nodes[0]?.text).toBe('A &lt; B\nC \u{1F600}');
    expect(dump?.nodes[1]?.flags).toContain('password');
    expect(JSON.stringify(dump)).not.toContain('hunter2');
    expect(parseUiDump('garbage')).toBeUndefined();
  });
  it('reads notifications with several lines and skips duplicates', () => {
    const record = `    NotificationRecord(0x08d946cf: pkg=com.android.shell user=UserHandle{0} id=2020 tag=tag1 importance=3 key=0|com.android.shell|2020|tag1|2000: Notification(channel=shell_cmd))
      extras={
                android.title=String (My title)
                android.reduced.images=Boolean (true)
                android.text=String (line one
line two (x))
                android.progress=Integer (0)
      }
`;
    expect(parseNotifications(`  Notification List:\n${record}${record}`)).toEqual([
      { app: 'com.android.shell', title: 'My title', text: 'line one\nline two (x)' },
    ]);
  });
});

describe('adb driver', () => {
  it('joins USB and Wi-Fi connections of one phone and prefers USB', async () => {
    const { driver, adb } = await setUp((fake) => {
      fake.devices = '192.168.1.5:5555 device model:P\nUSB1 device model:P\n';
    });
    expect(await driver.listDevices(signal)).toEqual([
      { id: 'HW1', name: 'P', state: 'ready', transport: 'usb', otherTransports: ['wifi'] },
    ]);
    adb.devices = '192.168.1.5:5555 device model:P\nUSB1 offline\n';
    expect(await driver.listDevices(signal)).toMatchObject([{ transport: 'wifi' }]);
  });

  it('taps an element that is still there', async () => {
    const { adb, call } = await setUp();
    await call('get_ui_tree');
    expect(await call('tap', { elementId: 's1:0' })).toEqual({ sent: true });
    expect(adb.inputs()).toEqual([`'input' 'tap' '50' '25'`]);
  });
  it('refuses an element that changed, or comes from an older list', async () => {
    const { adb, call } = await setUp();
    await expect(call('tap', { elementId: 's1:0' })).rejects.toEqual(withCode('stale_element'));
    await call('get_ui_tree');
    await call('get_ui_tree');
    await expect(call('tap', { elementId: 's1:0' })).rejects.toEqual(withCode('stale_element'));
    adb.ui = screen({ text: 'Delete everything' });
    await expect(call('tap', { elementId: 's2:0' })).rejects.toEqual(withCode('stale_element'));
    expect(adb.inputs()).toEqual([]);
  });

  it('types text safely, including a literal %s', async () => {
    const { adb, call } = await setUp((fake) => (fake.ui = screen(EDIT)));
    await call('type_text', { text: "it's 5%sure; reboot" });
    expect(adb.inputs()).toEqual([
      `'input' 'text' 'it'\\''s%s5%'`,
      `'input' 'text' 'sure;%sreboot'`,
    ]);
  });
  it.each([
    ['a marked field', (fake: FakeAdb) => (fake.ui = screen({ ...EDIT, password: 'true' }))],
    [
      'a revealed field',
      (fake: FakeAdb) => (fake.ui = screen({ ...EDIT, 'resource-id': 'a:id/password_entry' })),
    ],
    [
      'a password input type',
      (fake: FakeAdb) => {
        fake.ui = screen(EDIT);
        fake.inputMethod = 'inputType=0x81';
      },
    ],
  ])('never types into %s', async (_name, change) => {
    const { adb, call, context } = await setUp(change);
    await expect(call('type_text', { text: 'x' })).rejects.toEqual(withCode('password_field'));
    expect(adb.inputs()).toEqual([]);
    expect(context.dispatched).toBe(false);
  });
  it('will not type without a focused field, or type what adb cannot', async () => {
    const { adb, call } = await setUp();
    await expect(call('type_text', { text: 'x' })).rejects.toEqual(withCode('action_failed'));
    await expect(call('type_text', { text: 'é' })).rejects.toEqual(withCode('unsupported'));
    expect(adb.inputs()).toEqual([]);
  });
  it('will not tap or swipe on a password keyboard', async () => {
    const { adb, call } = await setUp((fake) => {
      fake.inputMethod = 'mInputShown=true\ninputType=0x81';
    });
    await expect(call('tap', { x: 1, y: 1 })).rejects.toEqual(withCode('password_field'));
    await expect(call('swipe', { x1: 1, y1: 1, x2: 2, y2: 2 })).rejects.toEqual(
      withCode('password_field'),
    );
    expect(adb.inputs()).toEqual([]);
  });

  it('reports failures instead of pretending to succeed', async () => {
    const { adb, call } = await setUp();
    adb.replies = [[/input/, { code: 255, stdout: 'Exception occurred' }]];
    await expect(call('press_key', { key: 'home' })).rejects.toEqual(withCode('action_failed'));
    adb.replies = [[/input/, { code: 1, stderr: "adb.exe: device 'USB1' not found" }]];
    await expect(call('press_key', { key: 'home' })).rejects.toEqual(withCode('connection_lost'));
    adb.replies = [[/screencap/, { stdout: 'nope' }]];
    await expect(call('screenshot')).rejects.toEqual(withCode('action_failed'));
    adb.replies = [[/uiautomator/, { stdout: 'ERROR: could not get idle state.' }]];
    await expect(call('get_ui_tree')).rejects.toEqual(withCode('action_failed'));
    expect(adb.commands.at(-1)).toContain("'rm' '-f'");
    adb.replies = [[/resolve-activity/, { stdout: 'No activity found' }]];
    await expect(call('open_app', { package: 'a.b' })).rejects.toEqual(withCode('not_found'));
    adb.replies = [[/stat/, { stdout: 'directory|4096\n' }]];
    await expect(call('delete_file', { remotePath: '/sdcard/a' })).rejects.toEqual(
      withCode('not_found'),
    );
    expect(adb.commands.some((command) => command.includes("'rm' '-f' '--'"))).toBe(false);
  });
  it('says clearly what adb cannot do', async () => {
    const { driver } = await setUp();
    expect(driver.unsupported('HW1', 'get_clipboard')).toContain('Android app');
    expect(driver.unsupported('HW1', 'send_sms')).toContain('Android app');
    expect(driver.unsupported('HW1', 'tap')).toBeUndefined();
  });
});
