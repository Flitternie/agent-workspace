import { useEffect, useState } from 'react';
import { ALIAS_PROBLEM_TEXT, aliasProblem } from '../../shared/agent-name';
import type { Settings, Task, WorkspaceSnapshot } from '../../shared/types';
import { call } from '../api';
import { t } from '../i18n';
import { InlineEdit, type MenuItem } from './ContextMenu';
import { ConfirmDialog } from './Dialogs';
import { AgentName, isMainAgent, labelOf } from './bits';

/** Which of an agent's names is being edited in place. */
export type AgentField = 'alias' | 'name';

export function isOverviewPinned(settings: Pick<Settings, 'overviewPinned'> | undefined, taskId: string): boolean {
  return !!settings?.overviewPinned?.includes(taskId);
}

export function isOverviewHidden(settings: Pick<Settings, 'overviewHidden'> | undefined, taskId: string): boolean {
  return !!settings?.overviewHidden?.includes(taskId);
}

export function isTaskNotificationMuted(settings: Pick<Settings, 'notifications'> | undefined, taskId: string): boolean {
  return !!settings?.notifications?.mutedTasks?.includes(taskId);
}

export function isResearchNotificationMuted(settings: Pick<Settings, 'notifications'> | undefined, researchId: string): boolean {
  return !!settings?.notifications?.mutedResearch?.includes(researchId);
}

/** Mute or unmute desktop notification banners for a single conversation (pruning stale IDs). */
export async function toggleTaskNotificationMute(
  snapshot: Pick<WorkspaceSnapshot, 'settings' | 'tasks'>,
  taskId: string,
  mute?: boolean,
): Promise<void> {
  const live = new Set(snapshot.tasks.map((x) => x.taskId));
  const cur = (snapshot.settings.notifications?.mutedTasks ?? []).filter((id) => live.has(id));
  const want = mute ?? !cur.includes(taskId);
  const next = want ? (cur.includes(taskId) ? cur : [...cur, taskId]) : cur.filter((id) => id !== taskId);
  await call('settings:update', { notifications: { mutedTasks: next } });
}

/** Mute or unmute desktop notification banners for an entire research team (lead + members). */
export async function toggleResearchNotificationMute(
  snapshot: Pick<WorkspaceSnapshot, 'settings' | 'research'>,
  researchId: string,
  mute?: boolean,
): Promise<void> {
  const live = new Set(snapshot.research.map((x) => x.id));
  const cur = (snapshot.settings.notifications?.mutedResearch ?? []).filter((id) => live.has(id));
  const want = mute ?? !cur.includes(researchId);
  const next = want ? (cur.includes(researchId) ? cur : [...cur, researchId]) : cur.filter((id) => id !== researchId);
  await call('settings:update', { notifications: { mutedResearch: next } });
}

/** Pin or unpin an agent in the Overview, pruning stale IDs, un-hiding and unarchiving if explicitly pinned. */
export async function toggleOverviewPin(
  snapshot: Pick<WorkspaceSnapshot, 'settings' | 'tasks'>,
  taskId: string,
  pin?: boolean,
): Promise<void> {
  const live = new Set(snapshot.tasks.map((x) => x.taskId));
  const curPinned = (snapshot.settings.overviewPinned ?? []).filter((id) => live.has(id));
  const curHidden = (snapshot.settings.overviewHidden ?? []).filter((id) => live.has(id));
  const want = pin ?? !curPinned.includes(taskId);
  const nextPinned = want ? (curPinned.includes(taskId) ? curPinned : [...curPinned, taskId]) : curPinned.filter((id) => id !== taskId);
  const nextHidden = want ? curHidden.filter((id) => id !== taskId) : curHidden;
  if (want && snapshot.tasks.find((x) => x.taskId === taskId)?.setAside) {
    await call('task:setAside', { taskId, on: false }).catch(() => {});
  }
  await call('settings:update', {
    overviewPinned: nextPinned,
    ...(want && nextHidden.length !== curHidden.length ? { overviewHidden: nextHidden } : {}),
  });
}

/**
 * Removes an agent from the Overview without deleting or archiving it.
 * Clears any pin/custom order for it and records it in `overviewHidden` until restored or pinned again.
 */
export async function removeFromOverview(
  snapshot: Pick<WorkspaceSnapshot, 'settings' | 'tasks'>,
  taskId: string,
): Promise<void> {
  const live = new Set(snapshot.tasks.map((x) => x.taskId));
  const curPinned = (snapshot.settings.overviewPinned ?? []).filter((id) => live.has(id) && id !== taskId);
  const curOrder = (snapshot.settings.overviewOrder ?? []).filter((id) => live.has(id) && id !== taskId);
  const curHidden = (snapshot.settings.overviewHidden ?? []).filter((id) => live.has(id));
  const nextHidden = curHidden.includes(taskId) ? curHidden : [...curHidden, taskId];
  await call('settings:update', {
    overviewPinned: curPinned,
    overviewOrder: curOrder,
    overviewHidden: nextHidden,
  });
}

/** The renderer's check of a new agent name (the main process checks it again). */
export function aliasCheck(tasks: ReadonlyArray<Task>, taskId: string): (v: string) => string | null {
  return (v) => {
    const p = aliasProblem(v, tasks, taskId);
    return p ? t(ALIAS_PROBLEM_TEXT[p]) : null;
  };
}

export const saveAlias = (taskId: string, alias: string) => call('task:renameAgent', { taskId, alias });
export const saveTitle = (taskId: string, name: string) => call('task:rename', { taskId, name });

/** A saved conversation whose CLI can fork it: as itself (on this computer), or onto another CLI (here or on its host). */
export function canFork(snapshot: WorkspaceSnapshot, task: Task): boolean {
  if (isMainAgent(task)) return false;
  const c = snapshot.capabilities.find((x) => x.provider === task.provider);
  if (!snapshot.sessions.find((s) => s.localId === task.sessionLocalId)?.nativeSessionId) return false;
  if (!task.host) return !!(c?.fork || c?.forkElsewhere);
  // On a host: onto a CLI installed and signed in there (its own, or another).
  const there = snapshot.remoteHosts.find((h) => h.host === task.host)?.capabilities ?? [];
  return !!(c?.fork || c?.forkElsewhere) && there.some((x) => x.available && x.auth?.loggedIn !== false);
}

/**
 * The same items wherever an agent is right-clicked (sidebar row, Overview tile, its header).
 * `onRemove`: open the confirmation (RemoveAgentDialog).
 */
export function agentMenuItems(
  task: Task,
  opts: {
    onRename: (field: AgentField) => void;
    onOpen?: () => void;
    onFork?: () => void;
    onRemove?: () => void;
    pinned?: boolean;
    hiddenFromOverview?: boolean;
    onTogglePin?: () => void;
    onRemoveFromOverview?: () => void;
    notificationsMuted?: boolean;
    onToggleMute?: () => void;
  },
): Array<MenuItem | '-'> {
  if (isMainAgent(task)) return opts.onOpen ? [{ id: 'open', label: t('Open'), icon: 'expand', onSelect: opts.onOpen }] : [];
  const items: Array<MenuItem | '-'> = [];
  if (opts.onTogglePin || opts.onRemoveFromOverview || opts.onToggleMute) {
    if (opts.onToggleMute) {
      items.push({
        id: 'mute-notifications',
        label: opts.notificationsMuted ? t('Unmute notifications') : t('Mute notifications'),
        icon: opts.notificationsMuted ? 'bell' : 'bellOff',
        checked: !!opts.notificationsMuted,
        onSelect: opts.onToggleMute,
      });
    }
    if (opts.onTogglePin) {
      items.push({
        id: 'pin-overview',
        label: opts.pinned ? t('Unpin from Overview') : opts.hiddenFromOverview ? t('Show in Overview') : t('Pin to Overview'),
        icon: 'pin',
        onSelect: opts.onTogglePin,
      });
    }
    if (opts.onRemoveFromOverview) {
      items.push({
        id: 'remove-overview',
        label: t('Remove from Overview'),
        icon: 'x',
        onSelect: opts.onRemoveFromOverview,
      });
    }
    items.push('-');
  }
  items.push(
    { id: 'rename-agent', label: t('Rename agent…'), icon: 'pencil', onSelect: () => opts.onRename('alias') },
    { id: 'rename-title', label: t('Rename title…'), icon: 'note', onSelect: () => opts.onRename('name') },
  );
  // Fork, here or onto another CLI (the dialog asks which); after the turn under way.
  if (opts.onFork) items.push({ id: 'fork', label: t('Fork…'), icon: 'branch', onSelect: opts.onFork, disabled: task.status === 'running' || task.status === 'starting' });
  if (opts.onOpen) items.push({ id: 'open', label: t('Open'), icon: 'expand', onSelect: opts.onOpen });
  // Archived: in the sidebar's Archived section (under its project) until it needs you or is messaged.
  items.push('-', {
    id: 'archive',
    label: task.setAside ? t('Unarchive') : t('Archive'),
    icon: 'archive',
    onSelect: () => void call('task:setAside', { taskId: task.taskId, on: !task.setAside }).catch(() => {}),
  });
  if (opts.onRemove) items.push({ id: 'remove', label: t('Remove…'), icon: 'trash', danger: true, onSelect: opts.onRemove });
  return items;
}

/**
 * "Remove this agent?": stops it and takes it out of the workspace, to be continued later. Ticked, it is
 * deleted instead: its worktree and its saved conversation in the CLI go too.
 */
export function RemoveAgentDialog({ task, snapshot, onClose }: { task: Task; snapshot: Pick<WorkspaceSnapshot, 'capabilities'>; onClose: () => void }) {
  const [purge, setPurge] = useState(false);
  const [info, setInfo] = useState<{ canDelete: boolean; changes: number; commits: number } | null>(null);
  useEffect(() => {
    void call('task:removeInfo', { taskId: task.taskId }).then(setInfo, () => setInfo(null));
  }, [task.taskId]);
  const canContinue = snapshot.capabilities.find((c) => c.provider === task.provider)?.importHistory !== false;
  const lost = info ? [info.changes ? t('{n} uncommitted changes', { n: info.changes }) : '', info.commits ? t('{n} commits not in its base', { n: info.commits }) : ''].filter(Boolean) : [];
  return (
    <ConfirmDialog
      title={purge ? t('Delete {name}?', { name: task.alias }) : t('Remove {name}?', { name: task.alias })}
      message={purge ? t('Stops the agent and deletes it. This cannot be undone.') : canContinue ? t('Stops the agent and removes it from the workspace. Bring it back any time with Continue a session.') : t('Stops the agent and removes it from the workspace.')}
      confirmLabel={purge ? t('Delete') : t('Remove')}
      danger={purge}
      onConfirm={() => void call('task:remove', { taskId: task.taskId, ...(purge ? { purge: true } : {}) }).catch(() => {})}
      onClose={onClose}
    >
      {info?.canDelete ? (
        <label className={`confirm-option${purge ? ' on' : ''}`} data-testid="remove-purge">
          <input type="checkbox" role="switch" className="switch switch-sm switch-danger" checked={purge} onChange={(e) => setPurge(e.target.checked)} />
          <span className="confirm-option-text">
            <span>{task.worktree ? t('Also delete its worktree and saved conversation') : t('Also delete its saved conversation')}</span>
            {purge && lost.length ? <span className="confirm-warn">{t('Its worktree has {what}; they are deleted too.', { what: lost.join(t(' and ')) })}</span> : null}
          </span>
        </label>
      ) : null}
    </ConfirmDialog>
  );
}

/**
 * The agent's label and name ("合并发布 · 小陈"), one of them an input while it is renamed in place:
 * the other stays where it is.
 */
export function EditableAgentName({ task, tasks, editing, onDone }: { task: Task; tasks: ReadonlyArray<Task>; editing: AgentField | null; onDone: () => void }) {
  if (!editing || isMainAgent(task)) return <AgentName task={task} />;
  const label = labelOf(task);
  if (editing === 'alias')
    return (
      <>
        {label !== task.alias ? <span className="truncate">{label}</span> : null}
        <InlineEdit value={task.alias} label={t('Agent name')} testId="rename-agent-input" className="alias-edit" check={aliasCheck(tasks, task.taskId)} onSave={(v) => saveAlias(task.taskId, v)} onDone={onDone} />
      </>
    );
  return (
    <>
      <InlineEdit value={label === task.alias ? '' : label} label={t('Title')} testId="rename-title-input" className="title-edit" onSave={(v) => saveTitle(task.taskId, v)} onDone={onDone} />
      <span className="alias-tag">{task.alias}</span>
    </>
  );
}
