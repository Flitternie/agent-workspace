import { archivedProjectIds, fillSlots, overviewCandidates, researchMemberIds, tierOf } from './agent-order';
import type { AgentStatus, AttentionItem, Task, WorkspaceSnapshot } from './types';

export interface FloatingApproval {
  attentionId: string;
  headline: string;
  allowValue: string;
  denyValue: string;
  highRisk?: boolean;
}

export interface FloatingRow {
  kind: 'task' | 'team';
  id: string;
  taskId?: string;
  researchId?: string;
  name: string;
  projectName?: string;
  status: AgentStatus;
  dotStatus: string;
  subtitle: string;
  timeIso?: string;
  pinned?: boolean;
  notifyOnFinish?: boolean;
  runningSubtasks?: number;
  pendingCount?: number;
  approval?: FloatingApproval;
}

export interface FloatingSummary {
  waiting: number;
  running: number;
  failed: number;
  doneUnread: number;
  total: number;
}

export interface FloatingRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const FLOATING_MIN_WIDTH = 228;
export const FLOATING_DEFAULT_WIDTH = 268;
export const FLOATING_MAX_WIDTH = 440;

const EDGE_MARGIN = 12;
const TOP_MARGIN = 10;
const SNAP_DIST = 28;
const CENTER_SNAP_DIST = 36;

/**
 * Magnetically snaps a floating window to nearby screen edges or top-center (under the macOS notch/menu bar),
 * keeping it clear of the lower-middle reading/terminal area when docked.
 */
export function snapFloatingBounds(cur: FloatingRect, workArea: FloatingRect): { x: number; y: number } {
  const minX = workArea.x;
  const maxX = workArea.x + Math.max(0, workArea.width - cur.width);
  const minY = workArea.y;
  const maxY = workArea.y + Math.max(0, workArea.height - cur.height);

  let x = Math.max(minX, Math.min(maxX, Math.round(cur.x)));
  let y = Math.max(minY, Math.min(maxY, Math.round(cur.y)));

  const nearTop = y - workArea.y <= SNAP_DIST + TOP_MARGIN;
  const nearBottom = workArea.y + workArea.height - (y + cur.height) <= SNAP_DIST + EDGE_MARGIN;
  if (nearTop) y = Math.min(maxY, workArea.y + TOP_MARGIN);
  else if (nearBottom) y = Math.max(minY, workArea.y + workArea.height - cur.height - EDGE_MARGIN);

  const centerX = workArea.x + workArea.width / 2;
  const winCenterX = x + cur.width / 2;
  if (nearTop && Math.abs(winCenterX - centerX) <= CENTER_SNAP_DIST) {
    x = Math.round(centerX - cur.width / 2);
  } else if (x - workArea.x <= SNAP_DIST + EDGE_MARGIN) {
    x = Math.min(maxX, workArea.x + EDGE_MARGIN);
  } else if (workArea.x + workArea.width - (x + cur.width) <= SNAP_DIST + EDGE_MARGIN) {
    x = Math.max(minX, workArea.x + workArea.width - cur.width - EDGE_MARGIN);
  }

  return {
    x: Math.max(minX, Math.min(maxX, Math.round(x))),
    y: Math.max(minY, Math.min(maxY, Math.round(y))),
  };
}

/**
 * Keeps the floating window anchored to its docked edge (left, right, top-center, or bottom)
 * when folding into the compact status capsule or expanding back into the card.
 */
export function anchorFloatingResize(cur: FloatingRect, nextWidth: number, nextHeight: number, workArea: FloatingRect): FloatingRect {
  const w = Math.min(workArea.width, Math.round(nextWidth));
  const h = Math.min(workArea.height, Math.round(nextHeight));
  const centerX = workArea.x + workArea.width / 2;
  const curCenterX = cur.x + cur.width / 2;
  const nearTopCenter = cur.y - workArea.y <= SNAP_DIST + TOP_MARGIN && Math.abs(curCenterX - centerX) <= 48;
  const onRight = curCenterX > centerX;
  const nearBottom = workArea.y + workArea.height - (cur.y + cur.height) <= SNAP_DIST + EDGE_MARGIN;

  const rawX = nearTopCenter
    ? centerX - w / 2
    : onRight
      ? cur.x + cur.width - w
      : cur.x;
  const rawY = nearBottom ? cur.y + cur.height - h : cur.y;

  const x = Math.max(workArea.x, Math.min(workArea.x + workArea.width - w, Math.round(rawX)));
  const y = Math.max(workArea.y, Math.min(workArea.y + workArea.height - h, Math.round(rawY)));
  return { x, y, width: w, height: h };
}

/**
 * Resizes the floating card horizontally from either the left or right edge while keeping the opposite edge
 * pinned, clamping to a comfortable minimum width so titles and metadata stay readable.
 */
export function resizeFloatingWidthFromEdge(
  start: FloatingRect,
  edge: 'left' | 'right',
  dx: number,
  workArea: FloatingRect,
): FloatingRect {
  const minW = Math.min(FLOATING_MIN_WIDTH, workArea.width);
  if (edge === 'right') {
    const maxW = Math.max(minW, Math.min(FLOATING_MAX_WIDTH, workArea.x + workArea.width - start.x));
    const width = Math.max(minW, Math.min(maxW, Math.round(start.width + dx)));
    const x = Math.max(workArea.x, Math.min(workArea.x + workArea.width - width, start.x));
    return { x, y: start.y, width, height: start.height };
  }
  const rightEdge = start.x + start.width;
  const maxW = Math.max(minW, Math.min(FLOATING_MAX_WIDTH, rightEdge - workArea.x));
  const width = Math.max(minW, Math.min(maxW, Math.round(start.width - dx)));
  const x = Math.max(workArea.x, rightEdge - width);
  return { x, y: start.y, width, height: start.height };
}

export interface FloatingModel {
  summary: FloatingSummary;
  rows: FloatingRow[];
}

function taskTitleOf(t: Task, workTitle?: string): string {
  const alias = (t.alias ?? '').trim();
  const name = (t.name ?? '').trim();
  const titleLine = (t.title?.split('\n')[0] ?? '').replace(/\s+/g, ' ').trim();
  if (name && name !== alias) {
    if (t.nameSource !== 'user' && name.endsWith('…') && titleLine) {
      const head = name.slice(0, -1).trim();
      if (head && titleLine.length > head.length && titleLine.includes(head)) {
        return titleLine.slice(titleLine.indexOf(head));
      }
    }
    return name;
  }
  if (titleLine && titleLine !== alias) return titleLine;
  const wt = (workTitle ?? '').replace(/\s+/g, ' ').trim();
  if (wt) return wt;
  return alias || name || titleLine;
}

function dotStatusOf(t: Task, open: AttentionItem[]): string {
  const hasOpen = open.some((a) => a.taskId === t.taskId && a.kind !== 'completion');
  if (hasOpen) return 'waiting_for_user';
  if (t.status === 'done' && !t.unread) return 'seen';
  return t.status;
}

function quickApprovalFor(items: AttentionItem[]): FloatingApproval | undefined {
  const approval = items.find((a) => a.kind === 'approval');
  if (!approval || !approval.options?.length) return undefined;
  const allow = approval.options.find(
    (o) => o.kind === 'allow_once' || o.id === 'allow' || o.id === 'approve' || o.id === 'accept',
  );
  const deny = approval.options.find(
    (o) => o.kind === 'reject_once' || o.id === 'deny' || o.id === 'reject' || o.id === 'decline',
  );
  if (!allow || !deny) return undefined;
  return {
    attentionId: approval.id,
    headline: approval.headline,
    allowValue: allow.id,
    denyValue: deny.id,
    highRisk: !!approval.highRisk,
  };
}

/**
 * Builds the compact always-on-top mini-overview rows & live summary from a workspace snapshot.
 * Reuses the Overview's pin/hide/order/team-member rules so what you monitor stays consistent.
 */
export function buildFloatingModel(snapshot: WorkspaceSnapshot, now: number, opts?: { activeOnly?: boolean; limit?: number }): FloatingModel {
  const openAll = snapshot.attention.filter((a) => a.state === 'open');
  const open = openAll.filter((a) => a.kind !== 'completion');
  const archivedProjects = archivedProjectIds(snapshot.projects);
  const pinnedIds = new Set(snapshot.settings.overviewPinned ?? []);
  const hiddenIds = new Set(snapshot.settings.overviewHidden ?? []);
  const customOrder = snapshot.settings.overviewOrder ?? [];
  const hiddenMemberIds = researchMemberIds(snapshot.research ?? [], snapshot.tasks);
  const projectById = new Map(snapshot.projects.map((p) => [p.projectId, p.name]));

  const candidates = overviewCandidates(snapshot.tasks, openAll, now, archivedProjects, {
    pinnedIds,
    hiddenMemberIds,
    hiddenIds,
  });
  const limit = opts?.limit ?? 12;
  const orderedIds = fillSlots([], candidates, openAll, Math.min(limit, Math.max(candidates.length, 1)), null, {
    pinnedIds,
    customOrder,
  });

  // Surface any team that has pending user-facing requests from non-pinned members so approvals never hide.
  const shownTaskSet = new Set(orderedIds);
  const notifyTasks = new Set(snapshot.notifyOnFinish?.tasks ?? []);
  const notifyResearch = new Set(snapshot.notifyOnFinish?.research ?? []);
  const teamRows: FloatingRow[] = [];
  for (const r of snapshot.research ?? []) {
    const memberSet = new Set(r.taskIds);
    const pending = open.filter((a) => memberSet.has(a.taskId) && !shownTaskSet.has(a.taskId));
    if (!pending.length) continue;
    teamRows.push({
      kind: 'team',
      id: `team:${r.id}`,
      researchId: r.id,
      name: r.title,
      projectName: projectById.get(r.projectId),
      status: 'waiting_for_user',
      dotStatus: 'waiting_for_user',
      subtitle: pending[0]?.headline ?? '',
      timeIso: pending[0]?.createdAt,
      notifyOnFinish: notifyResearch.has(r.id) || undefined,
      pendingCount: pending.length,
    });
  }

  const taskRows: FloatingRow[] = [];
  for (const id of orderedIds) {
    const t = snapshot.tasks.find((x) => x.taskId === id);
    if (!t) continue;
    const pending = open.filter((a) => a.taskId === t.taskId);
    const runningSubtasks = (t.subtasks ?? []).filter((s) => s.status === 'running').length;
    const activeSubStep = (t.subtasks ?? []).find((s) => s.status === 'running' && s.step)?.step;
    const dotStatus = dotStatusOf(t, open);
    const isFailed = t.status === 'failed';
    const isWorking = t.status === 'running' || t.status === 'starting';
    const isUnreadDone = t.status === 'done' && !!t.unread;
    const isWaiting = pending.length > 0 || t.status === 'waiting_for_user';
    if (opts?.activeOnly && !isWaiting && !isFailed && !isWorking && !isUnreadDone) continue;

    const rowTitle = taskTitleOf(t, snapshot.workTitles?.[t.taskId]);
    const rawSubCandidates = [
      pending[0]?.headline,
      isFailed ? (t.lastError ?? '') : '',
      activeSubStep,
      snapshot.workTitles?.[t.taskId],
      t.summary,
    ];
    const subtitle = rawSubCandidates
      .map((s) => (s ?? '').replace(/\s+/g, ' ').trim())
      .find((s) => s.length > 0 && s !== rowTitle) ?? '';

    const timeIso = pending[0]?.createdAt ?? t.statusSince ?? t.lastUserActivityAt ?? t.createdAt;
    taskRows.push({
      kind: 'task',
      id: t.taskId,
      taskId: t.taskId,
      name: rowTitle,
      projectName: projectById.get(t.projectId),
      status: isWaiting ? 'waiting_for_user' : t.status,
      dotStatus,
      subtitle,
      timeIso,
      pinned: pinnedIds.has(t.taskId),
      notifyOnFinish: notifyTasks.has(t.taskId) || undefined,
      runningSubtasks: runningSubtasks || undefined,
      pendingCount: pending.length || undefined,
      approval: pending.length ? quickApprovalFor(pending) : undefined,
    });
  }

  // Summary counts reflect all non-archived, non-aside tasks across the workspace (never silently miss a working/waiting agent).
  const activeTasks = snapshot.tasks.filter((t) => !t.setAside && !archivedProjects.has(t.projectId));
  let waiting = 0;
  let running = 0;
  let failed = 0;
  let doneUnread = 0;
  for (const t of activeTasks) {
    const tier = tierOf(t, openAll);
    if (tier === 0) waiting++;
    else if (t.status === 'failed') failed++;
    else if (t.status === 'running' || t.status === 'starting') running++;
    else if (t.status === 'done' && t.unread) doneUnread++;
  }

  return {
    summary: { waiting, running, failed, doneUnread, total: activeTasks.length },
    rows: [...teamRows, ...taskRows].slice(0, limit),
  };
}
