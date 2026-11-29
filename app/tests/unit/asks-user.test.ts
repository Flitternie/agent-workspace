import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { asksUser } from '../../src/main/attention';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';

describe('does a reply leave the user something to answer', () => {
  it('statements that only use words like 是否 do not', () => {
    // From research agents' replies that were counted as questions.
    expect(asksUser('当前进展: 27B bf16 TP2 的 K=8 剖析作业 138401 已在 MLL 提交。结果出来后我按结论决定是否改 cos-ser。')).toBe(false);
    expect(asksUser('S_0.5、S_1、S1g、Tk 同优先级，按 (task, r) 交错，S1g 对 S_1 检验是否衰减。之后需要决定的事我直接发你。')).toBe(false);
    expect(asksUser('Ran the suite. Should I have used the cache? It turned out not to matter. All tests pass now.')).toBe(false);
  });

  it('a reply that ends by asking does', () => {
    expect(asksUser('两种都试过了。要不要我把 8B 也换成新环境？')).toBe(true);
    expect(asksUser('The migration is ready. Should I run it on production?')).toBe(true);
    expect(asksUser('方案 A 更快，方案 B 更省显存。你来定用哪个。')).toBe(true);
    expect(asksUser('Done. Let me know if you want the plots too.')).toBe(true);
  });
});

describe('a turn another agent started', () => {
  it('answers that agent: its question is not left for the user', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-ask-'));
    const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, backgroundModel: async () => '' });
    try {
      const repo = mkdtempSync(join(tmpdir(), 'amw-ask-repo-'));
      writeFileSync(join(repo, 'README.md'), 'x');
      execFileSync('git', ['init', '-q'], { cwd: repo });
      const p = await ws.addProject(repo);
      const a = await ws.createTask({ projectId: p.projectId, provider: 'mock', isolate: false, mockScript: 'ask:Should I rerun the 8B job?' });
      const b = await ws.createTask({ projectId: p.projectId, provider: 'mock', isolate: false, mockScript: 'ask:Should I rerun the 8B job?' });
      const until = async (pred: () => boolean) => {
        const end = Date.now() + 5000;
        while (!pred()) {
          if (Date.now() > end) throw new Error('timed out');
          await new Promise((r) => setTimeout(r, 20));
        }
      };
      const settled = (id: string) => () => ['done', 'idle', 'waiting_for_user'].includes(ws.snapshot().tasks.find((t) => t.taskId === id)!.status);
      const questions = (id: string) => ws.snapshot().attention.filter((x) => x.taskId === id && x.state === 'open' && x.kind === 'question');

      // From another agent (research_tell).
      await ws.researchTell(b.taskId, a.taskId, 'How is the 8B run going?');
      await until(settled(a.taskId));
      expect(ws.transcript(a.taskId).find((i) => i.role === 'user')?.via).toBe('agent');
      expect(questions(a.taskId)).toEqual([]);

      // From the user: the same question is for them.
      await ws.send(b.taskId, 'How is the 8B run going?', 'text');
      await until(settled(b.taskId));
      expect(questions(b.taskId)).toHaveLength(1);
    } finally {
      await ws.shutdown();
    }
  });

  it('questions counted under the earlier rules are looked at again when the app starts', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-ask-'));
    const first = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, backgroundModel: async () => '' });
    const repo = mkdtempSync(join(tmpdir(), 'amw-ask-repo-'));
    writeFileSync(join(repo, 'README.md'), 'x');
    execFileSync('git', ['init', '-q'], { cwd: repo });
    const p = await first.addProject(repo);
    const tasks = [];
    for (let i = 0; i < 3; i++) tasks.push(await first.createTask({ projectId: p.projectId, provider: 'mock', isolate: false }));
    const internals = first as unknown as { store: { data: { attention: Array<Record<string, unknown>> }; transcript(id: string): Array<Record<string, unknown>>; touchTranscript(id: string): void; save(): void } };
    const said = (taskId: string, text: string) => {
      internals.store.transcript(taskId).push({ id: `u-${taskId}`, taskId, role: 'user', text, via: 'text', createdAt: new Date().toISOString() });
      internals.store.touchTranscript(taskId);
    };
    const ask = (taskId: string, details: string) => internals.store.data.attention.push({ id: `q-${taskId}`, taskId, kind: 'question', state: 'open', headline: details, details, createdAt: new Date().toISOString() });
    said(tasks[0].taskId, '【来自 小沈2】有没有悬着的问题？');
    ask(tasks[0].taskId, '没有悬着的问题。之后需要决定的事我直接发你？');
    said(tasks[1].taskId, 'How is it going?');
    ask(tasks[1].taskId, '结果出来后我按结论决定是否改 cos-ser。');
    said(tasks[2].taskId, 'How is it going?');
    ask(tasks[2].taskId, '两种都试过了。要不要把 8B 也换成新环境？');
    internals.store.save();
    await first.shutdown();
    const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, backgroundModel: async () => '' });
    try {
      const open = ws.snapshot().attention.filter((x) => x.state === 'open' && x.kind === 'question').map((x) => x.taskId);
      expect(open).toEqual([tasks[2].taskId]);
    } finally {
      await ws.shutdown();
    }
  });
});
