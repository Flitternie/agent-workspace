// The real entry from scratch: no demo agents, readiness checks, settings and
// the Chinese UI (persisted across restarts). No agent sessions are started.
// A home of its own with one saved Claude Code session, and stand-in CLIs (installed, signed out): never the
// user's own sessions, settings or CLIs (a real CLI's first start in an empty home is slow and varies).
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, describe, expect, it } from 'vitest';

const appDir = resolve(__dirname, '../..');
const shots = join(appDir, 'test-results');
mkdirSync(shots, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), 'amw-settings-'));
const home = realpathSync(mkdtempSync(join(tmpdir(), 'amw-settings-home-')));

/**
 * One saved Claude Code session ("Do orders."), in the home's own Claude config folder (its history is read from
 * there on import), and listed through the app's discovery fixture (it would skip folders under the temp folder).
 */
function savedSession(): string {
  const cwd = join(home, 'shop');
  mkdirSync(cwd, { recursive: true });
  const id = '11111111-2222-4333-8444-555555555555';
  const dir = join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const base = { sessionId: id, cwd, version: '2.0.0', entrypoint: 'cli', userType: 'external', isSidechain: false, timestamp: new Date().toISOString() };
  writeFileSync(
    join(dir, `${id}.jsonl`),
    [
      { ...base, type: 'user', uuid: 'u1', parentUuid: null, message: { role: 'user', content: 'Do orders.' } },
      { ...base, type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { id: 'm1', type: 'message', role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: 'Orders are done.' }] } },
    ]
      .map((l) => JSON.stringify(l))
      .join('\n') + '\n',
  );
  const fixture = join(home, 'sessions.json');
  writeFileSync(fixture, JSON.stringify([{ provider: 'claude', nativeSessionId: id, cwd, title: 'Do orders.', updatedAt: new Date().toISOString() }]));
  return fixture;
}
const sessionsFixture = savedSession();

/** Claude Code and Codex as installed but signed out, answering at once. */
function fakeClis(): string {
  const dir = join(home, 'bin');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'claude'), `#!/bin/sh\nif [ "$1" = auth ]; then echo '{"loggedIn":false}'; exit 1; fi\n[ "$1" = --version ] && { echo "2.1.323 (Claude Code)"; exit 0; }\nexit 1\n`, { mode: 0o755 });
  writeFileSync(join(dir, 'codex'), `#!/bin/sh\nif [ "$1" = login ]; then echo "Not logged in"; exit 1; fi\n[ "$1" = --version ] && { echo "codex-cli 0.162.1"; exit 0; }\nexit 1\n`, { mode: 0o755 });
  return dir;
}
const bin = fakeClis();
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;
let app: ElectronApplication | undefined;

async function launch(): Promise<Page> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && k !== 'AMW_MODE') env[k] = v;
  app = await electron.launch({ executablePath: electronPath, args: [appDir], cwd: appDir, env: { ...env, HOME: home, PATH: `${bin}:${env.PATH}`, AMW_ACP_OFF: '1', CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'), AMW_DISCOVER_FIXTURE: sessionsFixture, AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: dataDir, AMW_NO_OPENAI: '1', AMW_NO_AUTOLISTEN: '1' } });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 820 }).catch(() => {});
  await page.waitForSelector('.app');
  return page;
}

const invoke = <T,>(page: Page, channel: string, payload: unknown) =>
  page.evaluate(([c, p]) => (window as unknown as { amw: { invoke(c: string, p: unknown): Promise<unknown> } }).amw.invoke(c as string, p), [channel, payload] as const) as Promise<T>;

afterAll(async () => {
  await app?.close().catch(() => {});
});

describe('real entry: first run, settings, language', () => {
  it('starts empty, shows readiness, switches to Chinese and remembers it', async () => {
    let page = await launch();
    // A fresh workspace opens on the first-run guide; each CLI settles (never stuck checking).
    await expect.poll(() => page.getByTestId('onboarding').count(), { timeout: 30_000 }).toBe(1);
    const settling = async () => {
      // Connected already (the step folds), or each row shows ready / signed out / missing.
      if ((await page.getByTestId('onboarding-step-1').getAttribute('data-done')) === 'true') return false;
      const rows = page.locator('[data-testid="onboarding-claude"], [data-testid="onboarding-codex"]');
      return (await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-state')))).includes('checking');
    };
    await expect.poll(settling, { timeout: 30_000 }).toBe(false);
    // Skipped, it gives way to the empty Overview.
    await page.getByTestId('onboarding-skip').click();
    await expect.poll(() => page.getByTestId('setup-check').count()).toBe(1);
    expect(await page.getByTestId('load-demo').count()).toBe(0);
    // Each CLI ends up ready, signed out or missing — never stuck checking.
    await expect.poll(async () => (await page.getByTestId('setup-check').getByTestId('readiness').evaluateAll((els) => els.map((e) => e.getAttribute('data-state')))).slice(0, 2).includes('checking'), { timeout: 30_000 }).toBe(false);

    await page.getByTestId('new-task').click();
    expect(await page.getByRole('dialog').innerText()).not.toContain('Mock');
    await page.keyboard.press('Escape');

    await page.getByTestId('open-settings').click();
    // Keeps the workspace sidebar live on the left + slim 8-tab Settings nav beside it.
    await expect.poll(() => page.getByTestId('settings-tabs').count()).toBe(1);
    expect(await page.locator('.settings-nav [data-testid^="settings-tab-"]').count()).toBe(8);
    await page.getByTestId('lang-zh').click();
    await page.getByTestId('settings-tab-agents').click();
    await expect.poll(() => page.getByTestId('provider-claude').count()).toBe(1);
    await expect.poll(() => page.getByTestId('settings-page').innerText()).toContain('Agent 连接');
    // Settings is a page with cross-tab search, not a dialog.
    expect(await page.getByRole('dialog').count()).toBe(0);
    await page.getByTestId('settings-search').fill('权限');
    await expect.poll(() => page.locator('.settings-section').count()).toBe(1);
    await page.getByTestId('settings-search').fill('');
    await page.getByTestId('perm-auto').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shots, 'settings-zh.png') });
    await page.keyboard.press('Escape');
    await expect.poll(() => page.locator('.stage-head h1').innerText()).toBe('总览');
    await page.screenshot({ path: join(shots, 'first-run-zh.png') });

    // Sessions from any folder on this computer can be continued here (import only; nothing is started).
    await page.getByTestId('resume-session').click();
    await expect.poll(() => page.getByTestId('session-row').count(), { timeout: 30_000 }).toBe(1);
    expect(await page.getByTestId('session-row').innerText()).toContain('Do orders.');
    await page.screenshot({ path: join(shots, 'sessions-zh.png') });
    await page.getByTestId('session-row').first().getByRole('button').click();
    await expect.poll(() => page.getByTestId('composer-target').count(), { timeout: 15_000 }).toBe(1);
    expect(await page.getByTestId('composer-target').innerText()).toContain('小王');
    // The past conversation is shown right away, without resuming anything.
    await expect.poll(() => page.getByTestId('transcript').innerText(), { timeout: 30_000 }).toContain('Orders are done.');
    await page.screenshot({ path: join(shots, 'session-imported-zh.png') });
    await page.keyboard.press('Escape');

    await app!.close();
    page = await launch();
    await expect.poll(() => page.locator('.stage-head h1').innerText()).toBe('总览');
    await page.getByTestId('open-settings').click();
    await page.getByTestId('lang-en').click();
    await page.keyboard.press('Escape');
    await expect.poll(() => page.locator('.stage-head h1').innerText()).toBe('Overview');
    await page.screenshot({ path: join(shots, 'first-run-en.png') });
  }, 120_000);

  it('Advanced: picks a choice per row, keeps it after a restart, restores the defaults', async () => {
    await app?.close();
    let page = await launch();
    await page.getByTestId('open-settings').click();
    // Paged view with overscroll resistance: a gentle wheel nudge stays on General,
    // while sustained overscroll past the bottom edge steps smoothly into Appearance.
    await expect.poll(() => page.getByTestId('settings-tab-general').getAttribute('aria-selected')).toBe('true');
    const contentBox = await page.getByTestId('settings-content').boundingBox();
    expect(contentBox).toBeTruthy();
    await page.mouse.move(contentBox!.x + contentBox!.width / 2, contentBox!.y + contentBox!.height / 2);
    await page.mouse.wheel(0, 60);
    await page.waitForTimeout(80);
    expect(await page.getByTestId('settings-tab-general').getAttribute('aria-selected')).toBe('true');
    await page.mouse.wheel(0, 90);
    await page.mouse.wheel(0, 90);
    await expect.poll(() => page.getByTestId('settings-tab-appearance').getAttribute('aria-selected'), { timeout: 3000 }).toBe('true');
    await page.getByTestId('settings-tab-advanced').click();
    const value = (key: string) => page.getByTestId(`adv-${key}`).getAttribute('data-value');
    expect(await value('openTurns')).toBe('1');
    expect(await value('toolsOpen')).toBe('folded');
    await expect.poll(() => page.getByTestId('advanced-reset').isDisabled()).toBe(true);
    await page.getByTestId('adv-openTurns').click();
    await page.getByTestId('adv-openTurns-menu').locator('[data-value="3"]').click();
    await page.getByTestId('adv-toolsOpen').click();
    await page.getByTestId('adv-toolsOpen-menu').locator('[data-value="failed"]').click();
    await page.getByTestId('adv-idleAfterDays').click();
    await page.getByTestId('adv-idleAfterDays-menu').locator('[data-value="0"]').click();
    await expect.poll(() => value('openTurns')).toBe('3');
    await page.getByTestId('settings-advanced').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shots, 'settings-advanced.png') });
    await app!.close();
    page = await launch();
    await page.getByTestId('open-settings').click();
    // Sleep, in General: on unless turned off, and kept.
    expect(await page.getByTestId('keep-awake').isChecked()).toBe(true);
    // Controlled by the saved setting: it flips once saved.
    await page.getByTestId('keep-awake').click();
    await expect.poll(() => invoke<{ settings: { keepAwake?: boolean } }>(page, 'workspace:snapshot', {}).then((x) => x.settings.keepAwake)).toBe(false);
    await page.getByTestId('keep-awake').click();
    await expect.poll(() => page.getByTestId('keep-awake').isChecked()).toBe(true);
    await page.getByTestId('settings-tab-advanced').click();
    expect(await value('openTurns')).toBe('3');
    expect(await value('toolsOpen')).toBe('failed');
    expect(await value('idleAfterDays')).toBe('0');
    await page.getByTestId('advanced-reset').click();
    await expect.poll(() => value('openTurns')).toBe('1');
    expect(await value('idleAfterDays')).toBe('3');
    await expect.poll(() => page.getByTestId('advanced-reset').isDisabled()).toBe(true);
    await page.keyboard.press('Escape');
  }, 120_000);
});
