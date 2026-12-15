import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MemoryTransport,
  MockPhone,
  Policy,
  PhoneService,
  ProtocolDriver,
  type Approver,
  type CallResult,
  type LogEntry,
  type PolicyConfig,
  type ServiceOptions,
} from '@phonepilot/core';

let phone: MockPhone;
let driver: ProtocolDriver;
let link: MemoryTransport;
let entries: LogEntry[];
let transferDir: string;

beforeEach(async () => {
  const [pc, remote] = MemoryTransport.pair();
  link = pc;
  phone = new MockPhone(remote);
  await phone.connect();
  driver = new ProtocolDriver(pc, { id: 'mock', name: 'Mock', transport: 'mock' });
  await driver.connect();
  entries = [];
  transferDir = await mkdtemp(join(tmpdir(), 'phonepilot-'));
});
afterEach(() => rm(transferDir, { recursive: true, force: true }));

function service(policy: PolicyConfig = {}, options: Partial<ServiceOptions> = {}): PhoneService {
  return new PhoneService({
    drivers: [driver],
    policy: new Policy(policy),
    log: {
      write: (entry) => {
        entries.push(entry);
        return Promise.resolve();
      },
    },
    transferDir,
    maxFileBytes: 1000,
    ...options,
  });
}
const code = (result: CallResult) => (result.ok ? 'ok' : result.error.code);
const actions = () => phone.received.filter((method) => method !== 'get_foreground');

describe('permissions', () => {
  it('runs an allowed tool', async () => {
    expect(code(await service().call({ tool: 'tap', params: { x: 1, y: 2 } }))).toBe('ok');
    expect(actions()).toEqual(['tap']);
  });
  it('refuses unknown tools and bad parameters without contacting the phone', async () => {
    const core = service();
    expect(code(await core.call({ tool: 'shell', params: {} }))).toBe('invalid_request');
    expect(code(await core.call({ tool: 'toString', params: {} }))).toBe('invalid_request');
    expect(code(await core.call({ tool: 'tap', params: { x: '1;reboot', y: 1 } }))).toBe(
      'invalid_request',
    );
    expect(phone.received).toEqual([]);
  });
  it('refuses a tool the owner turned off', async () => {
    const core = service({ permissions: { tap: 'deny' } });
    expect(code(await core.call({ tool: 'tap', params: { x: 1, y: 1 } }))).toBe(
      'permission_denied',
    );
    expect(phone.received).toEqual([]);
  });
  it.each([
    ['send_sms', { to: '123', body: 'x' }],
    ['make_call', { to: '123' }],
    ['delete_file', { remotePath: '/sdcard/a' }],
  ])('denies %s by default', async (tool, params) => {
    expect(code(await service().call({ tool, params }))).toBe('approval_denied');
    expect(phone.received).toEqual([]);
  });
  it('shows the exact action to the approver and runs it only after a yes', async () => {
    const approve = vi.fn<Approver['approve']>().mockResolvedValue(true);
    const params = { to: '123', body: 'secret' };
    const result = await service({}, { approver: { approve } }).call({ tool: 'send_sms', params });
    expect(code(result)).toBe('ok');
    expect(approve.mock.calls[0]?.[0]).toMatchObject({ tool: 'send_sms', params });
  });
  it('treats no answer as no', async () => {
    const approver = { approve: () => new Promise<boolean>(() => undefined) };
    const core = service({}, { approver, approvalTimeoutMs: 20 });
    expect(code(await core.call({ tool: 'make_call', params: { to: '123' } }))).toBe(
      'approval_denied',
    );
    expect(actions()).toEqual([]);
  });
  it('checks the foreground app again after a slow approval', async () => {
    const approver = {
      approve: () => {
        phone.foregroundApps = ['com.example.mybank'];
        return Promise.resolve(true);
      },
    };
    const core = service({}, { approver });
    expect(code(await core.call({ tool: 'make_call', params: { to: '123' } }))).toBe('app_blocked');
    expect(actions()).toEqual([]);
  });
});

describe('blocked apps', () => {
  it.each([
    ['get_ui_tree', {}],
    ['screenshot', {}],
    ['get_notifications', {}],
    ['device_info', {}],
    ['tap', { x: 1, y: 1 }],
    ['press_key', { key: 'enter' }],
  ])('refuses %s while a blocked app is visible', async (tool, params) => {
    phone.foregroundApps = ['com.example.notes', 'com.example.mybank']; // split screen
    expect(code(await service().call({ tool, params }))).toBe('app_blocked');
    expect(actions()).toEqual([]);
  });
  it('throws away a screenshot if a blocked app appears while it is taken', async () => {
    phone.onMethod = (method) => {
      if (method === 'screenshot') phone.foregroundApps = ['com.example.mybank'];
    };
    const result = await service().call({ tool: 'screenshot' });
    expect(code(result)).toBe('app_blocked');
    expect(JSON.stringify(result)).not.toContain('data');
  });
  it('can press Home to leave the PhonePilot app, and nothing else', async () => {
    phone.foregroundApps = ['app.phonepilot'];
    const press = (key: string) => service().call({ tool: 'press_key', params: { key } });
    expect(code(await press('back'))).toBe('app_blocked');
    expect(code(await press('home'))).toBe('ok');
    phone.foregroundApps = ['app.phonepilot', 'com.example.mybank'];
    expect(code(await press('home'))).toBe('app_blocked');
  });
  it('will not open a blocked app', async () => {
    const params = { package: 'com.paypal.android.p2pmobile' };
    expect(code(await service().call({ tool: 'open_app', params }))).toBe('app_blocked');
  });
  it('leaves out notifications from blocked apps', async () => {
    const result = await service().call({ tool: 'get_notifications' });
    expect(result).toMatchObject({ ok: true, result: { hiddenFromBlockedApps: 1 } });
    expect(JSON.stringify(result)).not.toContain('You spent');
  });
  it('does not touch the lock screen but still allows home and wake', async () => {
    phone.systemSurface = true;
    const core = service();
    expect(code(await core.call({ tool: 'tap', params: { x: 1, y: 1 } }))).toBe(
      'screen_unavailable',
    );
    expect(code(await core.call({ tool: 'press_key', params: { key: 'home' } }))).toBe('ok');
  });
});

describe('private data', () => {
  it('removes the contents of password fields', async () => {
    const result = await service().call({ tool: 'get_ui_tree' });
    expect(code(result)).toBe('ok');
    expect(JSON.stringify(result)).not.toContain('hunter2');
  });
  it('never logs typed text, messages or results', async () => {
    const core = service({}, { approver: { approve: () => Promise.resolve(true) } });
    await core.call({ tool: 'type_text', params: { text: 'PRIVATE' } });
    await core.call({ tool: 'set_clipboard', params: { text: 'PRIVATE' } });
    await core.call({ tool: 'get_clipboard' });
    await core.call({ tool: 'send_sms', params: { to: '123', body: 'PRIVATE' } });
    await core.call({ tool: 'PRIVATE', params: { text: 'PRIVATE' } });
    expect(entries).toHaveLength(5);
    expect(entries[0]).toMatchObject({ params: { textLength: 7 }, outcome: 'ok' });
    expect(JSON.stringify(entries)).not.toContain('PRIVATE');
  });
});

describe('STOP and failures', () => {
  it('cancels a running action at once and blocks new ones until resumed', async () => {
    phone.ignored.add('tap');
    const core = service();
    const running = core.call({ tool: 'tap', params: { x: 1, y: 1 } });
    await vi.waitFor(() => expect(actions()).toEqual(['tap']));
    core.stop();
    expect(code(await running)).toBe('outcome_unknown');
    expect(phone.cancelCount).toBe(1);
    expect(code(await core.call({ tool: 'screenshot' }))).toBe('stopped');
    expect(await core.call({ tool: 'connection_status' })).toMatchObject({
      result: { stopped: true },
    });
    core.resume();
    expect(code(await core.call({ tool: 'screenshot' }))).toBe('ok');
  });
  it('stops queued actions before they start', async () => {
    phone.ignored.add('swipe');
    const core = service();
    const params = { x1: 1, y1: 1, x2: 2, y2: 2 };
    const first = core.call({ tool: 'swipe', params });
    const second = core.call({ tool: 'tap', params: { x: 1, y: 1 } });
    await vi.waitFor(() => expect(actions()).toEqual(['swipe']));
    core.stop();
    expect(code(await first)).toBe('outcome_unknown');
    expect(code(await second)).toBe('stopped');
    await delay(10);
    expect(actions()).toEqual(['swipe']);
  });
  it('stops while waiting for approval', async () => {
    const core = service({}, { approver: { approve: () => new Promise(() => undefined) } });
    const waiting = core.call({ tool: 'make_call', params: { to: '123' } });
    await delay(10);
    core.stop();
    expect(code(await waiting)).toBe('stopped');
  });
  it('never repeats an action whose outcome is unknown', async () => {
    phone.ignored.add('tap');
    const core = service({}, { toolTimeoutMs: 50 });
    expect(code(await core.call({ tool: 'tap', params: { x: 1, y: 1 } }))).toBe('outcome_unknown');
    await delay(60);
    expect(actions()).toEqual(['tap']);
  });
  it('reports a timed-out read as a plain timeout', async () => {
    phone.ignored.add('screenshot');
    const core = service({}, { toolTimeoutMs: 50 });
    expect(code(await core.call({ tool: 'screenshot' }))).toBe('timeout');
  });
  it('reports a connection lost in the middle of an action as unknown', async () => {
    phone.ignored.add('tap');
    const running = service().call({ tool: 'tap', params: { x: 1, y: 1 } });
    await vi.waitFor(() => expect(actions()).toEqual(['tap']));
    await link.close();
    expect(code(await running)).toBe('outcome_unknown');
    expect(code(await service().call({ tool: 'screenshot' }))).toBe('device_not_ready');
  });
  it('runs one action at a time per phone', async () => {
    const core = service();
    await Promise.all([
      core.call({ tool: 'tap', params: { x: 1, y: 1 } }),
      core.call({ tool: 'press_key', params: { key: 'back' } }),
    ]);
    expect(phone.received).toEqual(['get_foreground', 'tap', 'get_foreground', 'press_key']);
  });
  it('passes on stale elements and unsupported tools as typed errors', async () => {
    const core = service();
    expect(code(await core.call({ tool: 'tap', params: { elementId: 's9:0' } }))).toBe(
      'stale_element',
    );
    const params = { remotePath: '/sdcard/a' };
    expect(code(await core.call({ tool: 'pull_file', params }))).toBe('unsupported');
  });
  it('asks which phone to use when there are several', async () => {
    const core = service({}, { drivers: [driver, driver] });
    expect(code(await core.call({ tool: 'screenshot' }))).toBe('device_ambiguous');
    expect(code(await service().call({ tool: 'screenshot', deviceId: 'x' }))).toBe('no_device');
  });
  it('refuses taps outside the screen', async () => {
    expect(code(await service().call({ tool: 'tap', params: { x: 1080, y: 1 } }))).toBe(
      'invalid_request',
    );
  });
});
