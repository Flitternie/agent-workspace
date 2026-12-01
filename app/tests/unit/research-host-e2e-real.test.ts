// The whole of it on a real SSH host (AMW_E2E_SSH_HOST, AMW_REAL_CLIS=1), with the app's own engine and real CLIs:
// a research on the host, its lead on Claude Code and an aspect's agent on Codex. The agent calls a research tool
// through its native MCP server (passed to the app while the app is linked). The app quits while the agent works:
// its turn goes on in Codex's daemon. While the app is away, the agent tells the lead something through the runtime,
// which starts the lead again on its conversation. The app comes back and takes it all over. Everything made is
// removed afterwards (sessions, threads, folders, the runtime), and the app's data is a temporary folder.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ClaudeAdapter } from '../../src/main/providers/claude';
import { AcpAdapter } from '../../src/main/providers/acp';
import { ACP_AGENTS } from '../../src/shared/acp-agents';
import { CodexAdapter } from '../../src/main/providers/codex';
import { sshRun } from '../../src/main/util/ssh';
import { Workspace } from '../../src/main/workspace';

const host = process.env.AMW_E2E_SSH_HOST ?? '';
const real = !!host && process.env.AMW_REAL_CLIS === '1';
const CLIS = (process.env.AMW_E2E_CLIS ?? 'codex,antigravity,opencode').split(',') as Array<'codex' | 'antigravity' | 'opencode'>;
const stamp = Date.now().toString(36);
const tagOf = (cli: string) => `amw-hoste2e-${cli}-${stamp}`;
const runtimeDir = join(__dirname, '../../out/main');
const open: Workspace[] = [];
const sessions = new Map<string, Set<string>>();
const note = (provider: string, id: string) => id && sessions.set(provider, (sessions.get(provider) ?? new Set()).add(id));
const sh = async (cmd: string, ms = 120_000) => (await sshRun(host, cmd, ms)).stdout.trim();
const acp = (id: string) => new AcpAdapter(ACP_AGENTS.find((a) => a.id === id)!);
const make = (dataDir: string) => {
  const ws = new Workspace({ dataDir, adapters: { claude: new ClaudeAdapter(), codex: new CodexAdapter(), antigravity: acp('antigravity'), opencode: acp('opencode') }, runtimeDir, health: { everyMs: 0 }, backgroundModel: async () => '' });
  open.push(ws);
  return ws;
};
async function until(pred: () => boolean | Promise<boolean>, what: string, ms = 180_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await pred())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

afterAll(async () => {
  if (!real) return;
  for (const ws of open) {
    for (const s of ws.snapshot().sessions) note(s.provider, s.nativeSessionId);
    await ws.shutdown().catch(() => {});
  }
  const launched = JSON.parse((await sh('cat "$HOME/.agent-workspace/runtime/launched.json" 2>/dev/null || echo []')) || '[]') as Array<{ sessionId: string; task: { provider: string } }>;
  for (const l of launched) note(l.task.provider, l.sessionId);
  const adapters: Record<string, { deleteSession?: (id: string, cwd: string, host?: string) => Promise<void> }> = { claude: new ClaudeAdapter(), codex: new CodexAdapter(), antigravity: acp('antigravity'), opencode: acp('opencode') };
  for (const [provider, ids] of sessions) for (const id of ids) await adapters[provider]?.deleteSession?.(id, '/tmp', host).catch(() => {});
  await sshRun(
    host,
    [
      // Runs of this test still going, then the runtime and the folders.
      `for d in "$HOME"/.cache/agent-workspace/run/*/; do grep -q amw-hoste2e-.*-${stamp} "$d/run.sh" 2>/dev/null && { kill $(cat "$d/pid" 2>/dev/null) $(cat "$d/keeper" 2>/dev/null) 2>/dev/null; rm -rf "$d"; }; done`,
      'p=$(cat "$HOME/.agent-workspace/runtime/runtime.pid" 2>/dev/null); [ -n "$p" ] && kill "$p"; sleep 1',
      `rm -rf "$HOME/.agent-workspace/runtime" /tmp/amw-hoste2e-*-${stamp} "$HOME"/.claude/projects/-tmp-amw-hoste2e-*-${stamp}*`,
    ].join('\n'),
    60_000,
  );
}, 600_000);

describe.skipIf(!real).each(CLIS)('a research on a host, end to end with real CLIs (the aspect’s agent on %s)', (cli) => {
  it('tools through native MCP, a turn that outlives the app, the runtime acting alone, and the app taking over', async () => {
    const tag = tagOf(cli);
    const root = `/tmp/${tag}`;
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-hoste2e-data-'));
    await sh(`mkdir -p ${root} && cd ${root} && git init -q && git -c user.email=a@b -c user.name=t commit -q --allow-empty -m init`);
    const ws = make(dataDir);
    // What the runtime passes to the app while it is linked (the agent's tool calls).
    const passed: string[] = [];
    const inner = (ws as unknown as { answerRuntime: (m: string, p: Record<string, unknown>) => Promise<unknown> }).answerRuntime.bind(ws);
    (ws as unknown as { answerRuntime: (m: string, p: Record<string, unknown>) => Promise<unknown> }).answerRuntime = (m, p) => (passed.push(`${m}:${String(p.name ?? '')}`), inner(m, p));

    // The host enabled in Settings, and checked (its CLIs found and signed in).
    ws.updateSettings({ remoteHosts: [host] });
    await ws.checkHost(host);
    const p = await ws.addProject(root, 'probe', host);
    await ws.researchCreate(p.projectId, 'Lighthouse', 'Keep ships off the rocks', false);
    await ws.researchReady(p.projectId);
    const doc = ws.researchGet(p.projectId)!;
    const now = new Date().toISOString();
    ws.researchSave(p.projectId, { ...doc, policy: { ...doc.policy, provider: 'claude' }, nodes: [...doc.nodes, { id: 'n-beam', type: 'aspect', title: 'Beam', status: 'active', provider: cli, createdAt: now, updatedAt: now } as never] });
    const status = (id: string) => ws.snapshot().tasks.find((t) => t.taskId === id)?.status ?? '';
    const settled = (id: string) => ['done', 'idle', 'waiting_for_user', 'failed'].includes(status(id));

    const lead = await ws.researchStartLead(p.projectId, 'Reply with just the word ready. Do not use any tools.');
    await until(() => settled(lead.taskId), 'the lead’s first turn');
    const agent = await ws.researchStartAgent(p.projectId, 'n-beam', { isolate: false, message: 'Call the research_overview tool once, then reply with only the research title it shows.' });
    expect(agent.provider).toBe(cli);
    await until(() => settled(agent.taskId), 'the agent’s first turn', 300_000);
    // The call went through its native MCP server on the host, to the app (linked).
    expect(passed).toContain('call:research_overview');
    expect(ws.transcript(agent.taskId).some((i) => i.role === 'assistant' && /Lighthouse/.test(i.text))).toBe(true);

    // A long turn, and the app quits during it.
    await ws.send(agent.taskId, 'Run the shell command `sleep 45 && echo marker > beam.txt`, then reply with just: lit', 'text');
    await until(() => status(agent.taskId) === 'running', 'the long turn started', 60_000);
    await new Promise((r) => setTimeout(r, 8000));
    await ws.shutdown();
    // Left at work on the host: in Codex's daemon, or its own process kept running there.
    const left = (ws as unknown as { store: { data: { tasks: Array<{ taskId: string; onDaemon?: unknown; awayRun?: unknown }> } } }).store.data.tasks.find((t) => t.taskId === agent.taskId);
    expect(cli === 'codex' ? left?.onDaemon : left?.awayRun).toBeTruthy();

    // The runtime's tool server, as an agent's MCP bridge calls it.
    const callAs = async (task: string, name: string, args: object) =>
      JSON.parse(
        await sh(
          `python3 - <<'PY'\nimport json, os, urllib.request\nt = json.load(open(os.path.expanduser('~/.agent-workspace/runtime/tools.json')))\nbody = {'task': ${JSON.stringify(task)}, 'name': ${JSON.stringify(name)}, 'arguments': json.loads(${JSON.stringify(JSON.stringify(args))})}\nreq = urllib.request.Request('http://127.0.0.1:%d/call' % t['port'], data=json.dumps(body).encode(), headers={'authorization': 'Bearer ' + t['token'], 'content-type': 'application/json'}, method='POST')\nprint(urllib.request.urlopen(req, timeout=600).read().decode())\nPY`,
        ),
      ) as { text: string; isError?: boolean };
    if (cli === 'opencode') {
      // OpenCode asks before a command that is not read-only (as with the app); the research passes it to its lead.
      // Away from the app, the lead decides through the runtime (here the test speaks as the lead).
      const asked = async () => (await sh(`for d in "$HOME"/.cache/agent-workspace/run/*/; do grep -q ${tag} "$d/run.sh" 2>/dev/null && grep -o '"id":[0-9]*,"method":"session/request_permission"' "$d/out" 2>/dev/null | tail -1 | grep -o '[0-9][0-9]*' | head -1; done`)).split('\n').filter(Boolean)[0];
      await until(async () => !!(await asked()), 'OpenCode’s permission request', 120_000);
      const decided = await callAs(lead.taskId, 'research_approve', { request: `run:${agent.taskId}:acp:${await asked()}`, decision: 'allow' });
      // (The lead itself may have decided it first, through the app before it quit or the runtime after.)
      expect(!decided.isError || /no longer waiting/.test(decided.text), decided.text).toBe(true);
    }
    // The app is away: the turn goes on (in Codex's daemon, or the CLI's own process left running).
    await until(async () => (await sh(`cat ${root}/beam.txt 2>/dev/null`)) === 'marker', 'the turn finished without the app');
    // The agent tells the lead something through the runtime (as its MCP bridge would): the lead's CLI is not
    // running, so the runtime starts it again on its conversation.
    const said = await sh(
      `python3 - <<'PY'\nimport json, os, urllib.request\nt = json.load(open(os.path.expanduser('~/.agent-workspace/runtime/tools.json')))\nbody = {'task': ${JSON.stringify(agent.taskId)}, 'name': 'research_tell', 'arguments': {'to': 'lead', 'message': 'The beam is lit. Reply with just the word noted. Do not use any tools.'}}\nreq = urllib.request.Request('http://127.0.0.1:%d/call' % t['port'], data=json.dumps(body).encode(), headers={'authorization': 'Bearer ' + t['token'], 'content-type': 'application/json'}, method='POST')\nprint(urllib.request.urlopen(req, timeout=600).read().decode())\nPY`,
    );
    expect(JSON.parse(said).isError, said).toBeFalsy();
    // The lead: left between turns with its run on the host (the agent's own process was left at work there), the
    // message goes into that run; or, with no run of its (a Codex agent goes on in its daemon), started again.
    await until(
      async () =>
        /"resumed":\s*true/.test(await sh('cat "$HOME/.agent-workspace/runtime/launched.json" 2>/dev/null')) ||
        !!(await sh(`for d in "$HOME"/.cache/agent-workspace/run/*/; do grep -q ${tag} "$d/run.sh" 2>/dev/null && grep -qi noted "$d/out" 2>/dev/null && echo "$d"; done`)),
      'the lead told by the runtime, and its turn on it',
      180_000,
    );

    // The app is back: it takes over.
    const back = make(dataDir);
    await back.checkHost(host);
    await (back as unknown as { checkHealth(): Promise<void> }).checkHealth();
    const statusB = (id: string) => back.snapshot().tasks.find((t) => t.taskId === id);
    await until(() => !statusB(agent.taskId)?.onDaemon && !statusB(agent.taskId)?.awayRun && statusB(agent.taskId)?.status === 'done', 'the agent connected again, its turn over', 180_000).catch((e) => {
      const t = statusB(agent.taskId);
      const live = (back as unknown as { live: Map<string, { turnActive?: boolean }> }).live.get(agent.taskId);
      throw new Error(`${(e as Error).message}: ${JSON.stringify({ live: !!live, turnActive: live?.turnActive, status: t?.status, onDaemon: t?.onDaemon, summary: t?.summary, lastError: t?.lastError, said: back.transcript(agent.taskId).slice(-4).map((i) => `${i.role}: ${i.text.slice(0, 120)}`) })}`);
    });
    await until(() => !statusB(lead.taskId)?.awayRun && ['done', 'idle', 'disconnected'].includes(statusB(lead.taskId)?.status ?? ''), 'the lead’s turn from the runtime taken over', 240_000);
    expect(back.transcript(lead.taskId).some((i) => /The beam is lit/.test(i.text) || /noted/i.test(i.text))).toBe(true);
    // Nothing left for the app to take over.
    expect(JSON.parse((await sh('cat "$HOME/.agent-workspace/runtime/launched.json" 2>/dev/null || echo []')) || '[]')).toEqual([]);
  }, 1_200_000);
});
