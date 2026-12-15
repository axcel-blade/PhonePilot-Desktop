import { randomUUID } from 'node:crypto';
import type { ApprovalRequest, Approver } from '@phonepilot/core';
import type { PendingApproval } from '../shared/api.js';

/** An Allow sooner than this is taken for a click that was meant for something else. */
const SETTLE_MS = 700;

interface Waiting {
  id: string;
  request: ApprovalRequest;
  expiresAt: number;
  /** When it came to the front of the queue. */
  shownAt?: number;
  finish: (allow: boolean) => void;
}

/**
 * Asks the owner about one action at a time. Core enforces the time limit and STOP, through the
 * signal. Each approval is for one exact request and is used up by it.
 */
export class ApprovalQueue implements Approver {
  private readonly queue: Waiting[] = [];

  constructor(
    /** Called whenever the first request changes, or the number behind it. */
    private readonly onChange: (pending: boolean) => void,
    private readonly timeoutMs = 60_000,
  ) {}

  approve(request: ApprovalRequest, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve(false);
        return;
      }
      const id = randomUUID();
      const stop = () => finish(false);
      const finish = (allow: boolean) => {
        const index = this.queue.findIndex((item) => item.id === id);
        if (index < 0) return;
        this.queue.splice(index, 1);
        signal.removeEventListener('abort', stop);
        resolve(allow);
        this.changed();
      };
      signal.addEventListener('abort', stop, { once: true });
      this.queue.push({ id, request, expiresAt: Date.now() + this.timeoutMs, finish });
      this.changed();
    });
  }

  current(): PendingApproval | undefined {
    const first = this.queue[0];
    if (!first) return undefined;
    const { tool, deviceName, params } = first.request;
    return {
      id: first.id,
      tool,
      deviceName,
      params,
      remainingMs: Math.max(0, first.expiresAt - Date.now()),
      waiting: this.queue.length - 1,
    };
  }

  /** Only the request that is on screen can be answered. Returns false if nothing was done. */
  answer(id: string, allow: boolean): boolean {
    const first = this.queue[0];
    if (first?.id !== id) return false;
    if (allow && Date.now() - (first.shownAt ?? Infinity) < SETTLE_MS) return false;
    first.finish(allow);
    return true;
  }

  private changed(): void {
    const first = this.queue[0];
    if (first) first.shownAt ??= Date.now();
    this.onChange(first !== undefined);
  }
}
