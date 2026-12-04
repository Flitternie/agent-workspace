import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import { expect, it } from 'vitest';
import type { WorkspaceSnapshot } from '../../src/shared/types';

const appDir = resolve(__dirname, '../..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;

it('shows stepped pill thinking-effort slider in ModelPicker, updates effort, and hides for unsupported models', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'amw-effort-e2e-')));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  const app = await electron.launch({
    executablePath: electronPath,
    args: [appDir],
    cwd: appDir,
    env: {
      ...env,
      HOME: home,
      AMW_MAIN_AGENT: 'off',
      AMW_DATA_DIR: mkdtempSync(join(tmpdir(), 'amw-effort-data-')),
      AMW_MOCK_DELAY_MS: '20',
      AMW_NO_OPENAI: '1',
      AMW_NO_AUTOLISTEN: '1',
    },
  });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForSelector('.app');
    const inv = <T,>(c: string, p: unknown) =>
      page.evaluate(([c, p]) => (window as any).amw.invoke(c, p), [c, p] as const) as Promise<T>;
    await inv('settings:update', { onboarding: { dismissed: true } });

    const dir = join(home, 'shop');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'README.md'), '# shop\n');
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const p = await inv<{ projectId: string }>('project:add', { rootPath: dir, name: 'shop' });
    const t = await inv<{ taskId: string }>('task:create', { projectId: p.projectId, provider: 'mock', title: 'effort', name: 'effort', mockScript: 'quick', isolate: false });

    await page.getByTestId('agent-card').first().dblclick();
    await page.getByTestId('model-chip').click();

    // Mock Large exposes 4 effort steps (low/medium/high/max) with default High.
    await expect.poll(() => page.getByTestId('effort-section').count(), { timeout: 5000 }).toBe(1);
    expect(await page.getByTestId('effort-step').count()).toBe(4);
    expect(await page.getByTestId('effort-value').innerText()).toMatch(/High/);

    // Verify rendered geometry: dots must stay tiny (no global .empty collision), thumb flush with 14px track,
    // and model options must keep the unified menu tokens from tokens.css.
    const geometry = await page.evaluate(() => {
      const dots = [...document.querySelectorAll('[data-testid="effort-step"]')].map((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return { w: r.width, h: r.height, pad: cs.padding, state: el.getAttribute('data-state') };
      });
      const track = document.querySelector('[data-testid="effort-slider"]')!.getBoundingClientRect();
      const thumb = document.querySelector('[data-testid="effort-thumb"]')!.getBoundingClientRect();
      const opt = getComputedStyle(document.querySelector('[data-testid="model-option"]')!);
      return {
        dots,
        trackH: track.height,
        thumbW: thumb.width,
        thumbH: thumb.height,
        optFont: opt.fontSize,
        optPad: opt.padding,
      };
    });
    for (const d of geometry.dots) {
      expect(d.w).toBeLessThanOrEqual(4);
      expect(d.h).toBeLessThanOrEqual(4);
      expect(d.pad).toBe('0px');
    }
    expect(geometry.trackH).toBe(20);
    expect(geometry.thumbW).toBe(16);
    expect(geometry.thumbH).toBe(24);
    expect(geometry.optFont).toBe('13px');
    expect(geometry.optPad).toBe('6px 10px');

    // Click pill to cycle High -> Max; chip suffix reflects Max and task.effort persists.
    await page.getByTestId('effort-value').click();
    await expect.poll(() => page.getByTestId('effort-value').innerText(), { timeout: 5000 }).toMatch(/Max/);
    await expect.poll(() => page.getByTestId('model-chip-effort').innerText(), { timeout: 5000 }).toMatch(/Max/);
    expect((await inv<WorkspaceSnapshot>('workspace:snapshot', {})).tasks.find((x) => x.taskId === t.taskId)?.effort).toBe('max');

    // Clicking directly on the track left end moves cleanly to Low (flush with left edge),
    // and dragging across moves smoothly to Max (flush with right edge).
    const box = await page.getByTestId('effort-slider').boundingBox();
    expect(box).toBeTruthy();
    await page.mouse.click(box!.x + 8, box!.y + box!.height / 2);
    await expect.poll(() => page.getByTestId('effort-value').innerText(), { timeout: 5000 }).toMatch(/Low/);
    await expect.poll(
      async () =>
        page.evaluate(() => {
          const t = document.querySelector('[data-testid="effort-slider"]')!.getBoundingClientRect();
          const h = document.querySelector('[data-testid="effort-thumb"]')!.getBoundingClientRect();
          return Math.abs(h.left - t.left);
        }),
      { timeout: 2000 },
    ).toBeLessThanOrEqual(0.5);
    await page.mouse.move(box!.x + 8, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width - 8, box!.y + box!.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => page.getByTestId('effort-value').innerText(), { timeout: 5000 }).toMatch(/Max/);
    await expect.poll(
      async () =>
        page.evaluate(() => {
          const t = document.querySelector('[data-testid="effort-slider"]')!.getBoundingClientRect();
          const h = document.querySelector('[data-testid="effort-thumb"]')!.getBoundingClientRect();
          return Math.abs(h.right - t.right);
        }),
      { timeout: 2000 },
    ).toBeLessThanOrEqual(0.5);

    // Keyboard ArrowLeft steps Max -> High (which matches default and resets cleanly).
    await page.getByTestId('effort-slider').focus();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => page.getByTestId('effort-value').innerText(), { timeout: 5000 }).toMatch(/High/);
    await expect.poll(() => page.getByTestId('model-chip-effort').count(), { timeout: 5000 }).toBe(0);

    // Scrollable model list caps height and scrolls independently of the pinned effort footer
    // without inheriting the Settings .model-list card border/padding.
    const listBox = await page.getByTestId('model-list').evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        overflowY: cs.overflowY,
        borderWidth: cs.borderTopWidth,
        padding: cs.padding,
      };
    });
    expect(listBox.overflowY).toBe('auto');
    expect(listBox.scrollHeight).toBeGreaterThan(listBox.clientHeight);
    expect(listBox.borderWidth).toBe('0px');
    expect(listBox.padding).toBe('0px');

    // Step down to Low, then switch to Mock Mini (no effort support) -> slider hides & effort clears.
    await page.keyboard.press('Home');
    await expect.poll(() => page.getByTestId('effort-value').innerText(), { timeout: 5000 }).toMatch(/Low/);
    await page.locator('[data-testid="model-option"][data-model="mock-mini"]').click();
    await page.getByTestId('model-chip').click();
    await expect.poll(() => page.getByTestId('effort-section').count(), { timeout: 5000 }).toBe(0);
    expect((await inv<WorkspaceSnapshot>('workspace:snapshot', {})).tasks.find((x) => x.taskId === t.taskId)?.effort).toBeUndefined();

    // Inline compact reset button lives in the header and restores the default model.
    expect(await page.locator('.model-menu-head [data-testid="model-reset"]').count()).toBe(1);

    // Switch to Mock Pro -> 5 steps shown.
    await page.locator('[data-testid="model-option"][data-model="mock-pro"]').click();
    await page.getByTestId('model-chip').click();
    await expect.poll(() => page.getByTestId('effort-step').count(), { timeout: 5000 }).toBe(5);

    // Switch to Mock Research -> 3 custom-named options render both in slider and on the closed chip.
    await page.locator('[data-testid="model-option"][data-model="mock-research"]').click();
    await page.getByTestId('model-chip').click();
    await expect.poll(() => page.getByTestId('effort-step').count(), { timeout: 5000 }).toBe(3);
    expect(await page.getByTestId('effort-value').innerText()).toMatch(/Balanced/);
    await page.getByTestId('effort-value').click();
    await expect.poll(() => page.getByTestId('effort-value').innerText(), { timeout: 5000 }).toMatch(/Deep Think/);
    await expect.poll(() => page.getByTestId('model-chip-effort').innerText(), { timeout: 5000 }).toMatch(/Deep Think/);

    // Resetting the model from the compact header button clears custom model & incompatible effort.
    await page.getByTestId('model-reset').click();
    await expect.poll(() => page.getByTestId('model-chip').innerText(), { timeout: 5000 }).toMatch(/Default model/);
    const afterReset = (await inv<WorkspaceSnapshot>('workspace:snapshot', {})).tasks.find((x) => x.taskId === t.taskId);
    expect(afterReset?.model).toBeUndefined();
    expect(afterReset?.effort).toBeUndefined();
  } finally {
    await app.close();
  }
});
