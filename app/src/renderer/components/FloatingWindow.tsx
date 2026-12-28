import { useEffect, useMemo, useRef, useState } from 'react';
import { buildFloatingModel, type FloatingRow } from '../../shared/floating';
import { call } from '../api';
import { setLanguage, t } from '../i18n';
import { timeAgo, useTick, useWorkspace } from '../state';
import { useThemeHost } from '../theme-host';
import { Icon } from './bits';

const DEFAULT_WIDTH = 276;
const PILL_HEIGHT = 36;
const HEADER_HEIGHT = 32;
const ROW_HEIGHT = 44;
const EMPTY_HEIGHT = 50;
const MAX_EXPANDED_HEIGHT = 338;

/**
 * Compact always-on-top mini overview HUD window (`?window=floating`).
 * Keeps active agents' progress and pending approvals visible in a small corner while you work in other apps.
 */
export function FloatingWindow() {
  const snapshot = useWorkspace();
  const now = useTick(15_000);
  const [busyApproval, setBusyApproval] = useState<string | null>(null);

  useThemeHost(false, !!snapshot);
  if (snapshot) setLanguage(snapshot.settings.language === 'zh' ? 'zh' : 'en');

  // Make the frameless transparent BrowserWindow show crisp rounded corners without an outer solid page backdrop.
  useEffect(() => {
    document.documentElement.classList.add('floating-mode');
    document.body.classList.add('floating-mode');
    return () => {
      document.documentElement.classList.remove('floating-mode');
      document.body.classList.remove('floating-mode');
    };
  }, []);

  const pref = snapshot?.settings.floatingWindow;
  const compact = !!pref?.compact;
  const activeOnly = !!pref?.activeOnly;
  const autoShow = !!pref?.autoShow;
  const savedWidth = Math.min(400, Math.max(236, pref?.width ?? DEFAULT_WIDTH));

  const model = useMemo(
    () => (snapshot ? buildFloatingModel(snapshot, now, { activeOnly, limit: 12 }) : { summary: { waiting: 0, running: 0, failed: 0, doneUnread: 0, total: 0 }, rows: [] }),
    [snapshot, now, activeOnly],
  );

  // Auto-fit window height to compact pill or exact row count (capped so it stays small on top of other apps).
  const lastSize = useRef('');
  useEffect(() => {
    if (!snapshot) return;
    const { waiting, running, failed, doneUnread } = model.summary;
    const activeChips = [waiting, failed, running, doneUnread].filter((n) => n > 0).length;
    const targetW = compact ? Math.max(180, Math.min(272, 92 + Math.max(1, activeChips) * 44)) : savedWidth;
    const contentH = model.rows.length ? model.rows.length * ROW_HEIGHT : EMPTY_HEIGHT;
    const targetH = compact ? PILL_HEIGHT : Math.min(MAX_EXPANDED_HEIGHT, HEADER_HEIGHT + contentH + 10);
    const sig = `${compact ? 'p' : 'l'}:${targetW}x${targetH}`;
    if (sig === lastSize.current) return;
    lastSize.current = sig;
    void call('floating:resize', { width: targetW, height: targetH }).catch(() => {});
  }, [snapshot, compact, savedWidth, model.rows.length, model.summary]);

  const updatePref = (patch: Partial<NonNullable<typeof pref>>) => {
    void call('settings:update', { floatingWindow: patch }).catch(() => {});
  };

  const focusRow = (row: FloatingRow) => {
    if (row.kind === 'team' && row.researchId) {
      void call('floating:focusMain', { researchId: row.researchId, approvals: true }).catch(() => {});
    } else if (row.taskId) {
      void call('floating:focusMain', { taskId: row.taskId }).catch(() => {});
    }
  };

  const respondApproval = async (e: React.MouseEvent, attentionId: string, decision: string) => {
    e.stopPropagation();
    if (busyApproval) return;
    setBusyApproval(attentionId);
    try {
      await call('attention:respond', { attentionId, decision });
    } catch {
      /* snapshot will reflect any error or remaining request */
    } finally {
      setBusyApproval(null);
    }
  };

  const { waiting, running, failed, doneUnread } = model.summary;
  const urgent = waiting > 0 || failed > 0;

  if (compact) {
    return (
      <div className={`floating-shell floating-pill${urgent ? ' urgent' : ''}`} data-testid="floating-pill">
        <button
          type="button"
          className="floating-pill-main"
          onClick={() => updatePref({ compact: false })}
          title={t('Expand floating overview')}
          data-testid="floating-expand"
        >
          {waiting > 0 ? (
            <span className="floating-chip chip-waiting" title={t('Needs you')}>
              <span className="status status-waiting_for_user"><span className="dot" /></span>
              {waiting}
            </span>
          ) : null}
          {failed > 0 ? (
            <span className="floating-chip chip-failed" title={t('Failed')}>
              <span className="status status-failed"><span className="dot" /></span>
              {failed}
            </span>
          ) : null}
          {running > 0 ? (
            <span className="floating-chip chip-running" title={t('Working')}>
              <span className="status status-running"><span className="dot" /></span>
              {running}
            </span>
          ) : null}
          {doneUnread > 0 ? (
            <span className="floating-chip chip-done" title={t('Done')}>
              <span className="status status-done"><span className="dot" /></span>
              {doneUnread}
            </span>
          ) : null}
          {!waiting && !failed && !running && !doneUnread ? (
            <span className="floating-chip chip-idle">
              <span className="status status-idle"><span className="dot" /></span>
              <span>{t('All quiet')}</span>
            </span>
          ) : null}
        </button>
        <div className="floating-actions">
          <button
            type="button"
            className="floating-icon-btn"
            onClick={() => updatePref({ compact: false })}
            title={t('Expand floating overview')}
            aria-label={t('Expand floating overview')}
          >
            <Icon name="expand" size={11} />
          </button>
          <button
            type="button"
            className="floating-icon-btn"
            onClick={() => void call('floating:toggle', { open: false })}
            title={t('Hide floating window')}
            aria-label={t('Hide floating window')}
          >
            <Icon name="x" size={11} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`floating-shell floating-card${urgent ? ' urgent' : ''}`} data-testid="floating-window">
      <header className="floating-head" onDoubleClick={() => updatePref({ compact: true })}>
        <div className="floating-summary">
          {waiting > 0 ? (
            <span className="floating-chip chip-waiting" title={t('Needs you')}>
              <span className="status status-waiting_for_user"><span className="dot" /></span>
              {waiting}
            </span>
          ) : null}
          {failed > 0 ? (
            <span className="floating-chip chip-failed" title={t('Failed')}>
              <span className="status status-failed"><span className="dot" /></span>
              {failed}
            </span>
          ) : null}
          {running > 0 ? (
            <span className="floating-chip chip-running" title={t('Working')}>
              <span className="status status-running"><span className="dot" /></span>
              {running}
            </span>
          ) : null}
          {doneUnread > 0 ? (
            <span className="floating-chip chip-done" title={t('Done')}>
              <span className="status status-done"><span className="dot" /></span>
              {doneUnread}
            </span>
          ) : null}
          {!waiting && !failed && !running && !doneUnread ? (
            <span className="floating-title">{t('Mini overview')}</span>
          ) : null}
        </div>
        <div className="floating-actions">
          <button
            type="button"
            className={`floating-icon-btn${autoShow ? ' on' : ''}`}
            onClick={() => updatePref({ autoShow: !autoShow })}
            title={autoShow ? t('Auto-show when switching apps (on)') : t('Auto-show when switching apps')}
            aria-label={t('Auto-show when switching apps')}
            aria-pressed={autoShow}
            data-testid="floating-auto"
          >
            <Icon name="pip" size={12} />
          </button>
          <button
            type="button"
            className={`floating-icon-btn${activeOnly ? ' on' : ''}`}
            onClick={() => updatePref({ activeOnly: !activeOnly })}
            title={activeOnly ? t('Showing active & waiting only') : t('Show active & waiting only')}
            aria-label={t('Show active & waiting only')}
            aria-pressed={activeOnly}
            data-testid="floating-filter"
          >
            <Icon name="pulse" size={12} />
          </button>
          <button
            type="button"
            className="floating-icon-btn"
            onClick={() => void call('floating:focusMain', { settingsSection: 'floating' })}
            title={t('Floating window settings')}
            aria-label={t('Floating window settings')}
            data-testid="floating-settings"
          >
            <Icon name="gear" size={11} />
          </button>
          <button
            type="button"
            className="floating-icon-btn"
            onClick={() => updatePref({ compact: true })}
            title={t('Collapse to status bar')}
            aria-label={t('Collapse to status bar')}
            data-testid="floating-collapse"
          >
            <Icon name="collapse" size={11} />
          </button>
          <button
            type="button"
            className="floating-icon-btn"
            onClick={() => void call('floating:toggle', { open: false })}
            title={t('Hide floating window')}
            aria-label={t('Hide floating window')}
            data-testid="floating-close"
          >
            <Icon name="x" size={11} />
          </button>
        </div>
      </header>

      <div className="floating-list" role="list">
        {model.rows.length === 0 ? (
          <div className="floating-empty">
            <span>{activeOnly ? t('No active agents right now.') : t('No agents in overview.')}</span>
            <button
              type="button"
              className="floating-open-btn"
              onClick={() => void call('floating:focusMain', {})}
            >
              {t('Open workspace')}
            </button>
          </div>
        ) : (
          model.rows.map((row) => (
            <div
              key={row.id}
              role="listitem"
              className={`floating-row status-${row.dotStatus}`}
              onClick={() => focusRow(row)}
              title={`${row.name}${row.projectName ? ` · ${row.projectName}` : ''}${row.subtitle ? `\n${row.subtitle}` : ''}`}
              data-testid="floating-row"
            >
              <div className="floating-row-top">
                <span className={`status status-${row.dotStatus}`}>
                  <span className="dot" aria-hidden />
                </span>
                {row.kind === 'team' ? <Icon name="team" size={11} /> : null}
                <span className="floating-row-name truncate">{row.name}</span>
                {row.projectName ? <span className="floating-row-proj truncate">{row.projectName}</span> : null}
                {row.notifyOnFinish ? (
                  <span className="floating-row-bell" title={t('Will notify when turn finishes')}>
                    <Icon name="bell" size={10} />
                  </span>
                ) : null}
                {row.runningSubtasks ? (
                  <span className="floating-row-subcount" title={t('{n} sub-agents running', { n: row.runningSubtasks })}>
                    +{row.runningSubtasks}
                  </span>
                ) : null}
                {row.timeIso ? <span className="floating-row-time">{timeAgo(row.timeIso, now)}</span> : null}
              </div>
              <div className="floating-row-bottom">
                <span className={`floating-row-sub truncate${row.dotStatus === 'waiting_for_user' ? ' needs' : row.dotStatus === 'failed' ? ' risk' : ''}`}>
                  {row.subtitle || (row.dotStatus === 'running' ? t('Working') : row.dotStatus === 'done' ? t('Done') : t('Idle'))}
                </span>
                {row.approval && !row.approval.highRisk ? (
                  <span className="floating-row-approve">
                    <button
                      type="button"
                      className="floating-mini-act allow"
                      disabled={busyApproval === row.approval.attentionId}
                      title={t('Allow')}
                      aria-label={t('Allow')}
                      onClick={(e) => void respondApproval(e, row.approval!.attentionId, row.approval!.allowValue)}
                      data-testid="floating-approve"
                    >
                      <Icon name="check" size={10} />
                    </button>
                    <button
                      type="button"
                      className="floating-mini-act deny"
                      disabled={busyApproval === row.approval.attentionId}
                      title={t('Deny')}
                      aria-label={t('Deny')}
                      onClick={(e) => void respondApproval(e, row.approval!.attentionId, row.approval!.denyValue)}
                      data-testid="floating-deny"
                    >
                      <Icon name="x" size={10} />
                    </button>
                  </span>
                ) : row.pendingCount && row.pendingCount > 1 ? (
                  <span className="floating-pending-badge">{row.pendingCount}</span>
                ) : null}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
