// Monitors: a command run on a schedule, its output shown live; the workspace's own in the sidebar, an agent's
// above its reply box and in its side column; one an agent asked for runs only once allowed (mock agents).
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

    // The workspace's own, made in the sidebar from the dialog: tried first, then added.
    await page.getByTestId('monitor-add').click();
    await page.getByTestId('monitor-title').fill('Half way');
    await page.getByTestId('monitor-command').fill('echo 3/4');
    await page.getByTestId('monitor-try').click();
    await expect.poll(() => page.getByTestId('monitor-tried').innerText()).toContain('3 / 4');
    await page.getByTestId('monitor-save').click();
    const line = page.getByTestId('sidebar-monitors').getByTestId('monitor-line').filter({ hasText: 'Half way' });
    await expect.poll(() => line.innerText(), { timeout: 15_000 }).toContain('75%');

    // An agent's, in its folder: one line above its reply box, in full in its side column.
    await invoke(page, 'monitor:create', { taskId: a.taskId, title: 'Rows', command: 'echo "$(wc -l < out.jsonl)/10"', intervalSec: 5 });
    await page.locator('[data-testid="rail-item"],[data-testid="needs-item"]').filter({ hasText: 'Batch' }).first().click();
    const strip = page.getByTestId('agent-monitors');
    await expect.poll(() => strip.innerText(), { timeout: 15_000 }).toContain('30%');
    await strip.getByTestId('monitor-line').first().click();
    await expect.poll(() => page.getByTestId('monitors-panel').innerText()).toContain('3 / 10');

    // What an agent asks for waits for the user's yes; then it runs.
    const asked = await invoke<Monitor>(page, 'monitor:create', { taskId: a.taskId, title: 'Asked', command: 'echo 7', intervalSec: 5 });
    await invoke(page, 'monitor:update', { id: asked.id, patch: { approved: false } });
    const card = page.locator(`[data-testid="monitor-card"][data-id="${asked.id}"]`);
    await expect.poll(() => card.getByTestId('monitor-ask').count()).toBe(1);
    await page.screenshot({ path: join(shots, 'monitors-01.png') });
    await card.getByTestId('monitor-allow').click();
    await expect.poll(() => card.getByTestId('monitor-ask').count()).toBe(0);
    await expect.poll(() => card.locator('.mon-value').first().innerText(), { timeout: 15_000 }).toBe('7');

    // Said in a sentence to the agent: it sets the monitor up with its tool, and it runs at once (the user asked).
    await page.getByTestId('monitor-add-agent').click();
    await page.getByTestId('monitor-ask-input').fill('Rows done');
    await page.getByTestId('monitor-ask-send').click();
    await expect.poll(() => page.getByTestId('monitor-asked').count()).toBe(1);
    const made = page.getByTestId('monitor-card').filter({ hasText: 'Rows done' });
    await expect.poll(() => made.locator('.mon-bar').count(), { timeout: 20_000 }).toBe(1);
    expect(await made.getByTestId('monitor-ask').count()).toBe(0);

    // The sidebar's cards are dragged into the order wanted (and it is kept).
    await invoke(page, 'monitor:create', { title: 'Second', command: 'echo 1', intervalSec: 60 });
    const tiles = page.getByTestId('sidebar-monitors').getByTestId('monitor-tile');
    await expect.poll(() => tiles.count()).toBe(2);
    await tiles.nth(1).dragTo(tiles.nth(0), { targetPosition: { x: 20, y: 4 } });
    await expect.poll(async () => (await invoke<{ monitors: Monitor[] }>(page, 'workspace:snapshot', {})).monitors.filter((m) => !m.taskId).map((m) => m.title)).toEqual(['Second', 'Half way']);
    await page.screenshot({ path: join(shots, 'monitors-02.png') });

    // Paused: shown as such; removed: gone.
    await card.getByTestId('monitor-pause').click();
    await expect.poll(() => strip.getByTestId('monitor-line').filter({ hasText: 'Asked' }).innerText()).toMatch(/Paused/);
    await card.getByTestId('monitor-delete').click();
    await expect.poll(() => page.locator(`[data-testid="monitor-card"][data-id="${asked.id}"]`).count()).toBe(0);
  });
});
