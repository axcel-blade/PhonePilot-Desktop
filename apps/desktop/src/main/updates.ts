import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { UpdateState } from '../shared/api.js';

const REPOSITORY = 'axcel-blade/PhonePilot-Desktop';
const LATEST = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_BYTES = 1024 ** 3;
/** How long GitHub may stay silent before a check or download is given up. */
const SILENCE_MS = 60_000;

export interface Release {
  version: string;
  url: string;
  size: number;
  sha256: string;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

interface Options {
  version: string;
  /** False when run from source: there is no installed program to replace. */
  canInstall: boolean;
  automatic: boolean;
  /** Only used for the downloaded installer. Emptied before and after. */
  folder: string;
  fetch: Fetch;
  /** Tells the owner about a new version, once for each. */
  onFound: (version: string) => void;
  launch?: (installer: string) => Promise<void>;
}

function numbers(version: string): number[] | undefined {
  const found = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(version);
  return found?.slice(1).map(Number);
}

export function isNewer(version: string, than: string): boolean {
  const [a, b] = [numbers(version), numbers(than)];
  if (!a || !b) return false;
  const index = a.findIndex((part, at) => part !== b[at]);
  return index >= 0 && (a[index] ?? 0) > (b[index] ?? 0);
}

/** Accepts only an installer that belongs to this exact release of this repository. */
export function parseRelease(raw: unknown): Release {
  const { tag_name: tag, assets } = (raw ?? {}) as { tag_name?: unknown; assets?: unknown };
  if (typeof tag !== 'string' || !numbers(tag) || !Array.isArray(assets)) {
    throw new Error('GitHub sent an answer that PhonePilot does not understand.');
  }
  const version = tag.replace(/^v/, '');
  const name = `PhonePilot-Setup-${version}.exe`;
  const url = `https://github.com/${REPOSITORY}/releases/download/${tag}/${name}`;
  const asset = (assets as Record<string, unknown>[]).find((item) => item['name'] === name);
  const size = asset?.['size'];
  const sha256 = /^sha256:([0-9a-f]{64})$/.exec(String(asset?.['digest']))?.[1];
  if (
    asset?.['browser_download_url'] !== url ||
    typeof size !== 'number' ||
    !(size > 0 && size <= MAX_BYTES) ||
    sha256 === undefined
  ) {
    throw new Error(`Version ${version} has no installer that PhonePilot can check.`);
  }
  return { version, url, size, sha256 };
}

export function releasePage(version: string): string {
  return `https://github.com/${REPOSITORY}/releases/tag/v${version}`;
}

/** Looks for new versions on GitHub. Nothing is downloaded or installed unless the owner asks. */
export class Updates {
  #release: Release | undefined;
  #activity: UpdateState['activity'] = 'idle';
  #percent = 0;
  #problem: string | undefined;
  #checkedAt: number | undefined;
  #triedAt = 0;
  #told: string | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  readonly #options: Options;
  automatic: boolean;

  constructor(options: Options) {
    this.#options = options;
    this.automatic = options.automatic;
  }

  get state(): UpdateState {
    return {
      version: this.#options.version,
      canInstall: this.#options.canInstall,
      automatic: this.automatic,
      activity: this.#activity,
      percent: this.#percent,
      ...(this.#release ? { available: this.#release.version } : {}),
      ...(this.#checkedAt === undefined ? {} : { checkedAt: this.#checkedAt }),
      ...(this.#problem === undefined ? {} : { problem: this.#problem }),
    };
  }

  /** Checks now and then once a day, for as long as the owner leaves it on. */
  start(): void {
    void this.#clean();
    const tick = () => {
      if (this.automatic && Date.now() - this.#triedAt >= DAY_MS) void this.check();
    };
    tick();
    // Every hour, because a PC that slept does not notice how long it was.
    this.#timer = setInterval(tick, DAY_MS / 24);
  }

  stop(): void {
    clearInterval(this.#timer);
  }

  async check(): Promise<void> {
    if (this.#activity !== 'idle') return;
    this.#activity = 'checking';
    this.#problem = undefined;
    this.#triedAt = Date.now();
    try {
      const response = await this.#options.fetch(LATEST, {
        headers: { accept: 'application/vnd.github+json' },
        credentials: 'omit',
        signal: AbortSignal.timeout(SILENCE_MS),
      });
      if (!response.ok) {
        throw new Error(
          response.status === 403 || response.status === 429
            ? 'GitHub gets too many requests from your network. Try again in an hour.'
            : `GitHub answered with error ${response.status}. Try again later.`,
        );
      }
      const release = parseRelease(await response.json());
      this.#release = isNewer(release.version, this.#options.version) ? release : undefined;
      this.#checkedAt = Date.now();
      if (this.#release && this.#told !== release.version) {
        this.#told = release.version;
        this.#options.onFound(release.version);
      }
    } catch (error) {
      this.#problem = `Could not check for updates. ${explain(error)}`;
    } finally {
      this.#activity = 'idle';
    }
  }

  /** Downloads the installer, checks it and starts it. The installer then closes PhonePilot. */
  async install(): Promise<void> {
    const release = this.#release;
    if (this.#activity !== 'idle') return;
    if (!release || !this.#options.canInstall) throw new Error('There is nothing to install.');
    this.#activity = 'downloading';
    this.#percent = 0;
    this.#problem = undefined;
    try {
      const installer = await this.#download(release);
      this.#activity = 'installing';
      await (this.#options.launch ?? launchInstaller)(installer);
      // It stays like this until the installer closes PhonePilot. If it does not, allow another try.
      setTimeout(() => (this.#activity = 'idle'), 2 * SILENCE_MS).unref();
    } catch (error) {
      this.#activity = 'idle';
      this.#problem = `Could not update. ${explain(error)}`;
      await this.#clean();
    }
  }

  async #download({ url, size, sha256, version }: Release): Promise<string> {
    const { folder } = this.#options;
    await this.#clean();
    await mkdir(folder, { recursive: true });
    const path = join(folder, `PhonePilot-Setup-${version}.exe`);
    const abort = new AbortController();
    let silence = setTimeout(() => abort.abort(), SILENCE_MS);
    const file = await open(path, 'wx');
    try {
      const response = await this.#options.fetch(url, {
        credentials: 'omit',
        signal: abort.signal,
      });
      if (!response.ok || !response.body) {
        throw new Error(`GitHub answered with error ${response.status}. Try again later.`);
      }
      const hash = createHash('sha256');
      let received = 0;
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(silence);
        silence = setTimeout(() => abort.abort(), SILENCE_MS);
        received += chunk.length;
        if (received > size) break;
        hash.update(chunk);
        await file.writeFile(chunk);
        this.#percent = Math.floor((received / size) * 100);
      }
      if (received !== size || hash.digest('hex') !== sha256) {
        throw new Error('The download is damaged or was changed, so it was deleted. Try again.');
      }
    } finally {
      clearTimeout(silence);
      await file.close();
    }
    return path;
  }

  async #clean(): Promise<void> {
    // Right after an update, its installer may still be closing. The next start removes it.
    await rm(this.#options.folder, { recursive: true, force: true }).catch(() => undefined);
  }
}

function explain(error: unknown): string {
  const { name, message } = error as Error;
  if (name === 'AbortError' || name === 'TimeoutError') return 'GitHub did not answer in time.';
  // What Electron and Node.js say without a connection.
  if (/net::|fetch failed/.test(message)) return 'Check your internet connection.';
  return message;
}

/** Shows its progress, asks nothing and opens PhonePilot again. See scripts/installer.iss. */
async function launchInstaller(installer: string): Promise<void> {
  const child = spawn(installer, ['/SILENT', '/NORESTART', '/UPDATE=yes'], {
    detached: true,
    stdio: 'ignore',
  });
  await once(child, 'spawn');
  child.unref();
}
