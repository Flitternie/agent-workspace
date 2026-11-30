// The app's side of the research runtime (src/runtime) on an SSH host: putting it there and starting it
// (with a node found there, or one fetched for it), telling it what to look after (watch.json), and reading
// back what it found (each research's .research/health.jsonl). Everything goes through a RemoteRunner, so
// tests use a local shell.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HealthFinding } from '../shared/research-health';
import type { WatchFile } from '../runtime/research-runtime';
import type { InboxItem, LaunchedAgent } from '../runtime/host';
import type { RemoteRunner } from './util/detached';
import { shq } from './util/ssh';

const DIR = '"$HOME/.agent-workspace/runtime"';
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
    `nohup ${shq(node)} ${shq(file)} >> runtime.log 2>&1 < /dev/null &`,
    'sleep 1; tail -c 20000 runtime.log > runtime.log.tmp 2>/dev/null && mv runtime.log.tmp runtime.log; true',
  ].join('\n');
  const r = await runner.run(start, 30_000);
  if (r.code !== 0) throw new Error(`Could not start the research runtime: ${r.stderr.trim() || `exit ${r.code}`}`);
  return node;
}

/** Tells the runtime what to look after now. */
export async function writeWatch(runner: RemoteRunner, watch: WatchFile): Promise<void> {
  const json = JSON.stringify(watch);
  const r = await runner.run(`mkdir -p ${DIR} && printf '%s' ${shq(json)} > ${DIR}/watch.json.tmp && mv ${DIR}/watch.json.tmp ${DIR}/watch.json`, 20_000);
  if (r.code !== 0) throw new Error(r.stderr.trim() || 'Could not update the research runtime.');
}

/**
 * What the runtime did while the app was away that the app takes over: the agents it started (or started again),
 * and what only the app can do. Taken: the files are emptied (the runtime keeps what it adds after).
 */
export async function takeRuntimeState(runner: RemoteRunner): Promise<{ launched: LaunchedAgent[]; inbox: InboxItem[] }> {
  const mark = `__AMW_STATE_${Date.now()}__`;
  const r = await runner.run(`cd ${DIR} 2>/dev/null || exit 0; cat launched.json 2>/dev/null; echo; echo ${mark}; cat inbox.jsonl 2>/dev/null`, 20_000);
  const [a = '', b = ''] = r.stdout.split(`${mark}\n`);
  let launched: LaunchedAgent[] = [];
  try {
    launched = a.trim() ? (JSON.parse(a) as LaunchedAgent[]) : [];
  } catch {
    launched = [];
  }
  const inbox = b
    .split('\n')
    .flatMap((l) => {
      try {
        return l.trim() ? [JSON.parse(l) as InboxItem] : [];
      } catch {
        return [];
      }
    });
  return { launched, inbox };
}

/** Forgets what the app has taken over (by run id; inbox entries up to `inboxCount`). */
export async function clearRuntimeState(runner: RemoteRunner, runIds: string[], inboxCount: number): Promise<void> {
  const keep = `python3 -c ${shq(`import json,sys
try:
  l=json.load(open('launched.json'))
except Exception:
  l=[]
gone=set(sys.argv[1:])
json.dump([x for x in l if x.get('runId') not in gone], open('launched.json.tmp','w'))`)} ${runIds.map(shq).join(' ')} && mv launched.json.tmp launched.json`;
  await runner.run(`cd ${DIR} 2>/dev/null || exit 0; ${runIds.length ? keep : 'true'}; ${inboxCount ? `tail -n +${inboxCount + 1} inbox.jsonl > inbox.jsonl.tmp 2>/dev/null; mv inbox.jsonl.tmp inbox.jsonl` : 'true'}`, 20_000);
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
