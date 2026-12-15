import { randomUUID } from 'node:crypto';
import {
  parseMessage,
  PhonePilotError,
  PROTOCOL_VERSION,
  type JsonObject,
  type Message,
} from '@phonepilot/protocol';
import type { Transport } from './transport.js';

interface Pending {
  resolve: (result: JsonObject) => void;
  reject: (error: Error) => void;
}

/** Sends requests over a transport and matches responses to them. Never re-sends a request. */
export class RpcClient {
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly transport: Transport,
    private readonly onEvent?: (event: string, data: JsonObject) => void,
  ) {
    transport.onMessage((text) => this.receive(text));
    transport.onClose(() => {
      const error = new PhonePilotError(
        'connection_lost',
        'The connection to the phone was lost.',
        'Reconnect the phone and check its state before trying again.',
      );
      for (const request of [...this.pending.values()]) request.reject(error);
    });
  }

  request(
    method: string,
    params: JsonObject,
    options: { timeoutMs: number; signal?: AbortSignal },
  ): Promise<JsonObject> {
    const { timeoutMs, signal } = options;
    const id = randomUUID();
    return new Promise<JsonObject>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new PhonePilotError('timeout', 'The request was cancelled before it was sent.'));
        return;
      }
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
      };
      const fail = (error: Error) => {
        finish();
        reject(error);
      };
      const cancel = (message: string) => {
        this.send({ v: PROTOCOL_VERSION, type: 'cancel', id }).catch(() => undefined);
        fail(new PhonePilotError('timeout', message));
      };
      const onAbort = () => cancel('The request was cancelled.');
      const timer = setTimeout(
        () => cancel(`The phone did not answer within ${timeoutMs} ms.`),
        timeoutMs,
      );
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, {
        resolve: (result) => {
          finish();
          resolve(result);
        },
        reject: fail,
      });
      this.send({ v: PROTOCOL_VERSION, type: 'request', id, method, params, timeoutMs }).catch(
        fail,
      );
    });
  }

  notify(event: string, data: JsonObject): Promise<void> {
    return this.send({ v: PROTOCOL_VERSION, type: 'event', event, data });
  }

  private send(message: Message): Promise<void> {
    return this.transport.send(JSON.stringify(message));
  }

  private receive(text: string): void {
    let message: Message;
    try {
      message = parseMessage(text);
    } catch {
      // The peer speaks something else. Nothing it sends can be trusted, so disconnect.
      void this.transport.close();
      return;
    }
    if (message.type === 'event') this.onEvent?.(message.event, message.data);
    if (message.type !== 'response') return;
    const request = this.pending.get(message.id);
    if (!request) return; // A late answer to a request that timed out.
    if (message.ok) request.resolve(message.result);
    else request.reject(PhonePilotError.fromBody(message.error));
  }
}
