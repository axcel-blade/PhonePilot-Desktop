import { spawn } from 'node:child_process';
import { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';

/** Identifies PhonePilot among the PC's Bluetooth services. The Android app uses the same one. */
export const BLUETOOTH_SERVICE = '6f1c4d4e-7c0b-4a53-9b57-2f6d8c1e9a30';

/** Where the helper is after "pnpm build:bluetooth". An installed PhonePilot has its own. */
export const BLUETOOTH_HELPER = fileURLToPath(
  new URL(
    '../../../../helpers/bluetooth-win/bin/Release/phonepilot-bluetooth.exe',
    import.meta.url,
  ),
);

/** The same numbers as FrameType in helpers/bluetooth-win/Frames.cs. */
const Frame = { Status: 0, Opened: 1, Data: 2, Closed: 3, Written: 4 } as const;
const HEADER = 9;
const MAX_PAYLOAD = 64 * 1024;
/** Small pieces, so cancelling and keep-alives are not stuck behind a lot of queued data. */
const WRITE_SIZE = 16 * 1024;

/** The parts of a child process that are used, so tests can replace it. */
export interface HelperProcess {
  stdin: NodeJS.WritableStream;
  stdout: NodeJS.ReadableStream;
  kill(): unknown;
  onExit(handler: () => void): void;
}

export type BluetoothStatus =
  { state: 'ready'; address: string } | { state: 'off' | 'unsupported'; message?: string };

export interface BluetoothEvents {
  onStatus(status: BluetoothStatus): void;
  /** Bytes from a phone that has not proved anything yet. */
  onConnection(stream: Duplex): void;
}

/** One Bluetooth connection, carried by the helper. */
class HelperStream extends Duplex {
  private written: (() => void) | undefined;

  constructor(
    private readonly sendPart: (data: Buffer) => void,
    private readonly hangUp: () => void,
  ) {
    super();
  }

  override _read(): void {
    // Data is pushed when it arrives. Bluetooth is far slower than anything that reads it.
  }

  override _write(chunk: Buffer, _encoding: string, done: (error?: Error | null) => void): void {
    const next = (offset: number): void => {
      if (offset >= chunk.length) {
        done();
        return;
      }
      const end = offset + WRITE_SIZE;
      this.written = () => next(end);
      this.sendPart(chunk.subarray(offset, end));
    };
    next(0);
  }

  override _destroy(error: Error | null, done: (error: Error | null) => void): void {
    this.written = undefined;
    this.hangUp();
    done(error);
  }

  wrote(): void {
    const next = this.written;
    this.written = undefined;
    next?.();
  }
}

/** Runs the Windows Bluetooth helper, and starts it again if it ever stops. */
export class BluetoothLink {
  private helper: HelperProcess | undefined;
  private readonly streams = new Map<number, HelperStream>();
  private timer: NodeJS.Timeout | undefined;
  private closed = false;
  private lastMessage = '';

  constructor(
    private readonly events: BluetoothEvents,
    private readonly launch: () => HelperProcess = () => launchHelper(BLUETOOTH_HELPER),
    private readonly restartMs = 10_000,
  ) {}

  start(): void {
    const helper = this.launch();
    this.helper = helper;
    let pending: Buffer = Buffer.alloc(0);
    helper.stdin.on('error', () => undefined); // its exit is handled below
    helper.stdout.on('data', (chunk: Buffer) => {
      pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= HEADER) {
        const length = pending.readUInt32BE(5);
        if (length > MAX_PAYLOAD) {
          helper.kill();
          return;
        }
        if (pending.length < HEADER + length) return;
        const type = pending.readUInt8(0);
        this.receive(type, pending.readUInt32BE(1), pending.subarray(HEADER, HEADER + length));
        pending = pending.subarray(HEADER + length);
      }
    });
    helper.onExit(() => {
      if (this.helper !== helper) return;
      this.helper = undefined;
      for (const stream of [...this.streams.values()]) stream.destroy();
      if (this.closed) return;
      this.report({ state: 'off', message: 'The Bluetooth helper stopped. Trying again.' });
      this.timer = setTimeout(() => this.start(), this.restartMs);
    });
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    for (const stream of [...this.streams.values()]) stream.destroy();
    // The helper ends by itself when this pipe closes.
    this.helper?.stdin.end();
  }

  private receive(type: number, id: number, payload: Buffer): void {
    const stream = this.streams.get(id);
    switch (type) {
      case Frame.Status:
        this.report(JSON.parse(payload.toString('utf8')) as BluetoothStatus);
        return;
      case Frame.Opened: {
        const opened = new HelperStream(
          (data) => this.send(Frame.Data, id, data),
          () => {
            if (this.streams.delete(id)) this.send(Frame.Closed, id);
          },
        );
        this.streams.set(id, opened);
        this.events.onConnection(opened);
        return;
      }
      case Frame.Data:
        stream?.push(Buffer.from(payload));
        return;
      case Frame.Written:
        stream?.wrote();
        return;
      case Frame.Closed:
        this.streams.delete(id);
        stream?.destroy();
    }
  }

  private report(status: BluetoothStatus): void {
    const text = JSON.stringify(status);
    if (text === this.lastMessage) return;
    this.lastMessage = text;
    this.events.onStatus(status);
  }

  private send(type: number, id: number, payload: Buffer = Buffer.alloc(0)): void {
    const frame = Buffer.allocUnsafe(HEADER + payload.length);
    frame.writeUInt8(type, 0);
    frame.writeUInt32BE(id, 1);
    frame.writeUInt32BE(payload.length, 5);
    payload.copy(frame, HEADER);
    this.helper?.stdin.write(frame);
  }
}

export function launchHelper(path: string): HelperProcess {
  const child = spawn(path, [BLUETOOTH_SERVICE], {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  });
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    kill: () => child.kill(),
    onExit: (handler) => {
      child.once('exit', handler);
      child.once('error', handler); // it could not be started
    },
  };
}
