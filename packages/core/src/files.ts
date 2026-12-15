import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, extname, join, posix } from 'node:path';
import { PhonePilotError } from '@phonepilot/protocol';

/** Allows only paths in shared storage, and never other apps' private folders in Android/. */
export function checkRemotePath(path: string): string {
  const bad = (why: string) =>
    new PhonePilotError('invalid_request', `That phone path is not allowed: ${why}.`);
  // Shared storage ignores case and some invisible characters, so reject those outright.
  if (/[\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(path)) {
    throw bad('it contains invisible characters');
  }
  const normal = posix.normalize(path);
  if (!normal.startsWith('/sdcard/') || normal === '/sdcard/') {
    throw bad('it must be inside /sdcard/');
  }
  if (normal.endsWith('/')) throw bad('it must include a file name');
  const top = normal.split('/')[2] ?? '';
  if (top.normalize('NFKC').toLowerCase().trim() === 'android') {
    throw bad("/sdcard/Android holds other apps' data");
  }
  return normal;
}

/** Resolves a file in the transfer folder and refuses links that lead out of it. */
export async function resolveOutgoing(
  transferDir: string,
  name: string,
  maxBytes: number,
): Promise<string> {
  const path = join(transferDir, name);
  const info = await lstat(path).catch(() => undefined);
  if (!info?.isFile() || dirname(await realpath(path)) !== (await realpath(transferDir))) {
    throw new PhonePilotError(
      'not_found',
      `"${name}" is not a file in the PhonePilot transfer folder.`,
      `Copy the file into ${transferDir} first.`,
    );
  }
  assertSize(info.size, maxBytes);
  return path;
}

export function assertSize(size: number, maxBytes: number): void {
  if (size > maxBytes) {
    throw new PhonePilotError(
      'too_large',
      `The file is ${size} bytes; the limit is ${maxBytes}.`,
      'Raise maxFileBytes in config.json if you need larger files.',
    );
  }
}

/** Reserves a new, safely named file in the transfer folder. */
export async function reserveIncoming(transferDir: string, remotePath: string): Promise<string> {
  let name = posix
    .basename(remotePath)
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
    .slice(0, 150)
    .replace(/[. ]+$/, '');
  if (!name || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) name = `_${name}`;
  const extension = extname(name);
  const stem = name.slice(0, name.length - extension.length);
  for (let n = 0; n < 1000; n++) {
    const path = join(transferDir, n === 0 ? name : `${stem} (${n})${extension}`);
    try {
      await (await open(path, 'wx')).close();
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new PhonePilotError(
    'action_failed',
    'Too many files with that name in the transfer folder.',
    `Clean up ${transferDir}.`,
  );
}
