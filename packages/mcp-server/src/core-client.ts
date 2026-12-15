import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ErrorBody } from '@phonepilot/protocol';
import type { CallCore, CoreReply } from './server.js';

const unavailable: ErrorBody = {
  code: 'core_unavailable',
  message: 'The PhonePilot core service is not running.',
  hint: 'Open PhonePilot on the PC, or run "pnpm core start" there. Then try again.',
};

export function coreClient(
  home = process.env['PHONEPILOT_HOME'] ?? join(homedir(), '.phonepilot'),
): CallCore {
  return async (call, signal) => {
    let port: unknown;
    let token: unknown;
    try {
      // Read every time, because the token changes whenever core restarts.
      const text = await readFile(join(home, 'client.json'), 'utf8');
      ({ port, token } = JSON.parse(text) as { port?: unknown; token?: unknown });
    } catch {
      return { ok: false, error: unavailable };
    }
    if (typeof port !== 'number' || typeof token !== 'string') {
      return { ok: false, error: unavailable };
    }
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${port}/v1/call`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(call),
        signal,
      });
    } catch (error) {
      const cause = (error as { cause?: { code?: string } }).cause?.code;
      if (cause === 'ECONNREFUSED') return { ok: false, error: unavailable };
      return { ok: false, error: interrupted };
    }
    try {
      return (await response.json()) as CoreReply;
    } catch {
      return { ok: false, error: interrupted };
    }
  };
}

const interrupted: ErrorBody = {
  code: 'outcome_unknown',
  message: 'The connection to the core service broke during the call.',
  hint: 'The action may have happened. Check the phone before trying again.',
};
