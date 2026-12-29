// The research runtime: runs on the machine a research is on (an SSH host), under node, and looks after
// that research's agents there, whether or not the app is connected.
//
// Health: every few minutes it reads each agent's run (look.ts) and judges it (shared/research-health.ts); a
// problem is written to the research's .research/health.jsonl, where the app reads it. While the app is away it
// also acts: an agent stopped by a passing model or network error is told to carry on; anything else is told to
// the research's lead (started again on its conversation if its CLI has stopped).
//
// Tools: while the app is away it serves the research tools to the agents here (host.ts): answering the calls
// they make in their own runs (Claude Code, Codex), and through the MCP bridge (ACP CLIs, tools.json); passing
// their permission requests to the lead; delivering messages; starting agents. While the app is connected,
// the app does all that itself.
//
// The app keeps ~/.agent-workspace/runtime/watch.json up to date (WatchFile): which researches are here, their
// agents and runs. The runtime keeps state.json beside it (what it has reported), and what the app takes over
// when it is back: launched.json (agents it started), inbox.jsonl (what only the app can do).
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { RunProtocol } from '../main/away-run';
import { RETRY_PROMPT, transientKind } from '../main/retry';
import { HEALTH_DEFAULTS, judgeAgent, leadReport, type HealthConfig, type HealthFinding } from '../shared/research-health';
import type { Monitor, MonitorReading } from '../shared/monitors';
import { lookAtRun, renewLease, turnLine, writeToRun, type RunLook } from './look';
import { HostResearch } from './host';
import { serveTools } from './tools-http';
import { attach, controlPath, DesktopLink } from './control';
import { remoteConfigured, RemoteServer } from './remote-server';

export interface WatchAgent {
  taskId: string;
  alias: string;
  protocol: RunProtocol;
  /** Its run (util/detached.ts), while it has one. */
  runId?: string;
  /** Its session in its CLI (to write it a turn). */
  sessionId?: string;
  lead?: boolean;
  /** The agent as the app has it (for the tools: its name, CLI, folder…). */
  task?: import('../shared/types').Task;
}

export interface WatchResearch {
  id: string;
  /** Not a team: a project's other agents on this machine, looked after for remote access only (no health checks, no lead). */
  plain?: boolean;
  /** The research's folder on this machine (holding .research/). */
  dir: string;
  /** Its project (id and name), and its folder in it, if it is not at the project's root. */
  projectId?: string;
  project?: string;
  sub?: string;
  /** What each CLI account has left, as the app last read it (research_usage). */
  usage?: string;
  questions?: import('../shared/team-routing').TeamQuestion[];
  agents: WatchAgent[];
}

export interface WatchFile {
  version: 1;
  language: 'zh' | 'en';
  config?: Partial<HealthConfig>;
  researches: WatchResearch[];
  /** The SSH alias the app knows this machine by (for the agents started here). */
  host?: string;
  /** Every agent name in use in the app (a new agent here gets another). */
  aliases?: string[];
  /** What a new agent starts with: CLI, permission mode, model per CLI. */
  defaults?: { provider?: import('../shared/types').AgentProvider; permissionMode?: import('../shared/types').PermissionMode; models?: Partial<Record<string, string>> };
  /** Monitors belonging to this host, run locally by the runtime while the desktop app is away. */
  monitors?: Monitor[];
  /** Latest known readings for those monitors (so alerts already fired before closing are not repeated). */
  monitorReadings?: Record<string, MonitorReading>;
}

interface State {
  /** Keys reported per agent (the latest few). */
  reported: Record<string, string[]>;
  /** Times in a row an agent was told to carry on. */
  continues: Record<string, number>;
  /** Keys acted on per agent (found while the app was near, a problem is acted on once it is away). */
  acted?: Record<string, string[]>;
  seq: number;
}

export interface Paths {
  base: string;
  runs: string;
}

export function defaultPaths(home = homedir()): Paths {
  // A test app's own runtime keeps its own folder (AMW_RUNTIME_BASE, set by the app that starts it).
  return { base: process.env.AMW_RUNTIME_BASE || join(home, '.agent-workspace', 'runtime'), runs: join(home, '.cache', 'agent-workspace', 'run') };
}

const readJson = <T>(file: string, fallback: T): T => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
};

const writeJson = (file: string, value: unknown) => {
  writeFileSync(`${file}.tmp`, JSON.stringify(value));
  renameSync(`${file}.tmp`, file);
};

/**
 * One check of every research here. Returns what it found (also written to each research's health log). With
 * `host`, the agents started here are checked too, and the lead is told through it (started again if need be).
 */
export function check(paths: Paths, now = Date.now(), host?: HostResearch): HealthFinding[] {
  const watch = readJson<WatchFile | null>(join(paths.base, 'watch.json'), null);
  if (!watch?.researches?.length) return [];
  if (host) {
    // The agents as the runtime knows them: with the runs it started.
    const all = host.agents();
    watch.researches = watch.researches.map((r) => ({ ...r, agents: all.filter((a) => a.research.id === r.id).map((a) => ({ taskId: a.task.taskId, alias: a.task.alias, protocol: a.protocol, ...(a.runId ? { runId: a.runId } : {}), ...(a.sessionId ? { sessionId: a.sessionId } : {}), ...(a.lead ? { lead: true } : {}) })) }));
  }
  const cfg: HealthConfig = { ...HEALTH_DEFAULTS, ...watch.config };
  const state = readJson<State>(join(paths.base, 'state.json'), { reported: {}, continues: {}, seq: 0 });
  const all: HealthFinding[] = [];
  for (const r of watch.researches) {
    if (r.plain) continue;
    const looks = new Map<string, RunLook>();
    for (const a of r.agents) {
      if (a.runId && /^[0-9a-f-]{36}$/.test(a.runId)) {
        const runDir = join(paths.runs, a.runId);
        const look = lookAtRun(runDir, a.protocol, now);
        if (look.running) renewLease(runDir, now);
        looks.set(a.taskId, look);
      } else if (host && a.protocol === 'codex') {
        // A Codex agent: its thread in Codex's daemon, as the runtime follows it (while the app is away).
        const d = host.daemonLook(a.taskId);
        if (d) looks.set(a.taskId, { ...d, running: true, appNear: !!host.link?.linked });
      }
    }
    host?.checkGoal(r.id, now, looks);
    const found: HealthFinding[] = [];
    for (const a of r.agents) {
      const look = looks.get(a.taskId);
      if (!look || a.lead) continue;
      const judged = judgeAgent(look, now, cfg);
      if (!judged) {
        if (look.phase === 'working') delete state.continues[a.taskId];
        continue;
      }
      const seen = (state.reported[a.taskId] ??= []);
      const acted = ((state.acted ??= {})[a.taskId] ??= []);
      const fresh = !seen.includes(judged.key);
      // Recorded once; acted on once the app is away (a problem found while it was near is the app's then).
      if (!fresh && (look.appNear || acted.includes(judged.key))) continue;
      if (fresh) seen.push(judged.key);
      if (seen.length > 20) seen.splice(0, seen.length - 20);
      if (!look.appNear) acted.push(judged.key);
      if (acted.length > 20) acted.splice(0, acted.length - 20);
      const finding: HealthFinding = { at: new Date(now).toISOString(), researchId: r.id, taskId: a.taskId, alias: a.alias, kind: judged.kind, detail: judged.detail, key: judged.key, by: 'host', ...(look.errTail ? { tail: look.errTail } : {}) };
      // Away from the app: a passing error is answered with "carry on", a few times in a row.
      const passing = judged.kind === 'failed' && !!transientKind(`${look.text ?? ''}\n${look.errTail ?? ''}`);
      if (!look.appNear && passing && look.running && a.sessionId && (state.continues[a.taskId] ?? 0) < cfg.maxContinues) {
        try {
          writeToRun(join(paths.runs, a.runId!), turnLine(a.protocol, a.sessionId, RETRY_PROMPT, 2_000_000_000 + ++state.seq));
          state.continues[a.taskId] = (state.continues[a.taskId] ?? 0) + 1;
          finding.action = 'continued';
          host?.recordActivity({ kind: 'retried', researchId: r.id, taskId: a.taskId, alias: a.alias, headline: finding.detail });
        } catch {
          /* told to the lead below */
        }
      }
      found.push(finding);
    }
    // Away from the app: the lead is told what was not handled, if its CLI is still running here and between turns.
    const lead = r.agents.find((a) => a.lead);
    const leadLook = lead ? looks.get(lead.taskId) : undefined;
    const untold = found.filter((f) => f.action !== 'continued');
    const appAway = !looks.size || [...looks.values()].every((l) => !l.appNear);
    if (untold.length && host && lead && appAway) {
      try {
        host.tell(lead.taskId, leadReport(untold, watch.language, true));
        for (const f of untold) {
          f.action = 'told-lead';
          host.recordActivity({ kind: 'health', researchId: r.id, taskId: f.taskId, alias: f.alias, headline: `${f.kind}: ${f.detail}` });
        }
      } catch {
        /* the app tells it when it is back */
      }
    } else if (untold.length && !host && lead?.sessionId && leadLook && !leadLook.appNear && leadLook.running && (leadLook.phase === 'idle' || leadLook.phase === 'failed')) {
      try {
        writeToRun(join(paths.runs, lead.runId!), turnLine(lead.protocol, lead.sessionId, leadReport(untold, watch.language, true), 2_000_000_000 + ++state.seq));
        for (const f of untold) f.action = 'told-lead';
      } catch {
        /* the app tells it when it is back */
      }
    }
    if (found.length) {
      try {
        mkdirSync(join(r.dir, '.research'), { recursive: true });
        appendFileSync(join(r.dir, '.research', 'health.jsonl'), found.map((f) => `${JSON.stringify(f)}\n`).join(''));
      } catch {
        /* the folder is gone */
      }
    }
    all.push(...found);
  }
  writeJson(join(paths.base, 'state.json'), state);
  return all;
}

/** Whether anything here is still to be looked after: a run, a Codex daemon thread in a research, or an active monitor. */
function anythingToWatch(paths: Paths): boolean {
  const watch = readJson<WatchFile | null>(join(paths.base, 'watch.json'), null);
  return !!(
    watch?.researches?.some((r) => r.agents.some((a) => (a.runId && existsSync(join(paths.runs, a.runId))) || (a.protocol === 'codex' && !!a.sessionId))) ||
    watch?.monitors?.some((m) => m.approved && !m.paused)
  );
}

/** Runs until nothing is left to look after for an hour (the app starts it again when it connects). */
export function serve(paths = defaultPaths(), opts: { launchCommand?: (provider: string) => string | undefined } = {}): void {
  mkdirSync(paths.base, { recursive: true });
  const pidFile = join(paths.base, 'runtime.pid');
  const other = Number(readJson<number>(pidFile, 0));
  if (other && other !== process.pid) {
    try {
      process.kill(other, 0);
      return; // one per machine
    } catch {
      /* stale */
    }
  }
  writeFileSync(pidFile, String(process.pid));
  const host = new HostResearch(paths, () => readJson<WatchFile | null>(join(paths.base, 'watch.json'), null), opts);
  // The app's link (while it is connected), and the research tools for the agents here (their MCP bridges).
  const link = new DesktopLink();
  // Release any offline Codex daemon proxy immediately when the desktop attaches so desktop thread reloads never race.
  link.onLinked = () => host.daemon.release();
  void link.listen(controlPath(paths.base)).catch((e) => console.error(new Date().toISOString(), 'control socket failed', e));
  host.link = link;
  void serveTools(host, join(paths.base, 'tools.json'), link).catch((e) => console.error(new Date().toISOString(), 'tool server failed', e));
  const bye = () => {
    try {
      if (readFileSync(pidFile, 'utf8').trim() === String(process.pid)) unlinkSync(pidFile);
    } catch {
      /* gone */
    }
    process.exit(0);
  };
  process.on('SIGTERM', bye);
  process.on('SIGINT', bye);
  let idleSince = Date.now();
  let timer: NodeJS.Timeout | undefined;
  // A new watch.json (the app connected, or left runs as it quit): checked at once, not at the next round.
  const watchedAt = () => {
    try {
      return statSync(join(paths.base, 'watch.json')).mtimeMs;
    } catch {
      return 0;
    }
  };
  let seen = watchedAt();
  setInterval(() => {
    const m = watchedAt();
    if (m !== seen) {
      seen = m;
      tick();
    }
  }, 5_000).unref();
  // Remote access: a paired phone talks to this machine while the app is away (remote-server.ts).
  const remote = new RemoteServer(paths, host, () => !!link.linked);
  // Tool calls, requests and messages of runs the app is away from: every two seconds.
  setInterval(() => {
    try {
      host.tick();
      remote.tick();
    } catch (e) {
      console.error(new Date().toISOString(), 'tick failed', e);
    }
  }, 2_000);
  const tick = () => {
    if (timer) clearTimeout(timer);
    try {
      const found = check(paths, Date.now(), host);
      if (found.length) console.log(new Date().toISOString(), 'found', found.map((f) => `${f.alias}:${f.kind}${f.action ? `:${f.action}` : ''}`).join(' '));
    } catch (e) {
      console.error(new Date().toISOString(), 'check failed', e);
    }
    // Kept up while the desktop app is linked, a Codex/run research is watched, or a phone may ask about the agents here.
    if (link.linked || anythingToWatch(paths) || remoteConfigured(paths) || host.launched().some((l) => !!l.runId && existsSync(join(paths.runs, l.runId)))) idleSince = Date.now();
    else if (Date.now() - idleSince > 60 * 60_000) bye();
    const cfg = { ...HEALTH_DEFAULTS, ...readJson<WatchFile | null>(join(paths.base, 'watch.json'), null)?.config };
    timer = setTimeout(tick, Math.max(0.01, cfg.intervalMin) * 60_000);
  };
  tick();
}

if (require.main === module) {
  if (process.argv[2] === 'attach') attach(controlPath(defaultPaths().base));
  else serve();
}
