import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { PhonePilotError } from '@phonepilot/protocol';

export interface AdbOutput {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/** Runs adb with an argument list. Replaced by a fake in tests. */
export type AdbRunner = (args: string[], signal: AbortSignal) => Promise<AdbOutput>;

export function adbRunner(adbPath: string): AdbRunner {
  return (args, signal) =>
    new Promise((resolve, reject) => {
      const options = {
        signal,
        encoding: 'buffer',
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      } as const;
      execFile(adbPath, args, options, (error, stdout, stderr) => {
        const failure: Error | null = error;
        if (failure && typeof error?.code !== 'number') {
          reject(failure); // aborted, or adb could not be started
          return;
        }
        resolve({ code: Number(error?.code ?? 0), stdout, stderr: stderr.toString('utf8') });
      });
    });
}

/**
 * An adb that is already installed comes before the one that ships with PhonePilot, because two
 * different versions keep stopping each other.
 */
export async function findAdb(configured: string | undefined, bundled?: string): Promise<string> {
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const env = process.env;
  const sdk = [env['ANDROID_HOME'], env['ANDROID_SDK_ROOT']];
  if (env['LOCALAPPDATA']) sdk.push(join(env['LOCALAPPDATA'], 'Android', 'Sdk'));
  const candidates =
    configured === undefined
      ? [
          ...sdk.flatMap((dir) => (dir ? [join(dir, 'platform-tools', exe)] : [])),
          ...(env['PATH'] ?? '').split(delimiter).map((dir) => join(dir, exe)),
          ...(bundled === undefined ? [] : [bundled]),
        ]
      : [configured];
  for (const path of candidates) {
    // Never run an adb from the current folder by accident.
    if (!isAbsolute(path)) continue;
    const found = await access(path).then(
      () => true,
      () => false,
    );
    if (found) return path;
  }
  throw new Error(
    configured === undefined
      ? 'adb was not found. Install Android SDK Platform-Tools, or set adbPath in config.json.'
      : `adbPath in config.json does not point to a file: ${configured}`,
  );
}

/**
 * Quotes one argument for the phone's shell. `adb shell` always joins its arguments and passes them
 * to a shell on the phone, so this is the only place where a command line is ever put together.
 */
export function quoteForPhone(argument: string): string {
  if (/[\u0000-\u001f\u007f]/.test(argument)) {
    throw new PhonePilotError('invalid_request', 'Control characters are not allowed here.');
  }
  return `'${argument.replaceAll("'", `'\\''`)}'`;
}

export class AdbClient {
  constructor(private readonly runner: AdbRunner) {}

  /** Runs an adb command that does not use the phone's shell. */
  async adb(args: string[], signal: AbortSignal): Promise<AdbOutput> {
    const output = await this.runner(args, signal);
    if (output.code !== 0) throwIfDisconnected(output.stderr);
    return output;
  }

  on(serial: string, args: string[], signal: AbortSignal): Promise<AdbOutput> {
    return this.adb(['-s', serial, ...args], signal);
  }

  /** Runs one program on the phone. Returns its exit code rather than throwing. */
  async shell(
    serial: string,
    command: readonly [string, ...string[]],
    signal: AbortSignal,
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    const output = await this.on(serial, ['shell', command.map(quoteForPhone).join(' ')], signal);
    return { ...output, stdout: output.stdout.toString('utf8').replaceAll('\r\n', '\n') };
  }
}

function throwIfDisconnected(stderr: string): void {
  if (/unauthorized/i.test(stderr)) {
    throw new PhonePilotError(
      'device_not_ready',
      'The phone has not authorised this PC.',
      'Unlock the phone and accept the "Allow USB debugging?" prompt.',
    );
  }
  if (
    /^(adb: |adb\.exe: |error: )*(error: )?(device ('.*' )?(not found|offline)|closed|no devices|protocol fault|connection reset)/im.test(
      stderr,
    )
  ) {
    throw new PhonePilotError(
      'connection_lost',
      'The connection to the phone was lost.',
      'Reconnect the phone and check its state before trying again.',
    );
  }
}
