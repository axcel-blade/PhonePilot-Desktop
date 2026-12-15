import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AiClients } from '../src/main/clients.js';

const server = {
  command: 'C:\\Programs\\PhonePilot\\PhonePilot.exe',
  args: ['C:\\Programs\\PhonePilot\\main.js'],
  env: { ELECTRON_RUN_AS_NODE: '1' },
};
let home: string;
let clients: AiClients;
const put = async (path: string, text = '') => {
  await mkdir(dirname(join(home, path)), { recursive: true });
  await writeFile(join(home, path), text);
};
const get = (path: string) => readFile(join(home, path), 'utf8');
const make = (command = server.command) =>
  new AiClients(
    {
      home,
      roaming: join(home, 'roaming'),
      local: join(home, 'local'),
      programFiles: join(home, 'programs'),
      path: join(home, 'bin'),
    },
    { ...server, command },
  );
const status = async (id: string, from = clients) =>
  (await from.list()).find((client) => client.id === id)?.status;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'phonepilot-clients-'));
  clients = make();
});
afterEach(() => rm(home, { recursive: true, force: true }));

describe('AI apps', () => {
  it('lists only apps that are installed, not leftover settings', async () => {
    expect(await clients.list()).toEqual([]);
    await put('.cursor/mcp.json', '{}');
    await put('bin/gemini.cmd');
    await put('local/Programs/Microsoft VS Code/Code.exe');
    expect((await clients.list()).map(({ id }) => id)).toEqual(['vscode', 'gemini']);
  });

  it('connects and disconnects, and keeps everything else', async () => {
    await put('local/Programs/cursor/Cursor.exe');
    const before =
      '{\r\n    "mcpServers": {\r\n        "other": {"command": "x"}\r\n    },\r\n    "é": 1\r\n}';
    await put('.cursor/mcp.json', `\uFEFF${before}`);
    expect(await status('cursor')).toBe('disconnected');
    await clients.connect('cursor');
    expect(await status('cursor')).toBe('connected');
    const text = await get('.cursor/mcp.json');
    expect(text).toContain('\r\n    "mcpServers"');
    expect(JSON.parse(text)).toEqual({
      mcpServers: { other: { command: 'x' }, phonepilot: server },
      é: 1,
    });
    expect(await get('.cursor/mcp.json.before-phonepilot')).toContain(before);
    expect(await status('cursor', make('C:\\other.exe'))).toBe('outdated');
    await clients.disconnect('cursor');
    expect(JSON.parse(await get('.cursor/mcp.json'))).toEqual(JSON.parse(before));
    expect(await readdir(join(home, '.cursor'))).toHaveLength(2);
  });

  it('makes the settings when there are none, in the shape that VS Code uses', async () => {
    await put('local/Programs/Microsoft VS Code/Code.exe');
    await clients.connect('vscode');
    expect(JSON.parse(await get('roaming/Code/User/mcp.json'))).toEqual({
      servers: { phonepilot: { type: 'stdio', ...server } },
    });
  });

  it('uses the own settings folder of Claude from the Microsoft Store', async () => {
    await mkdir(join(home, 'local/Packages/Claude_abc/LocalCache/Roaming/Claude'), {
      recursive: true,
    });
    await clients.connect('claude');
    expect(await status('claude')).toBe('connected');
    expect(existsSync(join(home, 'roaming'))).toBe(false);
  });

  it('never changes settings that it does not understand', async () => {
    await put('bin/gemini.exe');
    await put('bin/codex.exe');
    for (const text of ['{ // mine\n}', '[]', '{"mcpServers": []}']) {
      await put('.gemini/settings.json', text);
      expect(await status('gemini')).toBe('problem');
      await expect(clients.connect('gemini')).rejects.toThrow('by hand');
      expect(await get('.gemini/settings.json')).toBe(text);
    }
    await put('.codex/config.toml', 'mcp_servers = {}\n');
    await expect(clients.connect('codex')).rejects.toThrow('by hand');
    expect(() => clients.connect('../evil')).toThrow('Unknown');
  });

  it('adds its own table to the Codex settings, and takes only that out', async () => {
    await put('bin/codex.exe');
    const before = '# mine\nmodel = "x"\n\n[mcp_servers.other]\ncommand = "y"\n';
    await put('.codex/config.toml', before);
    await clients.connect('codex');
    const text = await get('.codex/config.toml');
    expect(text).toBe(
      `${before}\n[mcp_servers.phonepilot]\ncommand = "C:\\\\Programs\\\\PhonePilot\\\\PhonePilot.exe"\n` +
        `args = ["C:\\\\Programs\\\\PhonePilot\\\\main.js"]\nenv = { ELECTRON_RUN_AS_NODE = "1" }\n`,
    );
    expect(await status('codex')).toBe('connected');
    expect(await status('codex', make('C:\\other.exe'))).toBe('outdated');

    const next = '\n# about the next one\n[tools]\nweb = true\n';
    await put('.codex/config.toml', `${text}\n[mcp_servers.phonepilot.env]\nA = "1"\n${next}`);
    await make('C:\\new.exe').connect('codex');
    expect((await get('.codex/config.toml')).match(/mcp_servers\.phonepilot/g)).toHaveLength(1);
    await clients.disconnect('codex');
    expect((await get('.codex/config.toml')).trimEnd()).toBe(`${before}\n${next}`.trimEnd());
    expect(await status('codex')).toBe('disconnected');
  });
});
