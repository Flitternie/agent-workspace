import { researchColor } from '../../shared/research';
import type { Task, WorkspaceSnapshot } from '../../shared/types';
import { t } from '../i18n';
import { Alias, displayName, Icon, STATUS_LABEL } from './bits';

interface ShellNavProps {
  snapshot: WorkspaceSnapshot;
  focusId: string | null;
  researchOpen: string | null;
  settingsOpen: boolean;
  needYou: number;
  onSelect: (taskId: string) => void;
  onOverview: () => void;
  onOpenResearch: (id: string) => void;
  onNewTask: () => void;
  onSettings: () => void;
}

function railDotStatus(task: Task): string {
  if (task.setAside && (task.status === 'done' || task.status === 'idle')) return 'idle';
  if (task.status === 'done' && !task.unread) return 'seen';
  return task.status;
}

/**
 * Slim 56px collapsed Icon Rail (`shell === 'rail'` when collapsed).
 * Sits cleanly below the 44px macOS traffic-light zone with zero vertical seam crossing the
 * window buttons, keeping Overview, Main agent, Research, active Agents (with live status dots),
 * New agent, and protected Settings one click away while the full sidebar is collapsed.
 */
export function IconRail({
  snapshot,
  focusId,
  researchOpen,
  settingsOpen,
  needYou,
  onExpand,
  onPeekEnter,
  onPeekLeave,
  onSelect,
  onOverview,
  onOpenResearch,
  onNewTask,
  onSettings,
}: ShellNavProps & { onExpand: () => void; onPeekEnter?: () => void; onPeekLeave?: () => void }) {
  const onOverviewPage = !focusId && !settingsOpen && !researchOpen;
  const researchTaskIds = new Set(snapshot.research.flatMap((r) => r.taskIds));
  const archivedProjects = new Set(snapshot.projects.filter((p) => p.archived).map((p) => p.projectId));
  const railTasks = snapshot.tasks.filter((task) => !researchTaskIds.has(task.taskId) && ((!task.setAside && !archivedProjects.has(task.projectId)) || task.taskId === focusId));
  return (
    <div className="shell-rail-col" data-testid="shell-rail">
      <div className="shell-rail-traffic drag" aria-hidden />
      <nav
        className="shell-railbar"
        aria-label={t('Workspace navigation')}
        onMouseEnter={onPeekEnter}
        onMouseLeave={onPeekLeave}
      >
        <button
          type="button"
          className="shell-rail-btn"
          onClick={onExpand}
          title={t('Toggle sidebar')}
          aria-label={t('Toggle sidebar')}
          aria-expanded={false}
          data-testid="rail-toggle-drawer"
        >
          <Icon name="sidebar" size={16} />
        </button>
        <button
          type="button"
          className={`shell-rail-btn${onOverviewPage ? ' active' : ''}`}
          onClick={onOverview}
          title={t('Overview (⌘0 / Esc)')}
          aria-label={t('Overview')}
          data-testid="rail-overview"
        >
          <Icon name="grid" size={16} />
          {needYou > 0 ? <span className="shell-rail-badge">{needYou}</span> : null}
        </button>
        {snapshot.main ? (
          <button
            type="button"
            className={`shell-rail-btn${focusId === snapshot.main.taskId && !settingsOpen ? ' active' : ''}`}
            onClick={() => onSelect(snapshot.main!.taskId)}
            title={t('Coordinator')}
            aria-label={t('Coordinator')}
            data-testid="rail-main"
          >
            <Icon name="spark" size={16} />
            <span className={`shell-rail-dot status status-${railDotStatus(snapshot.main)}`}>
              <span className="dot" />
            </span>
          </button>
        ) : null}

        <div className="shell-rail-sep" aria-hidden />

        <div className="shell-rail-agents" role="list" aria-label={t('Agents')}>
          {snapshot.research.map((r) => {
            const active = researchOpen === r.id && !settingsOpen;
            return (
              <button
                key={`r-${r.id}`}
                type="button"
                role="listitem"
                className={`shell-rail-btn shell-rail-research${active ? ' active' : ''}`}
                style={{ ['--rail-tint' as string]: researchColor(r) }}
                onClick={() => onOpenResearch(r.id)}
                title={`${r.title} · ${t('Team')}`}
                aria-label={r.title}
                data-testid={`rail-research-${r.id}`}
              >
                <Icon name="team" size={15} />
              </button>
            );
          })}
          {railTasks.map((task) => {
            const active = focusId === task.taskId && !settingsOpen;
            const status = railDotStatus(task);
            return (
              <button
                key={task.taskId}
                type="button"
                role="listitem"
                className={`shell-rail-btn shell-rail-agent${active ? ' active' : ''}`}
                onClick={() => onSelect(task.taskId)}
                title={`${displayName(task)} · ${t(STATUS_LABEL[task.status])}`}
                aria-label={displayName(task)}
                data-testid={`rail-agent-${task.taskId}`}
              >
                <Alias alias={task.alias} size="sm" />
                <span className={`shell-rail-dot status status-${status}`}>
                  <span className="dot" />
                </span>
              </button>
            );
          })}
          <button
            type="button"
            className="shell-rail-btn shell-rail-new"
            onClick={onNewTask}
            title={t('New agent')}
            aria-label={t('New agent')}
            data-testid="rail-new"
          >
            <Icon name="plus" size={16} />
          </button>
        </div>

        <div className="shell-rail-foot">
          <button
            type="button"
            className={`shell-rail-btn sidebar-settings${settingsOpen ? ' active' : ''}`}
            onClick={onSettings}
            title={t('Settings (⌘,)')}
            aria-label={t('Settings')}
            data-testid="open-settings"
            data-amw-protected=""
          >
            <Icon name="gear" size={16} />
          </button>
        </div>
      </nav>
    </div>
  );
}

/**
 * Full-width IDE / Workbench Top Tab Bar (`shell === 'tabs'`).
 * Clears macOS traffic lights cleanly, provides an Explorer Sidebar toggle (preserving 100%
 * of project tree / archive / right-click / sub-agent features), open session tabs with active
 * accent indicator, Resume session, New agent, and protected Settings.
 */
export function TopTabBar({
  snapshot,
  focusId,
  researchOpen,
  settingsOpen,
  needYou,
  explorerOpen,
  onToggleExplorer,
  onResume,
  onSelect,
  onOverview,
  onOpenResearch,
  onNewTask,
  onSettings,
}: ShellNavProps & { explorerOpen: boolean; onToggleExplorer: () => void; onResume: () => void }) {
  const onOverviewPage = !focusId && !settingsOpen && !researchOpen;
  const archivedProjects = new Set(snapshot.projects.filter((p) => p.archived).map((p) => p.projectId));
  const activeTasks = snapshot.tasks.filter((task) => (!task.setAside && !archivedProjects.has(task.projectId)) || task.taskId === focusId);
  return (
    <header className="shell-tabbar drag" data-testid="shell-tabs">
      <button
        type="button"
        className={`btn btn-icon shell-tabs-btn shell-tabs-explorer${explorerOpen ? ' active' : ''}`}
        onClick={onToggleExplorer}
        title={t('Toggle sidebar')}
        aria-label={t('Toggle sidebar')}
        aria-expanded={explorerOpen}
        data-testid="toggle-sidebar"
      >
        <Icon name="sidebar" size={14} />
      </button>
      <div className="shell-tabs-list" role="tablist" aria-label={t('Workspace tabs')}>
        <button
          type="button"
          role="tab"
          aria-selected={onOverviewPage}
          className={`shell-tab${onOverviewPage ? ' active' : ''}`}
          onClick={onOverview}
          data-testid="tab-overview"
        >
          <Icon name="grid" size={13} />
          <span>{t('Overview')}</span>
          {needYou > 0 ? <span className="count">{needYou}</span> : null}
        </button>
        {snapshot.main ? (
          <button
            type="button"
            role="tab"
            aria-selected={focusId === snapshot.main.taskId && !settingsOpen}
            className={`shell-tab${focusId === snapshot.main.taskId && !settingsOpen ? ' active' : ''}`}
            onClick={() => onSelect(snapshot.main!.taskId)}
            data-testid="tab-main"
          >
            <Icon name="spark" size={13} />
            <span>{t('Coordinator')}</span>
          </button>
        ) : null}
        {snapshot.research.map((r) => (
          <button
            key={`r-${r.id}`}
            type="button"
            role="tab"
            aria-selected={researchOpen === r.id && !settingsOpen}
            className={`shell-tab${researchOpen === r.id && !settingsOpen ? ' active' : ''}`}
            onClick={() => onOpenResearch(r.id)}
            title={r.title}
          >
            <Icon name="team" size={12} />
            <span className="truncate">{r.title}</span>
          </button>
        ))}
        {activeTasks.map((task) => {
          const active = focusId === task.taskId && !settingsOpen;
          return (
            <button
              key={task.taskId}
              type="button"
              role="tab"
              aria-selected={active}
              className={`shell-tab${active ? ' active' : ''}`}
              onClick={() => onSelect(task.taskId)}
              title={displayName(task)}
              data-testid={`tab-agent-${task.taskId}`}
            >
              <span className={`status status-${railDotStatus(task)}`}>
                <span className="dot" aria-label={t(STATUS_LABEL[task.status])} />
              </span>
              <span className="truncate">{displayName(task)}</span>
            </button>
          );
        })}
      </div>
      <div className="shell-tabs-actions">
        <button
          type="button"
          className="btn btn-icon shell-tabs-btn"
          onClick={onResume}
          title={t('Continue a session…')}
          aria-label={t('Continue a session…')}
          data-testid="tabs-resume"
        >
          <Icon name="history" size={14} />
        </button>
        <button
          type="button"
          className="btn btn-icon shell-tabs-btn"
          onClick={onNewTask}
          title={t('New agent')}
          aria-label={t('New agent')}
          data-testid="tabs-new-agent"
        >
          <Icon name="plus" size={14} />
        </button>
        <button
          type="button"
          className={`btn btn-icon shell-tabs-btn sidebar-settings${settingsOpen ? ' active' : ''}`}
          onClick={onSettings}
          title={t('Settings (⌘,)')}
          aria-label={t('Settings')}
          data-testid="open-settings"
          data-amw-protected=""
        >
          <Icon name="gear" size={14} />
        </button>
      </div>
    </header>
  );
}
