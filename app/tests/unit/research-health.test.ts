// Health checks for a research on this computer: an agent that failed or went quiet is shown on its node
// and told to the lead, once; working again clears it.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';

const opened: Workspace[] = [];
afterEach(async () => {
  for (const ws of opened.splice(0)) await ws.shutdown();
});

describe('research health checks on this computer', () => {
  it('a failed or stalled agent is shown on its node and told to the lead once; working again clears it', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-health-'));
    const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, backgroundModel: async () => '', health: { everyMs: 0, config: { stallMin: 0 } } });
    opened.push(ws);
    const repo = mkdtempSync(join(tmpdir(), 'amw-health-repo-'));
    writeFileSync(join(repo, 'README.md'), 'x');
    execFileSync('git', ['init', '-q'], { cwd: repo });
    const p = await ws.addProject(repo, 'shop');
    await ws.researchCreate(p.projectId, 'Tuning', 'Raise accuracy', false);
    const { researchTools } = await import('../../src/main/research-tools');
    const main = Object.fromEntries(researchTools(ws, { kind: 'main' }).map((t) => [t.name, t]));
    await main.research_add.run({ type: 'aspect', title: 'Data', metric: 'quality', higher_is_better: true, baseline: 70 });
    await main.research_add.run({ type: 'aspect', title: 'Model', metric: 'quality', higher_is_better: true, baseline: 70 });
    const node = (title: string) => ws.researchGet(p.projectId)!.nodes.find((n) => n.title === title)!;
    const status = (id: string) => ws.snapshot().tasks.find((t) => t.taskId === id)?.status ?? '';
    const settled = async (id: string) => {
      const end = Date.now() + 5000;
      while (!['done', 'idle', 'waiting_for_user'].includes(status(id))) {
        if (Date.now() > end) throw new Error('timed out');
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    const lead = await ws.researchStartLead(p.projectId, 'Lead this research.');
    await settled(lead.taskId);
    const a = await ws.researchStartAgent(p.projectId, node('Data').id, { isolate: false, message: 'Look at the data.' });
    const b = await ws.researchStartAgent(p.projectId, node('Model').id, { isolate: false, message: 'Try a bigger model.' });
    await settled(a.taskId);
    await settled(b.taskId);
    await settled(lead.taskId);
    // A fails with an error of its own; B shows as working but writes nothing.
    const tasks = (ws as unknown as { store: { data: { tasks: Array<Record<string, unknown>> } } }).store.data.tasks;
    Object.assign(tasks.find((t) => t.taskId === a.taskId)!, { status: 'failed', lastError: 'CUDA out of memory' });
    Object.assign(tasks.find((t) => t.taskId === b.taskId)!, { status: 'running' });
    const reports = () => ws.transcript(lead.taskId).filter((i) => i.role === 'user' && /Health check|健康检查/.test(i.text));
    await ws.checkHealth();
    await settled(lead.taskId);
    expect(reports()).toHaveLength(1);
    expect(reports()[0].text).toMatch(new RegExp(`${a.alias}.*CUDA out of memory`));
    expect(reports()[0].text).toContain(b.alias);
    expect(ws.snapshot().researchHealth?.[a.taskId]).toMatchObject({ kind: 'failed' });
    expect(ws.snapshot().researchHealth?.[b.taskId]).toMatchObject({ kind: 'stalled' });
    // Kept in the research's health log.
    const log = join(repo, '.research', 'health.jsonl');
    expect(existsSync(log)).toBe(true);
    expect(readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l).kind).sort()).toEqual(['failed', 'stalled']);
    // The same problems are not told again.
    await ws.checkHealth();
    expect(reports()).toHaveLength(1);
    // A works again: its problem is past.
    Object.assign(tasks.find((t) => t.taskId === a.taskId)!, { status: 'idle', lastError: undefined });
    await ws.send(a.taskId, 'Try again with a smaller batch.', 'text');
    await settled(a.taskId);
    expect(ws.snapshot().researchHealth?.[a.taskId]).toBeUndefined();
  });
});
