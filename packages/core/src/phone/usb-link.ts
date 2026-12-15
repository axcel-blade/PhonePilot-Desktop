import type { AdbClient } from '../adb/client.js';
import { parseDevices } from '../adb/parse.js';

/** The port the app connects to on the phone itself. adb carries it to the PC. */
export const PHONE_USB_PORT = 47822;

/** Keeps "adb reverse" set up for every phone on USB, so its app can reach this PC. */
export class UsbLink {
  /** adb's transport_id changes on every plug-in, which is when the rule has to be set again. */
  private readonly ready = new Map<string, string>();
  private timer: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(
    private readonly adb: AdbClient,
    private readonly pcPort: number,
    private readonly wanted: () => boolean,
    private readonly intervalMs = 3000,
  ) {}

  start(): void {
    const loop = async () => {
      if (this.wanted()) await this.refresh().catch(() => undefined);
      // close() can be called while refresh() is running.
      if (!this.closed) this.timer = setTimeout(() => void loop(), this.intervalMs);
    };
    void loop();
  }

  async refresh(): Promise<void> {
    const signal = AbortSignal.timeout(10_000);
    const { stdout } = await this.adb.adb(['devices', '-l'], signal);
    const present = new Set<string>();
    for (const { serial, state, transport, connectionId } of parseDevices(stdout.toString())) {
      if (state !== 'ready' || transport !== 'usb') continue;
      present.add(serial);
      if (this.ready.get(serial) === connectionId) continue;
      const rule = ['reverse', `tcp:${PHONE_USB_PORT}`, `tcp:${this.pcPort}`];
      const result = await this.adb.on(serial, rule, signal);
      if (result.code === 0) this.ready.set(serial, connectionId);
    }
    for (const serial of this.ready.keys()) if (!present.has(serial)) this.ready.delete(serial);
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    const signal = AbortSignal.timeout(3000);
    await Promise.allSettled(
      [...this.ready.keys()].map((serial) =>
        this.adb.on(serial, ['reverse', '--remove', `tcp:${PHONE_USB_PORT}`], signal),
      ),
    );
  }
}
