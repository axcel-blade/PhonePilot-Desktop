#!/usr/bin/env node
import { rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import QRCode from 'qrcode';
import { homePaths, readEndpoint, secureHome } from './home.js';
import { markStopped, mcpConfig, mcpServer, startCore } from './host.js';
import { FileLog } from './log.js';
import { PhoneStore } from './phone/pairing.js';

const HELP = `PhonePilot core service

  start [--mock]  Run the service. Close it with Ctrl+C. --mock uses a pretend phone.
  stop            STOP: cancel and block all phone actions until you resume.
  resume          Allow phone actions again.
  status          Show whether the service is running and whether STOP is active.
  log [text]      Show recent actions, optionally only those containing the text.
  pair [--text]   Show a QR code to pair the PhonePilot Android app. --text also prints it as text.
  phones          List paired phones.
  unpair <id>     Forget a paired phone.
  mcp-config      Print the settings to paste into your AI client.
`;

const paths = homePaths();

async function start(mock: boolean): Promise<void> {
  const core = await startCore({ paths, mock, onNotice: (message) => console.log(message) });
  console.log(`PhonePilot core is running on 127.0.0.1:${core.port}${mock ? ' (mock phone)' : ''}`);
  console.log(`Transfer folder: ${paths.transfer}`);
  if (core.service.stopped) console.log('STOP is active. Run "pnpm core resume" to allow actions.');
  const shutDown = () => void core.close().finally(() => process.exit(0));
  process.once('SIGINT', shutDown);
  process.once('SIGTERM', shutDown);
}

/** Returns undefined when the service is not running. */
async function admin<T extends object = { stopped: boolean }>(
  method: 'GET' | 'POST',
  route: string,
  body?: object,
): Promise<T | undefined> {
  const endpoint = await readEndpoint(paths.admin);
  if (!endpoint) return undefined;
  const response = await fetch(`http://127.0.0.1:${endpoint.port}/v1/${route}`, {
    method,
    headers: { authorization: `Bearer ${endpoint.token}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
  if (!response) return undefined;
  const reply = (await response.json()) as T & { ok: boolean };
  if (!reply.ok) {
    throw new Error('The service refused that. It may be running with --mock, or need a restart.');
  }
  return reply;
}

async function pair(showText: boolean): Promise<void> {
  const started = await admin<{ text: string; expiresInMs: number }>('POST', 'pair');
  if (!started) throw new Error('Start the service first with "pnpm core start".');
  console.log(await QRCode.toString(started.text, { type: 'terminal', small: true }));
  if (showText) console.log(`${started.text}\n`);
  console.log('In the PhonePilot app on your phone, tap "Pair with a PC" and scan this code.');
  console.log(`It works once, for ${started.expiresInMs / 1000} seconds. Keep it private.`);
  for (;;) {
    await delay(1000);
    const now = await admin<{ state: string; name?: string }>('GET', 'pair');
    if (now?.state === 'waiting') continue;
    console.log(
      now?.state === 'paired' ? `Paired with ${now.name ?? 'the phone'}.` : 'The code expired.',
    );
    return;
  }
}

async function main([command, ...rest]: string[]): Promise<void> {
  switch (command) {
    case 'start':
      return start(rest.includes('--mock'));
    case 'stop': {
      const running = await admin('POST', 'stop');
      if (running === undefined) {
        await secureHome(paths);
        await markStopped(paths);
        console.log('The service is not running. STOP will be active when it starts.');
      } else {
        console.log('STOPPED. All phone actions are cancelled and blocked.');
      }
      return;
    }
    case 'resume': {
      if ((await admin('POST', 'resume')) === undefined) {
        await rm(paths.stopMarker, { force: true });
      }
      console.log('Phone actions are allowed again.');
      return;
    }
    case 'status': {
      const stopped = (await admin('GET', 'status'))?.stopped;
      console.log(
        stopped === undefined ? 'Not running.' : stopped ? 'Running, STOP is active.' : 'Running.',
      );
      return;
    }
    case 'log': {
      const entries = await new FileLog(paths.log).search(rest.join(' '));
      for (const { time, tool, deviceId = '-', outcome, ms, params } of entries) {
        console.log(
          `${time}  ${tool}  ${deviceId}  ${outcome}  ${ms}ms  ${JSON.stringify(params)}`,
        );
      }
      if (entries.length === 0) console.log('No matching actions.');
      return;
    }
    case 'pair':
      return pair(rest.includes('--text'));
    case 'phones': {
      const phones = (await new PhoneStore(paths.phones).load()).list();
      for (const { id, name, pairedAt } of phones) console.log(`${id}  ${name}  ${pairedAt}`);
      if (phones.length === 0) console.log('No paired phones. Run "pnpm core pair" to add one.');
      return;
    }
    case 'unpair': {
      const [id = ''] = rest;
      const reply = await admin<{ removed: boolean }>('POST', 'unpair', { id });
      const removed = reply
        ? reply.removed
        : await (await new PhoneStore(paths.phones).load()).remove(id);
      if (!removed) throw new Error('No paired phone has that ID. See "pnpm core phones".');
      console.log('Unpaired.');
      return;
    }
    case 'mcp-config':
      console.log(mcpConfig(mcpServer(process.execPath)));
      return;
    default:
      console.log(HELP);
      process.exitCode = command === undefined || command === 'help' ? 0 : 1;
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
