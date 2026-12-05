import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The phone page: static files for Cloudflare Pages (m.agentmaxxing.cc).
export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', target: 'es2022' },
  server: { host: true, port: 5180 },
});
