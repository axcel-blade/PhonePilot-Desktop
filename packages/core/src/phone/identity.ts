import { execFile } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generate } from 'selfsigned';

/** The PC's certificate and private key, both as PEM. */
export interface Identity {
  cert: string;
  key: string;
}

/** Protects the private key on disk. */
export interface KeyProtector {
  protect(secret: string): Promise<string>;
  unprotect(stored: string): Promise<string>;
}

/** SHA-256 of a DER certificate, base64url. This is what each side pins. */
export function certFingerprint(der: Buffer): string {
  return createHash('sha256').update(der).digest('base64url');
}

export function identityFingerprint(identity: Identity): string {
  return certFingerprint(new X509Certificate(identity.cert).raw);
}

export async function createIdentity(commonName = 'PhonePilot PC'): Promise<Identity> {
  // The certificate is pinned, not checked against a date or an authority, so it lives long.
  const notAfterDate = new Date();
  notAfterDate.setFullYear(notAfterDate.getFullYear() + 30);
  const { cert, private: key } = await generate([{ name: 'commonName', value: commonName }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    notAfterDate,
  });
  return { cert, key };
}

export async function loadIdentity(file: string, protector: KeyProtector): Promise<Identity> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const identity = await createIdentity();
    const stored = { cert: identity.cert, protectedKey: await protector.protect(identity.key) };
    await writeFile(file, JSON.stringify(stored), { mode: 0o600, flag: 'wx' });
    return identity;
  }
  try {
    const stored = JSON.parse(text) as { cert: string; protectedKey: string };
    return { cert: stored.cert, key: await protector.unprotect(stored.protectedKey) };
  } catch (error) {
    throw new Error(
      `The PC's key in ${file} cannot be read by this Windows user. Delete that file and pair your phones again.`,
      { cause: error },
    );
  }
}

/** Windows DPAPI: only the same Windows user on the same PC can read the key back. */
export const dpapi: KeyProtector = {
  protect: async (secret) => runDpapi('Protect', Buffer.from(secret).toString('base64')),
  unprotect: async (stored) =>
    Buffer.from(await runDpapi('Unprotect', stored), 'base64').toString('utf8'),
};

function runDpapi(operation: 'Protect' | 'Unprotect', input: string): Promise<string> {
  if (process.platform !== 'win32') {
    return Promise.reject(new Error('Pairing phones needs Windows, which protects the key.'));
  }
  // The script is fixed. The secret goes through stdin, so it never shows up in a process list.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
    `$out = [Security.Cryptography.ProtectedData]::${operation}($bytes, $null, 'CurrentUser')`,
    '[Console]::Out.Write([Convert]::ToBase64String($out))',
  ].join('; ');
  const exe = join(
    process.env['SystemRoot'] ?? 'C:\\Windows',
    'System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  );
  return new Promise((resolve, reject) => {
    const child = execFile(
      exe,
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 30_000 },
      (error, stdout) => {
        if (error) reject(new Error('Windows could not protect or read the key.'));
        else resolve(stdout.trim());
      },
    );
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input);
  });
}
