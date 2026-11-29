import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** Electron reads woff2, so KaTeX's woff and ttf fallbacks would only add weight to the bundle. */
const katexWoff2Only = (): Plugin => ({
  name: 'katex-woff2-only',
  enforce: 'pre',
  transform(code, id) {
    if (!/[\\/]katex[\\/]dist[\\/]katex(\.min)?\.css$/.test(id.split('?')[0])) return;
    return { code: code.replace(/,url\([^)]*\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, ''), map: null };
  },
});

export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react(), katexWoff2Only()],
  build: {
    outDir: '../../out/renderer',
    emptyOutDir: true,
    // Loaded from disk by Electron, so one larger bundle (Markdown + highlight.js) is fine.
    chunkSizeWarningLimit: 1200,
    // The CSP (default-src 'self') blocks data: fonts, so fonts always ship as files.
    assetsInlineLimit: (file) => (/\.(?:woff2?|ttf|otf|eot)$/.test(file) ? false : undefined),
  },
  server: { port: 5199, strictPort: true },
});
