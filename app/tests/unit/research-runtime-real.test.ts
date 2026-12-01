// The research runtime on a real SSH host starting real CLIs for a research while the app is away
// (AMW_E2E_SSH_HOST, and AMW_REAL_CLIS=1 since it spends a little of each CLI's quota): the lead asks, through
// the runtime's tool server, for an aspect's agent; the runtime starts it on the aspect's CLI, linked in the tree,
// and it works its first turn. Everything it made is removed afterwards (runs, sessions, folders, the runtime).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ensureRuntime, writeWatch } from '../../src/main/research-watch';
import { sshRunner } from '../../src/main/util/ssh';
import type { WatchFile } from '../../src/runtime/research-runtime';
import type { LaunchedAgent } from '../../src/runtime/host';

const host = process.env.AMW_E2E_SSH_HOST ?? '';
const real = !!host && process.env.AMW_REAL_CLIS === '1';
const runner = sshRunner(host || 'none');
const tag = `amw-rtreal-${Date.now().toString(36)}`;
const dir = `/tmp/${tag}/repo`;
const sh = async (cmd: string) => (await runner.run(cmd, 120_000)).stdout.trim();
const launched = async (): Promise<LaunchedAgent[]> => JSON.parse((await sh('cat "$HOME/.agent-workspace/runtime/launched.json" 2>/dev/null || echo []')) || '[]');

afterAll(async () => {
  if (!real) return;
  const list = await launched().catch(() => []);
  const claude = list.filter((l) => l.task.provider === 'claude').map((l) => l.sessionId);
  const codex = list.filter((l) => l.task.provider === 'codex').map((l) => l.sessionId);
  const agy = list.filter((l) => l.task.provider === 'antigravity').map((l) => l.sessionId);
  await runner.run(
    [
      ...list.filter((l) => l.runId).map((l) => `d="$HOME/.cache/agent-workspace/run/${l.runId}"; kill $(cat "$d/pid" 2>/dev/null) $(cat "$d/keeper" 2>/dev/null) 2>/dev/null; rm -rf "$d"`),
      // Its CLIs' sessions of this test.
      `rm -rf "$HOME"/.claude/projects/-tmp-${tag}-*`,
      ...claude.map((id) => `rm -rf "$HOME/.claude/file-history/${id}" "$HOME/.claude/session-env/${id}"`),
      'p=$(cat "$HOME/.agent-workspace/runtime/runtime.pid" 2>/dev/null); [ -n "$p" ] && kill "$p"; sleep 1',
      `rm -rf "$HOME/.agent-workspace/runtime" /tmp/${tag}`,
    ].join('\n'),
    120_000,
  );
  // Antigravity's conversations with their index entries, as the app deletes them.
  const { AcpAdapter } = await import('../../src/main/providers/acp');
  const { ACP_AGENTS } = await import('../../src/shared/acp-agents');
  for (const id of agy) await new AcpAdapter(ACP_AGENTS.find((a) => a.id === 'antigravity')!).deleteSession(id, dir, host).catch(() => {});
  const { CodexAdapter } = await import('../../src/main/providers/codex');
  for (const id of codex) await new CodexAdapter().deleteSession(id, '/tmp', host).catch(() => {});
});

describe.skipIf(!real)('the research runtime starting real CLIs on an SSH host', () => {
  it('starts an aspect’s agent on Claude Code, Codex and Antigravity, linked in the tree, and each works its first turn', async () => {
    const code = readFileSync(join(__dirname, '../../out/main/research-runtime.cjs'), 'utf8');
    await ensureRuntime(runner, { code, hash: 'realtest1' });
    const now = new Date().toISOString();
    const node = (id: string, title: string, provider: string) => ({ id, type: 'aspect', title, status: 'active', provider, createdAt: now, updatedAt: now });
    const doc = { version: 1, title: 'Probe', goal: 'Check the runtime', leadTaskId: 't-lead', nodes: [node('n-a', 'Alpha', 'claude'), node('n-b', 'Beta', 'codex'), node('n-c', 'Gamma', 'antigravity')], evidence: [], createdAt: now, updatedAt: now };
    await sh(`mkdir -p ${dir}/.research && cd ${dir} && git init -q && git -c user.email=a@b -c user.name=t commit -q --allow-empty -m init && printf '%s' '${JSON.stringify(doc)}' > .research/research.json`);
    const watch: WatchFile = {
      version: 1,
      language: 'en',
      host,
      aliases: ['Lead'],
      defaults: { permissionMode: 'auto', models: { claude: 'haiku' } },
      researches: [{ id: 'preal', projectId: 'preal', project: 'repo', dir, agents: [{ taskId: 't-lead', alias: 'Lead', protocol: 'claude', lead: true, task: { taskId: 't-lead', alias: 'Lead', name: 'Lead', title: 'Lead', projectId: 'preal', provider: 'claude', status: 'idle', summary: '', cwd: dir, host, createdAt: now, updatedAt: now } }] }],
    };
    await writeWatch(runner, watch);
    // The lead asks through the runtime's tool server (as its MCP bridge would when the app cannot be reached).
    const call = (name: string, args: object) =>
      sh(`python3 - <<'PY'\nimport json, os, urllib.request\nt = json.load(open(os.path.expanduser('~/.agent-workspace/runtime/tools.json')))\nreq = urllib.request.Request('http://127.0.0.1:%d/call' % t['port'], data=json.dumps({'task': 't-lead', 'name': ${JSON.stringify(name)}, 'arguments': json.loads(${JSON.stringify(JSON.stringify(args))})}).encode(), headers={'authorization': 'Bearer ' + t['token'], 'content-type': 'application/json'}, method='POST')\nprint(urllib.request.urlopen(req, timeout=600).read().decode())\nPY`);
    const end0 = Date.now() + 20_000;
    while (!(await sh('test -s "$HOME/.agent-workspace/runtime/tools.json" && echo yes'))) {
      if (Date.now() > end0) throw new Error('no tool server');
      await new Promise((r) => setTimeout(r, 500));
    }
    const said: Record<string, string> = {};
    for (const aspect of ['n-a', 'n-b', 'n-c']) said[aspect] = await call('research_tell', { to: aspect, message: 'Reply with just the word ok. Do not use any tools.' });
    for (const aspect of ['n-a', 'n-b', 'n-c']) expect(JSON.parse(said[aspect]).isError, said[aspect]).toBeFalsy();
    const list = await launched();
    expect(list.map((l) => l.task.provider).sort()).toEqual(['antigravity', 'claude', 'codex']);
    for (const l of list) expect(l.sessionId, `${l.task.provider} session`).toBeTruthy();
    // Linked in the tree with their conversations.
    const tree = JSON.parse(await sh(`cat ${dir}/.research/research.json`));
    for (const l of list) expect(tree.nodes.find((n: { taskId?: string }) => n.taskId === l.task.taskId)?.session).toMatchObject({ provider: l.task.provider, id: l.sessionId, host });
    // Each works its first turn to its end.
    const ended: Record<string, string> = {};
    const end = Date.now() + 240_000;
    while (Object.keys(ended).length < list.length) {
      if (Date.now() > end) throw new Error(`turns not over: ${JSON.stringify(Object.keys(ended))}`);
      for (const l of list) {
        if (ended[l.task.provider]) continue;
        if (!l.runId) {
          // A Codex thread in its daemon there: its conversation read back.
          const { CodexAdapter } = await import('../../src/main/providers/codex');
          const said = await new CodexAdapter().readHistory(l.sessionId, dir, host).catch(() => []);
          if (said.some((e) => e.type === 'transcriptItem' && e.role === 'assistant')) ended[l.task.provider] = 'thread';
          continue;
        }
        const out = await sh(`cat "$HOME/.cache/agent-workspace/run/${l.runId}/out" 2>/dev/null | tail -c 20000`);
        if (/"type":"result"|turn\/completed|"stopReason"/.test(out)) ended[l.task.provider] = out.slice(-400);
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
    expect(Object.keys(ended).sort()).toEqual(['antigravity', 'claude', 'codex']);
  }, 400_000);
});
