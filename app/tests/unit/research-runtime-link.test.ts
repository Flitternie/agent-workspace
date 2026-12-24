// The research tools as a native MCP server on the research's machine: an agent's MCP bridge reaches the
// research runtime there; while the app is linked to the runtime, each call is the app's to run; when the link
// ends, the runtime answers. A local shell with its own HOME stands for the host.
import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';
import { createResearch, writeResearch } from '../../src/main/research';
import { ensureBridge, ensureRuntimeAt, linkRuntime, writeWatch } from '../../src/main/research-watch';
import type { RemoteRunner } from '../../src/main/util/detached';
import { controlPath, DesktopLink } from '../../src/runtime/control';
import { HostResearch } from '../../src/runtime/host';
import { serveTools } from '../../src/runtime/tools-http';
import type { Project } from '../../src/shared/types';

const home = mkdtempSync(join(tmpdir(), 'amw-rtl-'));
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
afterAll(async () => {
  const pid = Number((await runner.run('cat "$HOME/.agent-workspace/runtime/runtime.pid" 2>/dev/null')).stdout.trim());
  if (pid) process.kill(pid, 'SIGTERM');
});

/** The agent's side: its MCP bridge, as its CLI starts it, asked to list the tools and call one. */
async function viaBridge(bridge: string, calls: object[]): Promise<Array<Record<string, any>>> {
  const out = await new Promise<string>((resolve) => {
    const p = spawn('python3', [bridge], { env: { ...env, AMW_TASK_ID: 't-ada' } });
    let got = '';
    p.stdout.on('data', (d) => (got += d));
    p.on('close', () => resolve(got));
    p.stdin.end(calls.map((c, i) => JSON.stringify({ jsonrpc: '2.0', id: i + 1, ...c })).join('\n') + '\n');
  });
  return out.trim().split('\n').map((l) => JSON.parse(l));
}

describe.runIf(process.platform !== 'win32')('the research tools as an MCP server on the research’s machine', () => {
  it('passes each call to the linked app, and answers it on the machine once the app is gone', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'amw-rtl-build-'));
    await build({ bundle: true, platform: 'node', format: 'cjs', target: 'node18', entryPoints: ['src/runtime/research-runtime.ts'], outfile: join(outDir, 'research-runtime.cjs'), logLevel: 'silent' });
    const code = readFileSync(join(outDir, 'research-runtime.cjs'), 'utf8');
    const dir = join(home, 'shop');
    mkdirSync(dir);
    const project = { projectId: 'p1', name: 'shop', rootPath: dir } as Project;
    writeResearch(project, { ...createResearch(project, 'Tuning', 'Raise accuracy', false, 'en'), nodes: [{ id: 'n-data', type: 'aspect', title: 'Data', status: 'active', taskId: 't-ada', createdAt: '', updatedAt: '' } as never] });

    const at = await ensureRuntimeAt(runner, { code, hash: 'link0001' });
    const bridge = await ensureBridge(runner);
    expect(bridge).toMatch(/\.agent-workspace\/bin\/mcp-bridge-[0-9a-f]{12}\.py$/);
    await writeWatch(runner, { version: 1, language: 'en', researches: [{ id: 'p1', projectId: 'p1', project: 'shop', dir, agents: [{ taskId: 't-ada', alias: 'Ada', protocol: 'claude', task: { taskId: 't-ada', alias: 'Ada', name: 'Ada', title: 'Ada', projectId: 'p1', provider: 'claude', status: 'idle', summary: '', cwd: dir, createdAt: '', updatedAt: '' } }] }] });
    const tools = join(home, '.agent-workspace', 'runtime', 'tools.json');
    for (let i = 0; i < 50 && !(() => { try { return readFileSync(tools, 'utf8'); } catch { return ''; } })(); i++) await new Promise((r) => setTimeout(r, 100));

    // The app linked: it answers (here, a stand-in that says so).
    const asked: Array<{ method: string; params: Record<string, unknown> }> = [];
    const link = linkRuntime(runner, at, async (method, params) => {
      asked.push({ method, params });
      if (method === 'tools') return [{ name: 'research_overview', description: 'From the app', inputSchema: { type: 'object' } }];
      return { text: `the app ran ${String(params.name)}` };
    });
    await new Promise((r) => setTimeout(r, 800));
    const [listed, called] = await viaBridge(bridge, [
      { method: 'tools/list', params: {} },
      { method: 'tools/call', params: { name: 'research_overview', arguments: {} } },
    ]);
    expect(listed.result.tools).toEqual([{ name: 'research_overview', description: 'From the app', inputSchema: { type: 'object' } }]);
    expect(called.result).toMatchObject({ isError: false, content: [{ type: 'text', text: 'the app ran research_overview' }] });
    expect(asked.map((a) => [a.method, a.params.task])).toEqual([
      ['tools', 't-ada'],
      ['call', 't-ada'],
    ]);

    // The app goes: the runtime answers from the research's files.
    link.close();
    await link.ended;
    await new Promise((r) => setTimeout(r, 300));
    const [listed2, called2] = await viaBridge(bridge, [
      { method: 'tools/list', params: {} },
      { method: 'tools/call', params: { name: 'research_overview', arguments: {} } },
    ]);
    expect(listed2.result.tools.map((t: { name: string }) => t.name)).toContain('research_tell');
    expect(called2.result.isError).toBe(false);
    expect(called2.result.content[0].text).toContain('Tuning');
    writeFileSync(join(home, 'done'), '');
  }, 60_000);

  it('detects a half-open desktop link via ping, tears it down, and falls back to host tools without hanging', async () => {
    const base = mkdtempSync(join(tmpdir(), 'amw-halfopen-'));
    const dir = join(base, 'repo');
    mkdirSync(dir, { recursive: true });
    const project = { projectId: 'p-ho', name: 'ho', rootPath: dir } as Project;
    writeResearch(project, {
      ...createResearch(project, 'HalfOpenStudy', 'Survive local disconnect', false, 'en'),
      nodes: [{ id: 'n-1', type: 'aspect', title: 'Eval', status: 'active', taskId: 't-ho', createdAt: '', updatedAt: '' } as never],
    });
    const watch = {
      version: 1 as const,
      language: 'en' as const,
      researches: [
        {
          id: 'p-ho',
          projectId: 'p-ho',
          project: 'ho',
          dir,
          agents: [
            {
              taskId: 't-ho',
              alias: 'Ada',
              protocol: 'codex' as const,
              task: { taskId: 't-ho', alias: 'Ada', name: 'Ada', title: 'Ada', projectId: 'p-ho', provider: 'codex' as const, status: 'idle' as const, summary: '', cwd: dir, createdAt: '', updatedAt: '' },
            },
          ],
        },
      ],
    };
    const host = new HostResearch({ base, runs: join(base, 'runs') }, () => watch);
    const link = new DesktopLink({ heartbeatMs: 120, pingTimeoutMs: 200 });
    const sockPath = controlPath(base);
    await link.listen(sockPath);
    const toolsFile = join(base, 'tools.json');
    const served = await serveTools(host, toolsFile, link);
    try {
      // Simulate a frozen / half-open SSH `attach` socket that never replies to pings or requests.
      const frozen = createConnection(sockPath);
      await new Promise<void>((resolve) => frozen.once('connect', () => resolve()));
      expect(link.linked).toBe(true);

      const { port, token } = JSON.parse(readFileSync(toolsFile, 'utf8')) as { port: number; token: string };
      const started = Date.now();
      const resp = await fetch(`http://127.0.0.1:${port}/call`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ task: 't-ho', name: 'research_overview', arguments: {} }),
      });
      const elapsed = Date.now() - started;
      const body = (await resp.json()) as { text: string; isError?: boolean };
      expect(resp.status).toBe(200);
      expect(body.isError).not.toBe(true);
      expect(body.text).toContain('HalfOpenStudy');
      // Must fail over via heartbeat/ping within ~1s, never hanging for minutes.
      expect(elapsed).toBeLessThan(3_000);
      expect(link.linked).toBe(false);
      frozen.destroy();
    } finally {
      served.close();
      link.close();
    }
  }, 15_000);
});
