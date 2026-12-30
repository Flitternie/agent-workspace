import { memo, useRef, useState } from 'react';
import type { AttentionItem, Project, Task, TranscriptItem, WorkspaceSnapshot } from '../../shared/types';
import { call, errorText } from '../api';
import { timeAgo, useTaskActivity } from '../state';
import { diffStat } from '../../shared/content';
import { AttentionView } from './AttentionView';
import { DiffStat, KIND_ICON, PlanChecklist, touchedPaths } from './Content';
import { CardMonitors } from './Monitors';
import { Alias, Icon, isHostOffline, labelOf, liveSubtasks, ProviderTag, StatusDot, SubtaskDots, SubtaskThread } from './bits';
import { RetryNotice } from './Retry';
import { t } from '../i18n';
import { AGENT_DRAG, AttachmentStrip, mentionPath, removeFileCard, useAttachments, withFiles } from './Attachments';
import { agentMention, fileCards } from './Mentions';
import { mentionText } from '../../shared/file-match';
import { useDraft } from '../drafts';
import { menuAt, useContextMenu } from './ContextMenu';
import { agentMenuItems, EditableAgentName, isTaskNotificationMuted, type AgentField, RemoveAgentDialog, toggleTaskNotificationMute } from './AgentMenu';

/** Drag MIME type for reordering blocks inside the Overview grid. */
export const OVERVIEW_TILE_DRAG = 'application/x-amw-overview-tile';

/** One participant tile in the meeting-style Overview. */
export const AgentCard = memo(function AgentCard({
  task,
  project,
  items,
  activity: activityProp,
  onPreview,
  connected,
  tasks,
  flash,
  selected,
  pinned,
  onTogglePin,
  onRemoveFromOverview,
  dragging,
  pinDropTarget,
  onDragStartTile,
  onDragOverTile,
  onDropTile,
  onDragEndTile,
  onDragOverPinTarget,
  onDropSidebarAgent,
  onSelect,
  onOpen,
  onOpenSubtask,
  now,
  snapshot,
}: {
  task: Task;
  project?: Project;
  items: AttentionItem[];
  activity?: TranscriptItem[];
  /** Open this agent with a file it touched in the preview column. */
  onPreview?: (taskId: string, path: string, line?: number) => void;
  connected: boolean;
  /** Every agent (a new name must be unique). */
  tasks: Task[];
  flash: boolean;
  selected: boolean;
  pinned?: boolean;
  onTogglePin?: (taskId: string) => void;
  onRemoveFromOverview?: (taskId: string) => void;
  dragging?: boolean;
  pinDropTarget?: boolean;
  onDragStartTile?: (taskId: string) => void;
  onDragOverTile?: (taskId: string) => void;
  onDropTile?: () => void;
  onDragEndTile?: () => void;
  onDragOverPinTarget?: (taskId: string) => void;
  onDropSidebarAgent?: (agentId: string, targetId: string) => void;
  onSelect: (taskId: string) => void;
  onOpen: (taskId: string) => void;
  onOpenSubtask: (taskId: string, subtaskId: string) => void;
  now: number;
  /** For the remove confirmation and mute menu (whether its CLI's conversations can be continued here). */
  snapshot: Pick<WorkspaceSnapshot, 'capabilities' | 'monitors' | 'monitorReadings' | 'remoteHosts' | 'settings' | 'tasks'>;
}) {
  const liveActivity = useTaskActivity(activityProp ? null : task.taskId, 5);
  const activity = activityProp ?? liveActivity;
  const articleRef = useRef<HTMLElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // Sub-agents unfold inside the card, above its activity; folded by default.
  const [subOpen, setSubOpen] = useState(false);
  const menu = useContextMenu();
  const [renaming, setRenaming] = useState<AgentField | null>(null);
  const [removing, setRemoving] = useState(false);
  const urgent = items.filter((i) => i.kind !== 'completion');
  const report = items.find((i) => i.kind === 'completion');
  const needs = urgent.some((i) => i.kind === 'approval' || i.kind === 'question' || i.kind === 'signin');
  const highRisk = items.some((i) => i.highRisk);

  return (
    <article
      ref={articleRef}
      className={`tile status-${task.status}${needs ? ' needs' : ''}${highRisk ? ' high-risk' : ''}${flash ? ' flash' : ''}${selected ? ' selected' : ''}${pinned ? ' pinned' : ''}${dragging ? ' dragging' : ''}${pinDropTarget ? ' pin-drop-target' : ''}`}
      data-testid="agent-card"
      data-alias={task.alias}
      data-pinned={pinned ? 'true' : undefined}
      aria-selected={selected}
      title={selected ? t('Selected — messages without a name go here. Double-click to open.') : undefined}
      // Click selects (the voice/typed default target); double-click opens. Controls inside keep their own clicks.
      onClick={(e) => !isControl(e.target) && onSelect(task.taskId)}
      onDoubleClick={(e) => !isControl(e.target) && onOpen(task.taskId)}
      onContextMenu={(e) => {
        if (renaming) return;
        if (e.target instanceof Element && e.target.closest('input, textarea, a, [contenteditable]')) return;
        menu.open(
          menuAt(
            e,
            agentMenuItems(task, {
              onRename: setRenaming,
              onOpen: () => onOpen(task.taskId),
              onRemove: () => setRemoving(true),
              pinned,
              onTogglePin: onTogglePin ? () => onTogglePin(task.taskId) : undefined,
              onRemoveFromOverview: onRemoveFromOverview ? () => onRemoveFromOverview(task.taskId) : undefined,
              notificationsMuted: isTaskNotificationMuted(snapshot.settings, task.taskId),
              onToggleMute: () => void toggleTaskNotificationMute(snapshot, task.taskId).catch(() => {}),
            }),
          ),
        );
      }}
      onDragOver={(e) => {
        if (onDragOverTile && e.dataTransfer.types.includes(OVERVIEW_TILE_DRAG)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          onDragOverTile(task.taskId);
        } else if (onDropSidebarAgent && e.dataTransfer.types.includes(AGENT_DRAG) && !(e.target instanceof Element && e.target.closest('.tile-composer'))) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          onDragOverPinTarget?.(task.taskId);
        }
      }}
      onDrop={(e) => {
        if (onDropTile && e.dataTransfer.types.includes(OVERVIEW_TILE_DRAG)) {
          e.preventDefault();
          e.stopPropagation();
          onDropTile();
        } else if (onDropSidebarAgent && e.dataTransfer.types.includes(AGENT_DRAG) && !(e.target instanceof Element && e.target.closest('.tile-composer'))) {
          const agentId = e.dataTransfer.getData(AGENT_DRAG);
          if (agentId) {
            e.preventDefault();
            e.stopPropagation();
            onDropSidebarAgent(agentId, task.taskId);
          }
        }
      }}
    >
      <header
        className={`tile-head${onDragStartTile && !renaming ? ' tile-draggable' : ''}`}
        draggable={!renaming && !!onDragStartTile}
        onDragStart={(e) => {
          if (!onDragStartTile || renaming || isControl(e.target)) {
            e.preventDefault();
            return;
          }
          e.dataTransfer.setData(OVERVIEW_TILE_DRAG, task.taskId);
          e.dataTransfer.effectAllowed = 'move';
          if (articleRef.current) {
            e.dataTransfer.setDragImage(articleRef.current, Math.min(56, Math.round(articleRef.current.offsetWidth / 2)), 28);
          }
          onDragStartTile(task.taskId);
        }}
        onDragEnd={() => onDragEndTile?.()}
      >
        {onDragStartTile ? (
          <span className="tile-grip" title={t('Drag to reorder')} aria-hidden>
            <Icon name="grip" size={13} />
          </span>
        ) : null}
        <Alias alias={task.alias} size="md" />
        <div className="tile-ident">
          <div className="tile-name">
            <EditableAgentName task={task} tasks={tasks} editing={renaming} onDone={() => setRenaming(null)} />
            <ProviderTag provider={task.provider} />
          </div>
          {/* The original task, unless the label already says it (a label taken from the title). */}
          {sameText(task.title, labelOf(task)) ? null : (
            <div className="tile-title truncate" title={task.title}>
              {task.title}
            </div>
          )}
        </div>
        <SubtaskDots subtasks={liveSubtasks(task)} open={subOpen} onToggle={() => setSubOpen((o) => !o)} />
        <StatusDot status={task.status} connected={connected} hostOffline={isHostOffline(task.host, snapshot.remoteHosts)} />
        {onTogglePin ? (
          <button
            type="button"
            className={`icon-btn tile-pin-btn${pinned ? ' on' : ''}`}
            aria-label={pinned ? t('Unpin from Overview') : t('Pin to Overview')}
            aria-pressed={!!pinned}
            title={pinned ? t('Pinned to Overview — click to unpin') : t('Pin to Overview')}
            data-testid="tile-pin-btn"
            onClick={(e) => {
              e.stopPropagation();
              onTogglePin(task.taskId);
            }}
          >
            <Icon name="pin" size={13} />
          </button>
        ) : null}
        <button className="icon-btn" aria-label={t('Open')} title={t('Open (⌘1–9)')} onClick={() => onOpen(task.taskId)}>
          <Icon name="expand" />
        </button>
        {menu.element}
      {removing ? <RemoveAgentDialog task={task} snapshot={snapshot} onClose={() => setRemoving(false)} /> : null}
      </header>
      <div className="tile-meta mono">
        <span className="truncate" title={task.host ? `${task.host}:${task.cwd}` : task.cwd}>
          <Icon name="folder" size={12} /> {task.host ? `${task.host}:` : ''}
          {project?.name ?? t('unknown project')}
        </span>
        {task.worktree ? (
          <span className="truncate" title={task.worktree.path}>
            <Icon name="branch" size={12} /> {task.worktree.branch}
          </span>
        ) : null}
        <span className="tile-updated">{timeAgo(task.updatedAt, now)}</span>
      </div>

      <div className="tile-body">
        {subOpen && liveSubtasks(task)?.length ? <SubtaskThread subtasks={liveSubtasks(task)!} now={now} max={4} heading onOpen={(id) => onOpenSubtask(task.taskId, id)} /> : null}
        {urgent.map((item) => (
          <AttentionView key={item.id} item={item} task={task} compact now={now} onReply={() => input.current?.focus()} />
        ))}

        <section className={`report${report ? ' report-new' : ''}`}>
          <div className="section-label">
            {report ? t('New report · {time}', { time: timeAgo(report.createdAt, now) }) : t('Latest')}
            {report ? (
              <button className="link small" onClick={() => void call('attention:dismiss', { attentionId: report.id })}>
                {t('Mark read')}
              </button>
            ) : null}
          </div>
          <div className="report-text" data-testid="card-summary">
            {/* Placeholder summaries from the backend have translations; agent reports pass through unchanged. */}
            {task.retry ? <RetryNotice retry={task.retry} /> : (task.summary && t(task.summary)) || <span className="muted">{t('No report yet.')}</span>}
          </div>
        </section>

        {task.plan ? <PlanChecklist plan={task.plan} compact /> : null}
        <CardMonitors task={task} snapshot={snapshot} onOpen={() => onOpen(task.taskId)} />

        {activity.length ? (
          <section>
            <div className="section-label">{t('Activity')}</div>
            <ul className="activity">
              {activity.map((a) => {
                const diffs = (a.tool?.content ?? []).flatMap((c) => (c.type === 'diff' ? [c.diff] : []));
                const stat = diffs.length ? diffStat(diffs) : undefined;
                return (
                  <li key={a.id} className={`step step-${a.role}${a.toolStatus ? ` tool-${a.toolStatus}` : ''}`}>
                    {a.tool ? (
                      <span className="step-icon">
                        <Icon name={KIND_ICON[a.tool.kind]} size={12} />
                      </span>
                    ) : (
                      <span className="step-dot" aria-hidden />
                    )}
                    {(() => {
                      const file = onPreview ? touchedPaths(a)[0] : undefined;
                      if (!file) return <span className="step-text truncate">{stepText(a)}</span>;
                      const line = a.tool?.locations.find((l) => l.path === file)?.line;
                      return (
                        <button
                          className="step-text truncate link-step"
                          title={t('Preview {name}', { name: file })}
                          data-testid="card-preview-file"
                          onClick={(e) => {
                            e.stopPropagation();
                            onPreview?.(task.taskId, file, line);
                          }}
                        >
                          {stepText(a)}
                        </button>
                      );
                    })()}
                    {stat ? <DiffStat added={stat.added} removed={stat.removed} /> : <span className="step-time">{timeAgo(a.createdAt, now)}</span>}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
      </div>

      <TileComposer task={task} inputRef={input} />
    </article>
  );
});

/** Isolated composer for Overview tiles so typing never re-renders the whole AgentCard body. */
const TileComposer = memo(function TileComposer({ task, inputRef }: { task: Task; inputRef: React.RefObject<HTMLTextAreaElement | null> }) {
  const [draft, setDraft] = useDraft(task.taskId);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  const attach = useAttachments(
    (files, add) => fileCards(task.taskId, task.host, files, add),
    task.taskId,
    async (other) => {
      const text = await agentMention(task.taskId, other);
      setDraft((d) => (d && !/\s$/.test(d) ? `${d} ` : d) + text);
    },
    (path, dir) => {
      const text = mentionText({ path: mentionPath(path, task.cwd, dir), dir });
      setDraft((d) => (d && !/\s$/.test(d) ? `${d} ` : d) + text);
    },
  );
  const send = async (interrupt = false) => {
    const text = withFiles(draft.trim(), attach.files);
    const images = attach.refs;
    if ((!text && !images.length) || sending || attach.busy) return;
    setError('');
    setSending(true);
    const r = await call('task:send', { taskId: task.taskId, text, via: 'card', interrupt, ...(images.length ? { images } : {}) }).catch((e) => ({ ok: false, error: errorText(e) }));
    setSending(false);
    if (r.ok) {
      setDraft('');
      attach.clear();
    } else setError(r.error ?? t('Not delivered'));
  };

  return (
    <>
      <footer className={`tile-composer${attach.dragging ? ' dropping' : ''}${attach.items.length || attach.files.length || attach.busy ? ' has-images' : ''}`} {...attach.dropProps}>
        <AttachmentStrip items={attach.items} files={attach.files} busy={attach.busy} onRemove={attach.remove} onRemoveFile={(path) => removeFileCard(task.taskId, attach.removeFile(path))} />
        <textarea
          ref={inputRef}
          className="composer-input"
          rows={1}
          value={draft}
          aria-label={t('Message {alias}', { alias: task.alias })}
          placeholder={task.status === 'running' ? t('Add to {alias}’s work… (⌘↵ stops it first)', { alias: task.alias }) : t('Message {alias}…', { alias: task.alias })}
          onChange={(e) => setDraft(e.target.value)}
          onPaste={attach.onPaste}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(e.metaKey || e.ctrlKey); // ⌘Enter stops the current turn first
            }
            if (e.key === 'Escape') e.currentTarget.blur();
          }}
        />
        <button className="send-btn" aria-label={t('Send to {alias}', { alias: task.alias })} disabled={(!draft.trim() && !attach.items.length && !attach.files.length) || sending || attach.busy} onClick={() => void send()}>
          <Icon name="send" />
        </button>
      </footer>
      {error || attach.error ? <div className="error-text tile-error">{error || attach.error}</div> : null}
    </>
  );
});

function isControl(target: EventTarget): boolean {
  return target instanceof Element && !!target.closest('button, a, textarea, input, select, details, summary, [role="radio"]');
}

function stepText(a: TranscriptItem): string {
  const first = a.text.replace(/```[\s\S]*?```/g, ' ').replace(/\s+/g, ' ').trim();
  if (a.role === 'tool') {
    const state = a.toolStatus === 'awaiting_approval' ? 'needs approval' : a.toolStatus === 'declined' || a.toolStatus === 'failed' ? a.toolStatus : '';
    return `${a.tool?.title || a.toolLabel || t('Tool')}${state ? ` — ${t(state)}` : ''}`;
  }
  if (a.role === 'thought') return `${t('Thinking')}: ${first}`;
  if (a.role === 'plan') return `${t('Proposed a plan')}: ${first}`;
  if (a.role === 'user') {
    const images = a.images?.length ? (a.images.length === 1 ? t('[image]') : t('[{n} images]', { n: a.images.length })) : '';
    return `${a.via === 'main' ? t('Coordinator') : a.via === 'agent' ? t('Another agent') : t('You')}${a.via === 'voice' ? ` (${t('voice')})` : ''}: ${[images, first].filter(Boolean).join(' ')}`;
  }
  return first;
}

/** "Fix the login redirect" and its shortened label "Fix the login…" say the same thing. */
function sameText(title: string, label: string): boolean {
  const norm = (x: string) => x.replace(/…$/, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const a = norm(title);
  const b = norm(label);
  return !!b && (a === b || a.startsWith(b) || a.replace(/^(请|帮我|麻烦|帮忙|please|can you|could you)\s*/i, '').startsWith(b));
}
