import { readFile, rename, writeFile } from 'node:fs/promises';
import { Policy, type PolicyConfig } from './policy.js';

export interface Config extends PolicyConfig {
  port: number;
  adbPath?: string;
  /** For live mirroring in the desktop app. */
  scrcpyPath?: string;
  maxFileBytes: number;
  /** PC side of the USB connection to the Android app. Loopback only. */
  usbPort: number;
  wifiPort: number;
  /** Accept phones over the local network. */
  wifi: boolean;
  /** Accept phones over Bluetooth, through the Windows helper. */
  bluetooth: boolean;
  bluetoothMaxFileBytes: number;
  /** Let the desktop app look for new versions on GitHub, once a day. */
  updates: boolean;
}

const DEFAULTS: Config = {
  port: 47821,
  usbPort: 47822,
  wifiPort: 47823,
  wifi: true,
  bluetooth: true,
  updates: true,
  bluetoothMaxFileBytes: 5 * 1024 * 1024,
  maxFileBytes: 100 * 1024 * 1024,
};

/** Mistakes stop the service from starting, so a typo can never silently weaken a rule. */
export function parseConfig(json: string): Config {
  const raw: unknown = JSON.parse(json);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('The file must contain a JSON object.');
  }
  const config: Config = { ...DEFAULTS };
  for (const [key, value] of Object.entries(raw) as [string, unknown][]) {
    switch (key) {
      case 'wifi':
      case 'bluetooth':
      case 'updates':
        if (typeof value !== 'boolean') throw new Error(`${key} must be true or false.`);
        config[key] = value;
        break;
      case 'port':
      case 'usbPort':
      case 'wifiPort':
        config[key] = integer(key, value, 1024, 65535);
        break;
      case 'maxFileBytes':
      case 'bluetoothMaxFileBytes':
        config[key] = integer(key, value, 1, 2 ** 31);
        break;
      case 'adbPath':
      case 'scrcpyPath':
        if (typeof value !== 'string') throw new Error(`${key} must be text.`);
        config[key] = value;
        break;
      case 'permissions':
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          throw new Error('permissions must be an object.');
        }
        config.permissions = value as Record<string, unknown>;
        break;
      case 'blockedApps':
      case 'allowedApps':
        if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
          throw new Error(`${key} must be a list of package names.`);
        }
        config[key] = value;
        break;
      default:
        throw new Error(`Unknown setting "${key}".`);
    }
  }
  return config;
}

function integer(key: string, value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

export async function loadConfig(file: string): Promise<Config> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULTS };
    throw error;
  }
  try {
    return parseConfig(text.replace(/^﻿/, ''));
  } catch (error) {
    throw new Error(`Invalid settings in ${file}: ${(error as Error).message}`, { cause: error });
  }
}

/** Changes some settings and keeps the others. Nothing is written unless the result is valid. */
export async function saveConfig(
  file: string,
  change: PolicyConfig & Partial<Pick<Config, 'updates'>>,
): Promise<Config> {
  await loadConfig(file); // never write over a file with a mistake in it
  const text = await readFile(file, 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '{}';
    throw error;
  });
  const current = JSON.parse(text.replace(/^\uFEFF/, '')) as object;
  const json = JSON.stringify({ ...current, ...change }, null, 2);
  const config = parseConfig(json);
  new Policy(config); // throws if a rule is not allowed
  await writeFile(`${file}.new`, `${json}\n`, { mode: 0o600 });
  await rename(`${file}.new`, file);
  return config;
}
