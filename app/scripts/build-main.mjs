// Bundles the Electron main process, preload and smoke scripts with esbuild.
import { build } from 'esbuild';
import { existsSync } from 'node:fs';

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: true,
  // Native addons and the SDK's CLI stay as runtime requires.
  external: ['electron', '@anthropic-ai/claude-agent-sdk', 'sherpa-onnx-node'],
  logLevel: 'warning',
};
await build({ ...common, entryPoints: ['src/main/index.ts'], outfile: 'out/main/index.cjs' });
await build({ ...common, entryPoints: ['src/preload/index.ts'], outfile: 'out/preload/index.cjs' });
for (const name of ['providers', 'voice', 'content', 'subtasks'])
  if (existsSync(`src/smoke/${name}.ts`))
    await build({ ...common, entryPoints: [`src/smoke/${name}.ts`], outfile: `out/smoke/${name}.cjs` });
// The research runtime, run under node on the machines researches are on (src/runtime): self-contained, for older nodes too.
await build({ ...common, external: [], target: 'node18', sourcemap: false, minify: true, entryPoints: ['src/runtime/research-runtime.ts'], outfile: 'out/main/research-runtime.cjs' });
console.log('main/preload built');
