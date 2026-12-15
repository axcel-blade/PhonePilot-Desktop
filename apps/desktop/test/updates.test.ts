import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isNewer, parseRelease, Updates } from '../src/main/updates.js';

const installer = Buffer.from('a pretend installer');
const sha256 = createHash('sha256').update(installer).digest('hex');
const download =
  'https://github.com/axcel-blade/PhonePilot-Desktop/releases/download/v1.2.0/PhonePilot-Setup-1.2.0.exe';
const asset = {
  name: 'PhonePilot-Setup-1.2.0.exe',
  size: installer.length,
  digest: `sha256:${sha256}`,
  browser_download_url: download,
};
const release = (change: object = {}) => ({
  tag_name: 'v1.2.0',
  assets: [{ ...asset, ...change }],
});

it('compares versions as numbers', () => {
  expect(isNewer('1.10.0', '1.9.9')).toBe(true);
  expect(isNewer('2.0.0', '1.9.9')).toBe(true);
  expect(isNewer('1.0.0', '1.0.0')).toBe(false);
  expect(isNewer('1.0.9', '1.1.0')).toBe(false);
  expect(isNewer('1.2.0-beta', '1.0.0')).toBe(false);
});

describe('what GitHub sends', () => {
  it('is accepted for the installer of that release', () => {
    expect(parseRelease(release())).toEqual({
      version: '1.2.0',
      url: download,
      size: installer.length,
      sha256,
    });
  });
  it.each([
    ['another address', release({ browser_download_url: 'https://example.com/a.exe' })],
    ['another file', release({ name: 'Other.exe' })],
    ['no checksum', release({ digest: null })],
    ['an impossible size', release({ size: 0 })],
    ['a strange version', { ...release(), tag_name: '../../x' }],
    ['something else', 'text'],
    ['nothing', null],
  ])('is refused with %s', (_name, raw) => {
    expect(() => parseRelease(raw)).toThrow();
  });
});

describe('updating', () => {
  let home: string;
  let found: string[];
  let launched: string[];
  let body: Buffer;
  let latest: unknown;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'phonepilot-update-'));
    found = [];
    launched = [];
    body = installer;
    latest = release();
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  const make = (version = '1.0.0', canInstall = true) =>
    new Updates({
      version,
      canInstall,
      automatic: true,
      folder: join(home, 'update'),
      fetch: (url) =>
        Promise.resolve(
          url === download ? new Response(new Uint8Array(body)) : Response.json(latest),
        ),
      onFound: (next) => found.push(next),
      launch: async (path) => {
        launched.push(await readFile(path, 'utf8'));
      },
    });

  it('tells the owner once, and downloads nothing by itself', async () => {
    const updates = make();
    await updates.check();
    await updates.check();
    expect(updates.state).toMatchObject({ available: '1.2.0', activity: 'idle' });
    expect(found).toEqual(['1.2.0']);
    expect(await readdir(home)).toEqual([]);
  });
  it('says nothing when this is the latest version', async () => {
    const updates = make('1.2.0');
    await updates.check();
    expect(updates.state.available).toBeUndefined();
    expect(found).toEqual([]);
    await expect(updates.install()).rejects.toThrow('nothing to install');
  });
  it('starts exactly the installer that was checked', async () => {
    const updates = make();
    await updates.check();
    await updates.install();
    expect(launched).toEqual([installer.toString()]);
    expect(updates.state).toMatchObject({ activity: 'installing', percent: 100 });
  });
  it.each([
    ['changed', Buffer.from('a pretend INSTALLER')],
    ['too long', Buffer.concat([installer, installer])],
    ['cut off', installer.subarray(0, 5)],
  ])('deletes a download that was %s, and never starts it', async (_name, wrong) => {
    body = wrong;
    const updates = make();
    await updates.check();
    await updates.install();
    expect(launched).toEqual([]);
    expect(updates.state.problem).toContain('deleted');
    expect(updates.state.activity).toBe('idle');
    expect(await readdir(home)).toEqual([]);
  });
  it('explains a problem and can try again', async () => {
    latest = {};
    const updates = make();
    await updates.check();
    expect(updates.state.problem).toContain('Could not check for updates');
    latest = release();
    await updates.check();
    expect(updates.state.problem).toBeUndefined();
    expect(updates.state.available).toBe('1.2.0');
  });
  it('does not replace a program that runs from source', async () => {
    const updates = make('1.0.0', false);
    await updates.check();
    await expect(updates.install()).rejects.toThrow();
  });
});
