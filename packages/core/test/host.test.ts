import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  homePaths,
  readEndpoint,
  startCore,
  type ApprovalRequest,
  type CallResult,
  type Core,
  type HomePaths,
} from '@phonepilot/core';

let root: string;
let paths: HomePaths;
let core: Core;
let asked: ApprovalRequest[];
let answer: boolean;
let stops: boolean[];
const start = () =>
  startCore({
    paths,
    mock: true,
    approver: {
      approve: (request) => {
        asked.push(request);
        return Promise.resolve(answer);
      },
    },
    onStopChanged: (stopped) => stops.push(stopped),
  });
const code = (result: CallResult) => (result.ok ? 'ok' : result.error.code);
const settings = async () => JSON.parse(await readFile(paths.config, 'utf8')) as object;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'phonepilot-'));
  paths = homePaths(root);
  // A random high port, so tests do not disturb a running PhonePilot.
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  await writeFile(paths.config, JSON.stringify({ port, wifi: false }));
  asked = [];
  stops = [];
  answer = true;
  core = await start();
});
afterEach(async () => {
  await core.close();
  await rm(root, { recursive: true, force: true });
});

const tap = { tool: 'tap', params: { x: 1, y: 1 } };
const sms = { tool: 'send_sms', params: { to: '123', body: 'Hi' } };

describe('a hosted core', () => {
  it('asks the owner with the exact action', async () => {
    expect(code(await core.service.call(sms))).not.toBe('approval_denied');
    expect(asked).toMatchObject([{ tool: 'send_sms', params: { to: '123', body: 'Hi' } }]);
    answer = false;
    expect(code(await core.service.call(sms))).toBe('approval_denied');
  });
  it('remembers STOP after a restart, also when the command line lifts it', async () => {
    await core.setStopped(true);
    await core.close();
    core = await start();
    expect(core.service.stopped).toBe(true);
    expect(code(await core.service.call(tap))).toBe('stopped');
    const admin = (await readEndpoint(paths.admin))!;
    await fetch(`http://127.0.0.1:${admin.port}/v1/resume`, {
      method: 'POST',
      headers: { authorization: `Bearer ${admin.token}` },
    });
    expect(stops).toEqual([true, false]);
    expect(code(await core.service.call(tap))).toBe('ok');
  });
  it('applies and saves new rules at once, and keeps other settings', async () => {
    await core.updatePolicy({ permissions: { tap: 'deny' } });
    expect(code(await core.service.call(tap))).toBe('permission_denied');
    expect(core.policy.changes.permissions).toEqual({ tap: 'deny' });
    await core.updatePolicy({ permissions: {}, blockedApps: ['com.example.notes'] });
    expect(code(await core.service.call(tap))).toBe('app_blocked');
    expect(await settings()).toMatchObject({ wifi: false, blockedApps: ['com.example.notes'] });
  });
  it('saves whether to look for new versions, and keeps other settings', async () => {
    const before = await settings();
    expect(core.config.updates).toBe(true);
    await core.saveUpdates(false);
    expect(await settings()).toEqual({ ...before, updates: false });
  });
  it('refuses rules that are not allowed, and changes nothing', async () => {
    const before = await settings();
    await expect(core.updatePolicy({ permissions: { send_sms: 'allow' } })).rejects.toThrow('ask');
    expect(await settings()).toEqual(before);
    expect(core.policy.permission('send_sms')).toBe('ask');
  });
  it('shows status without touching the log', async () => {
    expect(await core.service.status()).toMatchObject({
      stopped: false,
      devices: [{ id: 'mock' }],
    });
    expect(await core.log.search()).toEqual([]);
  });
  it('says so when it is already running, and leaves the first one alone', async () => {
    await expect(start()).rejects.toThrow('already be running');
    expect((await readEndpoint(paths.client))?.port).toBe(core.port);
    expect(code(await core.service.call(tap))).toBe('ok');
  });
});
