// Monitors: made inside an agent (in a sentence, or by hand), shown above its reply box and as cards in its side
// column, pinned to the sidebar and dragged into order there; one an agent asked for on its own runs once allowed.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, describe, expect, it } from 'vitest';
import type { Task } from '../../src/shared/types';
import type { Monitor } from '../../src/shared/monitors';

const appDir = resolve(__dirname, '../..');
const shots = join(appDir, 'test-results');
mkdirSync(shots, { recursive: true });
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;
let app: ElectronApplication | undefined;
afterAll(async () => {
  await app?.close().catch(() => {});
});
const invoke = <T,>(page: Page, channel: string, payload: unknown) =>
  page.evaluate(([c, p]) => (window as unknown as { amw: { invoke(c: string, p: unknown): Promise<unknown> } }).amw.invoke(c as string, p), [channel, payload] as const) as Promise<T>;

function repo(): string {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), 'amw-mon-'))), 'shop');
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  writeFileSync(join(dir, 'out.jsonl'), '{}\n{}\n{}\n');
  return dir;
}

describe('monitors', () => {
  it('shows a command’s output live, in the sidebar and with its agent, after the user allows an agent’s', async () => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
    app = await electron.launch({
      executablePath: electronPath,
      args: [appDir],
      cwd: appDir,
      env: { ...env, AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: mkdtempSync(join(tmpdir(), 'amw-mon-data-')), AMW_MOCK_DELAY_MS: '50', AMW_NO_OPENAI: '1', AMW_NO_AUTOLISTEN: '1' },
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForSelector('.app');
    await invoke(page, 'settings:update', { onboarding: { dismissed: true } });
    const p = await invoke<{ projectId: string }>(page, 'project:add', { rootPath: repo(), name: 'shop' });
    const a = await invoke<Task>(page, 'task:create', { projectId: p.projectId, provider: 'mock', title: 'Batch', name: 'Batch', mockScript: 'work', instruction: 'Run the batch.', isolate: false });

    await page.locator('[data-testid="rail-item"],[data-testid="needs-item"]').filter({ hasText: 'Batch' }).first().click();
    // Nothing watched: no line above the reply box, nothing in the sidebar.
    expect(await page.getByTestId('agent-monitors').count()).toBe(0);
    expect(await page.getByTestId('sidebar-monitors').count()).toBe(0);
    // From the side column's "+" (opened here from the header's Files button).
    await page.getByTestId('toggle-files').click();
    await page.getByTestId('side-tab-add').click();
    await page.getByTestId('side-add-monitors').click();
    const panel = page.getByTestId('monitors-panel');

    // Said in a sentence to the agent: it sets the monitor up with its tool, and it runs at once (the user asked).
    await panel.getByTestId('monitor-add-empty').click();
    await page.getByTestId('monitor-ask-input').fill('Rows done');
    await page.getByTestId('monitor-ask-send').click();
    await expect.poll(() => page.getByTestId('monitor-asked').count()).toBe(1);
    const made = panel.getByTestId('monitor-tile').filter({ hasText: 'Rows done' });
    await expect.poll(() => made.locator('.mon-bar').count(), { timeout: 20_000 }).toBe(1);
    expect(await made.innerText()).not.toContain('Waiting for you');

    // Filled in by hand: tried first, then added; it runs in the agent's folder.
    await page.getByTestId('monitor-add-agent').click();
    await page.getByTestId('monitor-manual').click();
    await page.getByTestId('monitor-title').fill('Half way');
    await page.getByTestId('monitor-command').fill('echo "$(wc -l < out.jsonl)/4"');
    await page.getByTestId('monitor-try').click();
    await expect.poll(() => page.getByTestId('monitor-tried').innerText()).toContain('3 / 4');
    await page.getByTestId('monitor-save').click();
    const half = panel.getByTestId('monitor-tile').filter({ hasText: 'Half way' });
    await expect.poll(() => half.innerText(), { timeout: 15_000 }).toContain('75%');
    // One line each above the reply box.
    await expect.poll(() => page.getByTestId('agent-monitors').innerText()).toContain('Half way');

    // Opened in full on a click, folded by its title.
    await half.getByTestId('monitor-line').click();
    await expect.poll(() => panel.getByTestId('monitor-card').innerText()).toContain('3 / 4');

    // Pinned to the sidebar: shown there too (without its agent's name on the card), dragged into order.
    await panel.getByTestId('monitor-card').getByTestId('monitor-pin').click();
    await panel.getByTestId('monitor-fold').click();
    await made.getByTestId('monitor-line').click();
    await panel.getByTestId('monitor-card').getByTestId('monitor-pin').click();
    await panel.getByTestId('monitor-fold').click();
    const tiles = page.getByTestId('sidebar-monitors').getByTestId('monitor-tile');
    await expect.poll(() => tiles.count()).toBe(2);
    expect(await tiles.first().innerText()).not.toContain('Alice');
    const pinned = async () => (await invoke<{ monitors: Monitor[] }>(page, 'workspace:snapshot', {})).monitors.filter((m) => m.pinned).map((m) => m.title);
    expect(await pinned()).toEqual(['Rows done', 'Half way']);
    await tiles.nth(1).dragTo(tiles.nth(0), { targetPosition: { x: 20, y: 4 } });
    await expect.poll(pinned).toEqual(['Half way', 'Rows done']);
    // Opened in the sidebar, it leads back to its agent.
    await tiles.first().getByTestId('monitor-line').click();
    expect(await page.getByTestId('sidebar-monitors').getByTestId('monitor-open-agent').count()).toBe(1);
    await page.screenshot({ path: join(shots, 'monitors-01.png') });

    // What an agent asks for on its own waits for the user's yes; then it runs.
    const asked = await invoke<Monitor>(page, 'monitor:create', { taskId: a.taskId, title: 'Asked', command: 'echo 7', intervalSec: 5 });
    await invoke(page, 'monitor:update', { id: asked.id, patch: { approved: false } });
    await expect.poll(() => panel.locator(`[data-testid="monitor-tile"][data-id="${asked.id}"]`).innerText()).toContain('Waiting for you');
    await panel.locator(`[data-testid="monitor-tile"][data-id="${asked.id}"] [data-testid="monitor-line"]`).click();
    const card = page.locator(`[data-testid="monitor-card"][data-id="${asked.id}"]`);
    await card.getByTestId('monitor-allow').click();
    await expect.poll(() => card.getByTestId('monitor-ask').count()).toBe(0);
    await expect.poll(() => card.locator('.mon-value').first().innerText(), { timeout: 15_000 }).toBe('7');

    // Paused: shown as such; removed: gone.
    const strip = page.getByTestId('agent-monitors');
    await card.getByTestId('monitor-pause').click();
    await expect.poll(() => strip.getByTestId('monitor-line').filter({ hasText: 'Asked' }).innerText()).toMatch(/Paused/);
    await card.getByTestId('monitor-delete').click();
    await expect.poll(() => page.locator(`[data-testid="monitor-card"][data-id="${asked.id}"]`).count()).toBe(0);
  });
});
