import { spawn, type ChildProcess } from 'node:child_process';
import { access } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AdbTarget } from '@phonepilot/core';

const EXE = process.platform === 'win32' ? 'scrcpy.exe' : 'scrcpy';
const BUNDLED = fileURLToPath(new URL(`../../../../tools/scrcpy/${EXE}`, import.meta.url));

/** `shipped` is the copy inside an installed PhonePilot. */
export async function findScrcpy(
  configured: string | undefined,
  shipped = BUNDLED,
): Promise<string | undefined> {
  const onPath = (process.env['PATH'] ?? '').split(delimiter).map((folder) => join(folder, EXE));
  for (const path of configured === undefined ? [shipped, ...onPath] : [configured]) {
    // Never run a program from the current folder by accident.
    if (!isAbsolute(path)) continue;
    const found = await access(path).then(
      () => true,
      () => false,
    );
    if (found) return path;
  }
  return undefined;
}

export function scrcpyArguments(serial: string, name: string): string[] {
  return [
    `--serial=${serial}`,
    `--window-title=${name} - PhonePilot`,
    // The phone keeps its sound, and copied text stays on the phone unless PhonePilot moves it.
    '--no-audio',
    '--no-clipboard-autosync',
  ];
}

/** Runs one scrcpy window per phone. Only the owner can open one: there is no tool for it. */
export class Mirrors {
  private readonly running = new Map<string, ChildProcess>();

  isRunning(id: string): boolean {
    return this.running.has(id);
  }

  /** Resolves once scrcpy has kept running for a moment, or throws with what it said. */
  async start(id: string, name: string, scrcpy: string, target: AdbTarget): Promise<void> {
    if (this.running.has(id)) return;
    const child = spawn(scrcpy, scrcpyArguments(target.serial, name), {
      // The same adb as core. Two different versions would keep stopping each other.
      env: { ...process.env, ADB: target.adbPath },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.running.set(id, child);
    let output = '';
    const collect = (chunk: Buffer) => (output = (output + chunk.toString('utf8')).slice(-4000));
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 4000);
      const ended = () => {
        clearTimeout(timer);
        if (this.running.get(id) === child) this.running.delete(id);
        const reason = /ERROR: (.+)/.exec(output)?.[1];
        // Does nothing when start() has already succeeded.
        reject(new Error(`Mirroring ended. ${reason ?? 'Check that the phone is connected.'}`));
      };
      child.once('error', ended);
      child.once('exit', ended);
    });
  }

  stop(id: string): void {
    this.running.get(id)?.kill();
    this.running.delete(id);
  }

  stopAll(): void {
    for (const id of [...this.running.keys()]) this.stop(id);
  }
}
