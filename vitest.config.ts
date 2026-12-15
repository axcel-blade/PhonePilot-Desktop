import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (name: string) =>
  fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@phonepilot/protocol': src('protocol'),
      '@phonepilot/core': src('core'),
      '@phonepilot/mcp-server': src('mcp-server'),
    },
  },
  test: { include: ['{packages,apps}/*/test/**/*.test.ts'] },
});
