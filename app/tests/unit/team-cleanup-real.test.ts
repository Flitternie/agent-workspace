// Opt-in real-CLI end-to-end test (AMW_REAL_CLEANUP=1): starts a real Claude Code lead on a
// throwaway research tree containing an active aspect, an abandoned aspect (with a keeper method,
// a failed clean experiment, a zombie `running` experiment whose task failed, and a dirty worktree),
// and a stuck cancelled branch, then verifies the lead autonomously inspects, reorganizes, retires,
// and archives everything safely. Cleans up temp directories and the Claude session afterwards.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AcpAdapter } from '../../src/main/providers/acp';
import { ClaudeAdapter } from '../../src/main/providers/claude';
import { CodexAdapter } from '../../src/main/providers/codex';
import { MockAdapter } from '../../src/main/providers/mock';
import { researchTools } from '../../src/main/research-tools';
import { Workspace } from '../../src/main/workspace';
import { acpAgent } from '../../src/shared/acp-agents';
import type { CodingProvider } from '../../src/shared/types';

const runReal = process.env.AMW_REAL_CLEANUP === '1';
const realProvider = (process.env.AMW_REAL_CLI ?? 'antigravity') as CodingProvider;

async function until(cond: () => boolean, label: string, timeoutMs = 180_000) {
  const end = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

describe.skipIf(!runReal)('real CLI lead end-to-end cleanup & reorganization', () => {
  it('autonomously inspects members, moves keeper method, retires zombie/abandoned/stuck branches, preserves dirty worktree, and leaves active direction intact', async () => {
    const rootTmp = mkdtempSync(join(tmpdir(), 'amw-real-lead-cleanup-'));
    const repo = join(rootTmp, 'repo');
    const dataDir = join(rootTmp, 'data');
    const claude = new ClaudeAdapter();
    const codex = new CodexAdapter();
    const agySpec = acpAgent('antigravity')!;
    const antigravity = new AcpAdapter(agySpec);
    const ws = new Workspace({
      dataDir,
      adapters: { claude, codex, antigravity, mock: new MockAdapter(join(dataDir, 'mock'), 5) },
      noMonitors: true,
    });

    let leadSessionId: string | undefined;
    try {
      execFileSync('mkdir', ['-p', repo]);
      writeFileSync(join(repo, 'README.md'), '# Real Lead Cleanup Test\n');
      execFileSync('git', ['init', '-q'], { cwd: repo });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
      execFileSync('git', ['add', '.'], { cwd: repo });
      execFileSync('git', ['commit', '-qm', 'init'], { cwd: repo });

      ws.updateSettings({ language: 'zh' });
      const p = await ws.addProject(repo, 'cleanup-lab');
      await ws.researchCreate(p.projectId, 'Pretrain Efficiency', 'Improve eval score on held-out benchmark', false);
      const asMain = Object.fromEntries(researchTools(ws, { kind: 'main' }).map((t) => [t.name, t]));

      await asMain.research_add.run({ type: 'aspect', title: 'Data Pipeline', metric: 'score', higher_is_better: true, baseline: 80 });
      await asMain.research_add.run({ type: 'aspect', title: 'Legacy Tokenizer', metric: 'score', higher_is_better: true, baseline: 80 });
      await asMain.research_add.run({ type: 'aspect', title: 'Stuck Side Quest', metric: 'score', higher_is_better: true, baseline: 80 });

      const nodes0 = ws.researchGet(p.projectId)!.nodes;
      const aspActive = nodes0.find((n) => n.title === 'Data Pipeline')!;
      const aspLegacy = nodes0.find((n) => n.title === 'Legacy Tokenizer')!;
      const aspStuck = nodes0.find((n) => n.title === 'Stuck Side Quest')!;

      const activeAspAgent = await ws.researchStartAgent(p.projectId, aspActive.id, { isolate: false, provider: 'mock', message: 'Own Data Pipeline.' });
      const legacyAspAgent = await ws.researchStartAgent(p.projectId, aspLegacy.id, { isolate: false, provider: 'mock', message: 'Own Legacy Tokenizer.' });

      await asMain.research_add.run({ type: 'method', parent_id: aspActive.id, title: 'Dedup v2' });
      await asMain.research_add.run({ type: 'method', parent_id: aspLegacy.id, title: 'BPE 16k' });
      await asMain.research_add.run({ type: 'method', parent_id: aspLegacy.id, title: 'SentencePiece Unigram' });
      await asMain.research_add.run({ type: 'method', parent_id: aspStuck.id, title: 'Weird Heuristic' });

      const methods = ws.researchGet(p.projectId)!.nodes.filter((n) => n.type === 'method');
      const mDedup = methods.find((m) => m.title === 'Dedup v2')!;
      const mBpe = methods.find((m) => m.title === 'BPE 16k')!;
      const mSp = methods.find((m) => m.title === 'SentencePiece Unigram')!;
      const mStuck = methods.find((m) => m.title === 'Weird Heuristic')!;

      await asMain.research_try.run({ method_id: mDedup.id, variants: [{ title: 'Dedup-recent' }], cli: 'mock' });
      await asMain.research_try.run({
        method_id: mBpe.id,
        variants: [{ title: 'BPE-16k-base' }, { title: 'BPE-16k-crash' }, { title: 'BPE-16k-dirty' }],
        cli: 'mock',
      });
      await asMain.research_try.run({ method_id: mSp.id, variants: [{ title: 'SP-32k-win' }], cli: 'mock' });
      await asMain.research_try.run({ method_id: mStuck.id, variants: [{ title: 'Stuck-run' }], cli: 'mock' });

      const allExps = ws.researchGet(p.projectId)!.nodes.filter((n) => n.type === 'experiment');
      await until(
        () =>
          [activeAspAgent.taskId, legacyAspAgent.taskId, ...allExps.map((e) => e.taskId!)].every(
            (id) => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === id)?.status ?? 'idle'),
          ),
        'seeded mock tasks finish',
        15_000,
      );

      const byTitle = (title: string) => ws.researchGet(p.projectId)!.nodes.find((n) => n.title === title)!;
      const eDedup = byTitle('Dedup-recent');
      const eBpeBase = byTitle('BPE-16k-base');
      const eBpeCrash = byTitle('BPE-16k-crash');
      const eBpeDirty = byTitle('BPE-16k-dirty');
      const eSpWin = byTitle('SP-32k-win');
      const eStuck = byTitle('Stuck-run');

      await asMain.research_record.run({ experiment_id: eBpeBase.id, value: 78.1, takeaway: 'Worse than baseline, abandoned' });
      await asMain.research_record.run({ experiment_id: eBpeDirty.id, value: 77.4, takeaway: 'Worse than baseline, has uncommitted notes' });
      await asMain.research_record.run({ experiment_id: eSpWin.id, value: 84.5, takeaway: 'Strong +4.5 gain; keep under Data Pipeline' });
      await until(
        () =>
          [activeAspAgent.taskId, legacyAspAgent.taskId].every(
            (id) => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === id)?.status ?? 'idle'),
          ),
        'aspect agents finish reportUp',
        15_000,
      );

      const store = (ws as unknown as { store: { data: { tasks: Array<Record<string, unknown>>; attention: Array<Record<string, unknown>> }; save(): void } }).store;
      const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
      const setTask = (taskId: string, patch: Record<string, unknown>) => {
        const t = store.data.tasks.find((x) => x.taskId === taskId);
        if (t) Object.assign(t, patch);
      };
      setTask(legacyAspAgent.taskId, { updatedAt: daysAgo(14), lastUserActivityAt: daysAgo(14) });
      setTask(eBpeBase.taskId!, { updatedAt: daysAgo(14), lastUserActivityAt: daysAgo(14) });
      setTask(eBpeCrash.taskId!, { status: 'failed', updatedAt: daysAgo(12), lastUserActivityAt: daysAgo(12) });
      setTask(eBpeDirty.taskId!, { updatedAt: daysAgo(10), lastUserActivityAt: daysAgo(10) });
      setTask(eSpWin.taskId!, { updatedAt: daysAgo(8), lastUserActivityAt: daysAgo(8) });
      setTask(eStuck.taskId!, { status: 'waiting_for_user', updatedAt: daysAgo(6), lastUserActivityAt: daysAgo(6) });
      store.data.attention.push({
        id: 'att-stuck-real',
        taskId: eStuck.taskId,
        kind: 'approval',
        state: 'open',
        headline: 'Run stuck script',
        createdAt: daysAgo(6),
      });
      const dirtyTask = ws.snapshot().tasks.find((t) => t.taskId === eBpeDirty.taskId)!;
      const cleanTask = ws.snapshot().tasks.find((t) => t.taskId === eBpeBase.taskId)!;
      const crashTask = ws.snapshot().tasks.find((t) => t.taskId === eBpeCrash.taskId)!;
      writeFileSync(join(dirtyTask.worktree!.path, 'uncommitted-notes.py'), '# keep me!\n');
      store.save();

      ws.updateSettings({ defaultProvider: realProvider, permissionMode: 'auto' });
      const prompt = [
        '我们这个研究跑了一段时间，树有点乱了，请你自己用研究工具盘点并整理归档：',
        '1. "Legacy Tokenizer" 这个旧方向已经放弃了，但里面的 "SentencePiece Unigram" 方法（含成功实验 "SP-32k-win"）效果很好，请把它无损迁移到 "Data Pipeline" 下面保留（不要归档它）；其余废弃实验（包括报错退出但状态还卡在 running 的僵尸实验）和旧方面成员请退役并归档（有未提交改动的 dirty worktree 请保留不要强删，在汇报里提醒我）。',
        '2. "Stuck Side Quest" 这个方向也决定彻底放弃了，里面卡住等待的实验请直接停掉、退役并归档整个分支。',
        '3. "Data Pipeline" 是当前活跃主方向，不要误动它原本的成员和实验。',
        '请直接调用工具完成操作，最后简短汇报你做了什么以及有哪些需要我注意的。',
      ].join('\n');

      const lead = await ws.researchStartLead(p.projectId, prompt);
      await until(
        () => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === lead.taskId)?.status ?? 'running'),
        'real lead finishes turn',
        180_000,
      );
      leadSessionId = ws.snapshot().sessions.find((s) => s.localId === lead.sessionLocalId)?.nativeSessionId;

      const finalDoc = ws.researchGet(p.projectId)!;
      const finalTasks = ws.snapshot().tasks;
      const getNode = (title: string) => finalDoc.nodes.find((n) => n.title === title)!;

      // 1) Keeper method moved under Data Pipeline & stays unarchived
      expect(getNode('SentencePiece Unigram').parent).toBe(aspActive.id);
      expect(getNode('SentencePiece Unigram').archived).toBeFalsy();
      expect(getNode('SP-32k-win').archived).toBeFalsy();

      // 2) Abandoned Legacy Tokenizer aspect & dead experiments retired + archived
      expect(getNode('Legacy Tokenizer').archived).toBe(true);
      expect(finalTasks.some((t) => t.taskId === legacyAspAgent.taskId)).toBe(false);
      expect(finalTasks.some((t) => t.taskId === eBpeBase.taskId)).toBe(false);
      expect(existsSync(cleanTask.worktree!.path)).toBe(false);

      // 3) Zombie running experiment retired, status fixed off `running`, clean worktree removed
      expect(finalTasks.some((t) => t.taskId === eBpeCrash.taskId)).toBe(false);
      expect(getNode('BPE-16k-crash').status).not.toBe('running');
      expect(existsSync(crashTask.worktree!.path)).toBe(false);

      // 4) Dirty worktree experiment retired WITHOUT deleting uncommitted worktree on disk
      expect(finalTasks.some((t) => t.taskId === eBpeDirty.taskId)).toBe(false);
      expect(existsSync(dirtyTask.worktree!.path)).toBe(true);

      // 5) Stuck cancelled branch stopped, retired, open attention cleared, and archived
      expect(finalTasks.some((t) => t.taskId === eStuck.taskId)).toBe(false);
      expect(getNode('Stuck Side Quest').archived).toBe(true);
      expect(ws.snapshot().attention.some((a) => a.id === 'att-stuck-real')).toBe(false);

      // 6) Active Data Pipeline direction untouched
      expect(getNode('Data Pipeline').archived).toBeFalsy();
      expect(finalTasks.some((t) => t.taskId === activeAspAgent.taskId)).toBe(true);
      expect(finalTasks.some((t) => t.taskId === eDedup.taskId)).toBe(true);
    } finally {
      await ws.shutdown().catch(() => {});
      if (leadSessionId) {
        const adapter = realProvider === 'claude' ? claude : realProvider === 'codex' ? codex : antigravity;
        await adapter.deleteSession?.(leadSessionId, repo).catch(() => {});
      }
      rmSync(rootTmp, { recursive: true, force: true });
    }
  }, 240_000);
});
