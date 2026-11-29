import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** Strips the Vite HMR websocket origin from the production build's CSP. */
const prodCsp = (): Plugin => ({
  name: 'amw-prod-csp',
  apply: 'build',
  transformIndexHtml: (html) => html.replace("connect-src 'self' ws://localhost:5199;", "connect-src 'self';"),
});

export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react(), prodCsp()],
  // Loaded from disk by Electron, so one larger bundle (Markdown + highlight.js) is fine.
  build: { outDir: '../../out/renderer', emptyOutDir: true, chunkSizeWarningLimit: 1200 },
  server: { port: 5199, strictPort: true },
});
