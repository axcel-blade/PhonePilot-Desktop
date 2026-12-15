import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'src/renderer',
  base: './', // the page is opened as a file
  plugins: [react()],
  build: { outDir: '../../dist/renderer', emptyOutDir: true },
});
