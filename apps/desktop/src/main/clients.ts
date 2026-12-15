import { existsSync, readdirSync } from 'node:fs';
import { copyFile, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import type { McpServer } from '@phonepilot/core';
import type { AiClient } from '../shared/api.js';

const NAME = 'phonepilot';

export interface Places {
  home: string;
  /** %APPDATA% */
  roaming: string;
  /** %LOCALAPPDATA% */
  local: string;
  programFiles: string;
  /** %PATH% */
  path: string;
}

interface Client {
  id: string;
  name: string;
  /** Any one of these shows that the app is on this PC. */
  installed: string[];
  file: string;
  format: Format;
}

type Status = 'connected' | 'outdated' | 'disconnected';
interface Format {
  status(text: string, server: McpServer): Status;
  add(text: string, server: McpServer): string;
  remove(text: string): string;
}

/** Finds AI apps on this PC, and adds PhonePilot to their settings when the owner asks. */
export class AiClients {
  constructor(
    private readonly places: Places,
    private readonly server: McpServer,
  ) {}

  list(): Promise<AiClient[]> {
    const installed = this.all().filter((client) =>
      client.installed.some((file) => existsSync(file)),
    );
    return Promise.all(
      installed.map(async ({ id, name, file, format }): Promise<AiClient> => {
        try {
          return { id, name, file, status: format.status(await read(file), this.server) };
        } catch (error) {
          return { id, name, file, status: 'problem', problem: (error as Error).message };
        }
      }),
    );
  }

  connect(id: string): Promise<void> {
    const { file, format } = this.find(id);
    return change(file, (text) => format.add(text, this.server));
  }

  disconnect(id: string): Promise<void> {
    const { file, format } = this.find(id);
    return change(file, (text) => format.remove(text));
  }

  private find(id: string): Client {
    const client = this.all().find((item) => item.id === id);
    if (!client) throw new Error('Unknown AI app.');
    return client;
  }

  private all(): Client[] {
    const { home, roaming, local, programFiles, path } = this.places;
    const command = (name: string) =>
      [...path.split(delimiter), join(home, '.local', 'bin'), join(roaming, 'npm')]
        .filter((folder) => folder !== '')
        .flatMap((folder) => [join(folder, `${name}.exe`), join(folder, `${name}.cmd`)]);
    const program = (folder: string, exe: string) => [
      join(local, 'Programs', folder, exe),
      join(programFiles, folder, exe),
    ];
    const claude = storeApps(local, 'Claude_');
    // Windows gives the Store version of Claude its own copy of %APPDATA%.
    const claudeSettings = claude
      .map((folder) => join(folder, 'LocalCache', 'Roaming', 'Claude'))
      .find((folder) => existsSync(folder));
    return [
      {
        id: 'claude',
        name: 'Claude',
        installed: [...claude, join(local, 'AnthropicClaude', 'claude.exe')],
        file: join(claudeSettings ?? join(roaming, 'Claude'), 'claude_desktop_config.json'),
        format: json('mcpServers'),
      },
      {
        id: 'claude-code',
        name: 'Claude Code',
        installed: command('claude'),
        file: join(home, '.claude.json'),
        format: json('mcpServers', { type: 'stdio' }),
      },
      {
        id: 'codex',
        name: 'Codex',
        installed: [...command('codex'), ...storeApps(local, 'OpenAI.Codex_')],
        file: join(home, '.codex', 'config.toml'),
        format: toml,
      },
      {
        id: 'cursor',
        name: 'Cursor',
        installed: program('cursor', 'Cursor.exe'),
        file: join(home, '.cursor', 'mcp.json'),
        format: json('mcpServers'),
      },
      {
        id: 'vscode',
        name: 'VS Code',
        installed: program('Microsoft VS Code', 'Code.exe'),
        file: join(roaming, 'Code', 'User', 'mcp.json'),
        format: json('servers', { type: 'stdio' }),
      },
      {
        id: 'windsurf',
        name: 'Windsurf',
        installed: program('Windsurf', 'Windsurf.exe'),
        file: join(home, '.codeium', 'windsurf', 'mcp_config.json'),
        format: json('mcpServers'),
      },
      {
        id: 'gemini',
        name: 'Gemini CLI',
        installed: command('gemini'),
        file: join(home, '.gemini', 'settings.json'),
        format: json('mcpServers'),
      },
      {
        id: 'lmstudio',
        name: 'LM Studio',
        installed: [
          ...program('LM Studio', 'LM Studio.exe'),
          join(home, '.lmstudio', 'bin', 'lms.exe'),
        ],
        file: join(home, '.lmstudio', 'mcp.json'),
        format: json('mcpServers'),
      },
    ];
  }
}

function storeApps(local: string, prefix: string): string[] {
  const packages = join(local, 'Packages');
  try {
    return readdirSync(packages)
      .filter((name) => name.startsWith(prefix))
      .map((name) => join(packages, name));
  } catch {
    return [];
  }
}

async function read(file: string): Promise<string> {
  try {
    return (await readFile(file, 'utf8')).replace(/^\uFEFF/, '');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

/** Keeps a copy of the old file, and never leaves a half-written one. */
async function change(link: string, edit: (text: string) => string): Promise<void> {
  // Some people keep their settings elsewhere and link to them.
  const file = await realpath(link).catch(() => link);
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = await read(file);
    const after = edit(before);
    if (after === before) return;
    await mkdir(dirname(file), { recursive: true });
    const draft = `${file}.phonepilot-new`;
    await writeFile(draft, after, { mode: 0o600 });
    // The AI app may save its settings at the same moment. Its changes must not get lost.
    if ((await read(file)) !== before) continue;
    if (existsSync(file)) await copyFile(file, `${file}.before-phonepilot`);
    await rename(draft, file);
    return;
  }
  await rm(`${file}.phonepilot-new`, { force: true });
  throw new Error('The AI app keeps changing its settings. Close it and try again.');
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function json(key: string, extra: Json = {}): Format {
  const parse = (text: string) => {
    let root: unknown;
    try {
      root = text.trim() === '' ? {} : JSON.parse(text);
    } catch {
      throw new Error(
        'Its settings contain comments or a mistake, so PhonePilot does not change them. Add PhonePilot by hand.',
      );
    }
    const servers = isObject(root) ? (root[key] ?? {}) : undefined;
    if (!isObject(root) || !isObject(servers)) {
      throw new Error('Its settings look different than expected. Add PhonePilot by hand.');
    }
    return { root, servers };
  };
  const print = (text: string, root: Json) => {
    const indent = /^\s*\{\r?\n([ \t]+)/.exec(text)?.[1] ?? 2;
    const result = `${JSON.stringify(root, null, indent)}\n`;
    return text.includes('\r\n') ? result.replaceAll('\n', '\r\n') : result;
  };
  return {
    status(text, server) {
      const entry = parse(text).servers[NAME];
      if (entry === undefined) return 'disconnected';
      if (!isObject(entry)) return 'outdated';
      const env = isObject(entry['env']) ? entry['env'] : {};
      const same =
        entry['command'] === server.command &&
        JSON.stringify(entry['args']) === JSON.stringify(server.args) &&
        Object.entries(server.env ?? {}).every(([name, value]) => env[name] === value);
      return same ? 'connected' : 'outdated';
    },
    add(text, server) {
      const { root, servers } = parse(text);
      return print(text, { ...root, [key]: { ...servers, [NAME]: { ...extra, ...server } } });
    },
    remove(text) {
      const { root, servers } = parse(text);
      if (!(NAME in servers)) return text;
      const others = Object.fromEntries(Object.entries(servers).filter(([name]) => name !== NAME));
      return print(text, { ...root, [key]: others });
    },
  };
}

/** Changes only its own part of the text, because comments and order matter to people. */
const toml: Format = {
  status(text, server) {
    const { own } = split(text);
    if (own === '') return 'disconnected';
    const has = (value: string) =>
      own.includes(JSON.stringify(value)) || own.includes(`'${value}'`);
    const values = [server.command, ...server.args, ...Object.values(server.env ?? {})];
    return values.every(has) ? 'connected' : 'outdated';
  },
  add(text, { command, args, env = {} }) {
    const { rest } = split(text);
    // JSON text is also valid as a TOML string.
    const values = Object.entries(env).map(([name, value]) => `${name} = ${JSON.stringify(value)}`);
    const own = [
      `[mcp_servers.${NAME}]`,
      `command = ${JSON.stringify(command)}`,
      `args = [${args.map((arg) => JSON.stringify(arg)).join(', ')}]`,
      ...(values.length > 0 ? [`env = { ${values.join(', ')} }`] : []),
      '',
    ];
    const end = text.includes('\r\n') ? '\r\n' : '\n';
    return [...(rest.trim() === '' ? [] : [rest.trimEnd(), '']), ...own].join(end);
  },
  remove(text) {
    const { own, rest } = split(text);
    return own === '' ? text : rest;
  },
};

function split(text: string): { own: string; rest: string } {
  if (/^\s*(mcp_servers\s*[=.]|"mcp_servers"|\[\s*mcp_servers\s*\])/m.test(text)) {
    throw new Error('Its settings look different than expected. Add PhonePilot by hand.');
  }
  const own: string[] = [];
  const rest: string[] = [];
  let inside = false;
  // Comments and empty lines wait here, because they may belong to the next table.
  let waiting: string[] = [];
  for (const line of text.split(/(?<=\n)/)) {
    if (inside && /^\s*(#.*)?\s*$/.test(line)) {
      waiting.push(line);
      continue;
    }
    if (/^\s*\[/.test(line)) inside = OWN_TABLE.test(line);
    (inside ? own : rest).push(...waiting, line);
    waiting = [];
  }
  return { own: own.join(''), rest: [...rest, ...waiting].join('') };
}
const OWN_TABLE = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*"?${NAME}"?\\s*[.\\]]`);
