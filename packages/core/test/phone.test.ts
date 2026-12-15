import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  AdbClient,
  AdbDriver,
  certFingerprint,
  CombinedDriver,
  createIdentity,
  dpapi,
  identityFingerprint,
  loadIdentity,
  Pairing,
  PhoneServer,
  PhoneService,
  phoneId,
  PhoneStore,
  Policy,
  UsbLink,
  type CallResult,
  type Identity,
} from '@phonepilot/core';

let pc: Identity;
let phoneKey: Identity;
let strangerKey: Identity;
beforeAll(async () => {
  [pc, phoneKey, strangerKey] = await Promise.all([
    createIdentity(),
    createIdentity('phone'),
    createIdentity('stranger'),
  ]);
});

let dir: string;
let store: PhoneStore;
let server: PhoneServer;
const open: WebSocket[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'phonepilot-'));
  store = await new PhoneStore(join(dir, 'phones.json')).load();
  server = await PhoneServer.start({
    identity: pc,
    store,
    usbPort: 0,
    wifi: { port: 0, address: '127.0.0.1' },
  });
});
afterEach(async () => {
  for (const socket of open.splice(0)) socket.terminate();
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

type Wire = Record<string, unknown>;
type Link = 'usb' | 'wifi';

/** Connects the way the Android app does. Rejects with the HTTP status when refused. */
function connect(path: string, identity: Identity | undefined, link: Link = 'wifi') {
  const port = link === 'usb' ? server.usbPort : server.wifiPort;
  const socket = new WebSocket(`wss://127.0.0.1:${port}${path}`, {
    ...(identity ? { cert: identity.cert, key: identity.key } : {}),
    rejectUnauthorized: false,
  });
  open.push(socket);
  return new Promise<WebSocket>((resolve, reject) => {
    socket.on('open', () => resolve(socket));
    socket.on('unexpected-response', (_request, response) =>
      reject(new Error(String(response.statusCode))),
    );
    socket.on('error', reject);
  });
}

async function claim(secret: string, identity = phoneKey): Promise<Wire> {
  const socket = await connect('/pair', identity);
  const params = { secret, name: 'Pixel' };
  socket.send(
    JSON.stringify({ v: 1, type: 'request', id: 'p', method: 'pair', params, timeoutMs: 1000 }),
  );
  return new Promise((resolve, reject) => {
    socket.on('message', (data) => resolve(JSON.parse((data as Buffer).toString()) as Wire));
    socket.on('close', () => reject(new Error('closed')));
  });
}

const status = (stopped = false, unavailable = {}) => ({ stopped, unavailable });
const event = (name: string, data: object) =>
  JSON.stringify({ v: 1, type: 'event', event: name, data });

/** A small stand-in for the Android app. */
async function phone(link: Link = 'wifi', first = status(), files = new Map<string, Buffer>()) {
  const socket = await connect('/phone', phoneKey, link);
  const received: string[] = [];
  const ignored = new Set<string>();
  socket.on('message', (data) => {
    const message = JSON.parse((data as Buffer).toString()) as Wire;
    if (message['type'] === 'event') received.push(`event:${String(message['event'])}`);
    if (message['type'] !== 'request') return;
    const method = message['method'] as string;
    const params = message['params'] as Wire;
    received.push(method);
    if (ignored.has(method)) return;
    const path = params['remotePath'] as string;
    const offset = params['offset'] as number;
    let result: object = { sent: true };
    if (method === 'get_foreground') result = { apps: ['com.example.notes'], systemSurface: false };
    if (method === 'file_stat') result = { size: files.get(path)!.length };
    if (method === 'file_read') {
      const part = files.get(path)!.subarray(offset, offset + (params['length'] as number));
      result = { data: part.toString('base64') };
    }
    if (method === 'file_write') {
      const before = offset === 0 ? Buffer.alloc(0) : files.get(path)!;
      files.set(path, Buffer.concat([before, Buffer.from(params['data'] as string, 'base64')]));
      result = {};
    }
    socket.send(JSON.stringify({ v: 1, type: 'response', id: message['id'], ok: true, result }));
  });
  const hello = { name: 'Pixel', model: 'Pixel 9', androidVersion: '17', appVersion: '1' };
  socket.send(event('hello', { ...hello, status: first }));
  const actions = () => received.filter((m) => m !== 'get_foreground' && !m.startsWith('event:'));
  return { socket, received, actions, ignored, files };
}

const id = () => phoneId(certFingerprint(derOf(phoneKey)));
const derOf = (identity: Identity) =>
  Buffer.from(identity.cert.replace(/-----[^-]+-----|\s/g, ''), 'base64');
const pairPhone = () => store.add(certFingerprint(derOf(phoneKey)), 'Pixel');
const service = (driver: PhoneServer['hub'] | CombinedDriver = server.hub) =>
  new PhoneService({
    drivers: [driver],
    policy: new Policy(),
    log: { write: () => Promise.resolve() },
    transferDir: dir,
    maxFileBytes: 2_000_000,
  });
const code = (result: CallResult) => (result.ok ? 'ok' : result.error.code);
const connected = (want = true) =>
  vi.waitFor(() => expect(server.hub.isConnected(id())).toBe(want), 3000);
const tap = { tool: 'tap', params: { x: 1, y: 1 } };

describe('pairing', () => {
  it('puts the address, a secret and the certificate pin in the QR code', () => {
    const qr = JSON.parse(server.beginPairing().text) as Wire;
    expect(qr).toMatchObject({ phonepilot: 1, pin: identityFingerprint(pc) });
    expect(qr['secret']).toMatch(/^[\w-]{43}$/);
  });
  it('pairs a phone once and remembers only its certificate fingerprint', async () => {
    const { secret } = JSON.parse(server.beginPairing().text) as { secret: string };
    expect(await claim(secret)).toMatchObject({ ok: true });
    expect(server.pairingState).toMatchObject({ state: 'paired', phone: { name: 'Pixel' } });
    const reloaded = await new PhoneStore(join(dir, 'phones.json')).load();
    expect(reloaded.list()).toMatchObject([{ id: id() }]);
    expect(await readFile(join(dir, 'phones.json'), 'utf8')).not.toContain(secret);
    // The secret is used up, so the pairing address is closed again.
    await expect(claim(secret, strangerKey)).rejects.toThrow('404');
  });
  it('refuses a wrong secret and keeps the right one usable', async () => {
    const { secret } = JSON.parse(server.beginPairing().text) as { secret: string };
    const wrong = randomBytes(32).toString('base64url');
    expect(await claim(wrong, strangerKey)).toMatchObject({ ok: false });
    expect(store.list()).toEqual([]);
    expect(await claim(secret)).toMatchObject({ ok: true });
  });
  it('expires, and a new code replaces the old one', async () => {
    const pairing = new Pairing(store, 10);
    const { secret } = pairing.begin();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(pairing.state).toEqual({ state: 'idle' });
    expect(await pairing.claim(secret, 'f', 'x')).toBeUndefined();
    const longer = new Pairing(store);
    const old = longer.begin().secret;
    longer.begin();
    expect(await longer.claim(old, 'f', 'x')).toBeUndefined();
  });
  it('is closed unless the owner started it', async () => {
    await expect(connect('/pair', phoneKey)).rejects.toThrow('404');
  });
});

describe('authentication', () => {
  it('refuses phones that are not paired or show no certificate', async () => {
    await pairPhone();
    await expect(connect('/phone', strangerKey)).rejects.toThrow('401');
    await expect(connect('/phone', undefined)).rejects.toThrow('401');
    await expect(connect('/other', phoneKey)).rejects.toThrow('404');
  });
  it('disconnects and forgets an unpaired phone', async () => {
    await pairPhone();
    const { socket } = await phone();
    await connected();
    const closed = new Promise((resolve) => socket.on('close', resolve));
    expect(await server.unpair(id())).toBe(true);
    await closed;
    await expect(connect('/phone', phoneKey)).rejects.toThrow('401');
    expect(await server.unpair('nobody')).toBe(false);
  });
  it('drops a paired phone that sends nonsense', async () => {
    await pairPhone();
    const { socket } = await phone();
    const closed = new Promise((resolve) => socket.on('close', resolve));
    socket.send('{"v":1}');
    await closed;
    await connected(false);
  });
});

describe('using a phone', () => {
  beforeEach(async () => {
    await pairPhone();
  });

  it('runs tools and tells the phone how to find this PC', async () => {
    const app = await phone();
    await connected();
    expect(code(await service().call(tap))).toBe('ok');
    expect(app.actions()).toEqual(['tap']);
    expect(app.received).toContain('event:pc_info');
  });
  it('prefers USB and falls back to Wi-Fi without repeating an action', async () => {
    const wifi = await phone('wifi');
    const usb = await phone('usb');
    await vi.waitFor(async () =>
      expect(await server.hub.listDevices()).toMatchObject([
        { state: 'ready', transport: 'usb', otherTransports: ['wifi'] },
      ]),
    );
    usb.ignored.add('tap');
    const running = service().call(tap);
    await vi.waitFor(() => expect(usb.actions()).toEqual(['tap']));
    usb.socket.terminate();
    expect(code(await running)).toBe('outcome_unknown');
    expect(wifi.actions()).toEqual([]);
    expect(code(await service().call(tap))).toBe('ok');
    expect(wifi.actions()).toEqual(['tap']);
  });
  it('replaces a dead connection when the phone connects again', async () => {
    const old = await phone();
    await connected();
    const closed = new Promise((resolve) => old.socket.on('close', resolve));
    const fresh = await phone();
    await closed;
    expect(code(await service().call(tap))).toBe('ok');
    expect(fresh.actions()).toEqual(['tap']);
  });
  it('reports what is switched off on the phone, and updates', async () => {
    const app = await phone('wifi', status(false, { tap: 'Turn on accessibility.' }));
    await connected();
    expect(await service().call(tap)).toMatchObject({
      error: { code: 'unsupported', message: expect.stringContaining('accessibility') as string },
    });
    app.socket.send(event('status', status()));
    await vi.waitFor(() => expect(server.hub.unsupported(id(), 'tap')).toBeUndefined());
  });
  it('copies files in both directions in pieces', async () => {
    const big = randomBytes(700_000);
    const files = new Map([
      ['/sdcard/big.bin', big],
      ['/sdcard/empty', Buffer.alloc(0)],
      ['/sdcard/huge', Buffer.alloc(2_000_001)],
    ]);
    const app = await phone('wifi', status(), files);
    await connected();
    const core = service();
    const pull = (remotePath: string) => core.call({ tool: 'pull_file', params: { remotePath } });
    expect(code(await pull('/sdcard/big.bin'))).toBe('ok');
    expect(await readFile(join(dir, 'big.bin'))).toEqual(big);
    expect(code(await pull('/sdcard/empty'))).toBe('ok');
    expect(code(await pull('/sdcard/huge'))).toBe('too_large');
    expect(await readdir(dir)).not.toContain('huge');
    await writeFile(join(dir, 'nothing'), '');
    for (const localName of ['big.bin', 'nothing']) {
      const params = { localName, remotePath: `/sdcard/copy-${localName}` };
      expect(code(await core.call({ tool: 'push_file', params }))).toBe('ok');
    }
    expect(app.files.get('/sdcard/copy-big.bin')).toEqual(big);
    expect(app.files.get('/sdcard/copy-nothing')).toHaveLength(0);
  });
});

describe('a phone with both the app and adb', () => {
  const commands: string[] = [];
  let dump = '';
  const adb = new AdbClient((args) => {
    const command = args.join(' ').replaceAll("'", '');
    commands.push(command);
    let stdout = '';
    if (command === 'devices -l') {
      stdout = 'List of devices attached\nUSB1 device model:P transport_id:7\n';
    } else if (command.includes('ro.serialno')) stdout = 'HW1\n';
    else if (command.includes('dumpsys activity service')) stdout = dump;
    else if (command.includes('dumpsys activity')) {
      stdout = 'topResumedActivity=ActivityRecord{1 u0 com.example.notes/.Main t1}';
    } else if (command.includes('dumpsys window')) {
      stdout = 'mCurrentFocus=Window{1 u0 com.example.notes/com.example.notes.Main}';
    }
    return Promise.resolve({ code: 0, stdout: Buffer.from(stdout), stderr: '' });
  });
  const adbInputs = () => commands.filter((command) => command.includes('shell input'));
  let combined: CombinedDriver;
  beforeEach(async () => {
    commands.length = 0;
    dump = `  phonepilot-id=${id()}\n`;
    await pairPhone();
    combined = new CombinedDriver(server.hub, new AdbDriver(adb));
  });

  it('shows one device and uses the app first', async () => {
    const app = await phone();
    await connected();
    const core = service(combined);
    expect(await combined.listDevices(AbortSignal.timeout(1000))).toEqual([
      { id: id(), name: 'Pixel', state: 'ready', transport: 'wifi', otherTransports: ['usb'] },
    ]);
    expect(code(await core.call(tap))).toBe('ok');
    expect(app.actions()).toEqual(['tap']);
    expect(adbInputs()).toEqual([]);
  });
  it('uses adb for what the app cannot do', async () => {
    const app = await phone('wifi', status(false, { tap: 'off', get_ui_tree: 'off' }));
    await connected();
    expect(code(await service(combined).call(tap))).toBe('ok');
    expect(app.received.filter((m) => !m.startsWith('event:'))).toEqual([]);
    expect(adbInputs()).toHaveLength(1);
  });
  it('never uses adb to get around STOP on the phone, even after it disconnects', async () => {
    const app = await phone('wifi', status(true));
    await connected();
    const core = service(combined);
    const [device] = await combined.listDevices(AbortSignal.timeout(1000));
    expect(device).toMatchObject({ id: id(), stoppedOnPhone: true });
    expect(code(await core.call(tap))).toBe('stopped');
    app.socket.terminate();
    await connected(false);
    expect(code(await core.call(tap))).toBe('stopped');
    expect(adbInputs()).toEqual([]);
  });
  it('keeps unrelated phones apart', async () => {
    dump = 'No services match';
    const devices = await combined.listDevices(AbortSignal.timeout(1000));
    expect(devices.map((device) => device.id)).toEqual([id(), 'HW1']);
  });
  it('sets up the USB tunnel once for each plug-in', async () => {
    const link = new UsbLink(adb, 5000, () => true);
    await link.refresh();
    await link.refresh();
    const rules = () => commands.filter((command) => command.includes('reverse'));
    expect(rules()).toEqual(['-s USB1 reverse tcp:47822 tcp:5000']);
    await link.close();
    expect(rules().at(-1)).toBe('-s USB1 reverse --remove tcp:47822');
  });
});

describe.runIf(process.platform === 'win32')('key storage', () => {
  it('keeps the private key encrypted with Windows DPAPI', { timeout: 30_000 }, async () => {
    const file = join(dir, 'identity.json');
    const created = await loadIdentity(file, dpapi);
    expect(await readFile(file, 'utf8')).not.toContain('PRIVATE KEY');
    expect(await loadIdentity(file, dpapi)).toEqual(created);
    await writeFile(file, JSON.stringify({ cert: created.cert, protectedKey: 'AAAA' }));
    await expect(loadIdentity(file, dpapi)).rejects.toThrow('pair your phones again');
  });
});
