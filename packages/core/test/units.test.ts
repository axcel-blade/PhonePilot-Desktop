import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  checkRemotePath,
  FileLog,
  MemoryTransport,
  parseConfig,
  Policy,
  reserveIncoming,
  resolveOutgoing,
  RpcClient,
} from '@phonepilot/core';

const withCode = (code: string): unknown => expect.objectContaining({ code });
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'phonepilot-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('policy', () => {
  it.each([
    'com.google.android.apps.walletnfcrel',
    'com.google.android.apps.authenticator2',
    'com.azure.authenticator',
    'com.x8bit.bitwarden',
    'com.somebank.mobile',
    'COM.PAYPAL.ANDROID.P2PMOBILE',
    'com.google.android.permissioncontroller',
    'app.phonepilot',
  ])('blocks %s by default', (app) => expect(new Policy().isBlocked(app)).toBe(true));
  it.each(['com.android.settings', 'com.whatsapp', 'com.google.android.youtube', 'com.display.x'])(
    'does not block %s',
    (app) => expect(new Policy().isBlocked(app)).toBe(false),
  );
  it('lets the owner add and remove apps, and blocking wins', () => {
    const policy = new Policy({
      blockedApps: ['com.whatsapp', 'org.foodbank'],
      allowedApps: ['org.foodbank', 'com.riverbank.walks'],
    });
    expect(policy.isBlocked('com.whatsapp')).toBe(true);
    expect(policy.isBlocked('org.foodbank')).toBe(true);
    expect(policy.isBlocked('com.riverbank.walks')).toBe(false);
  });
  it('rejects settings that would weaken sensitive tools or are misspelled', () => {
    expect(() => new Policy({ permissions: { send_sms: 'allow' } })).toThrow('sensitive');
    expect(() => new Policy({ permissions: { tapp: 'deny' } })).toThrow('unknown tool');
    expect(() => new Policy({ permissions: { tap: 'no' } })).toThrow('must be');
    expect(() => parseConfig('{"blockedApp":[]}')).toThrow('Unknown setting');
    expect(() => parseConfig('{"port":"1"}')).toThrow('whole number');
  });
});

describe('phone paths', () => {
  it('accepts shared storage', () => {
    expect(checkRemotePath('/sdcard/Download//a b.txt')).toBe('/sdcard/Download/a b.txt');
    expect(checkRemotePath('/sdcard/AndroidNotes/a')).toBe('/sdcard/AndroidNotes/a');
  });
  it.each([
    '/sdcard/../data/x',
    '/sdcard/',
    '/sdcard/Download/',
    '/sdcard/Android/data/com.bank/x',
    '/sdcard/a/../android/data/x',
    '/sdcard/Ａndroid/data/x',
    '/sdcard/And​roid/data/x',
    '/sdcard/a\nb',
  ])('refuses %j', (path) => {
    expect(() => checkRemotePath(path)).toThrow(withCode('invalid_request'));
  });
});

describe('transfer folder', () => {
  it('sends only real files inside the folder', async () => {
    await writeFile(join(dir, 'a.txt'), '12345');
    expect(await resolveOutgoing(dir, 'a.txt', 10)).toBe(join(dir, 'a.txt'));
    await expect(resolveOutgoing(dir, 'a.txt', 4)).rejects.toEqual(withCode('too_large'));
    await expect(resolveOutgoing(dir, '..', 10)).rejects.toEqual(withCode('not_found'));
    await expect(resolveOutgoing(dir, 'none', 10)).rejects.toEqual(withCode('not_found'));
  });
  it('refuses links that lead out of the folder', async () => {
    const inside = join(dir, 'in');
    const outside = join(dir, 'out');
    await Promise.all([mkdir(inside), mkdir(outside)]);
    await writeFile(join(outside, 'secret'), 'x');
    await symlink(outside, join(inside, 'link'), 'junction');
    await expect(resolveOutgoing(inside, 'link', 10)).rejects.toEqual(withCode('not_found'));
  });
  it('never overwrites and makes names safe for Windows', async () => {
    const names = ['/sdcard/a.txt', '/sdcard/a.txt', '/sdcard/CON', '/sdcard/x:y?. '];
    const saved: string[] = [];
    for (const name of names) saved.push(basename(await reserveIncoming(dir, name)));
    expect(saved).toEqual(['a.txt', 'a (1).txt', '_CON', 'x_y_']);
  });
});

describe('action log', () => {
  const entry = { time: 't', tool: 'tap', params: {}, outcome: 'ok', ms: 1 } as const;
  it('can be searched and is rotated when large', async () => {
    const file = join(dir, 'log');
    const log = new FileLog(file, 100);
    await Promise.all([log.write(entry), log.write({ ...entry, tool: 'swipe' }), log.write(entry)]);
    expect((await log.search('SWIPE')).map(({ tool }) => tool)).toEqual(['swipe']);
    expect(await log.search()).toHaveLength(3);
    expect(await readFile(`${file}.1`, 'utf8')).toContain('tap');
  });
});

describe('transport and requests', () => {
  async function connected() {
    const [a, b] = MemoryTransport.pair();
    await Promise.all([a.connect(), b.connect()]);
    const seen: { id: string; type: string }[] = [];
    b.onMessage((text) => seen.push(JSON.parse(text) as { id: string; type: string }));
    return { a, b, seen, rpc: new RpcClient(a) };
  }
  const answer = (id: string, n: number) =>
    JSON.stringify({ v: 1, type: 'response', id, ok: true, result: { n } });

  it('matches answers that arrive out of order', async () => {
    const { b, seen, rpc } = await connected();
    const calls = [1, 2].map(() => rpc.request('tap', {}, { timeoutMs: 1000 }));
    await Promise.resolve();
    await b.send(answer(seen[1]!.id, 2));
    await b.send(answer(seen[0]!.id, 1));
    expect(await Promise.all(calls)).toEqual([{ n: 1 }, { n: 2 }]);
  });
  it('times out, tells the phone, and ignores a late answer', async () => {
    const { b, seen, rpc } = await connected();
    await expect(rpc.request('tap', {}, { timeoutMs: 10 })).rejects.toEqual(withCode('timeout'));
    expect(seen.map(({ type }) => type)).toEqual(['request', 'cancel']);
    await b.send(answer(seen[0]!.id, 1));
  });
  it('fails open requests when the connection closes', async () => {
    const { b, rpc } = await connected();
    const call = rpc.request('tap', {}, { timeoutMs: 1000 });
    await b.close();
    await expect(call).rejects.toEqual(withCode('connection_lost'));
    await expect(rpc.request('tap', {}, { timeoutMs: 1000 })).rejects.toEqual(
      withCode('connection_lost'),
    );
  });
  it('disconnects a peer that sends invalid messages', async () => {
    const { b, rpc } = await connected();
    const call = rpc.request('tap', {}, { timeoutMs: 1000 });
    await b.send('{"v":99}');
    await expect(call).rejects.toEqual(withCode('connection_lost'));
  });
});
