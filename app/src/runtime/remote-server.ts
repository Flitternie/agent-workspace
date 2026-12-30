// Remote access on an SSH host: while the computer is away (closed, asleep, offline), a paired phone talks to
// the runtime here about the agents on this machine: how they are doing, what they said, what they wait on;
// it answers their requests, gives them a message, stops a turn. The computer writes remote.json here (the
// relay, this server's token, each phone's key); every message is sealed with the phone's key, as the
// computer's are, so the relay forwards them without being able to read them. While the computer is
// connected it answers phones itself; this stays out of the way.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { ACP_AGENTS } from '../shared/acp-agents';
import type { AgentProvider } from '../shared/types';
import { join } from 'node:path';
import { encryptPush, type PushSubscriptionKeys } from '../main/web-push';
import { importKey, open, REMOTE_PROTOCOL, seal, type RemoteAttention, type RemoteCall, type RemoteChatItem, type RemoteReply, type RemoteState, type RemoteTask, type RemoteTaskStatus } from '../shared/remote-protocol';
import type { RunPhase } from '../shared/research-health';
import type { HostResearch } from './host';
import type { Paths } from './research-runtime';
import { sessionChat } from './session-history';

export interface RemoteConfig {
  relay: string;
  hostId: string;
  serverId: string;
  token: string;
  /** The SSH alias the computer knows this machine by. */
  host: string;
  version?: string;
  phones: Record<string, { key: string; push?: PushSubscriptionKeys }>;
}

const statusOf = (phase: RunPhase): RemoteTaskStatus => (phase === 'working' || phase === 'blocked' ? 'working' : phase === 'waiting' ? 'waiting' : phase === 'failed' ? 'failed' : 'idle');
const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export class RemoteServer {
  private config: RemoteConfig | null = null;
  private configAt = 0;
  private ws: WebSocket | null = null;
  private keys = new Map<string, CryptoKey>();
  private retry = 0;
  private timer?: NodeJS.Timeout;
  /** What phones sent each agent while the computer was away, after which of its replies (for the conversation). */
  private sent = new Map<string, Array<{ after: number; text: string; at: string }>>();
  /** Requests and finished turns already pushed. */
  private pushed = new Set<string>();
  private working = new Set<string>();
  private warned = false;

  constructor(
    private paths: Paths,
    private host: HostResearch,
    /** The computer is connected (it answers phones itself then). */
    private computerNear: () => boolean,
    private log: (...a: unknown[]) => void = (...a) => console.log(new Date().toISOString(), ...a),
  ) {}

  /** Whether remote access is set up here (the runtime then stays up while it is). */
  get configured(): boolean {
    return !!this.config && Object.keys(this.config.phones).length > 0;
  }

  /** Reads remote.json when it changed, and keeps the link up while it is set up. Called every few seconds. */
  tick(): void {
    const file = join(this.paths.base, 'remote.json');
    let at = 0;
    try {
      at = statSync(file).mtimeMs;
    } catch {
      at = 0;
    }
    if (at !== this.configAt) {
      this.configAt = at;
      this.config = at ? this.read(file) : null;
      this.keys.clear();
      this.ws?.close();
      this.ws = null;
    }
    if (!this.configured) return;
    if (typeof WebSocket === 'undefined') {
      if (!this.warned) this.log('remote access needs node 22 or later here');
      this.warned = true;
      return;
    }
    if (!this.ws && !this.timer) this.connect();
    this.notify();
  }

  private read(file: string): RemoteConfig | null {
    try {
      const c = JSON.parse(readFileSync(file, 'utf8')) as RemoteConfig;
      return c.relay && c.hostId && c.serverId && c.token ? c : null;
    } catch {
      return null;
    }
  }

  private connect(): void {
    const c = this.config;
    if (!c) return;
    const ws = new WebSocket(`${c.relay.replace(/^http/, 'ws')}/v1/hosts/${c.hostId}/ws?server=${c.serverId}`, ['amw-server', c.token]);
    this.ws = ws;
    ws.addEventListener('open', () => (this.retry = 0));
    ws.addEventListener('message', (e) => void this.received(String(e.data)).catch((err) => this.log('remote: message failed', err)));
    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      const ms = Math.min(60_000, 1000 * 2 ** Math.min(this.retry++, 6));
      this.timer = setTimeout(() => ((this.timer = undefined), this.configured && this.connect()), ms);
    });
    ws.addEventListener('error', () => {});
  }

  private async keyOf(phone: string): Promise<CryptoKey | undefined> {
    const known = this.keys.get(phone);
    if (known) return known;
    const raw = this.config?.phones[phone]?.key;
    if (!raw) return undefined;
    const key = await importKey(raw);
    this.keys.set(phone, key);
    return key;
  }

  private async received(raw: string): Promise<void> {
    const m = JSON.parse(raw) as { t: string; device?: string; data?: string };
    if (m.t !== 'from' || !m.device || !m.data) return;
    const key = await this.keyOf(m.device);
    if (!key) return;
    let call: RemoteCall;
    try {
      call = await open<RemoteCall>(key, 'to-computer', m.data);
    } catch {
      return;
    }
    const reply: RemoteReply = await this.answer(call).then(
      (result) => ({ re: call.id, ok: true as const, ...(result === undefined ? {} : { result }) }),
      (e) => ({ re: call.id, ok: false as const, error: (e as Error).message || String(e) }),
    );
    this.ws?.send(JSON.stringify({ t: 'to', device: m.device, data: await seal(key, 'to-phone', reply) }));
  }

  private known(taskId: string) {
    const a = this.host.agents().find((x) => x.task.taskId === taskId);
    if (!a) throw new Error('That agent is not on this machine.');
    return a;
  }

  private async answer(call: RemoteCall): Promise<unknown> {
    const req = call.req;
    switch (req.op) {
      case 'hello':
        return { protocol: REMOTE_PROTOCOL, host: this.config?.host ?? '', version: this.config?.version ?? '' };
      case 'state':
        return this.state();
      case 'chat':
        this.known(req.taskId);
        return this.chat(req.taskId);
      case 'send': {
        this.known(req.taskId);
        const text = String(req.text ?? '').trim();
        if (!text || text.length > 20_000) throw new Error('Nothing to send.');
        const said = this.host.lookAt(req.taskId)?.said.length ?? 0;
        this.host.tell(req.taskId, text);
        this.sent.set(req.taskId, [...(this.sent.get(req.taskId) ?? []), { after: said, text, at: new Date().toISOString() }].slice(-50));
        return null;
      }
      case 'respond': {
        const m = /^srv:([^:]+):(.+)$/.exec(req.attentionId);
        if (!m || !req.decision) throw new Error('That request is no longer waiting.');
        this.known(m[1]);
        this.host.answerRequest(m[1], m[2], req.decision);
        return null;
      }
      case 'stop':
        this.known(req.taskId);
        this.host.interrupt(req.taskId);
        return null;
      case 'viewed':
        return null;
      case 'newTask':
        throw new Error('The Coordinator answers when your computer is back online.');
      case 'dirs':
        return this.dirs(String(req.dir ?? '').trim() || '~');
      case 'newAgent': {
        if (!this.clis().some((c) => c.id === req.provider)) throw new Error(`${req.provider} is not installed on this machine.`);
        const task = this.host.newPlain({ ...(req.projectId ? { projectId: req.projectId } : { path: req.path ? this.expand(req.path) : '' }), provider: req.provider as AgentProvider, isolate: !!req.isolate });
        return { taskId: task.taskId };
      }
      default:
        throw new Error('Not available while your computer is away.');
    }
  }

  /** The agents here as a phone sees them (the computer's view of the rest is what it left before going). */
  private state(): RemoteState {
    const agents = this.host.agents();
    const seen = new Set<string>();
    const tasks: RemoteTask[] = [];
    const attention: RemoteAttention[] = [];
    const teams = new Map<string, RemoteState['teams'][number]>();
    const projects = new Map<string, RemoteState['projects'][number]>();
    for (const a of agents) {
      if (seen.has(a.task.taskId)) continue;
      seen.add(a.task.taskId);
      const look = this.host.lookAt(a.task.taskId);
      const projectId = a.research.projectId ?? a.task.projectId;
      projects.set(projectId, { id: projectId, name: a.research.project ?? projectId, host: this.config?.host });
      if (!a.research.plain) teams.set(a.research.id, { id: a.research.id, title: this.host.researchGet(a.research.id)?.title ?? a.research.project ?? '', projectId, ...(a.lead ? { leadTaskId: a.task.taskId } : {}) });
      const last = look?.said.at(-1);
      tasks.push({
        id: a.task.taskId,
        alias: a.task.alias,
        ...(a.task.title || a.task.name ? { title: clip(a.task.title || a.task.name, 120) } : {}),
        projectId,
        provider: a.task.provider,
        status: statusOf(look?.phase ?? 'idle'),
        updatedAt: a.task.updatedAt ?? new Date().toISOString(),
        ...(last ? { last: clip(last, 200) } : {}),
        ...(look?.activity && statusOf(look.phase) === 'working' ? { activity: { text: clip(look.activity.text, 90), ...(look.activity.kind ? { kind: look.activity.kind } : {}) } } : {}),
        ...(!a.research.plain ? { team: { id: a.research.id, role: a.lead ? ('lead' as const) : ('agent' as const) } } : {}),
        host: this.config?.host,
      });
      for (const r of look?.requests ?? [])
        attention.push({ id: `srv:${a.task.taskId}:${r.key}`, taskId: a.task.taskId, kind: 'approval', headline: clip(r.headline, 300), ...(r.details ? { details: r.details.slice(0, 1500) } : {}), options: r.options, createdAt: new Date().toISOString() });
    }
    // Where a new agent can start here: the projects the app knows on this machine, and the CLIs installed.
    for (const p of this.host.projectsHere()) if (!projects.has(p.id)) projects.set(p.id, { id: p.id, name: p.name, host: this.config?.host });
    const clis = this.clis();
    const host = this.config?.host ?? '';
    return { at: new Date().toISOString(), host, version: this.config?.version ?? '', projects: [...projects.values()], tasks, attention, teams: [...teams.values()], providers: clis, machines: [{ id: host, name: host, online: true, clis }] };
  }

  private expand(dir: string): string {
    const home = process.env.HOME || homedir();
    return resolve(dir === '~' || dir.startsWith('~/') ? home + dir.slice(1) : dir);
  }

  /** A folder's subfolders here (not hidden ones), to pick where a new agent works. */
  private dirs(dir: string): { dir: string; names: string[] } {
    const abs = this.expand(dir);
    try {
      const names = readdirSync(abs, { withFileTypes: true })
        .filter((e) => !e.name.startsWith('.') && (e.isDirectory() || (e.isSymbolicLink() && (() => { try { return statSync(`${abs}/${e.name}`).isDirectory(); } catch { return false; } })())))
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b));
      return { dir: abs, names: names.slice(0, 300) };
    } catch {
      return { dir: abs, names: [] };
    }
  }

  private installed?: { at: number; list: Array<{ id: string; name: string }> };
  /** The agent CLIs installed on this machine (looked up every few minutes). */
  private clis(): Array<{ id: string; name: string }> {
    if (this.installed && Date.now() - this.installed.at < 300_000) return this.installed.list;
    const all = [{ id: 'claude', name: 'Claude Code', command: 'claude' }, { id: 'codex', name: 'Codex', command: 'codex' }, ...ACP_AGENTS.map((a) => ({ id: a.id, name: a.label, command: a.command }))];
    const list = all.filter((c) => spawnSync('sh', ['-c', `command -v ${c.command}`], { stdio: 'ignore' }).status === 0).map(({ id, name }) => ({ id, name }));
    this.installed = { at: Date.now(), list };
    return list;
  }

  /**
   * An agent's conversation here: read from its CLI's own session file (all of it as the CLI kept it, with what
   * phones sent); else what the runtime saw it say, and what phones sent meanwhile.
   */
  private chat(taskId: string): RemoteChatItem[] {
    const a = this.known(taskId);
    const fromFile = sessionChat(a.protocol, a.sessionId, 60, undefined, a.task.provider);
    if (fromFile?.length) return fromFile;
    const said = this.host.lookAt(taskId)?.said ?? [];
    const sent = this.sent.get(taskId) ?? [];
    const out: RemoteChatItem[] = [];
    const now = new Date().toISOString();
    said.slice(-60).forEach((text, i, list) => {
      const index = said.length - list.length + i;
      for (const s of sent.filter((x) => x.after === index)) out.push({ id: `sent-${s.at}`, role: 'user', text: s.text, at: s.at });
      out.push({ id: `said-${index}`, role: 'assistant', text, at: now });
    });
    for (const s of sent.filter((x) => x.after >= said.length)) out.push({ id: `sent-${s.at}`, role: 'user', text: s.text, at: s.at });
    return out;
  }

  /** While the computer is away: a request now waiting, or an agent that finished, pushed to phones that asked. */
  private notify(): void {
    if (this.computerNear() || !this.ws || this.ws.readyState !== WebSocket.OPEN || !this.config) return;
    const out: Array<{ title: string; body: string; taskId: string; tag: string }> = [];
    for (const a of this.host.agents()) {
      const look = this.host.lookAt(a.task.taskId);
      if (!look) continue;
      for (const r of look.requests) {
        const id = `srv:${a.task.taskId}:${r.key}`;
        if (this.pushed.has(id)) continue;
        this.pushed.add(id);
        out.push({ title: `${a.task.alias} needs your approval`, body: clip(r.headline, 180), taskId: a.task.taskId, tag: id });
      }
      const working = look.phase === 'working';
      if (working) this.working.add(a.task.taskId);
      else if (this.working.delete(a.task.taskId)) out.push({ title: look.phase === 'failed' ? `${a.task.alias} stopped with an error` : `${a.task.alias} finished`, body: clip(look.said.at(-1) ?? '', 180), taskId: a.task.taskId, tag: `done-${a.task.taskId}` });
    }
    for (const [id, phone] of Object.entries(this.config.phones)) {
      if (!phone.push) continue;
      for (const n of out) {
        try {
          // High for every notice: at normal urgency the phone's push service may hold a finished-turn notice until the phone is next used.
          this.ws.send(JSON.stringify({ t: 'push', device: id, endpoint: phone.push.endpoint, body: encryptPush(phone.push, JSON.stringify(n)).toString('base64url'), ttl: 3600, urgency: 'high' }));
        } catch (e) {
          this.log('remote: push failed', e);
        }
      }
    }
  }

  stop(): void {
    clearTimeout(this.timer);
    this.ws?.close();
  }
}

/** Whether remote access is set up on this machine (remote.json with a phone). */
export function remoteConfigured(paths: Paths): boolean {
  const file = join(paths.base, 'remote.json');
  if (!existsSync(file)) return false;
  try {
    return Object.keys((JSON.parse(readFileSync(file, 'utf8')) as RemoteConfig).phones ?? {}).length > 0;
  } catch {
    return false;
  }
}
