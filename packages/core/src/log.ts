import { appendFile, readFile, rename, stat } from 'node:fs/promises';
import type { ErrorCode, JsonObject, ToolName } from '@phonepilot/protocol';

export interface LogEntry {
  time: string;
  tool: string;
  deviceId?: string;
  transport?: string;
  params: JsonObject;
  outcome: 'ok' | ErrorCode;
  ms: number;
}

/** Only fields listed here are ever logged. Everything else is dropped. */
const SAFE_FIELDS: Partial<Record<ToolName, string[]>> = {
  tap: ['elementId', 'x', 'y'],
  swipe: ['x1', 'y1', 'x2', 'y2', 'durationMs'],
  press_key: ['key'],
  open_app: ['package'],
  pull_file: ['remotePath'],
  push_file: ['localName', 'remotePath'],
  delete_file: ['remotePath'],
  install_app: ['localName'],
  make_call: ['to'],
  send_sms: ['to'],
};
/** Private fields for which only the length is logged. */
const LENGTH_ONLY: Partial<Record<ToolName, string>> = {
  type_text: 'text',
  set_clipboard: 'text',
  send_sms: 'body',
};

export function redactParams(tool: ToolName, params: JsonObject): JsonObject {
  const safe: JsonObject = {};
  for (const field of SAFE_FIELDS[tool] ?? []) {
    if (params[field] !== undefined) safe[field] = params[field];
  }
  const secret = LENGTH_ONLY[tool];
  if (secret) safe[`${secret}Length`] = (params[secret] as string).length;
  return safe;
}

export interface ActionLog {
  write(entry: LogEntry): Promise<void>;
}

export class FileLog implements ActionLog {
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly maxBytes = 5 * 1024 * 1024,
  ) {}

  write(entry: LogEntry): Promise<void> {
    const next = this.queue.then(async () => {
      const size = await stat(this.file).then(
        (info) => info.size,
        () => 0,
      );
      if (size > this.maxBytes) await rename(this.file, `${this.file}.1`);
      await appendFile(this.file, `${JSON.stringify(entry)}\n`);
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  async search(query = '', limit = 50): Promise<LogEntry[]> {
    const parts = await Promise.all(
      [`${this.file}.1`, this.file].map((file) => readFile(file, 'utf8').catch(() => '')),
    );
    const needle = query.toLowerCase();
    return parts
      .join('')
      .split('\n')
      .filter((line) => line !== '' && line.toLowerCase().includes(needle))
      .slice(-limit)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as LogEntry];
        } catch {
          return [];
        }
      });
  }
}
