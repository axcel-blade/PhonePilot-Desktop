import { execFile } from 'node:child_process';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface HomePaths {
  root: string;
  config: string;
  /** Port and token for MCP clients: may only call tools. */
  client: string;
  /** Port and token for the owner's tools: STOP, resume and status. */
  admin: string;
  /** The PC's certificate, and its key protected with DPAPI. */
  identity: string;
  phones: string;
  stopMarker: string;
  log: string;
  transfer: string;
}

/**
 * The folder lives in the user profile rather than %LOCALAPPDATA%, because packaged (MSIX) apps see
 * a private copy of AppData and would not find the same files.
 */
export function homePaths(
  root = process.env['PHONEPILOT_HOME'] ?? join(homedir(), '.phonepilot'),
): HomePaths {
  return {
    root,
    config: join(root, 'config.json'),
    client: join(root, 'client.json'),
    admin: join(root, 'admin.json'),
    identity: join(root, 'identity.json'),
    phones: join(root, 'phones.json'),
    stopMarker: join(root, 'STOPPED'),
    log: join(root, 'actions.jsonl'),
    transfer: join(root, 'transfer'),
  };
}

/** Creates the folder and restricts it to the current user. Throws if that is not possible. */
export async function secureHome(paths: HomePaths): Promise<void> {
  await mkdir(paths.root, { recursive: true });
  if (process.platform === 'win32') {
    const system32 = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32');
    const options = { windowsHide: true };
    const whoami = ['/user', '/fo', 'csv', '/nh'];
    const { stdout } = await run(join(system32, 'whoami.exe'), whoami, options);
    const sid = /S-1-[\d-]+/.exec(stdout)?.[0];
    if (!sid) throw new Error('Could not determine the current Windows user ID.');
    const grant = [paths.root, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`];
    await run(join(system32, 'icacls.exe'), grant, options);
  } else {
    await chmod(paths.root, 0o700);
  }
  await mkdir(paths.transfer, { recursive: true });
}

export interface Endpoint {
  port: number;
  token: string;
}

export async function writeEndpoint(file: string, endpoint: Endpoint): Promise<void> {
  // Recreate the file so it always inherits the folder's permissions.
  await rm(file, { force: true });
  await writeFile(file, JSON.stringify(endpoint), { mode: 0o600, flag: 'wx' });
}

export async function readEndpoint(file: string): Promise<Endpoint | undefined> {
  try {
    const value = JSON.parse(await readFile(file, 'utf8')) as Partial<Endpoint>;
    return typeof value.port === 'number' && typeof value.token === 'string'
      ? { port: value.port, token: value.token }
      : undefined;
  } catch {
    return undefined;
  }
}
