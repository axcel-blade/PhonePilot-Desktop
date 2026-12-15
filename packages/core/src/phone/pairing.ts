import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';

export interface PairedPhone {
  id: string;
  name: string;
  /** Fingerprint of the phone's certificate, whose key never leaves Android Keystore. */
  fingerprint: string;
  pairedAt: string;
}

/** A short ID made from the fingerprint. The Android app computes the same one. */
export function phoneId(fingerprint: string): string {
  return `phone-${Buffer.from(fingerprint, 'base64url').subarray(0, 8).toString('hex')}`;
}

/** Remembers paired phones in a JSON file, or only in memory when no file is given. */
export class PhoneStore {
  private phones: PairedPhone[] = [];

  constructor(private readonly file?: string) {}

  async load(): Promise<this> {
    if (this.file === undefined) return this;
    try {
      this.phones = JSON.parse(await readFile(this.file, 'utf8')) as PairedPhone[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new Error(`Cannot read ${this.file}. Delete it and pair your phones again.`, {
          cause: error,
        });
      }
    }
    return this;
  }

  list(): readonly PairedPhone[] {
    return this.phones;
  }

  find(fingerprint: string): PairedPhone | undefined {
    return this.phones.find((phone) => phone.fingerprint === fingerprint);
  }

  async add(fingerprint: string, name: string): Promise<PairedPhone> {
    const id = phoneId(fingerprint);
    const phone = { id, name, fingerprint, pairedAt: new Date().toISOString() };
    await this.save([...this.phones.filter((other) => other.id !== id), phone]);
    return phone;
  }

  async remove(id: string): Promise<boolean> {
    const rest = this.phones.filter((phone) => phone.id !== id);
    if (rest.length === this.phones.length) return false;
    // Forget the phone straight away, even if the file cannot be written.
    this.phones = rest;
    await this.save(rest);
    return true;
  }

  private async save(phones: PairedPhone[]): Promise<void> {
    if (this.file !== undefined) {
      await writeFile(`${this.file}.new`, JSON.stringify(phones, null, 2), { mode: 0o600 });
      await rename(`${this.file}.new`, this.file);
    }
    this.phones = phones;
  }
}

export type PairingState = { state: 'idle' | 'waiting' } | { state: 'paired'; phone: PairedPhone };

const sha256 = (text: string) => createHash('sha256').update(text).digest();

/** Holds the one secret that is currently valid. It works once, and only for a short time. */
export class Pairing {
  private open: { hash: Buffer; expiresAt: number } | undefined;
  private last: PairedPhone | undefined;

  constructor(
    private readonly store: PhoneStore,
    private readonly lifetimeMs = 120_000,
  ) {}

  begin(): { secret: string; expiresInMs: number } {
    const secret = randomBytes(32).toString('base64url');
    this.open = { hash: sha256(secret), expiresAt: Date.now() + this.lifetimeMs };
    this.last = undefined;
    return { secret, expiresInMs: this.lifetimeMs };
  }

  cancel(): void {
    this.open = undefined;
  }

  get waiting(): boolean {
    return this.open !== undefined && Date.now() < this.open.expiresAt;
  }

  get state(): PairingState {
    if (this.last) return { state: 'paired', phone: this.last };
    return { state: this.waiting ? 'waiting' : 'idle' };
  }

  /** Returns undefined if the secret is wrong, used or too old. */
  async claim(secret: string, fingerprint: string, name: string): Promise<PairedPhone | undefined> {
    if (!this.open || !this.waiting || !timingSafeEqual(this.open.hash, sha256(secret))) {
      return undefined;
    }
    this.open = undefined; // used up, before anything can go wrong
    this.last = await this.store.add(fingerprint, name);
    return this.last;
  }
}
