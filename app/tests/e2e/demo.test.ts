// Drives the built Electron app through the spec's end-to-end demo script with
// mock agents (no paid calls). Screenshots land in test-results/.
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, describe, expect, it } from 'vitest';

const appDir = resolve(__dirname, '../..');
const shots = join(appDir, 'test-results');
mkdirSync(shots, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), 'amw-e2e-'));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;

let app: ElectronApplication | undefined;

async function launch(): Promise<Page> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  app = await electron.launch({
    executablePath: electronPath,
    args: [appDir],
    cwd: appDir,
    env: { ...env, AMW_MODE: 'demo', AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: dataDir, AMW_MOCK_DELAY_MS: '120', AMW_NO_OPENAI: '1', AMW_NO_AUTOLISTEN: '1' },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 920 }).catch(() => {});
  await page.waitForSelector('.app');
  return page;
}

const card = (page: Page, alias: string) => page.locator(`[data-testid="agent-card"][data-alias="${alias}"]`);
const shot = (page: Page, name: string) => page.screenshot({ path: join(shots, `${name}.png`) });

afterAll(async () => {
  await app?.close().catch(() => {});
});

describe('end-to-end demo script (mock agents)', () => {
  it('runs the full journey and survives a restart', async () => {
    let page = await launch();
    // 1. Overview first.
    // The demo entry seeds three mock agents on first launch, one git worktree each, one after another: on a busy
    // machine (other e2e files run at once) that alone can take longer than the default wait.
    await expect.poll(() => page.getByTestId('agent-card').count(), { timeout: 20_000 }).toBe(3);
    // 3/4. Two substantive requests visible on their cards at once.
    await expect.poll(() => card(page, 'Alice').getByTestId('attention-item').filter({ hasText: 'compatibility adapter' }).count(), { timeout: 15_000 }).toBe(1);
    await expect.poll(() => card(page, 'Charlie').getByTestId('attention-item').filter({ hasText: 'data-loss risk' }).count(), { timeout: 15_000 }).toBe(1);
    await expect.poll(() => card(page, 'Bob').getByTestId('card-summary').innerText(), { timeout: 15_000 }).toMatch(/Components 3\/5/);
    await shot(page, '01-overview-two-pending');

    // 4. Focus A and talk for 10 turns.
    await card(page, 'Alice').getByRole('button', { name: 'Open' }).click();
    const input = page.getByTestId('composer-input');
    await expect.poll(() => page.getByTestId('composer-target').innerText()).toContain('To: Alice');
    for (let i = 1; i <= 10; i++) {
      await input.fill(`Turn ${i}: let's look at edge case ${i}`);
      await input.press('Enter');
      await expect.poll(() => page.getByTestId('transcript').innerText(), { timeout: 10_000 }).toContain(`Request ${i + 1} in this session`);
    }
    // C stays marked as waiting in the rail while we talk to A (a short label; the question is in C).
    await expect.poll(() => page.locator('[data-testid="rail-item"][data-alias="Charlie"]').innerText()).toContain('Waiting on you');
    expect(await page.locator('[data-testid="rail-item"][data-alias="Charlie"]').innerText()).not.toContain('data-loss');
    await shot(page, '02-focus-A-after-10-turns');

    // 5. Back to overview: C's full request is still there; answer it from its card.
    await page.getByRole('button', { name: /^Overview/ }).click();
    const cItem = card(page, 'Charlie').getByTestId('attention-item').filter({ hasText: 'data-loss risk' });
    await expect.poll(() => cItem.count()).toBe(1);
    await cItem.getByRole('button', { name: 'Reply to C' }).click();
    await card(page, 'Charlie').locator('textarea').fill('Add a backfill step first, then proceed.');
    await card(page, 'Charlie').locator('textarea').press('Enter');
    await expect.poll(() => card(page, 'Charlie').getByTestId('attention-item').filter({ hasText: 'data-loss risk' }).count()).toBe(0);
    // A/C histories not intermixed.
    await card(page, 'Charlie').getByRole('button', { name: 'Open' }).click();
    await expect.poll(() => page.getByTestId('transcript').innerText()).toContain('backfill');
    expect(await page.getByTestId('transcript').innerText()).not.toContain('edge case');

    // 6. Focus B; off-focus "voice" (typed into the global dock, same routing) to A.
    await page.locator('[data-testid="rail-item"][data-alias="Bob"]').click();
    await expect.poll(() => page.getByTestId('composer-target').innerText()).toContain('To: Bob');
    // Structured content renders the same way whichever provider produced it.
    // The sidebar shows the whole first line of a stopgap label (cut by the column's width, not in the text).
    expect(await page.locator('[data-testid="rail-item"][data-alias="Bob"] .agent-row-name .truncate').innerText()).toBe('Frontend dashboard components');
    // A change is folded to its row (what file, how many lines); opened, its diff.
    const edit = page.getByTestId('tool-call').filter({ hasText: 'src/orders.ts' }).filter({ has: page.getByTestId('diff') }).first();
    await expect.poll(() => edit.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
    expect(await edit.locator('summary').innerText()).toMatch(/\+5[\s\S]*−2/);
    await edit.locator('summary').click();
    await expect.poll(() => page.getByTestId('diff').first().innerText()).toContain('src/orders.ts');
    expect(await page.getByTestId('diff').first().innerText()).toMatch(/\+5[\s\S]*−2/);
    expect(await page.getByTestId('tool-call').filter({ hasText: 'npm test -- orders' }).count()).toBe(1);
    expect(await page.getByTestId('plan').innerText()).toContain('Plan 2/4');
    // Agent Markdown: GFM table, task list, highlighted code with a copy button, safe links.
    const md = page.getByTestId('transcript').locator('.md').filter({ hasText: 'What changed' });
    expect(await md.locator('h3').innerText()).toBe('What changed');
    expect(await md.locator('table tr').count()).toBe(3);
    expect(await md.locator('input[type="checkbox"]:checked').count()).toBe(1);
    expect(await md.locator('.md-code .hljs-keyword').count()).toBeGreaterThan(0);
    expect(await md.locator('a[href="https://example.com/orders"]').count()).toBe(1);
    await md.locator('h3').scrollIntoViewIfNeeded();
    await shot(page, '02b-focus-B-structured');
    // On an agent's page there is no voice bar: the mic sits beside its own box.
    expect(await page.getByTestId('dock-input').count()).toBe(0);
    expect(await page.locator('.composer [data-testid="mic-button"]').count()).toBe(1);
    // From the Overview, with Bob selected: a message naming Alice goes to Alice.
    await page.getByRole('button', { name: /^Overview/ }).click();
    await card(page, 'Bob').getByTestId('card-summary').click();
    const dock = page.getByTestId('dock-input');
    await dock.fill('Alice, add a regression test');
    await dock.press('Enter');
    await expect.poll(() => page.getByTestId('route-preview').innerText()).toContain('Alice');
    await shot(page, '03-dock-route-preview');
    await page.getByTestId('route-send').click();
    await expect.poll(() => page.getByTestId('voice-note').innerText()).toMatch(/Sent to (.+ · )?Alice/);

    // 7. Naming no one with Bob selected: it is for Bob, even though the words fit other agents' work.
    await dock.fill('look at that thing in the orders API schema');
    await dock.press('Enter');
    await expect.poll(() => page.getByTestId('voice-note').innerText()).toMatch(/Sent to (.+ · )?Bob/);
    await page.locator('[data-testid="rail-item"][data-alias="Bob"]').click();
    await expect.poll(() => page.getByTestId('transcript').innerText()).toContain('look at that thing in the orders API schema');
    expect(await page.getByTestId('transcript').innerText()).not.toContain('regression test');
    await shot(page, '04-dock-to-focused');

    // `!command` runs in the agent's folder; its output shows as the user's own command.
    await input.fill('!echo shell-$((6*7))');
    await expect.poll(() => page.locator('.composer-box.shell-mode').count()).toBe(1);
    await input.press('Enter');
    await expect.poll(() => page.getByTestId('transcript').innerText()).toContain('shell-42');
    await expect.poll(() => page.getByTestId('transcript').innerText()).toContain('You ran');
    // A suggested reply (from the last turn) fills the box with →.
    await expect.poll(() => input.getAttribute('data-suggestion')).toBe('Keep going and run the tests');
    await input.press('ArrowRight');
    await expect.poll(() => input.inputValue()).toBe('Keep going and run the tests');
    await input.fill('');
    await shot(page, '04b-shell-and-suggestion');

    // 8. Typed text in B's composer goes to B.
    await input.fill('Use the shared Button component.');
    await input.press('Enter');
    await expect.poll(() => page.getByTestId('transcript').innerText()).toContain('Use the shared Button component');

    // 11. Memory: save a project convention via the coordinator (from the Overview, Bob selected).
    await page.getByRole('button', { name: /^Overview/ }).click();
    await card(page, 'Bob').getByTestId('card-summary').click();
    await dock.fill('记住：这个项目总是先跑集成测试');
    await dock.press('Enter');
    await expect.poll(() => page.getByTestId('route-preview').getAttribute('data-route-kind')).toBe('coordinator');
    await page.getByTestId('route-send').click();
    await expect.poll(() => page.getByTestId('coordinator-log').innerText()).toContain('Saved to project');
    await page.locator('[data-testid="rail-item"][data-alias="Bob"]').click();
    // The agent's header shows which memory it works with; this project's note is there, for its next start.
    await page.getByTestId('memory-chip').click();
    await expect.poll(() => page.getByTestId('agent-memory').innerText()).toContain('总是先跑集成测试');
    await shot(page, '05-focus-B-memory');
    await page.getByTestId('side-close').click();
    // "Remember" on the user's own message keeps it as project memory.
    await page.locator('.msg.user').filter({ hasText: 'Use the shared Button component.' }).last().hover();
    await page.locator('.msg.user').filter({ hasText: 'Use the shared Button component.' }).last().getByTestId('remember').click();
    // A drafted note (not the raw message) to review: scope, title and body, then save.
    await expect.poll(() => page.getByTestId('remember-title').count()).toBe(1);
    await expect.poll(() => page.getByTestId('remember-scope-project').getAttribute('aria-checked')).toBe('true');
    expect(await page.getByTestId('remember-preview').innerText()).toContain('How to apply');
    await shot(page, '05b-remember-dialog');
    await page.getByTestId('remember-save').click();
    await expect.poll(() => page.getByTestId('remember-title').count()).toBe(0);
    // Kept: it says which running agents get it with their next message (the project's three).
    await expect.poll(() => page.getByTestId('remember-saved').count()).toBe(1);
    expect(await page.getByTestId('remember-saved').innerText()).toMatch(/Alice|Bob|Charlie/);
    // One row of buttons once kept: the drafting row (draft again, cancel, save) is gone.
    expect(await page.locator('.remember-foot').count()).toBe(1);
    expect(await page.getByTestId('remember-save').count()).toBe(0);
    await page.screenshot({ path: join(shots, '05c-remember-saved.png') });
    await page.getByTestId('remember-done').click();
    await page.getByTestId('memory-chip').click();
    await expect.poll(() => page.getByTestId('agent-memory').innerText()).toContain('Use the shared Button component');
    await page.getByTestId('side-close').click();

    // 9. Quit and relaunch: overview, cards, sessions and pending items restored.
    await app!.close();
    page = await launch();
    await expect.poll(() => page.getByTestId('agent-card').count()).toBe(3);
    await expect.poll(() => page.getByTestId('overview').isVisible()).toBe(true);
    await shot(page, '06-after-restart');
    // Overview selection: click a card to talk to it without opening it; double-click opens.
    await card(page, 'Bob').getByTestId('card-summary').click();
    await expect.poll(() => card(page, 'Bob').getAttribute('aria-selected')).toBe('true');
    const bar = page.getByTestId('dock-input');
    expect(await bar.getAttribute('placeholder')).toContain('Talking to Frontend dashboard components · Bob');
    await bar.fill('Make the cards a bit bigger.');
    await bar.press('Enter');
    await expect.poll(() => page.getByTestId('voice-note').innerText()).toMatch(/Sent to Frontend dashboard components · Bob/);
    expect(await page.getByTestId('route-preview').count()).toBe(0);
    await shot(page, '06b-overview-selected');
    await card(page, 'Bob').getByTestId('card-summary').dblclick();
    await expect.poll(() => page.getByTestId('composer-target').innerText()).toContain('To: Bob');
    await expect.poll(() => page.getByTestId('transcript').innerText()).toContain('Make the cards a bit bigger.');
    await page.keyboard.press('Escape');
    await expect.poll(() => page.getByTestId('overview').isVisible()).toBe(true);
    // Resume A's native (mock) session with real prior context.
    await card(page, 'Alice').getByRole('button', { name: 'Open' }).click();
    await page.getByTestId('composer-input').fill('Where were we?');
    await page.getByTestId('composer-input').press('Enter');
    await expect.poll(() => page.getByTestId('transcript').innerText(), { timeout: 10_000 }).toMatch(/Resumed native mock session/);
    await expect.poll(() => page.getByTestId('transcript').innerText(), { timeout: 10_000 }).toMatch(/Request (1[2-9]|[2-9][0-9]) in this session/);
    // The native history replaces the display cache: no duplicated messages.
    expect(await page.locator('[data-role="user"]', { hasText: "Turn 1: let's look at edge case 1" }).count()).toBe(1);
    await shot(page, '07-resumed-A');
  });
});
