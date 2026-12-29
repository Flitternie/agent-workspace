import { initializeRun } from '../../src/runtime/launch';
// The research runtime on a research's machine: runs laid out as util/detached.ts lays them out (a named
// pipe read by a live process, out, err, pid, alive), in temporary folders.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { check, type Paths, type WatchFile } from '../../src/runtime/research-runtime';
import { judgeAgent, leadReport, type HealthFinding } from '../../src/shared/research-health';

const procs: ChildProcess[] = [];
afterEach(() => {
  for (const p of procs.splice(0)) p.kill();
});

const NOW = Date.parse('2026-11-30T12:00:00Z');
const min = 60_000;
const working = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Running the sweep' }] } });
const done = (ok: boolean, result: string) => JSON.stringify({ type: 'result', subtype: ok ? 'success' : 'error_during_execution', is_error: !ok, result });

function setup(): { paths: Paths; research: string } {
  const home = mkdtempSync(join(tmpdir(), 'amw-rt-'));
  const paths = { base: join(home, 'runtime'), runs: join(home, 'run') };
  mkdirSync(paths.base, { recursive: true });
  const research = join(home, 'project');
  mkdirSync(research);
  return { paths, research };
}

/** A run whose CLI is a live process reading its pipe into `got`; `appNear`: the app touched it just now. */
async function run(paths: Paths, id: string, out: string[], opts: { outAgoMin?: number; appNear?: boolean; exit?: number; err?: string } = {}): Promise<string> {
  const dir = join(paths.runs, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'out'), out.map((l) => `${l}\n`).join(''));
  writeFileSync(join(dir, 'err'), opts.err ?? '');
  writeFileSync(join(dir, 'alive'), '');
  execFileSync('mkfifo', [join(dir, 'in')]);
  if (opts.exit !== undefined) writeFileSync(join(dir, 'exit'), String(opts.exit));
  else {
    const reader = spawn('sh', ['-c', `cat "${join(dir, 'in')}" >> "${join(dir, 'got')}"`]);
    // The keeper: holds the pipe open for writing, so the reader never sees its end (as on a host).
    const keeper = spawn('sh', ['-c', `sleep 600 > "${join(dir, 'in')}"`]);
    procs.push(reader, keeper);
    writeFileSync(join(dir, 'pid'), String(reader.pid));
    await new Promise((r) => setTimeout(r, 100));
  }
  const at = (NOW - (opts.outAgoMin ?? 1) * min) / 1000;
  utimesSync(join(dir, 'out'), at, at);
  const alive = (opts.appNear ? NOW : NOW - 60 * min) / 1000;
  utimesSync(join(dir, 'alive'), alive, alive);
  return dir;
}

const got = async (dir: string) => {
  await new Promise((r) => setTimeout(r, 150));
  return existsSync(join(dir, 'got')) ? readFileSync(join(dir, 'got'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};

const ids = { lead: '00000000-0000-4000-8000-000000000001', a: '00000000-0000-4000-8000-00000000000a', b: '00000000-0000-4000-8000-00000000000b', c: '00000000-0000-4000-8000-00000000000c' };

describe('research runtime', () => {
  it('sends initialization once when the pipe and its reader appear late', async () => {
    const { paths } = setup();
    const dir = join(paths.runs, ids.lead);
    const init = initializeRun(dir, { id: 'init' });
    mkdirSync(dir, { recursive: true });
    execFileSync('mkfifo', [join(dir, 'in')]);
    await new Promise(resolve => setTimeout(resolve, 350));
    const reader = spawn('sh', ['-c', 'cat in > got'], { cwd: dir });
    procs.push(reader);
    await init;
    await expect.poll(() => existsSync(join(dir, 'got')) && readFileSync(join(dir, 'got'), 'utf8')).toBe('{"id":"init"}\n');
  });

  it('away from the app: a passing error is told to carry on; a stalled or ended agent is told to the lead, once', async () => {
    const { paths, research } = setup();
    const lead = await run(paths, ids.lead, [working, done(true, 'Planned.')]);
    const a = await run(paths, ids.a, [working, done(false, 'API Error: 529 Overloaded')]);
    const b = await run(paths, ids.b, [working], { outAgoMin: 45 });
    await run(paths, ids.c, [working], { exit: 1, err: 'Traceback: CUDA out of memory' });
    const watch: WatchFile = {
      version: 1,
      language: 'en',
      researches: [
        {
          id: 'p1',
          dir: research,
          agents: [
            { taskId: 't-lead', alias: 'Lead', protocol: 'claude', runId: ids.lead, sessionId: 's-lead', lead: true },
            { taskId: 't-a', alias: 'Ada', protocol: 'claude', runId: ids.a, sessionId: 's-a' },
            { taskId: 't-b', alias: 'Bo', protocol: 'claude', runId: ids.b, sessionId: 's-b' },
            { taskId: 't-c', alias: 'Cy', protocol: 'claude', runId: ids.c, sessionId: 's-c' },
          ],
        },
      ],
    };
    writeFileSync(join(paths.base, 'watch.json'), JSON.stringify(watch));
    const found = check(paths, NOW);
    expect(found.map((f) => [f.alias, f.kind, f.action])).toEqual([
      ['Ada', 'failed', 'continued'],
      ['Bo', 'stalled', 'told-lead'],
      ['Cy', 'exited', 'told-lead'],
    ]);
    // Ada got "carry on" in its own protocol, for its session.
    const toA = await got(a);
    expect(toA).toHaveLength(1);
    expect(toA[0]).toMatchObject({ type: 'user', session_id: 's-a' });
    expect(JSON.stringify(toA[0])).toContain('agent-workspace-retry');
    // The lead got one report of the other two, with Cy's error.
    const toLead = await got(lead);
    expect(toLead).toHaveLength(1);
    const report = toLead[0].message.content[0].text as string;
    expect(report).toContain('Bo (stalled)');
    expect(report).toContain('Cy (exited)');
    expect(report).toContain('CUDA out of memory');
    expect(report).not.toContain('Ada');
    expect(await got(b)).toEqual([]);
    // Written to the research's health log, for the app.
    const log = readFileSync(join(research, '.research', 'health.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as HealthFinding);
    expect(log.map((f) => f.alias)).toEqual(['Ada', 'Bo', 'Cy']);
    expect(log.every((f) => f.by === 'host')).toBe(true);
    // The next check finds nothing new.
    expect(check(paths, NOW + 5 * min).map((f) => [f.alias, f.kind, f.key])).toEqual([]);
    expect(await got(lead)).toHaveLength(1);
  });

  it('with the app near (connected or watching) it only records: the app acts', async () => {
    const { paths, research } = setup();
    const lead = await run(paths, ids.lead, [done(true, 'ok')], { appNear: true });
    const a = await run(paths, ids.a, [done(false, 'rate limit exceeded')], { appNear: true });
    writeFileSync(
      join(paths.base, 'watch.json'),
      JSON.stringify({ version: 1, language: 'zh', researches: [{ id: 'p1', dir: research, agents: [{ taskId: 't-lead', alias: '负责人', protocol: 'claude', runId: ids.lead, sessionId: 's1', lead: true }, { taskId: 't-a', alias: '小王', protocol: 'claude', runId: ids.a, sessionId: 's2' }] }] } satisfies WatchFile),
    );
    const found = check(paths, NOW);
    expect(found.map((f) => [f.alias, f.kind, f.action])).toEqual([['小王', 'failed', undefined]]);
    expect(await got(a)).toEqual([]);
    expect(await got(lead)).toEqual([]);
    // The app goes away with the problem still there: acted on now (once).
    const away = (NOW - 60 * min) / 1000;
    utimesSync(join(a, 'alive'), away, away);
    expect(check(paths, NOW + 5 * min).map((f) => [f.alias, f.action])).toEqual([['小王', 'continued']]);
    expect(await got(a)).toHaveLength(1);
    expect(check(paths, NOW + 10 * min)).toEqual([]);
  });

  it('stops telling an agent to carry on after a few times in a row', async () => {
    const { paths, research } = setup();
    const a = await run(paths, ids.a, [working, done(false, 'Overloaded')]);
    const watch = { version: 1, language: 'en', config: { maxContinues: 2 }, researches: [{ id: 'p1', dir: research, agents: [{ taskId: 't-a', alias: 'Ada', protocol: 'claude', runId: ids.a, sessionId: 's-a' }] }] } satisfies WatchFile;
    writeFileSync(join(paths.base, 'watch.json'), JSON.stringify(watch));
    const actions: Array<string | undefined> = [];
    for (let i = 0; i < 3; i++) {
      // Each time it fails again (a new end of turn).
      writeFileSync(join(a, 'out'), `${working}\n${done(false, 'Overloaded')}\n`);
      const at = (NOW + i * 10 * min) / 1000;
      utimesSync(join(a, 'out'), at, at);
      actions.push(...check(paths, NOW + i * 10 * min + min).map((f) => f.action));
    }
    expect(actions).toEqual(['continued', 'continued', undefined]);
  });

  it('judges waiting and stalled agents by how long they have been quiet', () => {
    expect(judgeAgent({ phase: 'working', lastOutputAt: NOW - 10 * min }, NOW)).toBeUndefined();
    expect(judgeAgent({ phase: 'working', lastOutputAt: NOW - 25 * min }, NOW)?.kind).toBe('stalled');
    expect(judgeAgent({ phase: 'waiting', lastOutputAt: NOW - 40 * min, text: 'Run rm -rf build?', requestKey: 'r1' }, NOW)).toMatchObject({ kind: 'waiting', key: 'waiting:r1' });
    expect(judgeAgent({ phase: 'idle', lastOutputAt: NOW - 600 * min, exit: 0 }, NOW)).toBeUndefined();
    expect(judgeAgent({ phase: 'idle', lastOutputAt: NOW, gone: true }, NOW)?.kind).toBe('gone');
    expect(leadReport([{ at: '', researchId: 'p', taskId: 't', alias: '小王', kind: 'stalled', detail: 'it has written nothing for 25 min while working', key: 'k', by: 'app' }], 'zh', false)).toContain('小王（可能卡住）：工作中但 25 分钟没有任何输出');
  });
});
