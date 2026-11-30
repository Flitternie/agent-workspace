import type { SessionStore, SessionStoreEntry, SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import { realpathFrom, shq, sshError, sshRun, sshRunner, sshSpawn } from '../util/ssh';
import { detachedSpawn } from '../util/detached';

// Claude Code on an SSH host: the SDK runs the `claude` installed there through
// `spawnClaudeCodeProcess` (its login, settings and transcripts stay on the host), and
// reads that host's saved transcripts through a read-only SessionStore over SSH so its
// own parsing (titles, history) applies unchanged.

const SAFE_SEGMENT = /^[A-Za-z0-9._-]{1,255}$/;
const isSafeSegment = (s: string) => SAFE_SEGMENT.test(s) && s !== '.' && s !== '..';
const isSafeSubpath = (p: string) => p.length > 0 && p.length <= 255 && p.split('/').every(isSafeSegment);

const parseLines = (text: string): SessionStoreEntry[] =>
  text
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as SessionStoreEntry];
      } catch {
        return []; // a line cut short by the scan's size limit
      }
    });

/** Read-only view of ~/.claude/projects on `host` (writes stay with the CLI there). */
export function remoteSessionStore(host: string): SessionStore {
  return {
    async append() {
      /* never used for writing: the remote CLI writes its own transcripts */
    },
    async load(key) {
      if (!isSafeSegment(key.projectKey) || !isSafeSegment(key.sessionId) || (key.subpath && !isSafeSubpath(key.subpath))) return null;
      const file = `~/.claude/projects/${shq(key.projectKey)}/${key.subpath ? `${shq(key.sessionId)}/${shq(key.subpath)}` : shq(key.sessionId)}.jsonl`;
      const r = await sshRun(host, `cat ${file} 2>/dev/null || exit 3`, 120_000);
      if (r.code === 3) return null;
      if (r.code !== 0) throw new Error(`Could not read the session on ${host}.`);
      return parseLines(r.stdout);
    },
  };
}

export interface RemoteClaudeSession {
  sessionId: string;
  projectKey: string;
  mtime: number;
  /** Just the lines needed for title and folder (the SDK derives the rest). */
  entries: SessionStoreEntry[];
}

/**
 * The newest transcripts on `host`, newest first, in one SSH round trip: per file its
 * folder line, title entries and first user prompts, not the whole conversation.
 */
export async function scanRemoteSessions(host: string, limit: number): Promise<RemoteClaudeSession[]> {
  const n = Math.max(1, Math.min(500, Math.floor(limit)));
  const script = [
    'cd ~/.claude/projects 2>/dev/null || exit 0',
    // GNU stat, else BSD stat (a macOS host).
    `{ find . -mindepth 2 -maxdepth 2 -name '*.jsonl' -exec stat -c '%Y %n' {} + 2>/dev/null || find . -mindepth 2 -maxdepth 2 -name '*.jsonl' -exec stat -f '%m %N' {} +; } | sort -rn | head -n ${n} | while read -r t p; do`,
    `  printf '\\n__AMW_FILE__ %s %s\\n' "$t" "$p"`,
    `  grep -m 1 '"cwd":"' "$p" | cut -c1-30000`,
    `  grep -E '"type":"(custom-title|ai-title|summary)"' "$p" | tail -n 3 | cut -c1-30000`,
    `  grep -m 5 '"type":"user"' "$p" | cut -c1-30000`,
    'done',
  ].join('\n');
  const r = await sshRun(host, script, 120_000);
  if (r.code !== 0) throw new Error(`Could not list Claude Code sessions on ${host}.`);
  const out: RemoteClaudeSession[] = [];
  for (const block of r.stdout.split('\n__AMW_FILE__ ').slice(1)) {
    const [head, ...lines] = block.split('\n');
    const m = /^(\d+)\s+\.\/([^/]+)\/([^/]+)\.jsonl$/.exec(head.trim());
    if (!m || !isSafeSegment(m[2]) || !isSafeSegment(m[3])) continue;
    out.push({ mtime: Number(m[1]) * 1000, projectKey: m[2], sessionId: m[3], entries: parseLines(lines.join('\n')) });
  }
  return out;
}

/** The entrypoint the CLI records on each transcript line (`cli`, `sdk-cli`, `sdk-ts`, …). */
export function entrypointOf(entries: Array<Record<string, unknown>>): string | undefined {
  return entries.map((e) => e.entrypoint).find((v): v is string => typeof v === 'string');
}

/**
 * Started by an agent inside another task rather than by a person or an app: `claude -p`
 * (how Claude Code and Codex call Claude from a shell) and daemon workers. Agent SDK
 * sessions (`sdk-ts` / `sdk-py`) are an app's own conversations, such as this one's, and stay.
 */
export const isSubAgentEntrypoint = (entrypoint: string | undefined) => !!entrypoint && (entrypoint === 'sdk-cli' || entrypoint.includes('daemon'));

/** How the host's `claude` (or the SSH connection to it) last ended; see remoteExitError. */
export interface RemoteExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** The last of its stderr: ssh's own messages, or the CLI's reason for quitting. */
  stderr: string;
  /** Settles once stderr is fully read (or shortly after exit). */
  settled: Promise<void>;
}

/**
 * The CLAUDE_ variables to set on the host: those the SDK adds (what the CLI's environment has beyond
 * `base`, this machine's own) and, always, the ones the app sets (`app`: CLAUDE_CODE_ARTIFACT), which
 * this machine may have too (an app started from a Claude Code session) yet the host does not.
 */
export function remoteExports(env: Record<string, string | undefined>, base: Record<string, string>, app: Record<string, string> = {}): string {
  const vars = new Map<string, string>();
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string' && base[k] !== v && /^CLAUDE_[A-Z0-9_]+$/.test(k)) vars.set(k, v);
  for (const [k, v] of Object.entries(app)) vars.set(k, v);
  return [...vars].map(([k, v]) => `export ${k}=${shq(v)}; `).join('');
}

/** Runs the SDK's CLI command line with the host's own `claude`, in `cwd` there. */
export function remoteSpawn(host: string, cwd: string, localEnv: Record<string, string>, onExit?: (exit: RemoteExit) => void, opts: { detached?: boolean; onSpawn?: (proc: unknown) => void; appEnv?: Record<string, string> } = {}): (o: SpawnOptions) => SpawnedProcess {
  return (o) => {
    // Only what the SDK and the app add for the CLI crosses over; the user's environment stays here.
    const exports = remoteExports(o.env, localEnv, opts.appEnv);
    const command = `cd ${shq(cwd)} || exit 3; ${exports}exec claude ${o.args.map(shq).join(' ')}`;
    // A session's CLI outlives its connection (the laptop asleep, a network change) and is picked up again;
    // a quick one-off query just uses the connection.
    const proc = opts.detached === false ? sshSpawn(host, command) : detachedSpawn(sshRunner(host), command, { onLink: (s) => console.warn(`[ssh] ${host}: connection ${s}`) });
    opts.onSpawn?.(proc);
    // Only the tail is kept, and only to explain an exit (as the SDK does for a local CLI).
    let stderr = '';
    proc.stderr.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-STDERR_TAIL)));
    const closed = new Promise<void>((resolve) => proc.stderr.once('close', () => resolve()));
    proc.once('exit', (code, signal) => {
      const settled = Promise.race([closed, new Promise<void>((resolve) => setTimeout(resolve, 500))]);
      onExit?.({ code, signal, get stderr() { return stderr; }, settled });
    });
    o.signal.addEventListener('abort', () => proc.kill('SIGTERM'), { once: true });
    return proc;
  };
}

const STDERR_TAIL = 2048;

/**
 * A clear reason for a remote session that ended with an error, instead of the SDK's bare
 * "process exited with code N": 255 is ssh itself (connection, login, refused session),
 * 3 and 127 are our own checks, anything else is the CLI there, with its last words.
 */
export function remoteExitError(host: string, exit: RemoteExit, fallback: string): string {
  const lines = exit.stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  // ssh also exits 255, silently, when the remote process is killed by a signal there.
  if (exit.code === 255) return lines.length ? sshError(host, exit.stderr) : `Claude Code on ${host} ended unexpectedly: it was stopped on ${host}, or the SSH connection closed.`;
  if (exit.code === 3) return `The project folder no longer exists on ${host}.`;
  if (exit.code === 127) return `Claude Code is not installed on ${host} (not on its login shell's PATH).`;
  const why = lines.slice(-3).join(' ').slice(-400);
  const how = exit.signal ? `was stopped (${exit.signal})` : `exited with code ${exit.code}`;
  return why ? `Claude Code on ${host} ${how}: ${why}` : fallback.replace(/^Claude Code process/, `Claude Code on ${host}`);
}

/** A folder's real path on `host` (a link: where it points), where the CLI there keeps its sessions; the folder itself if that fails. */
export async function remoteRealpath(host: string, cwd: string): Promise<string> {
  const r = await sshRun(host, `cd ${shq(cwd)} 2>/dev/null && pwd -P`).catch(() => undefined);
  return realpathFrom(r) ?? cwd;
}

/**
 * Fails early with a clear reason (folder or CLI missing) instead of an opaque exit code. Returns the folder's
 * real path: the CLI keeps its sessions under it (a folder that is a link: where it points).
 */
export async function checkRemoteStart(host: string, cwd: string): Promise<string> {
  const r = await sshRun(host, `cd ${shq(cwd)} 2>/dev/null || exit 3; command -v claude >/dev/null || exit 4; pwd -P`);
  if (r.code === 255) throw new Error(sshError(host, r.stderr));
  if (r.code === 3) throw new Error(`The folder ${cwd} does not exist on ${host}.`);
  if (r.code === 4) throw new Error(`Claude Code is not installed on ${host} (not on its login shell's PATH).`);
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n').pop() || `Could not reach ${host}.`);
  return r.stdout.trim().split('\n').pop() || cwd;
}
