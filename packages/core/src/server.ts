import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PhonePilotError, type JsonObject } from '@phonepilot/protocol';
import type { PairingState } from './phone/pairing.js';
import type { PhoneService } from './service.js';

const MAX_BODY = 256 * 1024;

export interface CoreServer {
  port: number;
  /** For MCP clients: can only call tools. */
  clientToken: string;
  /** For the owner: can also stop and resume. */
  adminToken: string;
  close(): Promise<void>;
}

/** Pairing and unpairing, which only the owner can do. */
export interface PhoneAdmin {
  beginPairing(): { text: string; expiresInMs: number };
  readonly pairingState: PairingState;
  unpair(id: string): Promise<boolean>;
}

export interface ServerHooks {
  /** Stops or resumes the service, and remembers it so a restart does not lift STOP. */
  setStopped: (stopped: boolean) => Promise<void>;
  phones?: PhoneAdmin;
}

export async function startServer(
  service: PhoneService,
  port: number,
  hooks: ServerHooks,
): Promise<CoreServer> {
  const clientToken = randomBytes(32).toString('base64url');
  const adminToken = randomBytes(32).toString('base64url');

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const boundPort = (server.address() as AddressInfo).port;
    // A web page must never reach this server, even through a DNS trick.
    if (request.headers.origin !== undefined || request.headers.host !== `127.0.0.1:${boundPort}`) {
      reply(response, 403, denied('Requests from web pages are not accepted.'));
      return;
    }
    const isAdmin = hasToken(request, adminToken);
    if (!isAdmin && !hasToken(request, clientToken)) {
      reply(response, 401, denied('The access token is missing or wrong.'));
      return;
    }
    const route = `${request.method ?? ''} ${request.url ?? ''}`;
    if (route === 'POST /v1/call') {
      const body = await readJson(request);
      const { tool, deviceId, params } = body;
      if (typeof tool !== 'string' || (deviceId !== undefined && typeof deviceId !== 'string')) {
        throw new PhonePilotError('invalid_request', 'The call needs a tool name.');
      }
      const gone = new AbortController();
      response.on('close', () => {
        if (!response.writableFinished) gone.abort();
      });
      reply(response, 200, await service.call({ tool, deviceId, params }, gone.signal));
      return;
    }
    if (!isAdmin) {
      reply(response, 403, denied('Only the owner can do that.'));
      return;
    }
    if (route === 'POST /v1/stop' || route === 'POST /v1/resume') {
      await hooks.setStopped(route === 'POST /v1/stop');
      reply(response, 200, { ok: true, stopped: service.stopped });
      return;
    }
    if (route === 'GET /v1/status') {
      reply(response, 200, { ok: true, stopped: service.stopped });
      return;
    }
    const { phones } = hooks;
    if (phones && route === 'POST /v1/pair') {
      reply(response, 200, { ok: true, ...phones.beginPairing() });
      return;
    }
    if (phones && route === 'GET /v1/pair') {
      const { pairingState } = phones;
      const name = pairingState.state === 'paired' ? pairingState.phone.name : undefined;
      reply(response, 200, { ok: true, state: pairingState.state, name });
      return;
    }
    if (phones && route === 'POST /v1/unpair') {
      const { id } = await readJson(request);
      reply(response, 200, { ok: true, removed: await phones.unpair(String(id)) });
      return;
    }
    reply(response, 404, denied('Unknown address.', 'invalid_request'));
  };

  const server: Server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      const known = error instanceof PhonePilotError;
      if (!known) console.error('Unexpected error:', error);
      const body = known ? error : new PhonePilotError('internal', 'Core could not do that.');
      reply(response, known ? 400 : 500, { ok: false, error: body.toBody() });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  return {
    port: (server.address() as AddressInfo).port,
    clientToken,
    adminToken,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

function denied(message: string, code: 'unauthorized' | 'invalid_request' = 'unauthorized') {
  return { ok: false, error: new PhonePilotError(code, message).toBody() };
}

function reply(response: ServerResponse, status: number, body: object): void {
  if (response.destroyed || response.headersSent) return;
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

function hasToken(request: IncomingMessage, token: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(request.headers.authorization ?? ''), digest(`Bearer ${token}`));
}

async function readJson(request: IncomingMessage): Promise<JsonObject> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new PhonePilotError('too_large', 'The request is too large.');
    chunks.push(chunk);
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new PhonePilotError('invalid_request', 'The request is not valid JSON.');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PhonePilotError('invalid_request', 'The request must be a JSON object.');
  }
  return value as JsonObject;
}
