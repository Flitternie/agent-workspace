// Real CLIs on a real SSH host (AMW_E2E_SSH_HOST, AMW_REAL_CLIS=1) given the research tools as a native MCP
// server (the runtime's bridge): Claude Code and Codex each call one, first with the app linked to the runtime
// (the call reaches the app), then with no app (the runtime answers from the research's files). Everything made
// is removed afterwards.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ensureBridge, ensureRuntimeAt, linkRuntime, writeWatch } from '../../src/main/research-watch';
import { sshRunner } from '../../src/main/util/ssh';

const host = process.env.AMW_E2E_SSH_HOST ?? '';
const real = !!host && process.env.AMW_REAL_CLIS === '1';
const runner = sshRunner(host || 'none');
const tag = `amw-mcpreal-${Date.now().toString(36)}`;
const dir = `/tmp/${tag}/repo`;
const sh = async (cmd: string, ms = 240_000) => (await runner.run(cmd, ms)).stdout.trim();

afterAll(async () => {
  if (!real) return;
  // Codex's threads of this test, as Codex deletes them (its index too).
  const { CodexAdapter } = await import('../../src/main/providers/codex');
  const threads = (await sh(`sqlite3 "$HOME/.codex/state_5.sqlite" "select id from threads where cwd like '/tmp/${tag}%'" 2>/dev/null`)).split('\n').filter(Boolean);
  for (const id of threads) await new CodexAdapter().deleteSession(id, '/tmp', host).catch(() => {});
  await runner.run(
    [
      `rm -rf "$HOME"/.claude/projects/-tmp-${tag}-*`,
      `grep -rl ${tag} "$HOME/.codex/sessions" 2>/dev/null | xargs -r rm -f`,
      'p=$(cat "$HOME/.agent-workspace/runtime/runtime.pid" 2>/dev/null); [ -n "$p" ] && kill "$p"; sleep 1',
      `rm -rf "$HOME/.agent-workspace/runtime" /tmp/${tag}`,
    ].join('\n'),
    60_000,
  );
});

describe.skipIf(!real)('real CLIs with the research tools as a native MCP server on their host', () => {
  it('Claude Code and Codex call a research tool: through the app while it is linked, from the runtime without it', async () => {
    const code = readFileSync(join(__dirname, '../../out/main/research-runtime.cjs'), 'utf8');
    const at = await ensureRuntimeAt(runner, { code, hash: 'mcpreal1' });
    const bridge = await ensureBridge(runner);
    const now = new Date().toISOString();
    const doc = { version: 1, title: 'Lighthouse', goal: 'Keep ships off the rocks', nodes: [{ id: 'n-a', type: 'aspect', title: 'Beam', status: 'active', taskId: 't-ada', createdAt: now, updatedAt: now }], evidence: [], createdAt: now, updatedAt: now };
    await sh(`mkdir -p ${dir}/.research && cd ${dir} && git init -q && printf '%s' '${JSON.stringify(doc)}' > .research/research.json`);
    await writeWatch(runner, { version: 1, language: 'en', host, researches: [{ id: 'p1', projectId: 'p1', project: 'repo', dir, agents: [{ taskId: 't-ada', alias: 'Ada', protocol: 'claude', task: { taskId: 't-ada', alias: 'Ada', name: 'Ada', title: 'Ada', projectId: 'p1', provider: 'claude', status: 'idle', summary: '', cwd: dir, host, createdAt: now, updatedAt: now } }] }] });
    await new Promise((r) => setTimeout(r, 2000));
    const prompt = 'Call the research_overview tool once, then reply with only the research title it shows. No other tools.';
    const claude = () => sh(`cd ${dir} && PATH="$HOME/.local/bin:$PATH" claude -p ${JSON.stringify(prompt)} --model haiku --mcp-config '${JSON.stringify({ mcpServers: { research: { type: 'stdio', command: 'python3', args: [bridge], env: { AMW_TASK_ID: 't-ada' } } } })}' --allowedTools mcp__research__research_overview < /dev/null 2>&1 | tail -3`);
    const codex = () => sh(`cd ${dir} && PATH="$HOME/.local/bin:$PATH" codex exec --skip-git-repo-check -c 'mcp_servers.research.command="python3"' -c 'mcp_servers.research.args=["${bridge}"]' -c 'mcp_servers.research.env={AMW_TASK_ID="t-ada"}' -c 'mcp_servers.research.default_tools_approval_mode="approve"' ${JSON.stringify(prompt)} < /dev/null 2>&1 | tail -5`);

    // The app linked: it answers (a stand-in that names itself in the title).
    const asked: string[] = [];
    const link = linkRuntime(runner, at, async (method, params) => {
      asked.push(`${method}:${String(params.name ?? '')}`);
      if (method === 'tools') return [{ name: 'research_overview', description: 'The research tree and where it stands.', inputSchema: { type: 'object', properties: {} } }];
      return { text: 'Research: "Lantern (from the app)"' };
    });
    await new Promise((r) => setTimeout(r, 2000));
    expect(await claude()).toMatch(/Lantern/);
    expect(await codex()).toMatch(/Lantern/);
    expect(asked.filter((a) => a === 'call:research_overview').length).toBeGreaterThanOrEqual(2);

    // No app: the runtime answers from the research's files.
    link.close();
    await link.ended;
    await new Promise((r) => setTimeout(r, 1500));
    expect(await claude()).toMatch(/Lighthouse/);
    expect(await codex()).toMatch(/Lighthouse/);
  }, 600_000);
});
