import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';
import {
  anchorFloatingResize,
  pointerInFloatingPanel,
  buildFloatingModel,
  FLOATING_MAX_WIDTH,
  FLOATING_MIN_WIDTH,
  FLOATING_STAGE_H,
  FLOATING_STAGE_PAD_TOP,
  FLOATING_STAGE_PAD_X,
  FLOATING_STAGE_W,
  floatingCardToWinRect,
  floatingWinToCardRect,
  isNotificationMutedFor,
  resizeFloatingWidthFromEdge,
  shouldFloatingBeVisible,
  shouldHideFloatingWhenMainFocused,
  shouldNotifyFinishForTask,
  shouldSendSystemNotification,
  snapFloatingBounds,
} from '../../src/shared/floating';
import type { AttentionItem, Task, WorkspaceSnapshot } from '../../src/shared/types';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function makeTask(partial: Partial<Task> & { taskId: string; alias: string }): Task {
  return {
    projectId: 'p-1',
    provider: 'codex',
    name: partial.alias,
    title: partial.alias,
    summary: '',
    cwd: '/repo',
    status: 'idle',
    createdAt: '2026-12-28T07:00:00.000Z',
    updatedAt: '2026-12-28T07:50:00.000Z',
    statusSince: '2026-12-28T07:50:00.000Z',
    lastUserActivityAt: '2026-12-28T07:50:00.000Z',
    ...partial,
  };
}

function makeSnapshot(partial: Partial<WorkspaceSnapshot>): WorkspaceSnapshot {
  return {
    projects: [{ projectId: 'p-1', name: 'agent_workspace', rootPath: '/repo', isGitRepo: true, createdAt: '2026-12-28T07:00:00.000Z' }],
    tasks: [],
    sessions: [],
    attention: [],
    memory: [],
    memorySync: { running: false },
    memoryShare: {},
    coordinator: [],
    capabilities: [],
    remoteHosts: [],
    research: [],
    settings: { alwaysConfirmVoice: false, autoListen: false },
    voice: { sttAvailable: false, routerLlmAvailable: false, autoListen: false, cloudAvailable: false, openaiKey: { source: null }, localModels: [] },
    dataDir: '/tmp',
    demo: false,
    connectedTaskIds: [],
    remoteControl: {},
    codexRemote: {},
    workTitles: {},
    limits: {},
    ...partial,
  };
}

describe('buildFloatingModel', () => {
  const now = Date.parse('2026-12-28T08:00:00.000Z');

  it('summarizes waiting, running, failed, and unread done counts and respects Overview pins & hides', () => {
    const tRun = makeTask({ taskId: 't-run', alias: '小张', name: 'Run test suite', title: 'Run test suite', status: 'running', subtasks: [{ id: 's1', description: 'scan', status: 'running', step: 'Running vitest', startedAt: '2026-12-28T07:59:00.000Z' }] });
    const tWait = makeTask({ taskId: 't-wait', alias: '小李', name: 'Check git status', title: 'Check git status', status: 'waiting_for_user' });
    const tFail = makeTask({ taskId: 't-fail', alias: '小王', status: 'failed', unread: true, lastError: 'Rate limited' });
    const tFailSeen = makeTask({ taskId: 't-fail-seen', alias: '小孙', name: 'Old failure', title: 'Old failure', status: 'failed', unread: false, lastError: 'Old error' });
    const tDone = makeTask({ taskId: 't-done', alias: '小陈', name: 'Parser cleanup', title: 'Parser cleanup', status: 'done', unread: true });
    const tDoneSeen = makeTask({ taskId: 't-done-seen', alias: '小钱', name: 'Already read', title: 'Already read', status: 'done', unread: false });
    const tHidden = makeTask({ taskId: 't-hide', alias: '小赵', status: 'running' });

    const approval: AttentionItem = {
      id: 'a-1',
      taskId: 't-wait',
      kind: 'approval',
      state: 'open',
      headline: 'Allow git status',
      details: 'git status',
      highRisk: false,
      options: [
        { id: 'allow', label: 'Allow', kind: 'allow_once' },
        { id: 'deny', label: 'Deny', kind: 'reject_once' },
      ],
      createdAt: '2026-12-28T07:59:30.000Z',
    };

    const snap = makeSnapshot({
      tasks: [tRun, tWait, tFail, tFailSeen, tDone, tDoneSeen, tHidden],
      attention: [approval],
      workTitles: { 't-done': 'Fixed parser bug' },
      settings: { alwaysConfirmVoice: false, autoListen: false, overviewHidden: ['t-hide'], overviewPinned: ['t-done', 't-done-seen', 't-fail-seen'] },
    });

    // Default activeOnly keeps only waiting / running / unread-done / unread-failed — even pinned read/idle items drop out.
    const model = buildFloatingModel(snap, now);
    expect(model.summary).toEqual({ waiting: 1, running: 1, failed: 1, doneUnread: 1, total: 4 });
    expect(model.rows.map((r) => r.id)).not.toContain('t-hide');
    expect(model.rows.map((r) => r.id)).not.toContain('t-done-seen');
    expect(model.rows.map((r) => r.id)).not.toContain('t-fail-seen');
    const waitRow = model.rows.find((r) => r.id === 't-wait')!;
    expect(waitRow.approval).toEqual({
      attentionId: 'a-1',
      headline: 'Allow git status',
      allowValue: 'allow',
      denyValue: 'deny',
      highRisk: false,
    });
    const runRow = model.rows.find((r) => r.id === 't-run')!;
    expect(runRow.name).toBe('Run test suite');
    expect(runRow.subtitle).toBe('Running vitest');
    expect(runRow.runningSubtasks).toBe(1);
    const doneRow = model.rows.find((r) => r.id === 't-done')!;
    expect(doneRow.name).toBe('Parser cleanup');
    expect(doneRow.pinned).toBe(true);
    expect(doneRow.subtitle).toBe('Fixed parser bug');
    const failRow = model.rows.find((r) => r.id === 't-fail')!;
    expect(failRow.name).toBe('小王');
  });

  it('shows only team leads (excluding unpinned team members) and mirrors Overview pin + custom order 1:1', () => {
    const lead = makeTask({ taskId: 't-lead', alias: '队长', name: 'Pretraining Lead', title: 'Pretraining Lead', status: 'running' });
    const worker = makeTask({ taskId: 't-w1', alias: '成员1', name: 'Ablation A', title: 'Ablation A', status: 'waiting_for_user' });
    const worker2 = makeTask({ taskId: 't-w2', alias: '成员2', name: 'Ablation B', title: 'Ablation B', status: 'running' });
    const solo = makeTask({ taskId: 't-solo', alias: '独立', name: 'Fix auth bug', title: 'Fix auth bug', status: 'done', unread: false });
    const req: AttentionItem = {
      id: 'a-team',
      taskId: 't-w1',
      kind: 'approval',
      state: 'open',
      headline: 'Run training script',
      details: 'python train.py',
      highRisk: true,
      options: [
        { id: 'allow', label: 'Allow', kind: 'allow_once' },
        { id: 'deny', label: 'Deny', kind: 'reject_once' },
      ],
      createdAt: '2026-12-28T07:59:00.000Z',
    };
    const snap = makeSnapshot({
      tasks: [lead, worker, worker2, solo],
      attention: [req],
      research: [{ id: 'p-1', projectId: 'p-1', title: 'Pretraining', taskIds: ['t-lead', 't-w1', 't-w2'], leadTaskId: 't-lead', color: 0, updatedAt: '2026-12-28T07:59:00.000Z' }],
      settings: { alwaysConfirmVoice: false, autoListen: false, overviewPinned: ['t-solo'], overviewOrder: ['t-solo', 't-lead'] },
    });

    // Unpinned team members (t-w1, t-w2) stay out; team lead & Overview-pinned solo appear in exact Overview order.
    const model = buildFloatingModel(snap, now, { activeOnly: false });
    expect(model.rows.map((r) => r.id)).toEqual(['t-solo', 't-lead']);
    expect(model.rows[1].isTeamLead).toBe(true);
    expect(model.summary).toEqual({ waiting: 0, running: 1, failed: 0, doneUnread: 0, total: 2 });

    // If user explicitly pins a team member in Overview, it follows Overview pin & order into the floating window.
    const pinnedMemberSnap = makeSnapshot({
      ...snap,
      settings: { alwaysConfirmVoice: false, autoListen: false, overviewPinned: ['t-w2', 't-solo'], overviewOrder: ['t-w2', 't-lead', 't-solo'] },
    });
    const pinnedModel = buildFloatingModel(pinnedMemberSnap, now, { activeOnly: false });
    expect(pinnedModel.rows.map((r) => r.id)).toEqual(['t-w2', 't-lead', 't-solo']);
  });

  it('magnetically snaps to screen edges and top-center notch, and anchors collapse/expand steadily', () => {
    const workArea = { x: 0, y: 25, width: 1440, height: 875 };
    // Near top-right snaps snugly with margin
    expect(snapFloatingBounds({ x: 1160, y: 30, width: 264, height: 160 }, workArea)).toEqual({ x: 1164, y: 35 });
    // Near top-center snaps directly under the notch/menu bar center
    expect(snapFloatingBounds({ x: 600, y: 32, width: 264, height: 160 }, workArea)).toEqual({ x: 588, y: 35 });
    // Near left edge snaps to left margin
    expect(snapFloatingBounds({ x: 4, y: 240, width: 264, height: 160 }, workArea)).toEqual({ x: 12, y: 240 });
    // Collapsing while parked at top-center stays center-anchored
    expect(anchorFloatingResize({ x: 588, y: 35, width: 264, height: 160 }, 140, 28, workArea)).toEqual({ x: 650, y: 35, width: 140, height: 28 });
    // Collapsing while parked at top-right stays right-anchored
    expect(anchorFloatingResize({ x: 1164, y: 35, width: 264, height: 160 }, 140, 28, workArea)).toEqual({ x: 1288, y: 35, width: 140, height: 28 });

    // Horizontal width resize from left edge pins right edge and enforces min/max width
    const start = { x: 1100, y: 35, width: 268, height: 160 };
    expect(resizeFloatingWidthFromEdge(start, 'left', -50, workArea)).toEqual({ x: 1050, y: 35, width: 318, height: 160 });
    expect(resizeFloatingWidthFromEdge(start, 'left', 200, workArea)).toEqual({ x: 1368 - FLOATING_MIN_WIDTH, y: 35, width: FLOATING_MIN_WIDTH, height: 160 });
    expect(resizeFloatingWidthFromEdge(start, 'left', -400, workArea)).toEqual({ x: 1368 - FLOATING_MAX_WIDTH, y: 35, width: FLOATING_MAX_WIDTH, height: 160 });
    // Horizontal width resize from right edge pins left edge and clamps to screen width
    const leftStart = { x: 12, y: 35, width: 268, height: 160 };
    expect(resizeFloatingWidthFromEdge(leftStart, 'right', 60, workArea)).toEqual({ x: 12, y: 35, width: 328, height: 160 });
    expect(resizeFloatingWidthFromEdge(leftStart, 'right', -200, workArea)).toEqual({ x: 12, y: 35, width: FLOATING_MIN_WIDTH, height: 160 });
  });

  it('automatically fires a desktop finish notification when a standalone agent completes its turn and honors per-task muting', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-flt-data-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'amw-flt-repo-'));
    temps.push(dataDir, repoDir);
    const fired: Array<{ kind: 'task' | 'research'; id: string; title: string; body: string; failed: boolean }> = [];
    const ws = new Workspace({
      dataDir,
      adapters: { mock: new MockAdapter(join(dataDir, 'mock-sessions'), 15) },
      onFinishNotify: (info) => fired.push(info),
    });
    try {
      const proj = await ws.addProject(repoDir, 'shop');
      const task = await ws.createTask({ projectId: proj.projectId, provider: 'mock', isolate: false, mockScript: 'work' });
      expect(fired).toHaveLength(0);

      // No manual right-click arming needed: completing a turn notifies automatically.
      await ws.send(task.taskId, 'Run task', 'text');
      const deadline = Date.now() + 4000;
      while (fired.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));

      expect(fired).toHaveLength(1);
      expect(fired[0]).toMatchObject({ kind: 'task', id: task.taskId, failed: false });

      // Muting this conversation suppresses subsequent turn-finish banners.
      ws.updateSettings({ notifications: { mutedTasks: [task.taskId] } });
      await ws.send(task.taskId, 'Run muted task', 'text');
      await new Promise((r) => setTimeout(r, 150));
      expect(fired).toHaveLength(1);
    } finally {
      await ws.shutdown();
    }
  });

  it('filters automatic finish notifications to standalone agents, team leads, and pinned members, honoring conversation & team mutes', () => {
    const lead = makeTask({ taskId: 't-lead', alias: '队长', status: 'done' });
    const member = makeTask({ taskId: 't-member', alias: '成员', status: 'done' });
    const pinnedMember = makeTask({ taskId: 't-pinned', alias: '置顶成员', status: 'done' });
    const solo = makeTask({ taskId: 't-solo', alias: '独立', status: 'done' });
    const snap = makeSnapshot({
      tasks: [lead, member, pinnedMember, solo],
      research: [{ id: 'team-1', projectId: 'p-1', title: 'Research Team', taskIds: ['t-lead', 't-member', 't-pinned'], leadTaskId: 't-lead', color: 0, updatedAt: '2026-12-28T07:59:00.000Z' }],
      settings: { alwaysConfirmVoice: false, autoListen: false, overviewPinned: ['t-pinned'] },
    });

    // Standalone agent, team lead, and Overview-pinned member notify; unpinned team member stays quiet.
    expect(shouldNotifyFinishForTask(snap, 't-solo')).toBe(true);
    expect(shouldNotifyFinishForTask(snap, 't-lead')).toBe(true);
    expect(shouldNotifyFinishForTask(snap, 't-pinned')).toBe(true);
    expect(shouldNotifyFinishForTask(snap, 't-member')).toBe(false);

    // Muting a team silences the lead and all members (even pinned ones), while leaving standalone agents active.
    const teamMuted = makeSnapshot({
      ...snap,
      settings: { ...snap.settings, notifications: { mutedResearch: ['team-1'] } },
    });
    expect(isNotificationMutedFor(teamMuted.settings, { taskId: 't-lead', researchId: 'team-1' })).toBe(true);
    expect(shouldNotifyFinishForTask(teamMuted, 't-lead')).toBe(false);
    expect(shouldNotifyFinishForTask(teamMuted, 't-pinned')).toBe(false);
    expect(shouldNotifyFinishForTask(teamMuted, 't-solo')).toBe(true);

    // Turning off notifyOnFinish globally stops all finish banners.
    const finishOff = makeSnapshot({
      ...snap,
      settings: { ...snap.settings, notifications: { notifyOnFinish: false } },
    });
    expect(shouldNotifyFinishForTask(finishOff, 't-solo')).toBe(false);
  });

  it('controls floating window visibility and system notification muting when the main window is focused', () => {
    // Floating window defaults to auto-hiding while the main window is focused.
    const defaultAuto = { floatingWindow: { autoShow: true } };
    expect(shouldHideFloatingWhenMainFocused(defaultAuto)).toBe(true);
    expect(shouldFloatingBeVisible(defaultAuto, { mainFocused: true, dismissedWhileAway: false, hasItems: true })).toBe(false);
    expect(shouldFloatingBeVisible(defaultAuto, { mainFocused: false, dismissedWhileAway: false, hasItems: true })).toBe(true);
    expect(shouldFloatingBeVisible(defaultAuto, { mainFocused: false, dismissedWhileAway: true, hasItems: true })).toBe(false);
    expect(shouldFloatingBeVisible(defaultAuto, { mainFocused: false, dismissedWhileAway: false, hasItems: false })).toBe(false);

    // Turning off hideWhenMainFocused keeps the floating card visible even while the main window is focused.
    const keepVisible = { floatingWindow: { autoShow: true, hideWhenMainFocused: false } };
    expect(shouldHideFloatingWhenMainFocused(keepVisible)).toBe(false);
    expect(shouldFloatingBeVisible(keepVisible, { mainFocused: true, dismissedWhileAway: false, hasItems: true })).toBe(true);
    expect(shouldFloatingBeVisible(keepVisible, { mainFocused: true, dismissedWhileAway: false, hasItems: false })).toBe(false);

    // System notifications default to enabled + muted when main window is focused.
    expect(shouldSendSystemNotification({}, true)).toBe(false);
    expect(shouldSendSystemNotification({}, false)).toBe(true);
    expect(shouldSendSystemNotification({ notifications: { enabled: false, muteWhenMainFocused: false } }, false)).toBe(false);
    expect(shouldSendSystemNotification({ notifications: { enabled: true, muteWhenMainFocused: false } }, true)).toBe(true);
  });

  it('triggers onAttentionNotify on approval requests and respects notifications.notifyOnAttention', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-notif-data-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'amw-notif-repo-'));
    temps.push(dataDir, repoDir);
    const notices: Array<{ taskId: string; kind: string; headline: string }> = [];
    const ws = new Workspace({
      dataDir,
      adapters: { mock: new MockAdapter(join(dataDir, 'mock-sessions'), 15) },
      onAttentionNotify: (info) => notices.push({ taskId: info.taskId, kind: info.kind, headline: info.headline }),
    });
    try {
      const proj = await ws.addProject(repoDir, 'shop');
      const task = await ws.createTask({ projectId: proj.projectId, provider: 'mock', isolate: false, mockScript: 'approval:rm -rf dist' });

      // Enabled by default: approval request fires an attention notification.
      await ws.send(task.taskId, 'Run risky step', 'text');
      const deadline = Date.now() + 4000;
      while (notices.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      expect(notices).toHaveLength(1);
      expect(notices[0].taskId).toBe(task.taskId);
      expect(notices[0].kind).toBe('approval');

      // Disabling notifyOnAttention silences automatic attention banners while preserving settings merge.
      ws.updateSettings({ notifications: { notifyOnAttention: false } });
      expect(ws.snapshot().settings.notifications?.notifyOnAttention).toBe(false);
      const task2 = await ws.createTask({ projectId: proj.projectId, provider: 'mock', isolate: false, mockScript: 'approval:rm -rf dist' });
      await ws.send(task2.taskId, 'Run second risky step', 'text');
      await new Promise((r) => setTimeout(r, 150));
      expect(notices).toHaveLength(1);
    } finally {
      await ws.shutdown();
    }
  });
});

it('distinguishes panel controls from activation outside the panel on a secondary display', () => {
  const panel = { x: -420, y: 40, width: 300, height: 170 };
  expect(pointerInFloatingPanel(panel, { x: -170, y: 54 })).toBe(true);
  expect(pointerInFloatingPanel(panel, { x: -420, y: 40 })).toBe(true);
  expect(pointerInFloatingPanel(panel, { x: -120, y: 54 })).toBe(false);
  expect(pointerInFloatingPanel(panel, { x: -170, y: 210 })).toBe(false);
  expect(pointerInFloatingPanel(panel, { x: 200, y: 990 })).toBe(false);
});

it('honors floatingWindow.maxItems (clamped 2..6) after activeOnly filtering while keeping full summary counts', () => {
  const tasks: Task[] = [
    makeTask({ taskId: 't-idle', alias: 'Idle', name: 'Idle pinned', status: 'idle' }),
    makeTask({ taskId: 't-1', alias: 'A', name: 'Run 1', status: 'running' }),
    makeTask({ taskId: 't-2', alias: 'B', name: 'Run 2', status: 'running' }),
    makeTask({ taskId: 't-3', alias: 'C', name: 'Run 3', status: 'running' }),
  ];
  const snap = makeSnapshot({
    tasks,
    settings: {
      alwaysConfirmVoice: false,
      autoListen: false,
      overviewPinned: ['t-idle', 't-1', 't-2', 't-3'],
      floatingWindow: { autoShow: true, activeOnly: true, maxItems: 2 },
    },
  });
  const model = buildFloatingModel(snap, Date.parse('2026-12-28T10:05:00.000Z'));
  expect(model.rows.map((r) => r.taskId)).toEqual(['t-1', 't-2']);
  expect(model.summary).toMatchObject({ running: 3, total: 3 });
});

it('round-trips floating card and stage window rects without drifting card size', () => {
  const card = { x: 1160, y: 35, width: 268, height: 176 };
  const win = floatingCardToWinRect(card);
  expect(win).toEqual({
    x: card.x - FLOATING_STAGE_PAD_X,
    y: card.y - FLOATING_STAGE_PAD_TOP,
    width: card.width + FLOATING_STAGE_W,
    height: card.height + FLOATING_STAGE_H,
  });
  expect(floatingWinToCardRect(win)).toEqual(card);
});
