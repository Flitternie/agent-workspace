import { useEffect, useMemo, useRef, useState } from 'react';
import { buildFloatingModel, type FloatingRow } from '../../shared/floating';
import { call } from '../api';
import { setLanguage, t } from '../i18n';
import { timeAgo, useTick, useWorkspace } from '../state';
import { useThemeHost } from '../theme-host';
import { Icon } from './bits';

const DEFAULT_WIDTH = 264;
const PILL_HEIGHT = 28;
const HEADER_HEIGHT = 28;
const ROW_HEIGHT = 40;
const EMPTY_HEIGHT = 44;
const PREFS_HEIGHT = 76;
const MAX_EXPANDED_HEIGHT = 312;

/**
 * Compact always-on-top mini overview card (`?window=floating`).
 * Clean, quiet, native-feeling status card with all its own preferences built right in.
 */
export function FloatingWindow() {
  const snapshot = useWorkspace();
  const now = useTick(15_000);
  const [busyApproval, setBusyApproval] = useState<string | null>(null);
  const [showPrefs, setShowPrefs] = useState(false);
  const [hovered, setHovered] = useState(false);
  const isMac = useMemo(() => new URLSearchParams(window.location.search).get('mac') === '1', []);

  useThemeHost(false, !!snapshot);
  if (snapshot) setLanguage(snapshot.settings.language === 'zh' ? 'zh' : 'en');

  useEffect(() => {
    document.documentElement.classList.add('floating-mode');
    document.body.classList.add('floating-mode');
    if (isMac) document.documentElement.classList.add('floating-mac');
    return () => {
      document.documentElement.classList.remove('floating-mode', 'floating-mac');
      document.body.classList.remove('floating-mode');
    };
  }, [isMac]);

  // Hover Clarity: smoothly brighten to ~98% while hovering so semi-transparent cards stay effortlessly readable;
  // pause while the inline settings drawer is open so dragging the opacity slider previews the real level live.
  useEffect(() => {
    void call('floating:hover', { hovered: hovered && !showPrefs }).catch(() => {});
  }, [hovered, showPrefs]);
  useEffect(() => {
    const clear = () => setHovered(false);
    document.addEventListener('mouseleave', clear);
    window.addEventListener('blur', clear);
    return () => {
      document.removeEventListener('mouseleave', clear);
      window.removeEventListener('blur', clear);
    };
  }, []);

  useEffect(() => {
    if (!showPrefs) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowPrefs(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showPrefs]);

  const pref = snapshot?.settings.floatingWindow;
  const compact = !!pref?.compact;
  const activeOnly = !!pref?.activeOnly;
  const opacityPct = Math.round((pref?.opacity ?? 0.95) * 100);
  const savedWidth = Math.min(380, Math.max(230, pref?.width ?? DEFAULT_WIDTH));

  const model = useMemo(
    () => (snapshot ? buildFloatingModel(snapshot, now, { activeOnly, limit: 12 }) : { summary: { waiting: 0, running: 0, failed: 0, doneUnread: 0, total: 0 }, rows: [] }),
    [snapshot, now, activeOnly],
  );

  // Auto-fit height tightly to pill, inline prefs, or exact row count (capped so it stays unobtrusive).
  const lastSize = useRef('');
  useEffect(() => {
    if (!snapshot) return;
    const { waiting, running, failed, doneUnread } = model.summary;
    const activeChips = [waiting, failed, running, doneUnread].filter((n) => n > 0).length;
    const targetW = compact ? Math.max(128, Math.min(220, 62 + Math.max(1, activeChips) * 34)) : savedWidth;
    const listH = model.rows.length ? model.rows.length * ROW_HEIGHT : EMPTY_HEIGHT;
    const targetH = compact
      ? PILL_HEIGHT
      : showPrefs
        ? Math.min(MAX_EXPANDED_HEIGHT, HEADER_HEIGHT + PREFS_HEIGHT + Math.min(listH, 160) + 12)
        : Math.min(MAX_EXPANDED_HEIGHT, HEADER_HEIGHT + listH + 10);
    const sig = `${compact ? 'p' : showPrefs ? 's' : 'l'}:${targetW}x${targetH}`;
    if (sig === lastSize.current) return;
    lastSize.current = sig;
    void call('floating:resize', { width: targetW, height: targetH }).catch(() => {});
  }, [snapshot, compact, showPrefs, savedWidth, model.rows.length, model.summary]);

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
      /* snapshot reflects remaining state */
    } finally {
      setBusyApproval(null);
    }
  };

  const { waiting, running, failed, doneUnread } = model.summary;
  const summaryDots = (
    <>
      {waiting > 0 ? (
        <span className="floating-chip" title={t('Needs you')}>
          <span className="status status-waiting_for_user"><span className="dot" /></span>
          <span>{waiting}</span>
        </span>
      ) : null}
      {failed > 0 ? (
        <span className="floating-chip" title={t('Failed')}>
          <span className="status status-failed"><span className="dot" /></span>
          <span>{failed}</span>
        </span>
      ) : null}
      {running > 0 ? (
        <span className="floating-chip" title={t('Working')}>
          <span className="status status-running"><span className="dot" /></span>
          <span>{running}</span>
        </span>
      ) : null}
      {doneUnread > 0 ? (
        <span className="floating-chip" title={t('Done')}>
          <span className="status status-done"><span className="dot" /></span>
          <span>{doneUnread}</span>
        </span>
      ) : null}
      {!waiting && !failed && !running && !doneUnread ? (
        <span className="floating-chip chip-idle">
          <span className="status status-idle"><span className="dot" /></span>
          <span>{t('All quiet')}</span>
        </span>
      ) : null}
    </>
  );

  if (compact) {
    return (
      <div
        className="floating-shell floating-pill"
        data-testid="floating-pill"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <div className="floating-pill-main">{summaryDots}</div>
        <div className="floating-actions">
          <button
            type="button"
            className="floating-icon-btn"
            onClick={() => updatePref({ compact: false })}
            title={t('Expand floating overview')}
            aria-label={t('Expand floating overview')}
            data-testid="floating-expand"
          >
            <Icon name="expand" size={10} />
          </button>
          <button
            type="button"
            className="floating-icon-btn floating-hover-action"
            onClick={() => void call('floating:toggle', { open: false })}
            title={t('Hide floating window')}
            aria-label={t('Hide floating window')}
          >
            <Icon name="x" size={10} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="floating-shell floating-card"
      data-testid="floating-window"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <header className="floating-head">
        <div className="floating-summary">{summaryDots}</div>
        <div className="floating-actions">
          <button
            type="button"
            className={`floating-icon-btn${showPrefs ? ' on' : ' floating-hover-action'}`}
            onClick={() => setShowPrefs((v) => !v)}
            title={t('Floating window settings')}
            aria-label={t('Floating window settings')}
            aria-expanded={showPrefs}
            data-testid="floating-settings"
          >
            <Icon name="gear" size={11} />
          </button>
          <button
            type="button"
            className="floating-icon-btn"
            onClick={() => (setShowPrefs(false), updatePref({ compact: true }))}
            title={t('Collapse to status bar')}
            aria-label={t('Collapse to status bar')}
            data-testid="floating-collapse"
          >
            <Icon name="collapse" size={10} />
          </button>
          <button
            type="button"
            className="floating-icon-btn"
            onClick={() => void call('floating:toggle', { open: false })}
            title={t('Hide floating window')}
            aria-label={t('Hide floating window')}
            data-testid="floating-close"
          >
            <Icon name="x" size={10} />
          </button>
        </div>
      </header>

      {showPrefs ? (
        <div className="floating-prefs" data-testid="floating-prefs">
          <div className="floating-pref-row">
            <label htmlFor="floating-opacity-slider" className="floating-pref-label">
              {t('Opacity')}
            </label>
            <input
              id="floating-opacity-slider"
              type="range"
              className="floating-opacity-slider"
              min={40}
              max={100}
              step={5}
              value={opacityPct}
              onChange={(e) => updatePref({ opacity: Number(e.target.value) / 100 })}
              data-testid="floating-opacity"
            />
            <span className="floating-opacity-val mono">{opacityPct}%</span>
          </div>
          <label className="floating-pref-toggle">
            <span>{t('Show active & waiting only')}</span>
            <input
              type="checkbox"
              role="switch"
              className="switch switch-sm"
              checked={activeOnly}
              onChange={(e) => updatePref({ activeOnly: e.target.checked })}
              data-testid="floating-filter"
            />
          </label>
        </div>
      ) : null}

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
                {row.kind === 'team' ? <Icon name="team" size={10} /> : null}
                <span className="floating-row-name truncate">{row.name}</span>
                {row.notifyOnFinish ? (
                  <span className="floating-row-bell" title={t('Will notify when turn finishes')}>
                    <Icon name="bell" size={9} />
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
                <span className="floating-row-sub truncate">
                  {row.subtitle || (row.projectName ? `${row.projectName} · ${row.dotStatus === 'running' ? t('Working') : row.dotStatus === 'done' ? t('Done') : t('Idle')}` : (row.dotStatus === 'running' ? t('Working') : row.dotStatus === 'done' ? t('Done') : t('Idle')))}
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
                      <Icon name="check" size={9} />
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
                      <Icon name="x" size={9} />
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
