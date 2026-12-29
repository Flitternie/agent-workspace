// The app back after the research runtime worked on its own: an agent the runtime started becomes the app's
// (under its name, watched in its run until its turn ends), and what only the app can do is done. The host is
// a local shell with its own HOME.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { MockAdapter } from '../../src/main/providers/mock';
import { detachedSpawn, leaveRun, stopRun, type RemoteRunner } from '../../src/main/util/detached';
import { Workspace } from '../../src/main/workspace';

const home = mkdtempSync(join(tmpdir(), 'amw-rto-'));
const env = { ...process.env, HOME: home };
const runner: RemoteRunner = {
  spawn: (command) => spawn('sh', ['-c', command], { env, stdio: 'pipe' }),
  run: (command) =>
    new Promise((resolve) => {
      const p = spawn('sh', ['-c', command], { env, stdio: 'pipe' });
      let stdout = '';
      let stderr = '';
      p.stdout.on('data', (d) => (stdout += d));
      p.stderr.on('data', (d) => (stderr += d));
      p.on('close', (code) => resolve({ code: code ?? 255, stdout, stderr }));
    }),
};
const opened: Workspace[] = [];
const runs: string[] = [];
afterAll(async () => {
  for (const ws of opened) await ws.shutdown();
  for (const id of runs) await stopRun(runner, id).catch(() => {});
});

describe.runIf(process.platform !== 'win32')('the app taking over what the research runtime did', () => {
  it('persists the desktop handoff before acknowledging and deduplicates replay after restart', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-rto-data-'));
    const make = () => new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) },
      backgroundModel: async () => '', remoteRunner: () => runner, health: { everyMs: 0 } });
    const bridge = (ws: Workspace) => ws as unknown as {
      answerRuntime(method: string, params: object, host: string): Promise<boolean>;
      drainTeamQueue(taskId: string): Promise<boolean>;
    };
    const ws = make();
    const p = await ws.addProject(mkdtempSync(join(tmpdir(), 'amw-rto-repo-')), 'notes');
    const t = await ws.createTask({ projectId: p.projectId, provider: 'mock', isolate: false });
    ws.findTaskById(t.taskId)!.host = 'testhost';
    const q = { id: crypto.randomUUID(), taskId: t.taskId, text: '[From Ada] Team update' };
    expect(await bridge(ws).answerRuntime('team.delivery', q, 'testhost')).toBe(true);
    await ws.shutdown();
    const resumed = make();
    opened.push(resumed);
    const send = vi.spyOn(resumed, 'send').mockResolvedValue({ ok: true, taskId: t.taskId });
    expect(await bridge(resumed).answerRuntime('team.delivery', q, 'testhost')).toBe(true);
    await bridge(resumed).drainTeamQueue(t.taskId);
    await bridge(resumed).drainTeamQueue(t.taskId);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0].slice(0, 2)).toEqual([t.taskId, q.text]);
  });

  it('makes an agent the runtime started its own, watched in its run until its turn ends, and tells the lead', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-rto-data-'));
    const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, backgroundModel: async () => '', remoteRunner: () => runner, awayPollMs: 200, health: { everyMs: 0 } });
    opened.push(ws);
    const repo = mkdtempSync(join(tmpdir(), 'amw-rto-repo-'));
    writeFileSync(join(repo, 'README.md'), 'x');
    execFileSync('git', ['init', '-q'], { cwd: repo });
    const p = await ws.addProject(repo, 'shop');
    await ws.researchCreate(p.projectId, 'Tuning', 'Raise accuracy', false);
    const lead = await ws.researchStartLead(p.projectId, 'Lead this research.');
    // A run the runtime started for a node, working its first turn.
    const proc = detachedSpawn(runner, ['echo \'{"type":"assistant","message":{"content":[{"type":"text","text":"Training the bigger model"}]}}\'', 'sleep 1', 'echo \'{"type":"result","subtype":"success","result":"done"}\'', 'while read l; do :; done'].join('\n'));
    await new Promise((r) => setTimeout(r, 300));
    const run = leaveRun(proc)!;
    runs.push(run.runId);
    const base = join(home, '.agent-workspace', 'runtime');
    mkdirSync(base, { recursive: true });
    const now = new Date().toISOString();
    writeFileSync(
      join(base, 'launched.json'),
      JSON.stringify([{ researchId: p.projectId, nodeId: 'n-model', runId: run.runId, protocol: 'claude', sessionId: 'mock-sess-1', createdAt: now, task: { taskId: 't-fromhost', alias: lead.alias, name: 'Model', title: 'Model', projectId: p.projectId, provider: 'claude', status: 'running', summary: '', cwd: repo, researchAgent: true, createdAt: now, updatedAt: now } }]),
    );
    writeFileSync(join(base, 'inbox.jsonl'), `${JSON.stringify({ at: now, researchId: p.projectId, kind: 'ask_user', taskId: lead.taskId, request: 'run:t-x:claude:p1' })}\n`);

    await (ws as unknown as { takeOver(host: string, r: RemoteRunner): Promise<void> }).takeOver('testhost', runner);
    const t = ws.snapshot().tasks.find((x) => x.taskId === 't-fromhost')!;
    expect(t).toBeTruthy();
    // Its name was taken (the lead's): it gets another.
    expect(t.alias).not.toBe(lead.alias);
    expect(t).toMatchObject({ host: 'testhost', name: 'Model', status: 'running' });
    expect(ws.snapshot().sessions.find((s) => s.localId === t.sessionLocalId)?.nativeSessionId).toBe('mock-sess-1');
    // The lead hears what happened.
    expect(ws.transcript(lead.taskId).some((i) => i.role === 'system' && /the team on the host: started .* \(Model\)/.test(i.text) && /permission request/.test(i.text))).toBe(true);
    // Taken: the host's files are emptied.
    expect(JSON.parse(readFileSync(join(base, 'launched.json'), 'utf8'))).toEqual([]);
    expect(readFileSync(join(base, 'inbox.jsonl'), 'utf8').trim()).toBe('');
    // Watched in its run until its turn ends.
    const end = Date.now() + 15_000;
    while (!ws.transcript('t-fromhost').some((i) => /finished on testhost/.test(i.text))) {
      if (Date.now() > end) throw new Error(`not finished: ${JSON.stringify(ws.snapshot().tasks.find((x) => x.taskId === 't-fromhost'))}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(ws.snapshot().tasks.find((x) => x.taskId === 't-fromhost')!.awayRun).toBeUndefined();
  }, 30_000);
  it('does not ask again what was answered on the host while the app was away (from a phone)', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-rto-data-'));
    const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, backgroundModel: async () => '', remoteRunner: () => runner, awayPollMs: 200, health: { everyMs: 0 } });
    opened.push(ws);
    const repo = mkdtempSync(join(tmpdir(), 'amw-rto-repo-'));
    const p = await ws.addProject(repo, 'notes');
    // An Antigravity run that asked twice; the first was answered from a phone (the runtime noted it).
    const ask = (id: number, cmd: string) => `echo '${JSON.stringify({ jsonrpc: '2.0', id, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: `c${id}`, title: `Run command: ${cmd}`, kind: 'execute' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] } })}'`;
    const proc = detachedSpawn(runner, [ask(7, 'git log'), ask(8, 'make build'), 'while read l; do :; done'].join('\n'));
    await new Promise((r) => setTimeout(r, 300));
    const run = leaveRun(proc)!;
    runs.push(run.runId);
    writeFileSync(join(home, '.cache', 'agent-workspace', 'run', run.runId, 'answered'), 'acp:7\n');
    const base = join(home, '.agent-workspace', 'runtime');
    mkdirSync(base, { recursive: true });
    const now = new Date().toISOString();
    writeFileSync(
      join(base, 'launched.json'),
      JSON.stringify([{ researchId: `plain:${p.projectId}`, runId: run.runId, protocol: 'acp', sessionId: 's1', plain: { dir: repo, project: 'notes', projectId: p.projectId }, createdAt: now, task: { taskId: 't-agy', alias: 'Ada', name: '', title: '', projectId: p.projectId, provider: 'antigravity', status: 'running', summary: '', cwd: repo, createdAt: now, updatedAt: now } }]),
    );
    writeFileSync(join(base, 'inbox.jsonl'), '');
    await (ws as unknown as { takeOver(host: string, r: RemoteRunner): Promise<void> }).takeOver('testhost', runner);
    const open = () => ws.snapshot().attention.filter((a) => a.taskId === 't-agy' && a.state === 'open');
    const end = Date.now() + 10_000;
    while (!open().length) {
      if (Date.now() > end) throw new Error('nothing asked');
      await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise((r) => setTimeout(r, 600));
    expect(open().map((a) => a.headline)).toEqual(['Run command: make build']);
  }, 30_000);
});
