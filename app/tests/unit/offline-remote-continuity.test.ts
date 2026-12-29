import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readTranscriptEvents } from '../../src/main/away-run';
import { cleanUserText } from '../../src/main/providers/user-text';
import { MockAdapter } from '../../src/main/providers/mock';
import { approvalDeltaForAgent } from '../../src/shared/research';
import { createResearch, writeResearch } from '../../src/main/research';
import { detachedSpawn, leaveRun, stopRun, type RemoteRunner } from '../../src/main/util/detached';
import { Workspace } from '../../src/main/workspace';
import { HostResearch, type RuntimeActivity } from '../../src/runtime/host';
import { hasHealthyResearchMcp } from '../../src/runtime/codex-daemon';
import { hasHealthyResearchMcp as hasHealthyDesktopMcp } from '../../src/main/providers/codex';
import { lookAtRun, renewLease } from '../../src/runtime/look';
import type { WatchFile } from '../../src/runtime/research-runtime';
import type { Project, Task } from '../../src/shared/types';

function makeEnvRunner() {
  const home = mkdtempSync(join(tmpdir(), 'amw-orc-'));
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
  return { home, runner, paths: { base: join(home, '.agent-workspace', 'runtime'), runs: join(home, '.cache', 'agent-workspace', 'run') } };
}

async function until(check: () => boolean, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const cleanupRuns: Array<{ runner: RemoteRunner; runId: string }> = [];
const openedWorkspaces: Workspace[] = [];

afterAll(async () => {
  for (const ws of openedWorkspaces) await ws.shutdown();
  for (const { runner, runId } of cleanupRuns) await stopRun(runner, runId).catch(() => {});
});

describe('readTranscriptEvents (live catch-up parser)', () => {
  it('parses Claude assistant text, tool_use, and tool_result', () => {
    const start = readTranscriptEvents(
      'claude',
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Checking training loss' },
            { type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: 'tail -n 20 train.log' } },
          ],
        },
      }),
    );
    expect(start).toEqual([
      { kind: 'assistant_text', text: 'Checking training loss' },
      { kind: 'tool_start', callId: 'tu-1', name: 'Bash', label: 'Bash: tail -n 20 train.log', toolKind: 'execute', command: 'tail -n 20 train.log' },
    ]);

    const end = readTranscriptEvents(
      'claude',
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'loss=0.142', is_error: false }] },
      }),
    );
    expect(end).toEqual([{ kind: 'tool_end', callId: 'tu-1', status: 'completed', output: 'loss=0.142' }]);
  });

  it('parses ACP streaming chunks and tool lifecycle updates', () => {
    const chunk = readTranscriptEvents(
      'acp',
      JSON.stringify({ method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'Epoch 3 ' } } } }),
    );
    expect(chunk).toEqual([{ kind: 'assistant_text', text: 'Epoch 3 ', append: true }]);

    const toolStart = readTranscriptEvents(
      'acp',
      JSON.stringify({ method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 'tc-9', title: 'Run command: pytest', kind: 'execute' } } }),
    );
    expect(toolStart).toEqual([{ kind: 'tool_start', callId: 'tc-9', name: 'Run command: pytest', label: 'Run command: pytest', toolKind: 'execute', command: 'pytest' }]);

    const toolDone = readTranscriptEvents(
      'acp',
      JSON.stringify({ method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-9', status: 'completed' } } }),
    );
    expect(toolDone).toEqual([{ kind: 'tool_end', callId: 'tc-9', status: 'completed' }]);
  });

  it('parses Codex item/started and item/completed', () => {
    const started = readTranscriptEvents('codex', JSON.stringify({ method: 'item/started', params: { item: { id: 'i1', type: 'commandExecution', command: 'nvidia-smi' } } }));
    expect(started).toEqual([{ kind: 'tool_start', callId: 'i1', name: 'Bash', label: 'Run: nvidia-smi', toolKind: 'execute', command: 'nvidia-smi' }]);

    const done = readTranscriptEvents('codex', JSON.stringify({ method: 'item/completed', params: { item: { id: 'i1', type: 'commandExecution', status: 'completed', exitCode: 0, aggregatedOutput: 'GPU 0: 71/80 GB' } } }));
    expect(done).toEqual([{ kind: 'tool_end', callId: 'i1', status: 'completed', output: 'GPU 0: 71/80 GB' }]);

    const msg = readTranscriptEvents('codex', JSON.stringify({ method: 'item/completed', params: { item: { type: 'agentMessage', text: 'Sweep complete.' } } }));
    expect(msg).toEqual([{ kind: 'assistant_text', text: 'Sweep complete.' }]);
  });

  it('strips <team-approvals-delta> and legacy bracket notes from replayed user messages', () => {
    const delta = approvalDeltaForAgent(
      [
        {
          id: 'ap-1',
          at: '2026-12-21T08:00:00Z',
          taskId: 't-exp',
          alias: 'Exp',
          decidedBy: 'Lead',
          decidedByTaskId: 't-lead',
          sideChannel: true,
          kind: 'approval',
          headline: 'Run pytest',
          decision: 'allow',
        },
      ],
      't-lead',
      undefined,
      true,
      'zh',
    );
    expect(delta).toBeTruthy();
    expect(cleanUserText(`${delta!.text}\n\n下一步怎么推进？`)).toBe('下一步怎么推进？');
    expect(cleanUserText('[后台旁路审批增量（仅作记忆参考，未显示在对话中）：共 1 条]\n\n看看进度')).toBe('看看进度');
    expect(cleanUserText('[Quiet side-channel approvals since your last turn (memory note, not shown in chat): 1 total]\n\nNext?')).toBe('Next?');
  });
});

describe.runIf(process.platform !== 'win32')('offline remote continuity (P0 + P1 + P2)', () => {
  it('renews lease without touching alive so appNear stays accurate while preventing multi-day reap', async () => {
    const { paths, runner } = makeEnvRunner();
    const proc = detachedSpawn(runner, 'while read l; do :; done');
    await new Promise((r) => setTimeout(r, 300));
    const run = leaveRun(proc)!;
    cleanupRuns.push({ runner, runId: run.runId });

    const runDir = join(paths.runs, run.runId);
    expect(existsSync(join(runDir, 'lease'))).toBe(true);
    const old = new Date('2026-01-01T00:00:00Z');
    utimesSync(join(runDir, 'alive'), old, old);
    utimesSync(join(runDir, 'lease'), old, old);

    const now = Date.now();
    renewLease(runDir, now);
    const look = lookAtRun(runDir, 'claude', now);
    expect(look.appNear).toBe(false);
    expect(statSync(join(runDir, 'lease')).mtimeMs).toBeGreaterThan(old.getTime());
    expect(statSync(join(runDir, 'alive')).mtimeMs).toBe(old.getTime());
  });

  it('auto-notifies superior when a worker finishes normally without calling research_tell, and escalates approvals aspect -> lead', async () => {
    const { home, paths, runner } = makeEnvRunner();
    mkdirSync(paths.base, { recursive: true });
    const repo = join(home, 'study');
    mkdirSync(repo, { recursive: true });
    const project = { projectId: 'p1', name: 'study', rootPath: repo, createdAt: '', updatedAt: '' } as unknown as Project;
    const baseDoc = createResearch(project, 'Scaling', 'Lower loss', false, 'en');
    const nowIso = new Date().toISOString();
    writeResearch(project, {
      ...baseDoc,
      leadTaskId: 't-lead',
      policy: { approvals: 'tree' },
      nodes: [
        { id: 'n-asp', type: 'aspect', parent: null, title: 'Optimizer', status: 'running', taskId: 't-asp', createdAt: nowIso },
        { id: 'n-m', type: 'method', parent: 'n-asp', title: 'Muon', status: 'running', createdAt: nowIso },
        { id: 'n-exp', type: 'experiment', parent: 'n-m', title: 'LR 3e-4', status: 'running', taskId: 't-exp', createdAt: nowIso },
      ],
    });

    // Echo script for lead & aspect: echoes any stdin line back as assistant text so we can inspect received notifications.
    const echoCli = 'echo \'{"type":"result","subtype":"success","result":"ready"}\'\nwhile read l; do printf \'{"type":"assistant","message":{"content":[{"type":"text","text":%s}]}}\\n{"type":"result","subtype":"success","result":"ok"}\\n\' "$(python3 -c "import json,sys; print(json.dumps(sys.argv[1]))" "$l")"; done';
    // Worker starts working, asks a permission, then finishes its turn cleanly without calling research_tell.
    const expCli = [
      'echo \'{"type":"assistant","message":{"content":[{"type":"text","text":"Starting sweep"}]}}\'',
      'echo \'{"type":"control_request","request_id":"req-42","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"python train.py --lr 3e-4"}}}\'',
      'read ans',
      'echo \'{"type":"assistant","message":{"content":[{"type":"text","text":"Finished sweep: val_loss=0.19"}]}}\'',
      'echo \'{"type":"result","subtype":"success","result":"done"}\'',
      'while read l; do :; done',
    ].join('\n');

    const startDetached = async (cmd: string) => {
      const p = detachedSpawn(runner, cmd);
      await new Promise((r) => setTimeout(r, 300));
      const h = leaveRun(p)!;
      cleanupRuns.push({ runner, runId: h.runId });
      const old = new Date('2026-01-01T00:00:00Z');
      utimesSync(join(paths.runs, h.runId, 'alive'), old, old);
      return h.runId;
    };

    const leadRun = await startDetached(echoCli);
    const aspRun = await startDetached(echoCli);
    const expRun = await startDetached(expCli);

    const mkTask = (taskId: string, alias: string, name: string): Task =>
      ({ taskId, alias, name, title: name, projectId: 'p1', provider: 'claude', status: 'running', summary: '', cwd: repo, createdAt: nowIso, updatedAt: nowIso }) as Task;

    const watch: WatchFile = {
      version: 1,
      language: 'en',
      host: 'gpu-box',
      researches: [
        {
          id: 'p1',
          dir: repo,
          projectId: 'p1',
          project: 'study',
          agents: [
            { taskId: 't-lead', alias: 'Lead', protocol: 'claude', runId: leadRun, sessionId: 's-lead', lead: true, task: mkTask('t-lead', 'Lead', 'Lead') },
            { taskId: 't-asp', alias: 'Asp', protocol: 'claude', runId: aspRun, sessionId: 's-asp', task: mkTask('t-asp', 'Asp', 'Optimizer') },
            { taskId: 't-exp', alias: 'Exp', protocol: 'claude', runId: expRun, sessionId: 's-exp', task: mkTask('t-exp', 'Exp', 'LR 3e-4') },
          ],
        },
      ],
    };

    const host = new HostResearch(paths, () => watch);
    const outOf = (runId: string) => readFileSync(join(paths.runs, runId, 'out'), 'utf8');

    // First tick: permission request from Exp routes to its parent aspect agent (Asp), NOT directly to Lead.
    host.tick();
    await until(() => outOf(aspRun).includes('run:t-exp:claude:req-42'), 'aspect receives permission request');
    expect(outOf(leadRun)).not.toContain('run:t-exp:claude:req-42');

    const requestId = 'run:t-exp:claude:req-42';
    expect(host.researchPendingApprovals('p1')[0]).toMatchObject({ delegatedTo: 't-asp', leadCanReview: false });
    await expect(host.researchApprove('t-lead', requestId, 'allow', 'Early')).rejects.toThrow(/waiting on you/);
    await expect(host.researchApprove('t-exp', requestId, 'allow')).rejects.toThrow(/waiting on you/);
    await expect(host.researchApprove('t-asp', requestId, 'not_a_question')).rejects.toThrow(/permission request/);

    // Aspect escalates via ask_user -> forwarded up to Lead!
    const esc = await host.researchApprove('t-asp', 'run:t-exp:claude:req-42', 'ask_user', 'Need lead budget check');
    expect(esc).toContain('Lead');
    await until(() => outOf(leadRun).includes('run:t-exp:claude:req-42'), 'lead receives escalated permission request');

    await expect(host.researchApprove('t-asp', requestId, 'allow')).rejects.toThrow(/waiting on you/);
    expect(host.researchPendingApprovals('p1')[0]).toMatchObject({ delegatedTo: 't-lead', leadCanReview: true });

    // Lead approves -> Exp receives allow, completes its turn without research_tell, and Asp is auto-notified!
    const allowed = await host.researchApprove('t-lead', 'run:t-exp:claude:req-42', 'allow', 'Within budget');
    expect(allowed).toContain('Allowed');
    await until(() => outOf(expRun).includes('val_loss=0.19'), 'exp completes turn');

    host.tick();
    await until(() => outOf(aspRun).includes('Member finished') && outOf(aspRun).includes('val_loss=0.19'), 'aspect notified of silent completion');

    // Activity log captures both approval and completion for the reconnect briefing.
    const activity = readFileSync(join(paths.base, 'activity.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as RuntimeActivity);
    expect(activity.some((e) => e.kind === 'approved' && e.decidedBy === 'Lead')).toBe(true);
    expect(activity.some((e) => e.kind === 'completed' && e.taskId === 't-exp')).toBe(true);
  }, 30_000);

  it('runs host monitors while offline, wakes owner agent on done alert, and lets superior approve offline monitor_watch', async () => {
    const { home, paths, runner } = makeEnvRunner();
    mkdirSync(paths.base, { recursive: true });
    const repo = join(home, 'monrepo');
    mkdirSync(repo, { recursive: true });
    const project = { projectId: 'p1', name: 'monrepo', rootPath: repo, createdAt: '', updatedAt: '' } as unknown as Project;
    const baseDoc = createResearch(project, 'Train', 'Run job', false, 'en');
    const nowIso = new Date().toISOString();
    writeResearch(project, {
      ...baseDoc,
      leadTaskId: 't-lead',
      nodes: [{ id: 'n-1', type: 'experiment', parent: null, title: 'Job A', status: 'running', taskId: 't-exp', createdAt: nowIso }],
    });

    const echoCli = 'echo \'{"type":"result","subtype":"success","result":"idle"}\'\nwhile read l; do printf \'{"type":"assistant","message":{"content":[{"type":"text","text":%s}]}}\\n{"type":"result","subtype":"success","result":"ok"}\\n\' "$(python3 -c "import json,sys; print(json.dumps(sys.argv[1]))" "$l")"; done';
    const startDetached = async () => {
      const p = detachedSpawn(runner, echoCli);
      await new Promise((r) => setTimeout(r, 300));
      const h = leaveRun(p)!;
      cleanupRuns.push({ runner, runId: h.runId });
      const old = new Date('2026-01-01T00:00:00Z');
      utimesSync(join(paths.runs, h.runId, 'alive'), old, old);
      return h.runId;
    };

    const leadRun = await startDetached();
    const expRun = await startDetached();
    const mkTask = (taskId: string, alias: string): Task =>
      ({ taskId, alias, name: alias, title: alias, projectId: 'p1', provider: 'claude', status: 'idle', summary: '', cwd: repo, createdAt: nowIso, updatedAt: nowIso }) as Task;

    const watch: WatchFile = {
      version: 1,
      language: 'en',
      host: 'gpu-box',
      monitors: [
        {
          id: 'mon_existing',
          title: 'Training steps',
          command: 'echo 100/100',
          host: 'gpu-box',
          cwd: repo,
          intervalSec: 5,
          taskId: 't-exp',
          createdBy: 'user',
          approved: true,
          wake: true,
          createdAt: nowIso,
        },
      ],
      researches: [
        {
          id: 'p1',
          dir: repo,
          projectId: 'p1',
          project: 'monrepo',
          agents: [
            { taskId: 't-lead', alias: 'Lead', protocol: 'claude', runId: leadRun, sessionId: 's-lead', lead: true, task: mkTask('t-lead', 'Lead') },
            { taskId: 't-exp', alias: 'Exp', protocol: 'claude', runId: expRun, sessionId: 's-exp', task: mkTask('t-exp', 'Exp') },
          ],
        },
      ],
    };

    const host = new HostResearch(paths, () => watch, {
      monitorExec: async (cmd) => ({ code: 0, stdout: cmd.includes('100/100') ? '100/100\n' : '42/100\n', stderr: '' }),
    });
    // Monitor tools are available offline on HostResearch.
    expect(host.list('t-exp').map((t) => t.name)).toContain('monitor_watch');

    // Existing approved monitor runs on tick and wakes Exp when value hits max (`done` alert).
    host.tick();
    const outOf = (runId: string) => readFileSync(join(paths.runs, runId, 'out'), 'utf8');
    await until(() => outOf(expRun).includes('Monitor \\"Training steps\\"') || outOf(expRun).includes('Training steps'), 'exp woken by monitor done alert');
    expect(existsSync(join(paths.base, 'monitor-readings.json'))).toBe(true);

    // Offline monitor_watch by Exp routes to Lead for approval; Lead approves and monitor becomes active.
    const res = await host.call('t-exp', 'monitor_watch', { title: 'Eval progress', command: 'echo 42/100', interval_seconds: 10 });
    expect(res.isError).toBeFalsy();
    await until(() => outOf(leadRun).includes('mon:mon_'), 'lead asked to approve offline monitor');
    const created = host.effectiveMonitors().find((m) => m.title === 'Eval progress')!;
    expect(created.approved).toBe(false);
    const request = created.teamReview!.request;
    expect(host.researchPendingApprovals('p1').some((a) => a.id === request)).toBe(true);
    await expect(host.researchApprove('t-exp', request, 'allow')).rejects.toThrow();
    await host.researchApprove('t-lead', request, 'allow');
    await expect(host.researchApprove('t-lead', request, 'allow')).rejects.toThrow();
    const progress = await host.call('t-lead', 'monitor_watch', { title: 'Lead progress', command: 'wc -l < results.jsonl' });
    expect(progress.isError).toBeFalsy();
    expect(host.effectiveMonitors().find((m) => m.title === 'Lead progress')?.approved).toBe(true);
    expect(host.effectiveMonitors().find((m) => m.id === created.id)?.approved).toBe(true);
  }, 30_000);

  it('streams live awayRun transcript before turn finishes, merges offline monitors/activity, and builds & dismisses AwayBriefing', async () => {
    const { home, paths, runner } = makeEnvRunner();
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-orc-data-'));
    const ws = new Workspace({
      dataDir,
      adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) },
      backgroundModel: async () => '',
      remoteRunner: () => runner,
      awayPollMs: 150,
      health: { everyMs: 0 },
    });
    openedWorkspaces.push(ws);

    const repo = mkdtempSync(join(tmpdir(), 'amw-orc-repo-'));
    writeFileSync(join(repo, 'README.md'), 'hi');
    execFileSync('git', ['init', '-q'], { cwd: repo });
    const p = await ws.addProject(repo, 'lab');
    await ws.researchCreate(p.projectId, 'Lab', 'Test continuity', false);
    const lead = await ws.researchStartLead(p.projectId, 'Lead');

    // Detached run that emits an assistant message + tool call, stays running for 1.5s, then finishes.
    const proc = detachedSpawn(
      runner,
      [
        'echo \'{"type":"assistant","message":{"content":[{"type":"text","text":"Live streaming update from remote"},{"type":"tool_use","id":"tu-live","name":"Bash","input":{"command":"pytest -q"}}]}}\'',
        'sleep 1.5',
        'echo \'{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tu-live","content":"12 passed","is_error":false}]}}\'',
        'echo \'{"type":"result","subtype":"success","result":"all green"}\'',
        'while read l; do :; done',
      ].join('\n'),
    );
    await new Promise((r) => setTimeout(r, 300));
    const run = leaveRun(proc)!;
    cleanupRuns.push({ runner, runId: run.runId });

    mkdirSync(paths.base, { recursive: true });
    const nowIso = new Date().toISOString();
    writeFileSync(
      join(paths.base, 'launched.json'),
      JSON.stringify([
        {
          researchId: p.projectId,
          nodeId: 'n-live',
          runId: run.runId,
          protocol: 'claude',
          sessionId: 'mock-live-1',
          createdAt: nowIso,
          task: {
            taskId: 't-live',
            alias: 'Nova',
            name: 'Live Exp',
            title: 'Live Exp',
            projectId: p.projectId,
            provider: 'claude',
            status: 'running',
            summary: '',
            cwd: repo,
            researchAgent: true,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        },
      ]),
    );
    writeFileSync(join(paths.base, 'inbox.jsonl'), '');
    writeFileSync(
      join(paths.base, 'activity.jsonl'),
      `${JSON.stringify({ at: nowIso, kind: 'approved', researchId: p.projectId, taskId: 't-live', alias: 'Nova', decidedBy: lead.alias, headline: 'Run pytest' })}\n`,
    );
    writeFileSync(
      join(paths.base, 'monitors.json'),
      JSON.stringify({
        upserted: [
          {
            id: 'mon_remote_1',
            title: 'GPU util',
            command: 'echo 88/100',
            cwd: repo,
            intervalSec: 30,
            taskId: 't-live',
            createdBy: 'agent',
            approved: true,
            createdAt: nowIso,
          },
        ],
        deleted: [],
      }),
    );
    writeFileSync(
      join(paths.base, 'monitor-readings.json'),
      JSON.stringify({
        mon_remote_1: { at: nowIso, ok: true, view: { items: [{ label: '', value: 88, max: 100 }] }, history: [[Date.now(), 88]], failures: 0 },
      }),
    );

    await (ws as unknown as { takeOver(host: string, r: RemoteRunner): Promise<void> }).takeOver('gpu-box', runner);

    // Live catch-up: transcript receives assistant text & tool row WHILE the run is still active (before finishAway).
    await until(
      () => ws.transcript('t-live').some((i) => i.role === 'assistant' && i.text.includes('Live streaming update from remote')) && ws.transcript('t-live').some((i) => i.role === 'tool' && i.toolLabel?.includes('pytest -q')),
      'live awayRun transcript items appear before turn ends',
    );
    expect(ws.snapshot().tasks.find((t) => t.taskId === 't-live')?.awayRun).toBeTruthy();

    // Offline monitor & reading were merged into desktop workspace.
    expect(ws.snapshot().monitors?.some((m) => m.id === 'mon_remote_1' && m.host === 'gpu-box')).toBe(true);
    expect(ws.snapshot().monitorReadings?.mon_remote_1?.ok).toBe(true);

    // Unpinned research team members stay out of the Overview away-briefing by default.
    const defaultBriefing = ws.snapshot().awayBriefing;
    expect(defaultBriefing?.started.some((x) => x.taskId === 't-live')).not.toBe(true);
    expect(defaultBriefing?.approvals.some((x) => x.text === 'Run pytest')).not.toBe(true);
    expect(defaultBriefing?.active.some((x) => x.taskId === 't-live')).not.toBe(true);

    // Explicitly pinning the team member to the Overview immediately reveals its away-briefing entries.
    ws.updateSettings({ overviewPinned: ['t-live'] });
    const briefing = ws.snapshot().awayBriefing;
    expect(briefing).toBeTruthy();
    expect(briefing!.hosts).toContain('gpu-box');
    expect(briefing!.started.some((x) => x.taskId === 't-live')).toBe(true);
    expect(briefing!.approvals.some((x) => x.text === 'Run pytest')).toBe(true);
    expect(briefing!.active.some((x) => x.taskId === 't-live')).toBe(true);

    // Dismissing hides the briefing cleanly.
    ws.dismissBriefing();
    expect(ws.snapshot().awayBriefing).toBeUndefined();

    // Wait for turn completion to confirm clean wrap-up.
    await until(() => !ws.snapshot().tasks.find((t) => t.taskId === 't-live')?.awayRun, 'awayRun completes', 12_000);
  }, 30_000);

  it('auto-allows safe read-only daemon commands and routes offline Codex approvals via side channel without polluting main chat', async () => {
    const { paths } = makeEnvRunner();
    mkdirSync(paths.base, { recursive: true });
    mkdirSync(paths.runs, { recursive: true });
    const repo = mkdtempSync(join(tmpdir(), 'amw-daemon-side-'));
    const project = { projectId: 'p-d1', name: 'harness', rootPath: repo, createdAt: '', updatedAt: '' } as unknown as Project;
    const nowIso = new Date().toISOString();
    const doc = createResearch(project, 'Harness', 'Test offline side approvals', false, 'zh');
    doc.leadTaskId = 't-lead';
    doc.nodes.push({ id: 'n-e1', type: 'experiment', parent: null, title: 'Worker', status: 'running', taskId: 't-worker', createdAt: nowIso });
    writeResearch(project, doc);

    const watch: WatchFile = {
      version: 1,
      language: 'zh',
      defaults: { permissionMode: 'auto' },
      researches: [
        {
          id: 'p-d1',
          projectId: 'p-d1',
          project: 'harness',
          dir: repo,
          agents: [
            {
              taskId: 't-lead',
              alias: '小朱6',
              protocol: 'codex',
              sessionId: 'thr-lead',
              lead: true,
              task: { taskId: 't-lead', alias: '小朱6', provider: 'codex', cwd: repo, status: 'idle', projectId: 'p-d1' } as Task,
            },
            {
              taskId: 't-worker',
              alias: '小谢6',
              protocol: 'codex',
              sessionId: 'thr-worker',
              lead: false,
              task: { taskId: 't-worker', alias: '小谢6', provider: 'codex', cwd: repo, status: 'running', projectId: 'p-d1' } as Task,
            },
          ],
        },
      ],
    };

    const host = new HostResearch(paths, () => watch);
    const told: Array<{ taskId: string; text: string }> = [];
    host.tell = (taskId, text) => {
      told.push({ taskId, text });
      return 'sent';
    };

    const answers: Array<{ key: string; allow: boolean }> = [];
    const requests = new Map<string, { key: string; kind: 'execute' | 'edit'; command?: string; headline: string; answer: (allow: boolean) => void }>();
    const fakeWorkerThread = {
      threadId: 'thr-worker',
      phase: 'waiting' as const,
      lastAt: Date.now(),
      requests,
      said: [] as string[],
      completedTurns: 0,
      idle: false,
    };
    const fakeLeadThread = {
      threadId: 'thr-lead',
      phase: 'idle' as const,
      lastAt: Date.now(),
      requests: new Map(),
      said: [] as string[],
      completedTurns: 0,
      idle: true,
    };
    host.daemon.threads.set('thr-worker', fakeWorkerThread as never);
    host.daemon.threads.set('thr-lead', fakeLeadThread as never);
    const followCalls: Array<{ tid: string; params?: Record<string, unknown> }> = [];
    host.daemon.follow = async (tid: string, params?: Record<string, unknown>) => {
      followCalls.push({ tid, params });
      return (tid === 'thr-worker' ? fakeWorkerThread : fakeLeadThread) as never;
    };

    let sideReply: string | Error = '{"decision":"allow","reason":"Within experiment scope"}';
    const sideCalls: string[] = [];
    host.daemon.askSide = async (tid: string, prompt: string) => {
      sideCalls.push(`${tid}:${prompt.slice(0, 60)}`);
      if (sideReply instanceof Error) throw sideReply;
      return sideReply;
    };

    // 1) Multi-line pure read-only command auto-approves at Tier-0 without calling askSide or tell()
    requests.set('codex:1', {
      key: 'codex:1',
      kind: 'execute',
      command: 'echo "=== ROUND2 ==="\nls -la /tmp\nsha256sum /tmp/a',
      headline: 'Run command: echo "=== ROUND2 ==="',
      answer: (allow) => {
        answers.push({ key: 'codex:1', allow });
        requests.delete('codex:1');
      },
    });
    host.tick();
    await until(() => answers.some((a) => a.key === 'codex:1'), 'tier-0 auto-approve on daemon');
    expect(answers[0]).toEqual({ key: 'codex:1', allow: true });
    expect(sideCalls).toHaveLength(0);
    expect(told).toHaveLength(0);

    // 2) Non-trivial command goes through daemon.askSide on the lead thread, never main chat tell()
    requests.set('codex:2', {
      key: 'codex:2',
      kind: 'execute',
      command: 'python3 run_migration.py --workers 4',
      headline: 'Run command: python3 run_migration.py --workers 4',
      answer: (allow) => {
        answers.push({ key: 'codex:2', allow });
        requests.delete('codex:2');
      },
    });
    host.tick();
    await until(() => answers.some((a) => a.key === 'codex:2'), 'side-channel approval on daemon');
    expect(answers.find((a) => a.key === 'codex:2')).toEqual({ key: 'codex:2', allow: true });
    expect(sideCalls).toHaveLength(1);
    expect(told).toHaveLength(0);
    expect(host.researchApprovals('p-d1').some((r) => r.decision === 'allow' && r.sideChannel && r.decidedBy === '小朱6')).toBe(true);

    // 3) Side-channel failure escalates to inbox/user without polluting main chat tell()
    sideReply = new Error('side fork timed out');
    requests.set('codex:3', {
      key: 'codex:3',
      kind: 'execute',
      command: 'python3 deploy.py',
      headline: 'Run command: python3 deploy.py',
      answer: (allow) => {
        answers.push({ key: 'codex:3', allow });
        requests.delete('codex:3');
      },
    });
    host.tick();
    await until(() => host.researchApprovals('p-d1').some((r) => r.decision === 'ask_user' && r.headline.includes('deploy.py')), 'offline escalation logged');
    expect(told).toHaveLength(0);
    const inbox = readFileSync(join(paths.base, 'inbox.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { kind: string; request?: string });
    expect(inbox.some((i) => i.kind === 'ask_user' && i.request === 'run:t-worker:codex:3')).toBe(true);

    // 4) daemon.follow always passes research MCP server config so offline thread/resume never drops research tools
    const leadFollow = followCalls.find((c) => c.tid === 'thr-lead');
    const leadMcp = (leadFollow?.params?.config as { mcp_servers?: { research?: { env?: Record<string, string>; default_tools_approval_mode?: string } } } | undefined)?.mcp_servers?.research;
    expect(leadMcp?.env?.AMW_TASK_ID).toBe('t-lead');
    expect(leadMcp?.default_tools_approval_mode).toBe('approve');
  });

  it('detects missing, failed, or empty research MCP status accurately', () => {
    for (const check of [hasHealthyResearchMcp, hasHealthyDesktopMcp]) {
      expect(check({ data: [] })).toBe(false);
      expect(check({ data: [{ name: 'other', runtimeStatus: 'connected', tools: { foo: {} } }] })).toBe(false);
      expect(check({ data: [{ name: 'research', runtimeStatus: 'failed', tools: { research_overview: {} } }] })).toBe(false);
      expect(check({ data: [{ name: 'research', runtimeStatus: 'connected', tools: {}, toolsError: 'connection refused' }] })).toBe(false);
      expect(check({ data: [{ name: 'research', runtimeStatus: 'connected', tools: {} }] })).toBe(false);
      expect(check({ data: [{ name: 'research', runtimeStatus: 'connected', tools: { research_overview: {}, research_approve: {} } }] })).toBe(true);
    }
  });
});
