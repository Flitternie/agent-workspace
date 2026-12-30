import { archivedProjectIds, fillSlots, overviewCandidates, researchMemberIds, slotsFor } from './agent-order';
import type { AgentStatus, AttentionItem, Task, WorkspaceSnapshot } from './types';

// Electron supplies both positions in screen DIPs, including negative coordinates on secondary displays.
export function pointerInFloatingPanel(rect: { x: number; y: number; width: number; height: number }, point: { x: number; y: number }): boolean {
  return point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height;
}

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
  isTeamLead?: boolean;
  name: string;
  projectName?: string;
  status: AgentStatus;
  dotStatus: string;
  subtitle: string;
  timeIso?: string;
  pinned?: boolean;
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
export const FLOATING_MIN_ITEMS = 2;
export const FLOATING_DEFAULT_ITEMS = 6;
export const FLOATING_MAX_ITEMS = 6;

// Transparent stage inset around `.floating-shell` inside the BrowserWindow.
// Keeps all 4 rounded card/pill corners well inside macOS 26 (Tahoe) NSPanel's
// outer corner clip mask and gives the CSS drop shadow room without clipping.
export const FLOATING_STAGE_PAD_X = 12;
export const FLOATING_STAGE_PAD_TOP = 10;
export const FLOATING_STAGE_PAD_BOTTOM = 16;
export const FLOATING_STAGE_W = FLOATING_STAGE_PAD_X * 2;
export const FLOATING_STAGE_H = FLOATING_STAGE_PAD_TOP + FLOATING_STAGE_PAD_BOTTOM;

export function floatingWinToCardRect(winRect: FloatingRect): FloatingRect {
  return {
    x: winRect.x + FLOATING_STAGE_PAD_X,
    y: winRect.y + FLOATING_STAGE_PAD_TOP,
    width: Math.max(1, winRect.width - FLOATING_STAGE_W),
    height: Math.max(1, winRect.height - FLOATING_STAGE_H),
  };
}

export function floatingCardToWinRect(cardRect: FloatingRect): FloatingRect {
  return {
    x: cardRect.x - FLOATING_STAGE_PAD_X,
    y: cardRect.y - FLOATING_STAGE_PAD_TOP,
    width: cardRect.width + FLOATING_STAGE_W,
    height: cardRect.height + FLOATING_STAGE_H,
  };
}

export function clampFloatingMaxItems(value?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return FLOATING_DEFAULT_ITEMS;
  return Math.max(FLOATING_MIN_ITEMS, Math.min(FLOATING_MAX_ITEMS, Math.round(value)));
}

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

function dotStatusOf(t: Task, decisionPending: AttentionItem[]): string {
  if (decisionPending.length > 0 || t.status === 'waiting_for_user') return 'waiting_for_user';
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
 * Strictly mirrors Overview's exact rules (team leads, pins, hides, dragged order) and by default
 * (`activeOnly !== false`) narrows to the dynamic subset:
 * - Needs user decision (approval / question / login / waiting_for_user)
 * - Running / starting
 * - Unread completion (`done && unread`)
 * - Unread failure (`failed && unread` — dismissed automatically once viewed)
 */
export function buildFloatingModel(snapshot: WorkspaceSnapshot, now: number, opts?: { activeOnly?: boolean; limit?: number }): FloatingModel {
  const activeOnly = opts?.activeOnly ?? (snapshot.settings.floatingWindow?.activeOnly !== false);
  const openAll = snapshot.attention.filter((a) => a.state === 'open' && !a.delegatedTo);
  const open = openAll.filter((a) => a.kind !== 'completion');
  const archivedProjects = archivedProjectIds(snapshot.projects);
  const pinnedIds = new Set(snapshot.settings.overviewPinned ?? []);
  const hiddenIds = new Set(snapshot.settings.overviewHidden ?? []);
  const customOrder = snapshot.settings.overviewOrder ?? [];
  const layout = snapshot.settings.overviewSlots ?? 0;
  const hiddenMemberIds = researchMemberIds(snapshot.research ?? [], snapshot.tasks);
  const projectById = new Map(snapshot.projects.map((p) => [p.projectId, p.name]));
  const taskById = new Map(snapshot.tasks.map((t) => [t.taskId, t]));
  const leadToResearch = new Map(
    (snapshot.research ?? [])
      .filter((r): r is typeof r & { leadTaskId: string } => !!r.leadTaskId)
      .map((r) => [r.leadTaskId, r]),
  );
  const memberToLead = new Map<string, string>();
  for (const [leadId, r] of leadToResearch) {
    for (const id of r.taskIds) {
      if (id !== leadId && !pinnedIds.has(id)) memberToLead.set(id, leadId);
    }
  }
  // Project unpinned team members' user-facing escalations onto their lead so even an idle,
  // unpinned lead (> RECENT_MS) surfaces in Overview/Floating HUD as waiting on the user.
  const rankingOpen: AttentionItem[] = [...openAll];
  for (const a of open) {
    if (a.kind === 'error') continue;
    const leadId = memberToLead.get(a.taskId);
    if (leadId) rankingOpen.push({ ...a, taskId: leadId });
  }

  const candidates = overviewCandidates(snapshot.tasks, rankingOpen, now, archivedProjects, {
    pinnedIds,
    hiddenMemberIds,
    hiddenIds,
  });
  const pinnedCandidateCount = candidates.filter((t) => pinnedIds.has(t.taskId)).length;
  const limit = opts?.limit ?? clampFloatingMaxItems(snapshot.settings.floatingWindow?.maxItems);
  const slots = slotsFor(layout, candidates.length, pinnedCandidateCount);
  const orderedIds = fillSlots([], candidates, rankingOpen, slots, null, {
    pinnedIds,
    customOrder,
  });

  const orderedTasks = orderedIds
    .map((id) => taskById.get(id))
    .filter((t): t is Task => !!t);

  const rows: FloatingRow[] = [];
  let waiting = 0;
  let running = 0;
  let failed = 0;
  let doneUnread = 0;
  for (const t of orderedTasks) {
    const team = leadToResearch.get(t.taskId);
    // Unpinned team members stay hidden from the floating HUD, but any approval/question
    // escalated to the user from those members surfaces on the team lead's row so it is never missed.
    const hiddenTeamMembers = team
      ? new Set(team.taskIds.filter((id) => id !== t.taskId && !pinnedIds.has(id)))
      : undefined;
    const taskOpen = open.filter((a) => a.taskId === t.taskId);
    const memberEscalations = hiddenTeamMembers?.size
      ? open.filter((a) => hiddenTeamMembers.has(a.taskId) && a.kind !== 'error')
      : [];
    const decisionPending = [...taskOpen.filter((a) => a.kind !== 'error'), ...memberEscalations];
    const runningSubtasks = (t.subtasks ?? []).filter((s) => s.status === 'running').length;
    const activeSubStep = (t.subtasks ?? []).find((s) => s.status === 'running' && s.step)?.step;
    const dotStatus = dotStatusOf(t, decisionPending);
    const isFailed = t.status === 'failed';
    const isUnreadFailed = isFailed && !!t.unread;
    const isWorking = t.status === 'running' || t.status === 'starting';
    const isUnreadDone = t.status === 'done' && !!t.unread;
    const isWaiting = decisionPending.length > 0 || t.status === 'waiting_for_user';
    if (activeOnly && !isWaiting && !isUnreadFailed && !isWorking && !isUnreadDone) continue;

    if (isWaiting) waiting++;
    else if (isFailed) failed++;
    else if (isWorking) running++;
    else if (isUnreadDone) doneUnread++;

    const rawTitle = taskTitleOf(t, snapshot.workTitles?.[t.taskId]);
    const rowTitle = team && (!rawTitle || rawTitle === (t.alias ?? '').trim()) ? team.title : rawTitle;
    const primaryDecision = decisionPending[0];
    const memberDecisionHeadline = primaryDecision && primaryDecision.taskId !== t.taskId
      ? `${taskById.get(primaryDecision.taskId)?.alias || 'member'}: ${primaryDecision.headline}`
      : primaryDecision?.headline;
    const rawSubCandidates = [
      memberDecisionHeadline,
      isFailed ? (t.lastError ?? taskOpen[0]?.headline ?? '') : '',
      activeSubStep,
      snapshot.workTitles?.[t.taskId],
      t.summary,
    ];
    const subtitle = rawSubCandidates
      .map((s) => (s ?? '').replace(/\s+/g, ' ').trim())
      .find((s) => s.length > 0 && s !== rowTitle) ?? '';

    const timeIso = primaryDecision?.createdAt ?? t.statusSince ?? t.lastUserActivityAt ?? t.createdAt;
    rows.push({
      kind: 'task',
      id: t.taskId,
      taskId: primaryDecision?.taskId ?? t.taskId,
      researchId: team?.id,
      isTeamLead: !!team || undefined,
      name: rowTitle,
      projectName: projectById.get(t.projectId),
      status: isWaiting ? 'waiting_for_user' : t.status,
      dotStatus,
      subtitle,
      timeIso,
      pinned: pinnedIds.has(t.taskId),
      runningSubtasks: runningSubtasks || undefined,
      pendingCount: decisionPending.length || undefined,
      approval: decisionPending.length ? quickApprovalFor(decisionPending) : undefined,
    });
  }

  return {
    summary: { waiting, running, failed, doneUnread, total: rows.length },
    rows: rows.slice(0, limit),
  };
}

/** Whether the floating window should auto-hide whenever the main window is focused (default: true). */
export function shouldHideFloatingWhenMainFocused(settings: Pick<WorkspaceSnapshot['settings'], 'floatingWindow'>): boolean {
  return settings.floatingWindow?.hideWhenMainFocused !== false;
}

/** Pure visibility predicate for the floating status window across foreground/background transitions. */
export function shouldFloatingBeVisible(
  settings: Pick<WorkspaceSnapshot['settings'], 'floatingWindow'>,
  state: { mainFocused: boolean; dismissedWhileAway: boolean; hasItems: boolean },
): boolean {
  if (!settings.floatingWindow?.autoShow || !state.hasItems) return false;
  if (shouldHideFloatingWhenMainFocused(settings)) {
    if (state.mainFocused || state.dismissedWhileAway) return false;
  }
  return true;
}

/** Whether a native OS notification banner should be displayed given current settings and focus state. */
export function shouldSendSystemNotification(
  settings: Pick<WorkspaceSnapshot['settings'], 'notifications'>,
  mainFocused: boolean,
): boolean {
  if (settings.notifications?.enabled === false) return false;
  if (settings.notifications?.muteWhenMainFocused !== false && mainFocused) return false;
  return true;
}

/** Whether desktop notifications are muted for a specific conversation or its parent research team. */
export function isNotificationMutedFor(
  settings: Pick<WorkspaceSnapshot['settings'], 'notifications'>,
  target: { taskId?: string; researchId?: string },
): boolean {
  const n = settings.notifications;
  if (!n) return false;
  if (target.taskId && n.mutedTasks?.includes(target.taskId)) return true;
  if (target.researchId && n.mutedResearch?.includes(target.researchId)) return true;
  return false;
}

/**
 * Whether a completed/failed turn for `taskId` should automatically pop a desktop finish banner.
 * Matches Overview / Floating scope: notifies standalone agents, team leads, and Overview-pinned
 * team members, while keeping unpinned background team members quiet and honoring per-task/team mutes.
 */
export function shouldNotifyFinishForTask(
  snapshot: Pick<WorkspaceSnapshot, 'tasks' | 'projects' | 'research' | 'settings'>,
  taskId: string,
): boolean {
  if (snapshot.settings.notifications?.notifyOnFinish === false) return false;
  const task = snapshot.tasks.find((t) => t.taskId === taskId);
  if (!task || task.setAside) return false;
  const archived = archivedProjectIds(snapshot.projects);
  if (archived.has(task.projectId)) return false;
  const team = snapshot.research.find((r) => r.taskIds.includes(taskId) || r.leadTaskId === taskId);
  if (isNotificationMutedFor(snapshot.settings, { taskId, researchId: team?.id })) return false;
  const pinnedIds = new Set(snapshot.settings.overviewPinned ?? []);
  const hiddenMembers = researchMemberIds(snapshot.research, snapshot.tasks);
  if (hiddenMembers.has(taskId) && !pinnedIds.has(taskId)) return false;
  return true;
}
