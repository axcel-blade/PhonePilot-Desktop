import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalRequest } from '@phonepilot/core';
import { TOOL_NAMES } from '@phonepilot/protocol';
import { ApprovalQueue } from '../src/main/approvals.js';
import { findScrcpy, scrcpyArguments } from '../src/main/mirror.js';
import { details, reveal, TITLES } from '../src/renderer/actions.js';
import { message } from '../src/renderer/hooks.js';
import { API_METHODS } from '../src/shared/api.js';

const sms = (body: string): ApprovalRequest => ({
  tool: 'send_sms',
  deviceId: 'a',
  deviceName: 'Pixel',
  params: { to: '123', body },
});

describe('approvals', () => {
  let pending: boolean[];
  let queue: ApprovalQueue;
  const open = () => new AbortController().signal;
  beforeEach(() => {
    vi.useFakeTimers();
    pending = [];
    queue = new ApprovalQueue((value) => pending.push(value));
  });
  afterEach(() => vi.useRealTimers());

  it('shows one exact action at a time, and uses each answer once', async () => {
    const first = queue.approve(sms('one'), open());
    const second = queue.approve(sms('two'), open());
    expect(queue.current()).toMatchObject({ params: { to: '123', body: 'one' }, waiting: 1 });
    vi.advanceTimersByTime(1000);
    const { id } = queue.current()!;
    expect(queue.answer(id, true)).toBe(true);
    expect(await first).toBe(true);
    // The same click cannot also approve the next one.
    expect(queue.answer(id, true)).toBe(false);
    expect(queue.answer(queue.current()!.id, true)).toBe(false);
    expect(queue.answer(queue.current()!.id, false)).toBe(true);
    expect(await second).toBe(false);
    expect(pending.at(-1)).toBe(false);
  });
  it('counts the time from the request, also while it waits behind another', () => {
    void queue.approve(sms('one'), open());
    void queue.approve(sms('two'), open());
    vi.advanceTimersByTime(20_000);
    queue.answer(queue.current()!.id, false);
    expect(queue.current()?.remainingMs).toBe(40_000);
  });
  it('is a no when core gives up waiting, because of STOP or time', async () => {
    const stop = new AbortController();
    const answer = queue.approve(sms('one'), stop.signal);
    stop.abort();
    expect(await answer).toBe(false);
    expect(queue.current()).toBeUndefined();
    expect(await queue.approve(sms('two'), stop.signal)).toBe(false);
  });
});

describe('what the owner sees', () => {
  it('has a title for every tool', () => {
    expect(Object.keys(TITLES).sort()).toEqual([...TOOL_NAMES].sort());
  });
  it('shows every parameter, including unknown ones', () => {
    expect(details({ to: '1', extra: { a: 1 } })).toEqual([
      { label: 'To', value: '1' },
      { label: 'extra', value: '{"a":1}' },
    ]);
  });
  it('makes hidden characters visible', () => {
    expect(reveal('a\u202Eb\u200B\tc\nd é')).toBe('a[U+202E]b[U+200B][U+0009]c\nd é');
  });
  it('removes what Electron adds to errors', () => {
    const error = new Error("Error invoking remote method 'api:unpair': TypeError: Broken");
    expect(message(error)).toBe('Broken');
  });
});

it('keeps the preload script in step with the API', async () => {
  const source = await readFile(new URL('../src/preload/preload.cts', import.meta.url), 'utf8');
  const list = /const METHODS = \[([^\]]+)\]/.exec(source)?.[1] ?? '';
  expect([...list.matchAll(/'(\w+)'/g)].map((match) => match[1])).toEqual(API_METHODS);
});

describe('mirroring', () => {
  it('passes the phone as one argument and keeps copied text on the phone', () => {
    const args = scrcpyArguments('SERIAL', 'My phone --record=x');
    expect(args).toContain('--serial=SERIAL');
    expect(args).toContain('--window-title=My phone --record=x - PhonePilot');
    expect(args).toContain('--no-clipboard-autosync');
  });
  it('does not use a relative or missing program', async () => {
    expect(await findScrcpy('scrcpy.exe')).toBeUndefined();
    expect(await findScrcpy('C:\\missing\\scrcpy.exe')).toBeUndefined();
  });
});
