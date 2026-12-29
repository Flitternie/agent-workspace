// The research runtime put on a "host" (a local shell with its own HOME) and started there by the app's side
// (research-watch.ts), looking after a run left there: a passing error is answered with "carry on" in the run,
// and what it found is read back from the research's health log.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';
import { ensureRuntime, readHealth, writeWatch } from '../../src/main/research-watch';
import { detachedSpawn, leaveRun, stopRun, type RemoteRunner } from '../../src/main/util/detached';

const home = mkdtempSync(join(tmpdir(), 'amw-rth-'));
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

// A Claude Code CLI in miniature: its turn ends on an overloaded model; told to carry on, it finishes.
const CLI = [
  `echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Running the sweep"}]}}'`,
  `echo '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"API Error: 529 Overloaded"}'`,
  'while read line; do case "$line" in *agent-workspace-retry*) echo \'{"type":"result","subtype":"success","result":"sweep done"}\';; esac; done',
].join('\n');

describe.runIf(process.platform !== 'win32')('the research runtime on a host', () => {
  it('is put there and started; it tells a run left there to carry on after a passing error, and the app reads what it found', async () => {
    const out = mkdtempSync(join(tmpdir(), 'amw-rth-build-'));
    await build({ bundle: true, platform: 'node', format: 'cjs', target: 'node18', entryPoints: ['src/runtime/research-runtime.ts'], outfile: join(out, 'research-runtime.cjs'), logLevel: 'silent' });
    // Track each launch in this test's isolated HOME, including replacements after a restart.
    const code = readFileSync(join(out, 'research-runtime.cjs'), 'utf8') +
      '\nrequire("node:fs").appendFileSync(process.env.HOME + "/runtime-starts", process.pid + "\\n");';

    // A run left on the host as the app quit.
    const proc = detachedSpawn(runner, CLI);
    await new Promise((r) => setTimeout(r, 400));
    const run = leaveRun(proc)!;
    // The app has been gone a while (it touched the run's `alive` while connected).
    await runner.run(`touch -t 202601010000 "$HOME/.cache/agent-workspace/run/${run.runId}/alive"`);
    const research = join(home, 'shop');
    mkdirSync(research);

    await ensureRuntime(runner, { code, hash: 'test0001' });
    await writeWatch(runner, {
      version: 1,
      language: 'en',
      config: { intervalMin: 0.02 },
      researches: [{ id: 'p1', dir: research, agents: [{ taskId: 't-a', alias: 'Ada', protocol: 'claude', runId: run.runId, sessionId: 's-a' }] }],
    });
    // Started again with the same code: still the one runtime.
    await ensureRuntime(runner, { code, hash: 'test0001' });

    const log = join(research, '.research', 'health.jsonl');
    const end = Date.now() + 20_000;
    while (!existsSync(log)) {
      if (Date.now() > end) throw new Error(`no health log; runtime log: ${(await runner.run('cat "$HOME/.agent-workspace/runtime/runtime.log"')).stdout}`);
      await new Promise((r) => setTimeout(r, 200));
    }
    // The run was told to carry on, and finished its turn.
    const until = Date.now() + 10_000;
    while (!(await runner.run(`cat "$HOME/.cache/agent-workspace/run/${run.runId}/out"`)).stdout.includes('sweep done')) {
      if (Date.now() > until) throw new Error('the run was not told to carry on');
      await new Promise((r) => setTimeout(r, 200));
    }
    // What the app reads back.
    const [got] = await readHealth(runner, [{ dir: research, offset: 0 }]);
    expect(got.findings).toMatchObject([{ alias: 'Ada', kind: 'failed', action: 'continued', by: 'host' }]);
    expect(got.offset).toBe(readFileSync(log).length);
    const [again] = await readHealth(runner, [{ dir: research, offset: got.offset }]);
    expect(again.findings).toEqual([]);
    // One runtime process.
    const processes = await runner.run('pgrep -f "[r]untime-test0001.cjs"');
    if (processes.code === 0) {
      expect(processes.stdout.trim().split(/\s+/)).toHaveLength(1);
    } else {
      // Some sandboxed systems deny process enumeration. Probe all launches individually.
      const launches = readFileSync(join(home, 'runtime-starts'), 'utf8').trim().split(/\s+/).map(Number);
      const alive = launches.filter((pid) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
          return false;
        }
      });
      expect(alive).toEqual([Number(readFileSync(join(home, '.agent-workspace/runtime/runtime.pid'), 'utf8'))]);
    }
    await stopRun(runner, run.runId);
  }, 60_000);
});
