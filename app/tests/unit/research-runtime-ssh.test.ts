// The research runtime on a real SSH host (AMW_E2E_SSH_HOST): put there and started with the host's own node,
// looking after a run left there (a made-up CLI in a temporary folder). Removed from the host afterwards.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';
import { ensureRuntime, readHealth, writeWatch } from '../../src/main/research-watch';
import { detachedSpawn, leaveRun, stopRun, type RemoteRunner } from '../../src/main/util/detached';
import { sshRunner } from '../../src/main/util/ssh';

const host = process.env.AMW_E2E_SSH_HOST ?? '';
const runner: RemoteRunner = sshRunner(host || 'none');
const tag = `amw-rtssh-${Date.now().toString(36)}`;

afterAll(async () => {
  if (!host) return;
  await runner.run(`p=$(cat "$HOME/.agent-workspace/runtime/runtime.pid" 2>/dev/null); [ -n "$p" ] && kill "$p"; sleep 1; rm -rf "$HOME/.agent-workspace/runtime" /tmp/${tag}`);
});

// A Claude Code CLI in miniature: its turn ends on an overloaded model; told to carry on, it finishes.
const CLI = [
  `echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Running the sweep"}]}}'`,
  `echo '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"API Error: 529 Overloaded"}'`,
  'while read line; do case "$line" in *agent-workspace-retry*) echo \'{"type":"result","subtype":"success","result":"sweep done"}\';; esac; done',
].join('\n');

describe.skipIf(!host)('the research runtime on an SSH host', () => {
  it('is put there and started; it tells a run left there to carry on after a passing error, and the app reads what it found', async () => {
    const out = mkdtempSync(join(tmpdir(), 'amw-rth-build-'));
    await build({ bundle: true, platform: 'node', format: 'cjs', target: 'node18', entryPoints: ['src/runtime/research-runtime.ts'], outfile: join(out, 'research-runtime.cjs'), logLevel: 'silent' });
    const code = readFileSync(join(out, 'research-runtime.cjs'), 'utf8');

    // A run left on the host as the app quit.
    const proc = detachedSpawn(runner, CLI);
    await new Promise((r) => setTimeout(r, 400));
    const run = leaveRun(proc)!;
    // The app has been gone a while (it touched the run's `alive` while connected; the attachment takes a moment to end).
    await new Promise((r) => setTimeout(r, 4000));
    await runner.run(`touch -t 202601010000 "$HOME/.cache/agent-workspace/run/${run.runId}/alive"`);
    const research = `/tmp/${tag}/shop`;
    await runner.run(`mkdir -p ${research}`);

    const node = await ensureRuntime(runner, { code, hash: 'test0001' });
    expect(node).toMatch(/node$/);
    await writeWatch(runner, {
      version: 1,
      language: 'en',
      config: { intervalMin: 0.02 },
      researches: [{ id: 'p1', dir: research, agents: [{ taskId: 't-a', alias: 'Ada', protocol: 'claude', runId: run.runId, sessionId: 's-a' }] }],
    });
    // Started again with the same code: still the one runtime.
    await ensureRuntime(runner, { code, hash: 'test0001' });

    const end = Date.now() + 30_000;
    while ((await runner.run(`test -s ${research}/.research/health.jsonl && echo yes`)).stdout.trim() !== 'yes') {
      if (Date.now() > end) throw new Error(`no health log; runtime log: ${(await runner.run('cat "$HOME/.agent-workspace/runtime/runtime.log"')).stdout}`);
      await new Promise((r) => setTimeout(r, 200));
    }
    // The run was told to carry on, and finished its turn.
    const until = Date.now() + 10_000;
    while (!(await runner.run(`cat "$HOME/.cache/agent-workspace/run/${run.runId}/out"`)).stdout.includes('sweep done')) {
      if (Date.now() > until) throw new Error(`the run was not told to carry on: ${(await runner.run(`cat ${research}/.research/health.jsonl; ls -la --time-style=+%T "$HOME/.cache/agent-workspace/run/${run.runId}"; date +%T`)).stdout}`);
      await new Promise((r) => setTimeout(r, 200));
    }
    // What the app reads back.
    const [got] = await readHealth(runner, [{ dir: research, offset: 0 }]);
    expect(got.findings).toMatchObject([{ alias: 'Ada', kind: 'failed', action: 'continued', by: 'host' }]);
    expect(got.offset).toBe(Number((await runner.run(`wc -c < ${research}/.research/health.jsonl`)).stdout.trim()));
    const [again] = await readHealth(runner, [{ dir: research, offset: got.offset }]);
    expect(again.findings).toEqual([]);
    // One runtime process.
    const pids = (await runner.run('pgrep -u "$(id -u)" -f "[r]untime-test0001.cjs" | wc -l')).stdout.trim();
    expect(pids).toBe('1');
    await stopRun(runner, run.runId);
  }, 60_000);
});
