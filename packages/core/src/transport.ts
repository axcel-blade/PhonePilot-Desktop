import { PhonePilotError } from '@phonepilot/protocol';

/** One connection to a phone. Each message is one JSON document. */
export interface Transport {
  connect(): Promise<void>;
  send(message: string): Promise<void>;
  onMessage(handler: (message: string) => void): void;
  onClose(handler: () => void): void;
  close(): Promise<void>;
}

/** Two linked in-memory transports, for tests and the mock phone. */
export class MemoryTransport implements Transport {
  private peer: MemoryTransport | undefined;
  private open = false;
  private readonly messageHandlers: ((message: string) => void)[] = [];
  private readonly closeHandlers: (() => void)[] = [];

  static pair(): [MemoryTransport, MemoryTransport] {
    const a = new MemoryTransport();
    const b = new MemoryTransport();
    a.peer = b;
    b.peer = a;
    return [a, b];
  }

  connect(): Promise<void> {
    this.open = true;
    return Promise.resolve();
  }

  send(message: string): Promise<void> {
    const peer = this.peer;
    if (!this.open || !peer?.open) {
      return Promise.reject(new PhonePilotError('connection_lost', 'The phone is not connected.'));
    }
    queueMicrotask(() => {
      if (peer.open) for (const handler of peer.messageHandlers) handler(message);
    });
    return Promise.resolve();
  }

  onMessage(handler: (message: string) => void): void {
    this.messageHandlers.push(handler);
  }

  onClose(handler: () => void): void {
    this.closeHandlers.push(handler);
  }

  close(): Promise<void> {
    for (const side of [this, this.peer]) {
      if (side?.open) {
        side.open = false;
        for (const handler of side.closeHandlers) handler();
      }
    }
    return Promise.resolve();
  }
}
