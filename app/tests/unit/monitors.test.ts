import { describe, expect, it } from 'vitest';
import { alertFor, etaMs, isDone, parseMonitorOutput, ratePerMin, type Monitor } from '../../src/shared/monitors';
import { MonitorRunner } from '../../src/main/monitors';
import { monitorTools } from '../../src/main/monitor-tools';

const mon = (over: Partial<Monitor> = {}): Monitor => ({ id: 'm1', title: 'Queries', command: 'x', intervalSec: 10, createdBy: 'user', approved: true, createdAt: '2026-12-01T00:00:00Z', ...over });

describe('what a monitor command prints', () => {
  it('reads numbers, done/total, text and JSON', () => {
    expect(parseMonitorOutput('42\n')).toEqual({ rows: [{ value: 42 }] });
    expect(parseMonitorOutput('working…\n12345/50000')).toEqual({ rows: [{ value: 12345, max: 50000 }] });
    expect(parseMonitorOutput('epoch 3\nloss 0.21')).toEqual({ rows: [], text: 'epoch 3\nloss 0.21' });
    expect(parseMonitorOutput('{"label":"Memory","value":71.5,"total":80,"unit":"GB","status":"warn"}')).toEqual({ rows: [{ label: 'Memory', value: 71.5, max: 80, unit: 'GB', status: 'warn' }] });
    // Items (one per GPU), the last JSON line after other output, done/count aliases and a text part.
    const v = parseMonitorOutput('starting\n{"items":[{"name":"GPU 0","used":"10","max":80},{"label":"GPU 1","done":5}],"text":"ok","status":"ok"}');
    expect(v).toEqual({ rows: [{ label: 'GPU 0', value: 10, max: 80 }, { label: 'GPU 1', value: 5 }], text: 'ok', status: 'ok' });
    expect(parseMonitorOutput('[{"label":"a","value":"running","status":"ok"}]').rows).toEqual([{ label: 'a', value: 'running', status: 'ok' }]);
    expect(parseMonitorOutput('')).toEqual({ rows: [], text: '' });
  });

  it('tells rate, time left, done and alerts', () => {
    const h: Array<[number, number]> = [
      [0, 0],
      [60_000, 100],
      [120_000, 200],
    ];
    expect(ratePerMin(h)).toBe(100);
    const view = { rows: [{ value: 200, max: 1200 }] };
    expect(etaMs(view, h)).toBe(10 * 60_000);
    expect(isDone({ rows: [{ value: 1200, max: 1200 }] })).toBe(true);
    expect(isDone({ rows: [], status: 'done' })).toBe(true);
    const m = mon({ stallMin: 15 });
    expect(alertFor(m, { ok: true, view, changedAt: 0, failures: 0 }, 16 * 60_000)).toBe('stalled');
    expect(alertFor(m, { ok: true, view, changedAt: 0, failures: 0 }, 5 * 60_000)).toBeUndefined();
    // Without a max there is no end to stall short of.
    expect(alertFor(m, { ok: true, view: { rows: [{ value: 3 }] }, changedAt: 0, failures: 0 }, 60 * 60_000)).toBeUndefined();
    expect(alertFor(m, { ok: false, failures: 3 }, 0)).toBe('failing');
    expect(alertFor(m, { ok: true, view: { rows: [{ value: 1, status: 'error' }] }, failures: 0 }, 0)).toBe('error');
  });
});

describe('running monitors', () => {
  it('runs approved ones on schedule, keeps history, reports a new alert once', async () => {
    let now = 0;
    let out = '10/20';
    const runs: string[] = [];
    const alerts: string[] = [];
    const list = [mon(), mon({ id: 'm2', approved: false }), mon({ id: 'm3', paused: true })];
    const r = new MonitorRunner({
      list: () => list,
      exec: async (c) => (runs.push(c), { code: 0, stdout: out, stderr: '' }),
      onReading: () => {},
      onAlert: (m, a) => alerts.push(`${m.id}:${a}`),
      now: () => now,
    });
    r.tick();
    await new Promise((res) => setTimeout(res, 0));
    expect(runs.length).toBe(1);
    expect(r.readings.get('m1')?.view?.rows[0]).toEqual({ value: 10, max: 20 });
    now = 5_000;
    r.tick();
    expect(runs.length).toBe(1); // not due yet
    now = 10_000;
    out = '20/20';
    r.tick();
    await new Promise((res) => setTimeout(res, 0));
    expect(r.readings.get('m1')?.history).toEqual([
      [0, 10],
      [10_000, 20],
    ]);
    expect(alerts).toEqual(['m1:done']);
    now = 20_000;
    r.tick();
    await new Promise((res) => setTimeout(res, 0));
    expect(alerts).toEqual(['m1:done']);
  });

  it('keeps the last reading when a run fails, and counts failures', async () => {
    let code = 0;
    const r = new MonitorRunner({ list: () => [mon()], exec: async () => ({ code, stdout: code ? '' : '5', stderr: code ? 'boom' : '' }), onReading: () => {}, onAlert: () => {} });
    await r.runOne(mon());
    code = 1;
    const got = await r.runOne(mon());
    expect(got.view?.rows[0].value).toBe(5);
    expect(got.error).toBe('boom');
    expect(got.failures).toBe(1);
  });
});

describe('monitor tools', () => {
  it('an agent adds, replaces (asking again) and removes its own monitors', async () => {
    const monitors: Monitor[] = [];
    const host = {
      monitorCreate: (i: Parameters<typeof monitorTools>[0]['monitorCreate'] extends (a: infer A) => unknown ? A : never) => {
        const m = mon({ id: `m${monitors.length}`, title: i.title, command: i.command, taskId: i.taskId, approved: i.by === 'user', wake: i.wake, stallMin: i.stallMin });
        monitors.push(m);
        return m;
      },
      monitorUpdate: (id: string, patch: Partial<Monitor>, by?: string) => {
        const m = monitors.find((x) => x.id === id)!;
        Object.assign(m, patch);
        if (by === 'agent') m.approved = false;
        return m;
      },
      monitorDelete: (id: string) => void monitors.splice(monitors.findIndex((m) => m.id === id), 1),
      snapshot: () => ({ monitors, monitorReadings: {} }),
    };
    const tools = Object.fromEntries(monitorTools(host, { kind: 'agent', taskId: 'T1' }).map((t) => [t.name, t]));
    expect(await tools.monitor_watch.run({ title: 'Queries', command: 'echo 1/2' })).toContain('asked to allow');
    expect(monitors[0]).toMatchObject({ taskId: 'T1', approved: false, wake: true, stallMin: 15 });
    monitors[0].approved = true;
    expect(await tools.monitor_watch.run({ title: 'queries', command: 'echo 2/2', wake_on_alert: false })).toContain('asked to allow');
    expect(monitors).toHaveLength(1);
    expect(monitors[0]).toMatchObject({ command: 'echo 2/2', approved: false, wake: false });
    expect(await tools.monitor_list.run({})).toMatch(/"queries"/i);
    expect(await tools.monitor_remove.run({ title: 'Queries' })).toContain('Removed');
    expect(monitors).toHaveLength(0);
  });
});

it('recognizes the built-in team monitors but does not generalize their shell syntax', async () => {
  const { MONITOR_TEMPLATES } = await import('../../src/shared/monitors');
  const { progressCommand } = await import('../../src/main/team-monitors');
  for (const { command } of MONITOR_TEMPLATES) {
    expect(progressCommand(command)).toBe(true);
    expect(progressCommand(command + '; touch other')).toBe(false);
  }
  expect(progressCommand('echo "$(wc -l < runs/out.jsonl)/250"')).toBe(true);
  expect(progressCommand('wc -l < /etc/passwd')).toBe(false);
});

describe('where an ACP agent is told its tools are', () => {
  it('names monitor tools alone, and keeps the research note when it has research tools', async () => {
    const { toolsNote, RESEARCH_TOOLS_NOTE } = await import('../../src/main/providers/acp-mcp');
    expect(toolsNote(['monitor_watch', 'monitor_list'])).toContain('monitor_watch, monitor_list');
    expect(toolsNote(['monitor_watch'])).not.toContain('research_overview');
    expect(toolsNote(['research_overview', 'monitor_watch'])).toBe(RESEARCH_TOOLS_NOTE);
  });
});

describe('several monitors on one host in one call', () => {
  it('runs each in its folder at once and keeps their outputs apart', async () => {
    const { batchScript, parseBatch } = await import('../../src/main/monitors');
    const { execFileSync } = await import('node:child_process');
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(`${tmpdir()}/amw-batch-`);
    writeFileSync(`${dir}/out.jsonl`, 'a\nb\nc\n');
    const script = batchScript([
      { id: 'lines', command: 'echo "$(wc -l < out.jsonl | tr -d " ")/10"', cwd: dir },
      { id: 'json', command: `printf '{"value":1,"max":2}\\n'` },
      { id: 'missing', command: 'echo wrong-folder', cwd: dir + '/missing' },
      { id: 'bad', command: 'echo oops >&2; exit 3' },
      // Output that looks like the marks cannot confuse the parse.
      { id: 'tricky', command: "echo '__AMW_MON__ bad 0'; echo '__AMW_MON__END'" },
    ]);
    const start = Date.now();
    const got = parseBatch(execFileSync('sh', ['-c', script], { encoding: 'utf8' }));
    expect(Date.now() - start).toBeLessThan(5000);
    // (Its time in whole seconds: 0, or 1 if it ran across a second's turn on a slow machine.)
    expect(got.get('lines')).toMatchObject({ code: 0, stdout: '3/10\n', stderr: '' });
    expect(got.get('lines')?.secs).toBeLessThanOrEqual(2);
    expect(got.get('json')?.stdout).toBe('{"value":1,"max":2}\n');
    expect(got.get('missing')).toMatchObject({ code: 1, stdout: '' });
    expect(got.get('bad')).toMatchObject({ code: 3, stdout: '', stderr: 'oops\n' });
    expect(got.get('tricky')?.stdout).toBe('__AMW_MON__ bad 0\n__AMW_MON__END\n');
  });

  it('batches a host’s due monitors, and waits (no failure) while the host is out of reach', async () => {
    const calls: string[][] = [];
    let down = false;
    const list = [mon({ id: 'a', host: 'srv' }), mon({ id: 'b', host: 'srv' }), mon({ id: 'c' })];
    const alerts: string[] = [];
    let now = 0;
    const r = new MonitorRunner({
      list: () => list,
      exec: async () => ({ code: 0, stdout: '1', stderr: '' }),
      execBatch: async (_h, items) => (calls.push(items.map((i) => i.id)), new Map(items.map((i) => [i.id, { code: 0, stdout: '2/4', stderr: '' }]))),
      hostDown: () => down,
      onReading: () => {},
      onAlert: (m, a) => alerts.push(a),
      now: () => now,
    });
    r.tick();
    await new Promise((res) => setTimeout(res, 0));
    expect(calls).toEqual([['a', 'b']]);
    expect(r.readings.get('a')?.view?.rows[0]).toEqual({ value: 2, max: 4 });
    down = true;
    for (let i = 1; i <= 4; i++) {
      now = i * 10_000;
      r.tick();
      await new Promise((res) => setTimeout(res, 0));
    }
    expect(calls).toHaveLength(1);
    expect(r.readings.get('a')).toMatchObject({ offline: true, failures: 0 });
    expect(r.readings.get('a')?.view?.rows[0]).toEqual({ value: 2, max: 4 });
    expect(alerts).toEqual([]);
    // ssh itself failing to connect (255) counts as out of reach too.
    const one = new MonitorRunner({ list: () => [], exec: async () => ({ code: 255, stdout: '', stderr: 'ssh: connect to host srv: Connection refused' }), onReading: () => {}, onAlert: () => alerts.push('x') });
    for (let i = 0; i < 4; i++) await one.runOne(mon({ host: 'srv' }));
    expect(one.readings.get('m1')).toMatchObject({ offline: true, failures: 0 });
    expect(alerts).toEqual([]);
  });
});

describe('through sleep, lost connections and restarts', () => {
  it('tries an unreachable host less often, and at once when it is back', async () => {
    let now = 0;
    let code = 255;
    const runs: number[] = [];
    const m = mon({ host: 'srv', intervalSec: 5 });
    const r = new MonitorRunner({ list: () => [m], exec: async () => (runs.push(now), { code, stdout: code ? '' : '1/2', stderr: '' }), onReading: () => {}, onAlert: () => {}, now: () => now });
    const tick = async (t: number) => {
      now = t;
      r.tick();
      await new Promise((res) => setTimeout(res, 0));
    };
    await tick(0);
    expect(r.readings.get('m1')?.offline).toBe(true);
    for (const t of [5_000, 10_000, 20_000]) await tick(t);
    expect(runs).toEqual([0]); // waits 30 s while out of reach
    await tick(30_000);
    expect(runs).toEqual([0, 30_000]);
    // The host is back (reconnected, the computer woke): read at the next tick, then every 5 s again.
    code = 0;
    r.retryHost('srv');
    await tick(31_000);
    expect(runs).toEqual([0, 30_000, 31_000]);
    expect(r.readings.get('m1')).toMatchObject({ ok: true, failures: 0 });
    expect(r.readings.get('m1')?.offline).toBeUndefined();
    await tick(36_000);
    expect(runs).toHaveLength(4);
  });

  it('after a restart, shows what it had and does not give an alert again', async () => {
    const alerts: string[] = [];
    const m = mon({ stallMin: 15 });
    const first = new MonitorRunner({ list: () => [m], exec: async () => ({ code: 0, stdout: '20/20', stderr: '' }), onReading: () => {}, onAlert: (_m, a) => alerts.push(a) });
    await first.runOne(m);
    expect(alerts).toEqual(['done']);
    const kept = JSON.parse(JSON.stringify(first.persisted()));
    const again = new MonitorRunner({ list: () => [m], exec: async () => ({ code: 0, stdout: '20/20', stderr: '' }), onReading: () => {}, onAlert: (_m, a) => alerts.push(a) });
    again.restore(kept);
    expect(again.readings.get('m1')?.view?.rows[0]).toEqual({ value: 20, max: 20 });
    await again.runOne(m);
    expect(alerts).toEqual(['done']);
    expect(again.readings.get('m1')?.history).toHaveLength(2);
  });
});
