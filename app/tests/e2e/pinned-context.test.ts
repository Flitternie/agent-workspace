import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import { expect, it } from 'vitest';

const appDir = resolve(__dirname, '../..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;

it('pins a message to per-task context, opens the side panel, syncs edits, and re-anchors after compaction', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'amw-pin-')));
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
      AMW_DATA_DIR: mkdtempSync(join(tmpdir(), 'amw-pind-')),
      AMW_MOCK_DELAY_MS: '20',
      AMW_NO_OPENAI: '1',
      AMW_NO_AUTOLISTEN: '1',
    },
  });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForSelector('.app');
    const inv = (c: string, p: unknown) => page.evaluate(([c, p]) => (window as any).amw.invoke(c, p), [c, p] as const) as Promise<any>;
    await inv('settings:update', { onboarding: { dismissed: true } });
    await page.waitForSelector('.app');

    const dir = join(home, 'shop');
    mkdirSync(dir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const p = await inv('project:add', { rootPath: dir, name: 'shop' });
    const a = await inv('task:create', { projectId: p.projectId, provider: 'mock', title: 'migration', name: 'migration', mockScript: 'quick', isolate: false });
    await inv('task:send', { taskId: a.taskId, text: 'Draft migration plan', via: 'text' });

    await page.getByTestId('agent-card').first().dblclick();
    await expect.poll(() => page.locator('.msg.assistant').count(), { timeout: 10_000 }).toBeGreaterThan(0);

    // Right-click the assistant reply and pin it to this agent's context.
    await page.locator('.msg.assistant').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Pin to context/ }).click();
    await page.getByTestId('pin-title-input').fill('Migration Plan');
    await page.getByTestId('pin-body-input').fill('1. Keep v1 API\n2. Add rollback test');
    await page.getByTestId('pin-save').click();

    // Header chip and draggable right-side Pinned Context panel both appear.
    await expect.poll(() => page.getByTestId('pin-chip').getAttribute('title'), { timeout: 5000 }).toMatch(/Pinned context: 1/);
    await expect.poll(() => page.getByTestId('pinned-context-panel').count(), { timeout: 5000 }).toBe(1);
    await expect.poll(() => page.getByTestId('pin-card').first().innerText()).toMatch(/Migration Plan/);

    // Append another message's constraint into the existing "Migration Plan" pin.
    await page.locator('.msg.user').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Append to pinned context/ }).click();
    await page.getByTestId('pin-body-input').fill('3. Zero downtime deploy');
    await page.getByTestId('pin-save').click();
    await expect.poll(() => page.getByTestId('pin-card').count(), { timeout: 5000 }).toBe(1);

    // Multi-message pick mode: select both user & assistant messages and pin them together.
    await page.locator('.msg.user').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Select multiple messages to pin/ }).click();
    await expect.poll(() => page.getByTestId('pin-pick-bar').count(), { timeout: 5000 }).toBe(1);
    await page.locator('.msg.assistant').first().click();
    await expect.poll(() => page.getByTestId('pin-pick-bar').innerText()).toMatch(/2 messages selected/);
    await page.getByTestId('pin-pick-confirm').click();
    await expect.poll(() => page.getByTestId('pin-body-input').inputValue()).toMatch(/\*\*User:\*\*[\s\S]*\*\*Assistant:\*\*/);
    await page.getByTestId('pin-title-input').fill('Turn 1 Q&A');
    await page.getByTestId('pin-save').click();
    await expect.poll(() => page.getByTestId('pin-card').count(), { timeout: 5000 }).toBe(2);

    // Cross-message text drag selection shows floating bar with "Pin 2 messages" and "+ Append".
    await page.evaluate(() => {
      const u = document.querySelector('.msg.user .md');
      const a = document.querySelector('.msg.assistant .md');
      if (!u || !a) throw new Error('missing messages');
      const range = document.createRange();
      range.setStart(u, 0);
      range.setEnd(a, a.childNodes.length);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.querySelector('.transcript')?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await expect.poll(() => page.getByTestId('selection-pin-btn').innerText(), { timeout: 5000 }).toMatch(/Pin 2 messages/);
    await expect.poll(() => page.getByTestId('selection-append-btn').count(), { timeout: 5000 }).toBe(1);
    await page.evaluate(() => window.getSelection()?.removeAllRanges());

    // Sending a message syncs the pins once.
    const box = page.getByTestId('composer-input');
    await box.fill('Fix quick lint error');
    await box.press('Enter');
    await expect.poll(() => page.getByTestId('pin-sent').count(), { timeout: 10_000 }).toBe(1);
    expect(await page.getByTestId('pin-sent').first().textContent()).toMatch(/Pinned context synced/);

    // Trigger compaction -> pin chip flags pending re-anchor -> next message re-anchors after compaction.
    await box.fill('/compact');
    await box.press('Enter');
    await expect.poll(() => page.getByTestId('pin-chip').getAttribute('class'), { timeout: 10_000 }).toContain('reinject');

    await box.fill('Continue step 2');
    await box.press('Enter');
    await expect.poll(() => page.getByTestId('pin-sent').count(), { timeout: 10_000 }).toBe(2);
    const allPinNotices = await page.getByTestId('pin-sent').evaluateAll((els) => els.map((e) => e.textContent ?? '').join('\n'));
    expect(allPinNotices).toMatch(/re-anchored after compaction/);

    // Unpin both cards from the side panel removes the header chip cleanly.
    while (true) {
      const before = await page.getByTestId('pin-card').count();
      if (before === 0) break;
      const card = page.getByTestId('pin-card').first();
      if ((await card.locator('[data-testid="pin-remove-btn"]').count()) === 0) {
        await card.locator('.am-note-head').click();
      }
      await card.getByTestId('pin-remove-btn').click();
      await expect.poll(() => page.getByTestId('pin-card').count(), { timeout: 5000 }).toBe(before - 1);
    }
    await expect.poll(() => page.getByTestId('pin-chip').count(), { timeout: 5000 }).toBe(0);
  } finally {
    await app.close();
  }
});
