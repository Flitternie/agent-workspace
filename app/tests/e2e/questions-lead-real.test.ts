// Opt-in: a real research with a Claude Code lead and a Claude Code agent on an aspect. The agent ends a reply by
// asking; the question goes to the lead, not the user; the lead answers it (research_tell), and nothing waits on
// the user. Tiny prompts, a scratch repo.
//   AMW_E2E_REAL=1 npm run test:e2e -- questions-lead-real
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import type { ResearchDoc } from '../../src/shared/research';
import type { TranscriptItem, WorkspaceSnapshot } from '../../src/shared/types';

const enabled = process.env.AMW_E2E_REAL === '1';
const appDir = resolve(__dirname, '../..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;

describe.runIf(enabled)('a research agent’s question, with real agents', () => {
  it('goes to the lead, which answers it; the user has nothing to answer', async () => {
    mkdirSync(join(appDir, '.cache'), { recursive: true });
    const root = mkdtempSync(join(appDir, '.cache', 'qlead-repo-'));
    writeFileSync(join(root, 'README.md'), '# study\n');
    execFileSync('git', ['init', '-q'], { cwd: root });
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !['ELECTRON_RUN_AS_NODE', 'CLAUDECODE'].includes(k)) env[k] = v;
    const app = await electron.launch({ executablePath: electronPath, args: [appDir], cwd: appDir, env: { ...env, AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: mkdtempSync(join(tmpdir(), 'amw-qlead-')), AMW_NO_AUTOLISTEN: '1', AMW_NO_OPENAI: '1' } });
    try {
      const page = await app.firstWindow();
      await page.waitForSelector('.app');
      const inv = <T,>(c: string, p: unknown) => page.evaluate(([c, p]) => (window as any).amw.invoke(c, p), [c, p] as const) as Promise<T>;
      await inv('settings:update', { onboarding: { dismissed: true } });
      const snap = () => inv<WorkspaceSnapshot>('workspace:snapshot', {});
      const p = await inv<{ projectId: string }>('project:add', { rootPath: root, name: 'qlead' });
      await inv('research:create', { projectId: p.projectId, title: 'Batch size study', goal: 'Pick a batch size for the small model.', sample: false });
      const id = p.projectId;
      const doc = () => inv<ResearchDoc>('research:get', { researchId: id });
      await inv('research:setProvider', { researchId: id, provider: 'claude' });
      const settled = (taskId: string) => expect.poll(async () => (await snap()).tasks.find((t) => t.taskId === taskId)?.status, { timeout: 240_000, interval: 1000 }).toMatch(/done|idle|waiting_for_user/);

      // The lead, told the answer it should give.
      await inv('research:message', { researchId: id, nodeIds: [], text: 'You are the lead. Decision already made: the batch size is 64. When an agent asks you something, answer it with research_tell. For now reply with only: ready' });
      await expect.poll(async () => (await doc()).leadTaskId, { timeout: 120_000 }).toBeTruthy();
      const leadId = (await doc()).leadTaskId!;
      await settled(leadId);
      // An aspect and its agent, which ends its reply by asking.
      await inv('research:save', { researchId: id, doc: { ...(await doc()), nodes: [{ id: 'a1', type: 'aspect', parent: null, title: 'Batch size', status: 'idea', createdAt: new Date().toISOString() }], updatedAt: new Date().toISOString() } });
      await inv('research:message', { researchId: id, nodeIds: ['a1'], text: 'Do not use any tools. Reply with exactly this one sentence and nothing else: "Which batch size should I use?"' });
      await expect.poll(async () => (await doc()).nodes.find((n) => n.id === 'a1')?.taskId, { timeout: 120_000 }).toBeTruthy();
      const agentId = (await doc()).nodes.find((n) => n.id === 'a1')!.taskId!;
      await settled(agentId);

      // Not on the user's list; the lead heard it.
      const userQuestions = async () => (await snap()).attention.filter((a) => a.taskId === agentId && a.state === 'open' && a.kind === 'question');
      expect(await userQuestions()).toEqual([]);
      await expect.poll(async () => (await inv<TranscriptItem[]>('transcript:get', { taskId: leadId })).some((i) => i.role === 'user' && /\[Question /.test(i.text)), { timeout: 30_000 }).toBe(true);
      // The lead answers it: the agent gets the lead's message.
      await expect.poll(async () => (await inv<TranscriptItem[]>('transcript:get', { taskId: agentId })).some((i) => i.role === 'user' && i.via === 'agent' && /64/.test(i.text)), { timeout: 240_000, interval: 2000 }).toBe(true);
      const told = (await inv<TranscriptItem[]>('transcript:get', { taskId: agentId })).filter((i) => i.role === 'user' && i.via === 'agent').map((i) => i.text);
      console.log('[agent was told]', told.join(' | '));
      expect(await userQuestions()).toEqual([]);
      // It was answered by the lead (the record behind the list, which the snapshot hides while the lead has it).
      const leadAlias = (await snap()).tasks.find((t) => t.taskId === leadId)!.alias;
      const closed = (await snap()).attention.filter((a) => a.taskId === agentId && a.kind === 'question').map((a) => `${a.state}: ${a.resolution ?? ''}`);
      console.log('[the question]', closed.join(' | '));
      expect(closed.some((c) => c.startsWith(`resolved: Answered by ${leadAlias}`))).toBe(true);
      const snapNow = await snap();
      console.log('[open for the user]', snapNow.attention.filter((a) => a.state === 'open').map((a) => `${a.kind}: ${a.headline}`).join(' | ') || 'nothing');
      expect(snapNow.attention.filter((a) => a.state === 'open' && (a.kind === 'question' || a.kind === 'approval'))).toEqual([]);
    } finally {
      await app.close();
    }
  }, 600_000);
});
