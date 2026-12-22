// The coordinator reaches a team through its lead: its team tools read, create and set up a team and talk to the
// lead; messages for a node go to the lead, marked for it; it never messages, stops or forks a team's agents.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';
import { workspaceTools } from '../../src/main/main-agent';
import { coordinatorTools, researchTools } from '../../src/main/research-tools';

const opened: Workspace[] = [];
afterEach(async () => {
  for (const ws of opened.splice(0)) await ws.shutdown();
});

describe('the coordinator and teams', () => {
  it('talks to a team only through its lead', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-coord-'));
    const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, backgroundModel: async () => '', noMonitors: true });
    opened.push(ws);
    const repo = mkdtempSync(join(tmpdir(), 'amw-coord-repo-'));
    writeFileSync(join(repo, 'README.md'), 'x');
    execFileSync('git', ['init', '-q'], { cwd: repo });
    const p = await ws.addProject(repo, 'shop');
    await ws.researchCreate(p.projectId, 'Tuning', 'Raise accuracy', false);
    // (Laid out with the app's full access, as a lead would.)
    const app = Object.fromEntries(researchTools(ws, { kind: 'main' }).map((t) => [t.name, t]));
    await app.research_add.run({ type: 'aspect', title: 'Data', metric: 'quality', higher_is_better: true, baseline: 70 });
    const data = ws.researchGet(p.projectId)!.nodes.find((n) => n.title === 'Data')!;

    const coord = Object.fromEntries(coordinatorTools(ws).map((t) => [t.name, t]));
    expect(Object.keys(coord).sort()).toEqual(['research_approvals', 'research_attach', 'research_create', 'research_members', 'research_overview', 'research_read', 'research_settings', 'research_tell', 'research_usage']);

    // No lead yet: telling the lead starts one, with the message.
    expect(await coord.research_tell.run({ message: 'Find what limits accuracy.' })).toMatch(/started .* as its lead/);
    const leadId = ws.researchGet(p.projectId)!.leadTaskId!;
    const lead = ws.snapshot().tasks.find((t) => t.taskId === leadId)!;
    expect(ws.transcript(leadId).some((i) => i.role === 'user' && i.text.includes('Find what limits accuracy.'))).toBe(true);

    // A worker of the team: what is meant for it still goes to the lead, marked for its node.
    const worker = await ws.researchStartAgent(p.projectId, data.id, { isolate: false, message: 'Look at the data.' });
    const before = ws.transcript(worker.taskId).length;
    expect(await coord.research_tell.run({ message: 'Check the labels.', for: data.id })).toContain(`Told the lead (${lead.alias}), for "Data"`);
    await new Promise((r) => setTimeout(r, 100));
    expect(ws.transcript(leadId).some((i) => i.role === 'user' && i.text.includes('(For "Data") Check the labels.'))).toBe(true);
    expect(ws.transcript(worker.taskId).filter((i) => i.role === 'user' && i.text.includes('Check the labels.'))).toHaveLength(0);
    expect(ws.transcript(worker.taskId).length).toBeGreaterThanOrEqual(before);

    // The coordinator's own agent tools refuse a team's worker, not its lead; listing says how to reach it.
    const tools = Object.fromEntries(workspaceTools(ws).map((t) => [t.name, t]));
    for (const [name, args] of [
      ['send_to_agent', { agent: worker.alias, message: 'hi' }],
      ['stop_agent', { agent: worker.alias }],
      ['fork_agent', { agent: worker.alias, instruction: 'try another way' }],
    ] as const) {
      const said = await tools[name].run(args as Record<string, unknown>).catch((e: Error) => e.message);
      expect(said, name).toContain('research_tell');
    }
    expect(ws.teamWorker(lead.taskId)).toBeUndefined();
    expect(ws.teamWorker(worker.taskId)).toEqual({ team: 'Tuning', lead: lead.alias });
    expect(await tools.list_workspace_agents.run({})).toContain(`[in team "Tuning": reach it through its lead ${lead.alias}]`);
  });
});
