import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://axcel-blade.github.io',
  base: '/PhonePilot-Desktop',
  // Keeps the space between a word and a link on the next line.
  compressHTML: true,
  // The page's security policy allows separate files only, nothing inside the page.
  build: { inlineStylesheets: 'never' },
  vite: { build: { assetsInlineLimit: 0 } },
});
