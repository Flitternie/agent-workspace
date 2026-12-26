import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { finishNotice, phoneNoticeTool, plainText } from '../../src/main/phone-notice';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';

describe('phone notices drafted by the agent', () => {
  it('notify_phone saves the draft and checks its fields', async () => {
    const saved: Array<{ title: string; body: string }> = [];
    const tool = phoneNoticeTool((n) => saved.push(n));
    expect(tool.name).toBe('notify_phone');
    await expect(tool.run({ title: '  Baseline run done ', body: '3 of 4 datasets finished; the 4th needs your GPU choice.' })).resolves.toMatch(/Saved/);
    expect(saved).toEqual([{ title: 'Baseline run done', body: '3 of 4 datasets finished; the 4th needs your GPU choice.' }]);
    await expect(tool.run({ title: '', body: 'x' })).rejects.toThrow();
  });

  it('uses the draft written during this turn', () => {
    const n = finishNotice({ alias: 'Bob', project: 'Repair', failed: false, since: 100, drafted: { title: 'Run done', body: 'All 3 datasets passed. Approve the plan to go on.', at: 150 }, reply: '## Summary\nI did things.' });
    expect(n).toEqual({ title: 'Run done', body: 'All 3 datasets passed. Approve the plan to go on.' });
  });

  it('ignores a draft from an earlier turn and falls back to the reply as plain text, naming the project', () => {
    const n = finishNotice({ alias: 'Bob', project: 'Repair', failed: false, since: 200, drafted: { title: 'Old', body: 'Old news', at: 150 }, reply: '## Summary\n\n**Done:** see [the report](results/r.md).\n```\ncode\n```\n- 3 of 4 passed' });
    expect(n.title).toBe('Bob · Repair finished');
    expect(n.body).toBe('Summary Done: see the report. 3 of 4 passed');
  });

  it('keeps the error title when the turn failed', () => {
    const n = finishNotice({ alias: 'Bob', failed: true, since: 0, drafted: { title: 'Run done', body: 'ok', at: 10 }, reply: 'Error: out of memory' });
    expect(n).toEqual({ title: 'Bob stopped with an error', body: 'Error: out of memory' });
  });

  it('clips a long fallback for the lock screen', () => {
    const body = finishNotice({ alias: 'Bob', failed: false, since: 0, reply: 'word '.repeat(100) }).body;
    expect(body.length).toBe(180);
    expect(body.endsWith('…')).toBe(true);
    expect(plainText('1. First\n2) Second')).toBe('First Second');
  });
});

describe('the workspace offers notify_phone while a phone wants notifications', () => {
  it('gives new agents the tool and the note, and keeps their draft', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amw-test-repo-'));
    execFileSync('git', ['init', '-q'], { cwd: dir });
    writeFileSync(join(dir, 'README.md'), '# test\n');
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: dir });
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-test-data-'));
    const started: Array<{ title: string; tools: Array<{ name: string; run: (a: Record<string, unknown>) => Promise<string> }>; instructions: string }> = [];
    class Spy extends MockAdapter {
      override createSession(args: Parameters<MockAdapter['createSession']>[0], onEvent: Parameters<MockAdapter['createSession']>[1]) {
        started.push({ title: args.title, tools: args.extraTools ?? [], instructions: args.developerInstructions ?? '' });
        return super.createSession(args, onEvent);
      }
    }
    const ws = new Workspace({ dataDir, adapters: { mock: new Spy(join(dataDir, 'mock-sessions'), 5) } });
    try {
      const p = await ws.addProject(dir, 'shop');
      await ws.createTask({ projectId: p.projectId, provider: 'mock', name: 'off', title: 'No phone', isolate: false, mockScript: 'work', instruction: 'Go.' });
      ws.setPhoneNotices(true);
      const on = await ws.createTask({ projectId: p.projectId, provider: 'mock', name: 'on', title: 'With phone', isolate: false, mockScript: 'work', instruction: 'Go.' });
      const deadline = Date.now() + 3000;
      while (started.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
      const off = started.find((s) => s.title === 'No phone')!;
      const withPhone = started.find((s) => s.title === 'With phone')!;
      expect(off.tools.map((t) => t.name)).not.toContain('notify_phone');
      expect(off.instructions).not.toMatch(/notify_phone/);
      expect(withPhone.instructions).toMatch(/notify_phone/);
      const tool = withPhone.tools.find((t) => t.name === 'notify_phone')!;
      await tool.run({ title: 'Done', body: 'All tests pass.' });
      expect(ws.phoneNotice(on.taskId)).toMatchObject({ title: 'Done', body: 'All tests pass.' });
    } finally {
      await ws.shutdown();
    }
  });
});
