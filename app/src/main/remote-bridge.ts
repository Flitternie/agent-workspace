// What a paired phone may see and do (remote access): the workspace boiled down to progress and what waits
// on the user, conversations as what was said (no tool calls), and a short list of actions. Nothing else of
// the app is reachable from a phone: no settings, files, commands, SSH or removal.
import { acpAgent } from '../shared/acp-agents';
import type { AgentProvider, AgentStatus, AttentionItem, Task, TranscriptItem, WorkspaceSnapshot } from '../shared/types';
import type { RemoteAttention, RemoteChatItem, RemoteRequest, RemoteState, RemoteTask, RemoteTaskStatus } from '../shared/remote-protocol';
import type { ResearchDoc } from '../shared/research';

/** The part of the workspace a phone uses. */
export interface RemoteWorkspace {
  snapshot(): WorkspaceSnapshot;
  transcript(taskId: string): TranscriptItem[];
  researchGet(id: string): ResearchDoc | null;
  send(taskId: string, text: string, via: 'text' | 'card'): Promise<{ ok: boolean; error?: string }>;
  respondAttention(attentionId: string, decision?: string, answers?: Record<string, string>): Promise<void>;
  interrupt(taskId: string): Promise<void>;
  markViewed(taskId: string): void;
  listDirs?(dir: string, host?: string): Promise<{ dir: string; names: string[] }>;
  addProject?(rootPath: string, name?: string, host?: string): Promise<{ projectId: string }>;
  createTask?(args: { projectId: string; provider: AgentProvider; isolate: boolean; instruction?: string }): Promise<{ taskId: string }>;
  dispatch(utterance: string, target: { kind: 'coordinator' } | { kind: 'create'; projectId: string; provider: AgentProvider; title: string }, focusedTaskId: string | null, opts?: { typed?: boolean }): Promise<unknown>;
}

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export function remoteStatus(s: AgentStatus): RemoteTaskStatus {
  if (s === 'running' || s === 'starting') return 'working';
  if (s === 'waiting_for_user') return 'waiting';
  if (s === 'done') return 'done';
  if (s === 'failed') return 'failed';
  return 'idle';
}

/** A conversation as a phone shows it: the user's and the agent's words; tool calls, thoughts and system lines left out. */
export function remoteChat(items: TranscriptItem[], limit = 80): RemoteChatItem[] {
  const out: RemoteChatItem[] = [];
  for (const i of items) {
    if ((i.role !== 'user' && i.role !== 'assistant') || !i.text?.trim() || i.streaming) continue;
    const role = i.role === 'user' && i.via === 'agent' ? 'note' : (i.role as 'user' | 'assistant');
    const prev = out.at(-1);
    // One bubble per turn: what the agent said between tool calls, together.
    if (role === 'assistant' && prev?.role === 'assistant') prev.text += `\n\n${i.text}`;
    else out.push({ id: i.id, role, text: i.text, at: i.createdAt });
  }
  return out.slice(-limit).map((i) => (i.text.length > 20_000 ? { ...i, text: `${i.text.slice(0, 20_000)}…` } : i));
}

function remoteAttention(a: AttentionItem): RemoteAttention {
  return {
    id: a.id,
    taskId: a.taskId,
    kind: a.kind === 'review' ? 'completion' : a.kind === 'signin' ? 'question' : a.kind,
    headline: clip(a.headline, 300),
    ...(a.details ? { details: a.details.length > 1500 ? `${a.details.slice(0, 1499)}…` : a.details } : {}),
    ...(a.options?.length ? { options: a.options.map((o) => ({ id: o.id, label: o.label, ...(o.kind ? { kind: o.kind } : {}) })) } : {}),
    ...(a.questions?.length
      ? { questions: a.questions.filter((q) => !q.isSecret).map((q) => ({ id: q.id, question: q.question, options: q.options.map((o) => ({ id: o.id, label: o.label })), ...(q.multiSelect ? { multiSelect: true } : {}), ...(q.optional ? { optional: true } : {}) })) }
      : {}),
    ...(a.highRisk ? { highRisk: true } : {}),
    createdAt: a.createdAt,
  };
}

/** The workspace as a phone sees it. `last` gives an agent's latest reply (from its conversation). */
/** What a working agent is doing now: its latest tool call (until it writes again). */
export function activityOf(items: TranscriptItem[]): RemoteTask['activity'] {
  for (let i = items.length - 1; i >= 0 && i >= items.length - 40; i--) {
    const it = items[i];
    if (it.role === 'assistant' && it.text?.trim()) return undefined;
    if (it.role === 'tool') {
      const text = (it.toolLabel || it.tool?.title || it.text || '').replace(/\s+/g, ' ').trim();
      if (text) return { text: clip(text, 90), ...(it.tool?.kind ? { kind: it.tool.kind } : {}) };
    }
  }
  return undefined;
}

export function remoteState(ws: RemoteWorkspace, host: string, version: string, last: (taskId: string) => string | undefined): RemoteState {
  const snap = ws.snapshot();
  const roles = new Map<string, NonNullable<RemoteTask['team']>>();
  const teams: RemoteState['teams'] = [];
  for (const r of snap.research ?? []) {
    const doc = ws.researchGet(r.id);
    teams.push({ id: r.id, title: r.title, projectId: r.projectId, ...(doc?.leadTaskId ? { leadTaskId: doc.leadTaskId } : {}) });
    for (const id of r.taskIds) roles.set(id, { id: r.id, role: 'agent' });
    if (!doc) continue;
    for (const n of doc.nodes) if (n.taskId) roles.set(n.taskId, { id: r.id, role: n.type === 'aspect' ? 'aspect' : n.type === 'experiment' ? 'experiment' : 'agent' });
    if (doc.leadTaskId) roles.set(doc.leadTaskId, { id: r.id, role: 'lead' });
  }
  const task = (t: Task): RemoteTask => {
    const text = last(t.taskId);
    const team = roles.get(t.taskId);
    const working = remoteStatus(t.status) === 'working';
    const activity = working ? activityOf(ws.transcript(t.taskId)) : undefined;
    return {
      id: t.taskId,
      alias: t.alias,
      ...(t.title || t.name ? { title: clip(t.title || t.name, 120) } : {}),
      projectId: t.projectId,
      provider: t.provider,
      status: remoteStatus(t.status),
      ...(t.unread ? { unread: true } : {}),
      updatedAt: t.updatedAt,
      ...(text ? { last: clip(text, 200) } : {}),
      ...(activity ? { activity } : {}),
      ...(team ? { team } : {}),
      ...(t.host ? { host: t.host } : {}),
    };
  };
  // Agents set aside, and those of archived projects, are out of the way here too.
  const archived = new Set(snap.projects.filter((p) => p.archived).map((p) => p.projectId));
  const visible = snap.tasks.filter((t) => !t.setAside && !archived.has(t.projectId));
  return {
    at: new Date().toISOString(),
    host,
    version,
    projects: snap.projects.filter((p) => !p.archived).map((p) => ({ id: p.projectId, name: p.name, ...(p.host ? { host: p.host } : {}) })),
    tasks: visible.map(task),
    attention: snap.attention.filter((a) => a.state === 'open' && !a.delegatedTo && a.kind !== 'completion').map(remoteAttention),
    teams,
    providers: snap.capabilities.filter((c) => c.available && c.createSession && c.provider !== 'mock').map((c) => ({ id: c.provider, name: c.provider })),
    machines: [
      { id: 'local', name: host, online: true, clis: snap.capabilities.filter((c) => c.available && c.createSession && c.provider !== 'mock').map((c) => ({ id: c.provider, name: providerLabel(c.provider) })) },
      ...(snap.remoteHosts ?? []).map((h) => ({ id: h.host, name: h.host, online: h.ssh === 'ok', clis: h.capabilities.filter((c) => c.available).map((c) => ({ id: c.provider, name: providerLabel(c.provider) })) })),
    ],
    ...(snap.main ? { coordinator: { taskId: snap.main.taskId, alias: snap.main.alias } } : {}),
  };
}

const LABELS: Record<string, string> = { claude: 'Claude Code', codex: 'Codex' };
const providerLabel = (p: string) => LABELS[p] ?? acpAgent(p)?.label ?? p;

/** Does what a phone asked, if it is one of the few things a phone may do. */
export async function runRemote(ws: RemoteWorkspace, req: RemoteRequest, known: (taskId: string) => boolean): Promise<unknown> {
  const mustKnow = (taskId: string) => {
    if (!known(taskId)) throw new Error('No such agent.');
  };
  switch (req.op) {
    case 'chat':
      mustKnow(req.taskId);
      return remoteChat(ws.transcript(req.taskId));
    case 'send': {
      mustKnow(req.taskId);
      const text = String(req.text ?? '').trim();
      if (!text || text.length > 20_000) throw new Error('Nothing to send.');
      const r = await ws.send(req.taskId, text, 'text');
      if (!r.ok) throw new Error(r.error ?? 'Not delivered.');
      return null;
    }
    case 'respond': {
      const open = ws.snapshot().attention.find((a) => a.id === req.attentionId && a.state === 'open');
      if (!open) throw new Error('That request is no longer waiting.');
      await ws.respondAttention(req.attentionId, req.decision, req.answers);
      return null;
    }
    case 'stop':
      mustKnow(req.taskId);
      await ws.interrupt(req.taskId);
      return null;
    case 'viewed':
      mustKnow(req.taskId);
      ws.markViewed(req.taskId);
      return null;
    case 'newTask': {
      const text = String(req.text ?? '').trim();
      if (!text || text.length > 20_000) throw new Error('Say what the task is.');
      if (req.projectId && req.provider) {
        const snap = ws.snapshot();
        if (!snap.projects.some((p) => p.projectId === req.projectId)) throw new Error('No such project.');
        // Whether that CLI can run here is the app's to say (createTask), as for a task made on the computer.
        return ws.dispatch(text, { kind: 'create', projectId: req.projectId, provider: req.provider as AgentProvider, title: clip(text, 80) }, null, { typed: true });
      }
      return ws.dispatch(text, { kind: 'coordinator' }, null, { typed: true });
    }
    case 'dirs': {
      // Folder names only (to pick where a new agent works): nothing of what is in the files.
      if (!ws.listDirs) throw new Error('Not available from a phone.');
      const dir = String(req.dir ?? '').trim() || '~';
      if (dir.length > 1000) throw new Error('That folder name is too long.');
      const r = await ws.listDirs(dir, req.machine && req.machine !== 'local' ? req.machine : undefined);
      return { dir: r.dir, names: r.names.filter((n) => !n.startsWith('.')).slice(0, 300) };
    }
    case 'newAgent': {
      if (!ws.createTask || !ws.addProject) throw new Error('Not available from a phone.');
      const snap = ws.snapshot();
      let projectId = req.projectId;
      if (!projectId) {
        const host = req.machine && req.machine !== 'local' ? req.machine : undefined;
        const path = String(req.path ?? '').trim();
        if (!path) throw new Error('Pick a folder.');
        // The folder as a project: the one there already, or a new one.
        const known = snap.projects.find((p) => (p.host ?? undefined) === host && p.rootPath.replace(/\/+$/, '') === path.replace(/\/+$/, ''));
        projectId = known?.projectId ?? (await ws.addProject(path, undefined, host)).projectId;
      } else if (!snap.projects.some((p) => p.projectId === projectId)) throw new Error('No such project.');
      const text = String(req.text ?? '').trim();
      const task = await ws.createTask({ projectId, provider: req.provider as AgentProvider, isolate: !!req.isolate, ...(text ? { instruction: text } : {}) });
      return { taskId: task.taskId };
    }
    default:
      throw new Error('Not available from a phone.');
  }
}
