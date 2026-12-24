// The app's side of the research runtime (src/runtime) on an SSH host: putting it there and starting it
// (with a node found there, or one fetched for it), telling it what to look after (watch.json), and reading
// back what it found (each research's .research/health.jsonl). Everything goes through a RemoteRunner, so
// tests use a local shell.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HealthFinding } from '../shared/research-health';
import type { MonitorReading } from '../shared/monitors';
import type { WatchFile } from '../runtime/research-runtime';
import type { HostMonitorChanges, InboxItem, LaunchedAgent, RuntimeActivity } from '../runtime/host';
import type { RemoteRunner } from './util/detached';
import { shq } from './util/ssh';
import { PY_BRIDGE, PY_BRIDGE_FILE } from './providers/acp-mcp';

/**
 * The runtime's folder on a host: ~/.agent-workspace/runtime. A test app can keep its own (AMW_HOST_RUNTIME, e.g.
 * runtime-test), so it never replaces the runtime, or the watch list, of the app in daily use on the same host.
 */
const RUNTIME_NAME = /^[\w-]{1,40}$/.test(process.env.AMW_HOST_RUNTIME ?? '') ? process.env.AMW_HOST_RUNTIME! : 'runtime';
const DIR = `"$HOME/.agent-workspace/${RUNTIME_NAME}"`;
/** That folder, as a shell word (quoted, $HOME expanded there). */
export const hostRuntimeDir = () => DIR;
/** Where the runtime's tool port and token are, for the agents' MCP bridge (unset: the default runtime's). */
export const hostRuntimeTools = () => (RUNTIME_NAME === 'runtime' ? undefined : `~/.agent-workspace/${RUNTIME_NAME}/tools.json`);
/** The runtime is told its folder (it would take the default otherwise). */
const BASE_ENV = RUNTIME_NAME === 'runtime' ? '' : `AMW_RUNTIME_BASE=${DIR} `;
/** The node fetched for the runtime when the host has none (18 or later) of its own. */
const NODE_VERSION = 'v22.12.0';

/** The runtime's code, as built next to the app's main process. */
export function runtimeBundle(dir = __dirname): { code: string; hash: string } | null {
  const file = join(dir, 'research-runtime.cjs');
  if (!existsSync(file)) return null;
  const code = readFileSync(file, 'utf8');
  return { code, hash: createHash('sha256').update(code).digest('hex').slice(0, 12) };
}

/**
 * A node of 18 or later on the host: on its PATH, from nvm / fnm / volta (not on a non-interactive shell's
 * PATH), or the one fetched earlier. Prints its path, or nothing.
 */
const FIND_NODE = [
  'ok() { [ -x "$1" ] && v=$("$1" -v 2>/dev/null) && [ "${v#v}" != "$v" ] && [ "$(echo "${v#v}" | cut -d. -f1)" -ge 18 ] 2>/dev/null; }',
  `for n in ${DIR}/node/bin/node "$(command -v node 2>/dev/null)" $(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -rV) $(ls -d "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node 2>/dev/null | sort -rV) "$HOME/.volta/bin/node"; do ok "$n" && { echo "$n"; exit 0; }; done`,
].join('\n');

/** Fetches node for the runtime into ~/.agent-workspace/runtime/node (Linux or macOS, x64 or arm64). */
const FETCH_NODE = [
  'case "$(uname -s)" in Linux) os=linux;; Darwin) os=darwin;; *) echo "unsupported system $(uname -s)" >&2; exit 4;; esac',
  'case "$(uname -m)" in x86_64|amd64) arch=x64;; aarch64|arm64) arch=arm64;; *) echo "unsupported machine $(uname -m)" >&2; exit 4;; esac',
  `url=https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-$os-$arch.tar.gz`,
  `mkdir -p ${DIR} && cd ${DIR} && rm -rf node.part && mkdir node.part || exit 5`,
  '{ command -v curl >/dev/null && curl -fsSL "$url"; } || { command -v wget >/dev/null && wget -qO- "$url"; } | tar -xz -C node.part --strip-components=1 || { echo "could not fetch $url" >&2; exit 6; }',
  '[ -x node.part/bin/node ] || { echo "could not fetch $url" >&2; exit 6; }',
  'rm -rf node && mv node.part node && echo "$PWD/node/bin/node"',
].join('\n');

/**
 * The runtime running on the host, with this version of its code: put there and started if it is not.
 * Resolves to the node it runs under. Throws when there is no node and none could be fetched.
 */
export async function ensureRuntime(runner: RemoteRunner, bundle: { code: string; hash: string }): Promise<string> {
  return (await ensureRuntimeAt(runner, bundle)).node;
}

/** As ensureRuntime, with the runtime's file there too (to link to it). */
export async function ensureRuntimeAt(runner: RemoteRunner, bundle: { code: string; hash: string }): Promise<{ node: string; file: string }> {
  let node = (await runner.run(FIND_NODE, 30_000)).stdout.trim().split('\n')[0];
  if (!node) {
    const r = await runner.run(FETCH_NODE, 300_000);
    node = r.stdout.trim().split('\n').pop() ?? '';
    if (r.code !== 0 || !node) throw new Error(`No node (18 or later) for the research runtime: ${r.stderr.trim() || `exit ${r.code}`}`);
  }
  const file = `runtime-${bundle.hash}.cjs`;
  const has = await runner.run(`[ -s ${DIR}/${file} ] && echo yes`, 20_000);
  if (has.stdout.trim() !== 'yes') {
    // In pieces (a command line has a limit), then into place at once.
    const b64 = Buffer.from(bundle.code).toString('base64');
    await runner.run(`mkdir -p ${DIR} && : > ${DIR}/${file}.b64part`, 20_000);
    for (let i = 0; i < b64.length; i += 60_000) {
      const r = await runner.run(`printf '%s' ${shq(b64.slice(i, i + 60_000))} >> ${DIR}/${file}.b64part 2>/dev/null || exit 3`, 30_000);
      if (r.code !== 0) throw new Error('Could not copy the research runtime to the host.');
    }
    const done = await runner.run(`cd ${DIR} && base64 -d < ${file}.b64part > ${file}.part 2>/dev/null || base64 -D < ${file}.b64part > ${file}.part; rm -f ${file}.b64part; mv ${file}.part ${file} && ls runtime-*.cjs | grep -v ${shq(file)} | xargs rm -f`, 30_000);
    if (done.code !== 0) throw new Error('Could not copy the research runtime to the host.');
  }
  // Running this version already: nothing to do. Another version: replaced.
  const start = [
    `cd ${DIR} || exit 3`,
    'p=$(cat runtime.pid 2>/dev/null)',
    `if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then grep -q ${shq(file)} "/proc/$p/cmdline" 2>/dev/null || ps -o args= -p "$p" 2>/dev/null | grep -q ${shq(file)} && exit 0; kill "$p" 2>/dev/null; sleep 1; fi`,
    `${BASE_ENV}nohup ${shq(node)} ${shq(file)} >> runtime.log 2>&1 < /dev/null &`,
    'sleep 1; tail -c 20000 runtime.log > runtime.log.tmp 2>/dev/null && mv runtime.log.tmp runtime.log; true',
  ].join('\n');
  const r = await runner.run(start, 30_000);
  if (r.code !== 0) throw new Error(`Could not start the research runtime: ${r.stderr.trim() || `exit ${r.code}`}`);
  return { node, file };
}

/** The research tools' MCP bridge on the host (content-addressed, in ~/.agent-workspace/bin): its path there. */
export async function ensureBridge(runner: RemoteRunner): Promise<string> {
  const b64 = Buffer.from(PY_BRIDGE).toString('base64');
  const r = await runner.run(`d="$HOME/.agent-workspace/bin"; f="$d/${PY_BRIDGE_FILE}"; mkdir -p "$d" && chmod 700 "$d" && { [ -s "$f" ] || { printf '%s' ${shq(b64)} | (base64 -d 2>/dev/null || base64 -D) > "$f.part" && mv "$f.part" "$f"; }; } && echo "$f"`, 30_000);
  const path = r.stdout.trim().split('\n').pop() ?? '';
  if (r.code !== 0 || !path) throw new Error(`Could not put the research tools' bridge on the host: ${r.stderr.trim()}`);
  return path;
}

export interface RuntimeLink {
  close(): void;
  /** Resolves when the link ends (the connection went, the runtime stopped). */
  ended: Promise<void>;
}

/**
 * The app's end of the link to the runtime (control.ts): the runtime asks, `answer` replies (the research tools,
 * run here while the app is connected).
 */
export function linkRuntime(
  runner: RemoteRunner,
  at: { node: string; file: string },
  answer: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  opts: { watchdogMs?: number } = {},
): RuntimeLink {
  const proc = runner.spawn(`cd ${DIR} && ${BASE_ENV}exec ${shq(at.node)} ${shq(at.file)} attach`);
  const watchdogMs = opts.watchdogMs ?? 35_000;
  let watchdog: NodeJS.Timeout | undefined;
  let pingSeen = false;
  const bumpWatchdog = () => {
    if (!pingSeen || watchdogMs <= 0) return;
    if (watchdog) clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        /* already gone */
      }
    }, watchdogMs);
    watchdog.unref?.();
  };
  let buf = '';
  proc.stdout.on('data', (d: Buffer) => {
    buf += d.toString();
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      let m: { id?: number; method?: string; params?: Record<string, unknown> } | undefined;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof m?.id !== 'number' || !m.method) continue;
      const id = m.id;
      if (m.method === 'ping') {
        pingSeen = true;
        bumpWatchdog();
        if (!proc.stdin.destroyed) proc.stdin.write(`${JSON.stringify({ id, result: 'pong' })}\n`);
        continue;
      }
      bumpWatchdog();
      answer(m.method, m.params ?? {}).then(
        (result) => !proc.stdin.destroyed && proc.stdin.write(`${JSON.stringify({ id, result })}\n`),
        (error: Error) => !proc.stdin.destroyed && proc.stdin.write(`${JSON.stringify({ id, error: error.message || String(error) })}\n`),
      );
    }
  });
  const ended = new Promise<void>((resolve) =>
    proc.on('close', () => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = undefined;
      resolve();
    }),
  );
  return {
    close: () => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = undefined;
      proc.kill();
    },
    ended,
  };
}

/** Tells the runtime what to look after now. */
export async function writeWatch(runner: RemoteRunner, watch: WatchFile): Promise<void> {
  const json = JSON.stringify(watch);
  const r = await runner.run(`mkdir -p ${DIR} && printf '%s' ${shq(json)} > ${DIR}/watch.json.tmp && mv ${DIR}/watch.json.tmp ${DIR}/watch.json`, 20_000);
  if (r.code !== 0) throw new Error(r.stderr.trim() || 'Could not update the research runtime.');
}

/**
 * What the runtime did while the app was away that the app takes over: the agents it started (or started again),
 * what only the app can do, offline activity events for the catch-up briefing, and offline monitor changes/readings.
 */
export async function takeRuntimeState(runner: RemoteRunner): Promise<{
  launched: LaunchedAgent[];
  inbox: InboxItem[];
  activity: RuntimeActivity[];
  monitorChanges: HostMonitorChanges;
  monitorReadings: Record<string, MonitorReading>;
}> {
  const mark = `__AMW_STATE_${Date.now()}__`;
  const r = await runner.run(
    [
      `cd ${DIR} 2>/dev/null || exit 0`,
      'cat launched.json 2>/dev/null; echo',
      `echo ${mark}1; cat inbox.jsonl 2>/dev/null; echo`,
      `echo ${mark}2; cat activity.jsonl 2>/dev/null; echo`,
      `echo ${mark}3; cat monitors.json 2>/dev/null; echo`,
      `echo ${mark}4; cat monitor-readings.json 2>/dev/null`,
    ].join('\n'),
    20_000,
  );
  const parts = r.stdout.split(new RegExp(`${mark}\\d\\n`));
  const [a = '', b = '', c = '', d = '', e = ''] = parts;
  let launched: LaunchedAgent[] = [];
  try {
    launched = a.trim() ? (JSON.parse(a) as LaunchedAgent[]) : [];
  } catch {
    launched = [];
  }
  const parseLines = <T>(raw: string): T[] =>
    raw.split('\n').flatMap((l) => {
      try {
        return l.trim() ? [JSON.parse(l) as T] : [];
      } catch {
        return [];
      }
    });
  const inbox = parseLines<InboxItem>(b);
  const activity = parseLines<RuntimeActivity>(c);
  let monitorChanges: HostMonitorChanges = { upserted: [], deleted: [] };
  try {
    const parsed = d.trim() ? (JSON.parse(d) as Partial<HostMonitorChanges>) : undefined;
    if (parsed) monitorChanges = { upserted: Array.isArray(parsed.upserted) ? parsed.upserted : [], deleted: Array.isArray(parsed.deleted) ? parsed.deleted : [] };
  } catch {
    monitorChanges = { upserted: [], deleted: [] };
  }
  let monitorReadings: Record<string, MonitorReading> = {};
  try {
    monitorReadings = e.trim() ? (JSON.parse(e) as Record<string, MonitorReading>) : {};
  } catch {
    monitorReadings = {};
  }
  return { launched, inbox, activity, monitorChanges, monitorReadings };
}

/** Forgets what the app has taken over (by run id; inbox/activity entries up to their counts; monitor diffs). */
export async function clearRuntimeState(
  runner: RemoteRunner,
  runIds: string[],
  inboxCount: number,
  opts: { activityCount?: number; clearMonitors?: boolean } = {},
): Promise<void> {
  const keep = `python3 -c ${shq(`import json,sys
try:
  l=json.load(open('launched.json'))
except Exception:
  l=[]
gone=set(sys.argv[1:])
json.dump([x for x in l if (x.get('runId') or x.get('sessionId') or (x.get('task') or {}).get('taskId')) not in gone], open('launched.json.tmp','w'))`)} ${runIds.map(shq).join(' ')} && mv launched.json.tmp launched.json`;
  const activityCount = opts.activityCount ?? 0;
  await runner.run(
    [
      `cd ${DIR} 2>/dev/null || exit 0`,
      runIds.length ? keep : 'true',
      inboxCount ? `tail -n +${inboxCount + 1} inbox.jsonl > inbox.jsonl.tmp 2>/dev/null; mv inbox.jsonl.tmp inbox.jsonl; rm -f programs.json` : 'true',
      activityCount ? `tail -n +${activityCount + 1} activity.jsonl > activity.jsonl.tmp 2>/dev/null; mv activity.jsonl.tmp activity.jsonl` : 'true',
      opts.clearMonitors ? 'rm -f monitors.json' : 'true',
    ].join('; '),
    20_000,
  );
}

/** What the runtime wrote to research folders' health logs since `offset` (bytes), in one round trip. */
export async function readHealth(runner: RemoteRunner, logs: Array<{ dir: string; offset: number }>): Promise<Array<{ dir: string; offset: number; findings: HealthFinding[] }>> {
  if (!logs.length) return [];
  const mark = `__AMW_HEALTH_${Date.now()}__`;
  const script = logs.map((l, i) => `echo ${mark}${i}; f=${shq(`${l.dir}/.research/health.jsonl`)}; [ -f "$f" ] && { wc -c < "$f"; tail -c +${l.offset + 1} "$f" | head -c 1000000; }`).join('\n');
  const r = await runner.run(script, 30_000);
  const parts = r.stdout.split(new RegExp(`${mark}(\\d+)\\n`));
  return logs.map((l, i) => {
    const at = parts.indexOf(String(i));
    const body = at === -1 ? '' : parts[at + 1] ?? '';
    const nl = body.indexOf('\n');
    const size = nl === -1 ? NaN : Number(body.slice(0, nl).trim());
    if (!Number.isFinite(size)) return { dir: l.dir, offset: l.offset, findings: [] };
    // Rewritten shorter (cleared by hand): read from the start next time.
    if (size < l.offset) return { dir: l.dir, offset: 0, findings: [] };
    const text = body.slice(nl + 1);
    const lines = text.split('\n');
    // A last line still being written waits for the next read.
    const whole = lines.slice(0, -1);
    const used = whole.reduce((n, line) => n + Buffer.byteLength(line) + 1, 0);
    const findings = whole.flatMap((line) => {
      try {
        return [JSON.parse(line) as HealthFinding];
      } catch {
        return [];
      }
    });
    return { dir: l.dir, offset: l.offset + used, findings };
  });
}
