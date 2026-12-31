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
    // In full in the side column, as it has the room.
    const made = panel.getByTestId('monitor-card').filter({ hasText: 'Rows done' });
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
    const half = panel.getByTestId('monitor-card').filter({ hasText: 'Half way' });
    await expect.poll(() => half.innerText(), { timeout: 15_000 }).toContain('3 / 4');
    // One line each above the reply box.
    await expect.poll(() => page.getByTestId('agent-monitors').innerText()).toContain('Half way');

    // Pinned to the sidebar: shown there too (without its agent's name on the card), dragged into order.
    // (Where else it shows is chosen from the pin's menu: the sidebar, its agent's card.)
    await half.getByTestId('monitor-pin').click();
    await page.getByTestId('monitor-pin-menu').getByTestId('menu-pin-sidebar').click();
    await made.getByTestId('monitor-pin').click();
    await page.getByTestId('monitor-pin-menu').getByTestId('menu-pin-sidebar').click();
    await expect.poll(() => half.getByTestId('monitor-pin').getAttribute('class')).toContain(' on');
    const tiles = page.getByTestId('sidebar-monitors').getByTestId('monitor-tile');
    await expect.poll(() => tiles.count()).toBe(2);
    expect(await tiles.first().innerText()).not.toContain('Alice');
    const pinned = async () => (await invoke<{ monitors: Monitor[] }>(page, 'workspace:snapshot', {})).monitors.filter((m) => m.pinned).map((m) => m.title);
    expect(await pinned()).toEqual(['Rows done', 'Half way']);
    const t1 = (await tiles.nth(1).boundingBox())!;
    const t0 = (await tiles.nth(0).boundingBox())!;
    await page.mouse.move(t1.x + 20, t1.y + 10);
    await page.mouse.down();
    await page.mouse.move(t0.x + 20, t0.y + 4, { steps: 8 });
    await page.mouse.up();
    await expect.poll(pinned).toEqual(['Half way', 'Rows done']);
    // In the side column, full cards are dragged by their head.
    const own = async () => (await invoke<{ monitors: Monitor[] }>(page, 'workspace:snapshot', {})).monitors.filter((m) => m.taskId === a.taskId).map((m) => m.title);
    const before = await own();
    const cards = panel.getByTestId('monitor-card');
    // (The side column shows the order the sidebar was just dragged into before dragging here.)
    await expect.poll(() => cards.locator('.mon-card-title').allInnerTexts()).toEqual(before);
    const grab = (await cards.nth(1).locator('.mon-card-title').boundingBox())!;
    const onto = (await cards.nth(0).boundingBox())!;
    await page.mouse.move(grab.x + 5, grab.y + 5);
    await page.mouse.down();
    await page.mouse.move(onto.x + 20, onto.y + 6, { steps: 8 });
    await page.mouse.up();
    await expect.poll(own).toEqual([before[1], before[0]]);
    // Dragging from its body does nothing (its text stays selectable).
    const from = (await cards.nth(1).locator('.mon-foot').boundingBox())!;
    const to = (await cards.nth(0).locator('.mon-foot').boundingBox())!;
    await page.mouse.move(from.x + 10, from.y + 5);
    await page.mouse.down();
    await page.mouse.move(to.x + 10, to.y + 5, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    expect(await own()).toEqual([before[1], before[0]]);
    // Esc while dragging puts it back.
    const now2 = await own();
    await expect.poll(() => cards.locator('.mon-card-title').allInnerTexts()).toEqual(now2);
    const g2 = (await cards.nth(1).locator('.mon-card-title').boundingBox())!;
    const o2 = (await cards.nth(0).boundingBox())!;
    await page.mouse.move(g2.x + 5, g2.y + 5);
    await page.mouse.down();
    await page.mouse.move(o2.x + 20, o2.y + 6, { steps: 8 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.waitForTimeout(300);
    expect(await own()).toEqual(now2);
    // Opened in the sidebar, it leads back to its agent.
    await tiles.first().getByTestId('monitor-line').click();
    expect(await page.getByTestId('sidebar-monitors').getByTestId('monitor-open-agent').count()).toBe(1);
    await page.screenshot({ path: join(shots, 'monitors-01.png') });

    // On its agent's card in the Overview too, when chosen.
    await half.getByTestId('monitor-pin').click();
    await page.getByTestId('monitor-pin-menu').getByTestId('menu-pin-card').click();
    // (Esc: back to the Overview.)
    await page.keyboard.press('Escape');
    await expect.poll(() => page.getByTestId('card-monitors').innerText(), { timeout: 10_000 }).toContain('Half way');
    expect(await page.getByTestId('card-monitors').innerText()).not.toContain('Rows done');
    await page.screenshot({ path: join(shots, 'monitors-02.png') });
    await page.locator('[data-testid="rail-item"],[data-testid="needs-item"]').filter({ hasText: 'Batch' }).first().click();
    await page.getByTestId('side-tab-add').click().catch(() => {});
    if (await page.getByTestId('side-add-monitors').count()) await page.getByTestId('side-add-monitors').click();

    // What an agent asks for on its own waits for the user's yes; then it runs.
    const asked = await invoke<Monitor>(page, 'monitor:create', { taskId: a.taskId, title: 'Asked', command: 'echo 7', intervalSec: 5 });
    await invoke(page, 'monitor:update', { id: asked.id, patch: { approved: false } });
    const card = panel.locator(`[data-testid="monitor-card"][data-id="${asked.id}"]`);
    await expect.poll(() => card.getByTestId('monitor-ask').count()).toBe(1);
    await card.getByTestId('monitor-allow').click();
    await expect.poll(() => card.getByTestId('monitor-ask').count()).toBe(0);
    await expect.poll(() => card.locator('.mon-value').first().innerText(), { timeout: 15_000 }).toBe('7');

    // Long output / narrow & wide panel widths: cards stay strictly within the right panel and expand when widened.
    const longMon = await invoke<Monitor>(page, 'monitor:create', {
      taskId: a.taskId,
      title: 'Very long training progress monitor title for overflow check',
      command: `printf '{"label":"CheckpointEpoch","value":"running_epoch_128_loss_0.00421_very_long_unbroken_token_1234567890"}\\n'`,
      intervalSec: 30,
    });
    const longCard = panel.locator(`[data-testid="monitor-card"][data-id="${longMon.id}"]`);
    await expect.poll(() => longCard.locator('.mon-value').innerText(), { timeout: 15_000 }).toContain('running_epoch_128');
    // Narrow the side panel via drag and assert zero horizontal overflow past the panel box.
    const resizer = page.locator('.panel-resizer').first();
    const rz = (await resizer.boundingBox())!;
    await page.mouse.move(rz.x + rz.width / 2, rz.y + 40);
    await page.mouse.down();
    await page.mouse.move(rz.x + 180, rz.y + 40, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const narrowPanelBox = (await panel.boundingBox())!;
    const narrowCardBox = (await longCard.boundingBox())!;
    expect(narrowCardBox.x + narrowCardBox.width).toBeLessThanOrEqual(narrowPanelBox.x + narrowPanelBox.width + 1);
    const hasHorizOverflow = await panel.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(hasHorizOverflow).toBe(false);
    // Widen the side panel and assert the card adapts and stays within bounds.
    const rz2 = (await resizer.boundingBox())!;
    await page.mouse.move(rz2.x + rz2.width / 2, rz2.y + 40);
    await page.mouse.down();
    await page.mouse.move(rz2.x - 260, rz2.y + 40, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const widePanelBox = (await panel.boundingBox())!;
    const wideCardBox = (await longCard.boundingBox())!;
    expect(widePanelBox.width).toBeGreaterThan(narrowPanelBox.width + 100);
    expect(wideCardBox.x + wideCardBox.width).toBeLessThanOrEqual(widePanelBox.x + widePanelBox.width + 1);
    await longCard.getByTestId('monitor-delete').click();
    await expect.poll(() => page.locator(`[data-testid="monitor-card"][data-id="${longMon.id}"]`).count()).toBe(0);

    // Paused: shown as such; removed: gone.
    const strip = page.getByTestId('agent-monitors');
    await card.getByTestId('monitor-pause').click();
    await expect.poll(() => strip.getByTestId('monitor-line').filter({ hasText: 'Asked' }).innerText()).toMatch(/Paused/);
    await card.getByTestId('monitor-delete').click();
    await expect.poll(() => page.locator(`[data-testid="monitor-card"][data-id="${asked.id}"]`).count()).toBe(0);
  });
});
