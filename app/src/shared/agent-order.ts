// How agents are ordered and grouped, in one place: the sidebar's teams, the Overview's tiles and
// ⌘1–9 all read from here, so they always agree. Pure functions of the snapshot, no model involved:
// the order must react at once and stay predictable.

import type { AgentStatus, AttentionItem, Project, Task } from './types';

/** A member who has done nothing (and been asked nothing) for this long folds into its team's idle row (Settings › Advanced changes it). */
export const IDLE_AFTER_MS = 3 * 24 * 3600_000;
/** "Recently running": the Overview keeps an agent this long after it last did anything. */
export const RECENT_MS = 2 * 3600_000;
/** Overview layouts: how many tiles fit. 0 = automatic. */
export const OVERVIEW_SLOTS = [0, 1, 2, 4, 6, 9] as const;

/**
 * 0 waiting on you (a question, a permission, an error to retry) · 1 working · 2 just finished with
 * a report you have not read, or failed · 3 everything else.
 */
export type Tier = 0 | 1 | 2 | 3;

const ms = (iso: string | undefined) => (iso ? Date.parse(iso) || 0 : 0);

/** When the user last did something with this agent (messaged, opened, answered it). */
export function userActiveAt(t: Task): number {
  return Math.max(ms(t.lastUserActivityAt), ms(t.createdAt));
}

/** When anything last happened to this agent, its own work included. */
export function activeAt(t: Task): number {
  return Math.max(userActiveAt(t), ms(t.updatedAt));
}

/** Project IDs explicitly archived by the user. */
export function archivedProjectIds(projects: Array<Pick<Project, 'projectId' | 'archived'>>): Set<string> {
  return new Set(projects.filter((p) => p.archived).map((p) => p.projectId));
}

/**
 * Archived by the user (the `setAside` flag on the task, or `archived` on its project). Whatever was
 * already waiting when they did (a closing question, a report) stays hidden with it; anything new
 * that needs them clears the flag in the main process, which brings the agent (and project) back.
 */
export function isSetAside(t: Task, _open?: AttentionItem[], archivedProjects?: ReadonlySet<string>): boolean {
  return !!t.setAside || !!archivedProjects?.has(t.projectId);
}

export function tierOf(t: Task, open: AttentionItem[]): Tier {
  const mine = open.filter((a) => a.taskId === t.taskId && a.state === 'open');
  if (mine.some((a) => a.kind !== 'completion')) return 0;
  if (t.status === 'running' || t.status === 'starting') return 1;
  if (mine.length || t.status === 'failed') return 2;
  return 3;
}

/**
 * The sidebar's three groups: 0 waiting on you · 1 working · 2 everything else (idle, done, failed,
 * disconnected, an unread report). The main process stamps `statusSince` when a task's status moves
 * between these groups, so new output or messages never move an agent; only a change of group does.
 */
export type Group = 0 | 1 | 2;

/** The group a status belongs to (what the main process stamps `statusSince` on). */
export function statusGroup(status: AgentStatus): Group {
  if (status === 'waiting_for_user') return 0;
  if (status === 'running' || status === 'starting') return 1;
  return 2;
}

/** The group an agent is shown in: an open request puts it among those waiting on you. */
export function groupOf(t: Task, open: AttentionItem[]): Group {
  const tier = tierOf(t, open);
  return tier === 0 ? 0 : tier === 1 ? 1 : 2;
}

/** Since when the agent has been waiting on the user (its oldest open request). */
function waitingSince(t: Task, open: AttentionItem[]): number {
  const times = open.filter((a) => a.taskId === t.taskId && a.state === 'open' && a.kind !== 'completion').map((a) => ms(a.createdAt));
  return times.length ? Math.min(...times) : Infinity;
}

/** When the agent entered the group it is shown in (older tasks without a stamp: when they were created). */
function enteredAt(t: Task, group: Group, open: AttentionItem[]): number {
  const since = ms(t.statusSince) || ms(t.createdAt);
  if (group !== 0) return since;
  const asked = waitingSince(t, open);
  return asked === Infinity ? since : asked;
}

/**
 * Waiting on you first, then working, then the rest. Waiting and working keep whoever entered first on
 * top (the oldest question, the longest run), so a newcomer joins the end and nothing above it moves.
 * The rest show the latest first: an agent that just finished comes to the top of them, where its report
 * is, and stays there once read.
 */
const newestFirst = (g: Group) => g === 2;
export function rank(tasks: Task[], open: AttentionItem[]): Task[] {
  const key = new Map(
    tasks.map((t) => {
      const g = groupOf(t, open);
      return [t.taskId, { g, at: enteredAt(t, g, open) }];
    }),
  );
  return [...tasks].sort((a, b) => {
    const ka = key.get(a.taskId)!;
    const kb = key.get(b.taskId)!;
    return ka.g - kb.g || (newestFirst(ka.g) ? kb.at - ka.at : ka.at - kb.at) || ms(a.createdAt) - ms(b.createdAt) || a.taskId.localeCompare(b.taskId);
  });
}

/** Agents waiting on the user, across every team: the sidebar's "Needs you" strip. */
export function needsYou(tasks: Task[], open: AttentionItem[], archivedProjects?: ReadonlySet<string>): Task[] {
  return rank(tasks, open).filter((t) => tierOf(t, open) === 0 && !isSetAside(t, open, archivedProjects));
}

export interface Team {
  project: Pick<Project, 'projectId' | 'name' | 'archived'>;
  /** Members to show: working, waiting, or touched within IDLE_AFTER_MS; most urgent first. */
  members: Task[];
  /** Members folded into "N idle". */
  idle: Task[];
  /** Members the user archived: in the sidebar's Archived section, under the project's name. */
  archived: Task[];
  counts: { waiting: number; running: number; failed: number };
  /** Expanded unless the user says otherwise: something is going on, or it was used recently. */
  active: boolean;
}

/** A team sorts by its top shown member (one set aside does not lift it). */
function leadKey(t: Task, open: AttentionItem[]): { g: Group; at: number } {
  const g = groupOf(t, open);
  return { g, at: enteredAt(t, g, open) };
}

/**
 * One team per project, ordered like agents by its top member: a team with someone waiting on you
 * first, then teams with someone working (the one that started first on top), then the rest, teams
 * whose members have all gone idle (folded) last.
 */
export function teams(tasks: Task[], projects: Array<Pick<Project, 'projectId' | 'name' | 'archived'>>, open: AttentionItem[], now: number, idleAfterMs = IDLE_AFTER_MS): Team[] {
  const out: Array<Team & { lead: { g: Group; at: number } }> = [];
  for (const project of projects) {
    const all = rank(
      tasks.filter((t) => t.projectId === project.projectId),
      open,
    );
    if (!all.length) continue;
    if (project.archived) {
      out.push({
        project,
        members: [],
        idle: [],
        archived: all,
        counts: { waiting: 0, running: 0, failed: 0 },
        active: false,
        lead: leadKey(all[0], open),
      });
      continue;
    }
    const kept = all.filter((t) => !isSetAside(t, open));
    const busy = (t: Task) => tierOf(t, open) <= 2 || now - activeAt(t) < idleAfterMs;
    const members = kept.filter(busy);
    out.push({
      project,
      members,
      idle: kept.filter((t) => !busy(t)),
      archived: all.filter((t) => isSetAside(t, open)),
      counts: {
        waiting: kept.filter((t) => tierOf(t, open) === 0).length,
        running: kept.filter((t) => t.status === 'running' || t.status === 'starting').length,
        failed: kept.filter((t) => t.status === 'failed').length,
      },
      active: members.length > 0,
      lead: leadKey(members[0] ?? all[0], open),
    });
  }
  return out
    .sort((a, b) => a.lead.g - b.lead.g || Number(b.active) - Number(a.active) || (newestFirst(a.lead.g) ? b.lead.at - a.lead.at : a.lead.at - b.lead.at) || a.project.name.localeCompare(b.project.name))
    .map(({ lead: _lead, ...team }) => team);
}

/** Agents in sidebar order as shown (expanded teams' members): what ⌘1–9 point at. */
export function visibleOrder(list: Team[], expanded: (team: Team) => boolean): Task[] {
  return list.filter(expanded).flatMap((team) => team.members);
}

export function projectAgents(tasks: Task[], research: ReadonlyArray<{ taskIds: string[] }>): Task[] {
  const members = new Set(research.flatMap((team) => team.taskIds));
  return tasks.filter((task) => !members.has(task.taskId) && !task.researchAgent && !task.researchManager && !task.researchId);
}

/** Task IDs of non-lead team members (agents belonging to an active research team other than its lead). */
export function researchMemberIds(
  research: ReadonlyArray<{ projectId?: string; taskIds: string[]; leadTaskId?: string }>,
  tasks?: ReadonlyArray<Pick<Task, 'taskId' | 'projectId' | 'researchAgent' | 'researchManager' | 'researchId'>>,
): Set<string> {
  const leads = new Set(research.map((r) => r.leadTaskId).filter((x): x is string => !!x));
  const members = new Set<string>();
  for (const r of research) {
    for (const id of r.taskIds) {
      if (!leads.has(id)) members.add(id);
    }
  }
  if (tasks) {
    for (const t of tasks) {
      if ((t.researchAgent || t.researchManager || t.researchId) && !leads.has(t.taskId)) {
        members.add(t.taskId);
      }
    }
  }
  return members;
}

/**
 * Predicate for whether a task (or an away-briefing item) should appear in the Overview.
 * Explicitly hidden tasks stay out of the Overview until restored; non-lead research team members
 * stay inside their team page unless explicitly pinned to the Overview.
 */
export function overviewVisibility(
  research: ReadonlyArray<{ id: string; projectId?: string; taskIds: string[]; leadTaskId?: string }>,
  pinnedIds?: ReadonlySet<string>,
  tasks?: ReadonlyArray<Pick<Task, 'taskId' | 'projectId' | 'researchAgent' | 'researchManager' | 'researchId'>>,
  hiddenIds?: ReadonlySet<string>,
): (taskId?: string, researchId?: string) => boolean {
  const leads = new Set(research.map((r) => r.leadTaskId).filter((x): x is string => !!x));
  const members = researchMemberIds(research, tasks);
  const activeResearches = new Set(research.map((r) => r.id));
  return (taskId?: string, researchId?: string) => {
    if (!taskId) return true;
    if (hiddenIds?.has(taskId)) return false;
    if (pinnedIds?.has(taskId)) return true;
    if (leads.has(taskId)) return true;
    if (members.has(taskId)) return false;
    if (researchId && activeResearches.has(researchId)) return false;
    return true;
  };
}

/** Move `fromId` to the position currently occupied by `toId` (no-op if either is missing or equal). */
export function reorderIds(ids: ReadonlyArray<string>, fromId: string, toId: string): string[] {
  if (fromId === toId) return [...ids];
  const from = ids.indexOf(fromId);
  const to = ids.indexOf(toId);
  if (from === -1 || to === -1) return [...ids];
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/**
 * Agents the Overview may show: explicitly pinned agents (unless archived), plus waiting, working,
 * unread, failed or recently active agents excluding unpinned research team members; most urgent first.
 */
export function overviewCandidates(
  tasks: Task[],
  open: AttentionItem[],
  now: number,
  archivedProjects?: ReadonlySet<string>,
  opts?: { pinnedIds?: ReadonlySet<string>; hiddenMemberIds?: ReadonlySet<string>; hiddenIds?: ReadonlySet<string> },
): Task[] {
  const pinnedIds = opts?.pinnedIds;
  const hiddenMemberIds = opts?.hiddenMemberIds;
  const hiddenIds = opts?.hiddenIds;
  return rank(tasks, open).filter((t) => {
    if (isSetAside(t, open, archivedProjects)) return false;
    if (hiddenIds?.has(t.taskId)) return false;
    if (pinnedIds?.has(t.taskId)) return true;
    if (hiddenMemberIds?.has(t.taskId)) return false;
    return tierOf(t, open) <= 2 || now - activeAt(t) < RECENT_MS;
  });
}

/**
 * Which agents get the Overview's `slots` tiles, in which positions. Tiles stay where they were:
 * a shown agent leaves only when it is no longer a candidate, or when a candidate of a strictly
 * more urgent tier needs its place (the least urgent tile gives way). `keep` (the selected tile)
 * and pinned tiles never give way. When `customOrder` is set, shown tiles follow the user's dragged order.
 */
export function fillSlots(
  previous: string[],
  candidates: Task[],
  open: AttentionItem[],
  slots: number,
  keep?: string | null,
  opts?: { pinnedIds?: ReadonlySet<string>; customOrder?: ReadonlyArray<string> },
): string[] {
  const pinned = opts?.pinnedIds;
  const customOrder = opts?.customOrder;
  const tier = new Map(candidates.map((t) => [t.taskId, tierOf(t, open)]));
  const order = new Map(candidates.map((t, i) => [t.taskId, i]));
  const isPinned = (id: string) => !!pinned?.has(id);
  const pinnedCandidates = pinned ? candidates.filter((t) => pinned.has(t.taskId)) : [];
  const effectiveSlots = Math.max(slots, pinnedCandidates.length);
  // Positions as they were; an agent that is no longer a candidate leaves a gap for a newcomer.
  const seed = previous.length ? previous : customOrder?.length ? [...customOrder] : [];
  const shown: Array<string | null> = seed.map((id) => (tier.has(id) ? id : null));
  const present = () => shown.filter((id): id is string => !!id);
  // Least urgent shown tile that may give way (never a pinned tile or the kept one).
  const weakest = () =>
    present()
      .filter((id) => id !== keep && !isPinned(id))
      .sort((a, b) => tier.get(b)! - tier.get(a)! || order.get(b)! - order.get(a)!)[0];
  while (present().length > effectiveSlots) {
    const w = weakest();
    if (!w) break;
    shown[shown.indexOf(w)] = null;
  }
  // Pinned candidates always get a tile first, displacing the weakest unpinned tile if needed.
  for (const t of pinnedCandidates) {
    if (shown.includes(t.taskId)) continue;
    if (present().length < effectiveSlots) {
      const gap = shown.indexOf(null);
      if (gap === -1) shown.push(t.taskId);
      else shown[gap] = t.taskId;
      continue;
    }
    const w = weakest();
    if (w) shown[shown.indexOf(w)] = t.taskId;
    else shown.push(t.taskId);
  }
  for (const t of candidates) {
    if (shown.includes(t.taskId)) continue;
    if (present().length < effectiveSlots) {
      const gap = shown.indexOf(null);
      if (gap === -1) shown.push(t.taskId);
      else shown[gap] = t.taskId;
      continue;
    }
    const w = weakest();
    if (w && tier.get(t.taskId)! < tier.get(w)!) shown[shown.indexOf(w)] = t.taskId;
  }
  const result = present();
  if (!customOrder?.length) return result;
  const rankIdx = new Map(customOrder.map((id, i) => [id, i]));
  return [...result].sort((a, b) => {
    const ia = rankIdx.get(a);
    const ib = rankIdx.get(b);
    if (ia !== undefined && ib !== undefined) return ia - ib;
    if (ia !== undefined) return -1;
    if (ib !== undefined) return 1;
    return result.indexOf(a) - result.indexOf(b);
  });
}

/** Tiles for a layout: the automatic one shows every candidate, up to nine (or more if pinned). */
export function slotsFor(layout: number | undefined, candidates: number, pinned = 0): number {
  return layout ? Math.max(layout, pinned) : Math.max(pinned, Math.min(Math.max(candidates, 0), 9));
}

/**
 * Picks the safest single-request allow option for batch approving a native permission prompt.
 * Prefers `allow_once`, skips session/program-wide rules when a one-shot allow exists, and returns
 * undefined for non-approval items (questions, sign-ins, errors) or items without allow options.
 */
export function pickBatchAllowOption(
  item: Pick<AttentionItem, 'kind' | 'providerRequestId' | 'options'>,
): NonNullable<AttentionItem['options']>[number] | undefined {
  if (item.kind !== 'approval' || !item.providerRequestId || !item.options?.length) return undefined;
  const isReject = (o: NonNullable<AttentionItem['options']>[number]) =>
    o.kind ? o.kind.startsWith('reject') : /deny|decline|reject/i.test(o.id);
  return (
    item.options.find((o) => o.kind === 'allow_once') ??
    item.options.find((o) => !isReject(o) && o.kind !== 'allow_always' && !o.id.startsWith('amw-allow-program:')) ??
    item.options.find((o) => !isReject(o))
  );
}
