// A long frame of the window is noted in logs/stalls.jsonl, with what was on screen (to find what freezes the app).
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import { expect, it } from 'vitest';
const appDir = resolve(__dirname, '../..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;

it('notes a long frame with the view, size and zoom', async () => {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  const dataDir = mkdtempSync(join(tmpdir(), 'amw-stall-'));
  const app = await electron.launch({ executablePath: electronPath, args: [appDir], cwd: appDir, env: { ...env, AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: dataDir, AMW_NO_OPENAI: '1', AMW_NO_AUTOLISTEN: '1' } });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector('.app');
    await page.waitForTimeout(1000);
    // A frame held for 600 ms by a script (after any long frame of starting up: one entry every two seconds at most).
    await page.waitForTimeout(2500);
    const t0 = Date.now();
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(function busyFrame() {
      const end = performance.now() + 600;
      while (performance.now() < end) {
        /* busy */
      }
      setTimeout(done, 200);
    })));
    const log = join(dataDir, 'logs', 'stalls.jsonl');
    // (Starting up may take a long frame of its own: the one noted after ours began is looked for.)
    const ours = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((e) => Date.parse(e.at) >= t0) : undefined);
    await expect.poll(() => !!ours(), { timeout: 10_000 }).toBe(true).catch(() => {
      throw new Error(`no entry of ours: ${existsSync(log) ? readFileSync(log, 'utf8') : 'no log'}`);
    });
    const entry = ours();
    expect(entry).toMatchObject({ where: 'window', view: expect.any(String) });
    expect(entry.ms).toBeGreaterThanOrEqual(500);
    expect(entry.width).toBeGreaterThan(0);
    expect(entry.zoom).toBeGreaterThan(0);
    expect(entry.nodes).toBeGreaterThan(0);
    // (Its scripts are named for the app's own code; one run through the test's DevTools connection is not.)
    expect(Array.isArray(entry.scripts)).toBe(true);
  } finally {
    await app.close();
  }
}, 60_000);
