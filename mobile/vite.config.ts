import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The phone page: static files for Cloudflare Pages (m.agentmaxxing.cc).
export default defineConfig({
  plugins: [react()],
  // The agents' marks come from ../app's components: one React (the phone's).
  resolve: { dedupe: ['react', 'react-dom'] },
  build: { outDir: 'dist', target: 'es2022' },
  // The shared protocol and maths come from ../app.
  server: { host: true, port: 5180, fs: { allow: ['..'] } },
});
