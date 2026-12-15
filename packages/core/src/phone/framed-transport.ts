import type { Duplex } from 'node:stream';
import { PhonePilotError } from '@phonepilot/protocol';
import type { Transport } from '../transport.js';

const HEADER = 4;

export interface FramedOptions {
  /** Sends an empty message this often. The phone answers it, to show that it is still there. */
  keepAliveMs?: number;
  /** Closes when nothing at all has arrived for this long. */
  silenceMs?: number;
}

/**
 * Messages over a plain stream, for Bluetooth: a 4-byte big-endian length, then that many bytes of
 * UTF-8 JSON. Length 0 asks "still there?". The stream must already be encrypted.
 */
export class FramedTransport implements Transport {
  private readonly messageHandlers: ((message: string) => void)[] = [];
  private readonly closeHandlers: (() => void)[] = [];
  private chunks: Buffer[] = [];
  private size = 0;
  private closed = false;
  private lastHeard = Date.now();
  private readonly timer: NodeJS.Timeout;

  constructor(
    private readonly stream: Duplex,
    /** Raise this only after the phone has proved who it is. */
    public maxMessage: number,
    { keepAliveMs = 10_000, silenceMs = 40_000 }: FramedOptions = {},
  ) {
    stream.on('data', (chunk: Buffer) => this.receive(chunk));
    stream.on('error', () => this.end());
    stream.on('end', () => this.end());
    stream.on('close', () => this.end());
    this.timer = setInterval(() => {
      if (Date.now() - this.lastHeard > silenceMs) this.end();
      else if (stream.writableLength === 0) stream.write(Buffer.alloc(HEADER));
    }, keepAliveMs);
    this.timer.unref();
  }

  connect(): Promise<void> {
    return Promise.resolve();
  }

  send(message: string): Promise<void> {
    const body = Buffer.from(message, 'utf8');
    const frame = Buffer.allocUnsafe(HEADER + body.length);
    frame.writeUInt32BE(body.length);
    body.copy(frame, HEADER);
    const lost = () => new PhonePilotError('connection_lost', 'The phone is not connected.');
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(lost());
        return;
      }
      this.stream.write(frame, (error) => {
        if (error) reject(lost());
        else resolve();
      });
    });
  }

  onMessage(handler: (message: string) => void): void {
    this.messageHandlers.push(handler);
  }

  onClose(handler: () => void): void {
    if (this.closed) handler();
    else this.closeHandlers.push(handler);
  }

  close(): Promise<void> {
    this.end();
    return Promise.resolve();
  }

  private receive(chunk: Buffer): void {
    this.lastHeard = Date.now();
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (!this.closed && this.size >= HEADER) {
      if ((this.chunks[0]?.length ?? 0) < HEADER) this.chunks = [Buffer.concat(this.chunks)];
      const length = this.chunks[0]?.readUInt32BE() ?? 0;
      if (length > this.maxMessage) {
        this.end();
        return;
      }
      if (this.size < HEADER + length) return;
      const all = Buffer.concat(this.chunks);
      const rest = all.subarray(HEADER + length);
      this.chunks = rest.length > 0 ? [rest] : [];
      this.size = rest.length;
      if (length === 0) continue;
      const message = all.toString('utf8', HEADER, HEADER + length);
      for (const handler of this.messageHandlers) handler(message);
    }
  }

  private end(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.stream.destroy();
    for (const handler of this.closeHandlers) handler();
  }
}
