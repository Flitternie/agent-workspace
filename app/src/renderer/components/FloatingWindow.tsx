import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { buildFloatingModel, clampFloatingMaxItems, FLOATING_DEFAULT_WIDTH, FLOATING_MAX_ITEMS, FLOATING_MAX_WIDTH, FLOATING_MIN_ITEMS, FLOATING_MIN_WIDTH, type FloatingRow } from '../../shared/floating';
import { call } from '../api';
import { setLanguage, t } from '../i18n';
import { timeAgo, useTick, useWorkspace } from '../state';
import { useThemeHost } from '../theme-host';
import { SkinErrorBoundary } from '../skins/SkinErrorBoundary';
import { Icon } from './bits';

const PILL_HEIGHT = 28;
const HEADER_HEIGHT = 28;
const ROW_HEIGHT = 40;
const EMPTY_HEIGHT = 44;
const PREFS_HEIGHT = 138;
const MAX_EXPANDED_HEIGHT = 312;
const MAX_ITEM_OPTIONS = Array.from({ length: FLOATING_MAX_ITEMS - FLOATING_MIN_ITEMS + 1 }, (_, i) => FLOATING_MIN_ITEMS + i);

/**
 * Compact always-on-top mini overview card (`?window=floating`).
 * Clean, quiet, native-feeling status card with all its own preferences built right in.
 */
export function FloatingWindow() {
  const snapshot = useWorkspace();
  const now = useTick(15_000);
  const [busyApproval, setBusyApproval] = useState<string | null>(null);
  const [showPrefs, setShowPrefs] = useState(false);
  const [adjustingOpacity, setAdjustingOpacity] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [resizingEdge, setResizingEdge] = useState<'left' | 'right' | null>(null);
  const [draggingMove, setDraggingMove] = useState(false);
  const isMac = useMemo(() => new URLSearchParams(window.location.search).get('mac') === '1', []);

  const { resolved, skinKey, onSkinCrash } = useThemeHost(false, !!snapshot);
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

  // Hover Clarity: stay bright/readable while hovered OR while Settings is open;
  // only show real translucency while actively dragging the opacity slider.
  useEffect(() => {
    if (draggingMove || resizingEdge) return;
    const bright = (hovered || showPrefs) && !adjustingOpacity;
    void call('floating:hover', { hovered: bright }).catch(() => {});
  }, [hovered, showPrefs, adjustingOpacity, draggingMove, resizingEdge]);
  useEffect(() => {
    if (!adjustingOpacity) return;
    const end = () => setAdjustingOpacity(false);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, [adjustingOpacity]);
  useEffect(() => {
    const onLeave = () => setHovered(false);
    const onBlur = () => {
      setHovered(false);
      setAdjustingOpacity(false);
      setShowPrefs(false);
    };
    document.addEventListener('mouseleave', onLeave);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('mouseleave', onLeave);
      window.removeEventListener('blur', onBlur);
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
  // Default true: floating HUD is the dynamic subset of Overview (running / waiting / unread done / unread failed).
  const activeOnly = pref?.activeOnly !== false;
  const maxItems = clampFloatingMaxItems(pref?.maxItems);
  const opacityPct = Math.round((pref?.opacity ?? 0.95) * 100);
  const opacityFillPct = Math.round(((opacityPct - 40) / 60) * 100);
  const savedWidth = Math.min(FLOATING_MAX_WIDTH, Math.max(FLOATING_MIN_WIDTH, pref?.width ?? FLOATING_DEFAULT_WIDTH));

  const model = useMemo(
    () => (snapshot ? buildFloatingModel(snapshot, now, { activeOnly, limit: maxItems }) : { summary: { waiting: 0, running: 0, failed: 0, doneUnread: 0, total: 0 }, rows: [] }),
    [snapshot, now, activeOnly, maxItems],
  );

  // Auto-fit height tightly to pill or row count (capped so it stays unobtrusive);
  // opening Settings replaces the body in place at the same card size (clamped only to a minimum height if tiny).
  const lastSize = useRef('');
  useEffect(() => {
    if (!snapshot || resizingEdge || draggingMove) return;
    const { waiting, running, failed, doneUnread } = model.summary;
    const activeChips = [waiting, failed, running, doneUnread].filter((n) => n > 0).length;
    const targetW = compact ? Math.max(128, Math.min(220, 62 + Math.max(1, activeChips) * 34)) : savedWidth;
    const listH = model.rows.length ? model.rows.length * ROW_HEIGHT : EMPTY_HEIGHT;
    const cardH = Math.min(MAX_EXPANDED_HEIGHT, HEADER_HEIGHT + listH + 10);
    const targetH = compact ? PILL_HEIGHT : showPrefs ? Math.max(cardH, HEADER_HEIGHT + PREFS_HEIGHT + 10) : cardH;
    const sig = `${compact ? 'p' : 'l'}:${targetW}x${targetH}`;
    if (sig === lastSize.current) return;
    lastSize.current = sig;
    void call('floating:resize', { width: targetW, height: targetH }).catch(() => {});
  }, [snapshot, compact, showPrefs, savedWidth, resizingEdge, draggingMove, model.rows.length, model.summary]);

  const startEdgeResize = (edge: 'left' | 'right') => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      target.setPointerCapture(pointerId);
    } catch {
      /* ignore */
    }
    let ended = false;
    let inFlight = false;
    let pendingMove = false;
    let raf = 0;
    setResizingEdge(edge);
    void call('floating:widthDrag', { phase: 'start', edge }).catch(() => {});
    const pumpMove = () => {
      if (ended || inFlight || !pendingMove) return;
      pendingMove = false;
      inFlight = true;
      void call('floating:widthDrag', { phase: 'move', edge })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
          if (!ended && pendingMove && !raf) raf = window.requestAnimationFrame(flushMove);
        });
    };
    const flushMove = () => {
      raf = 0;
      pumpMove();
    };
    const finish = (cancelled = false) => {
      if (ended) return;
      ended = true;
      pendingMove = false;
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
      target.removeEventListener('lostpointercapture', onCancel);
      try {
        target.releasePointerCapture(pointerId);
      } catch {
        /* ignore */
      }
      setResizingEdge(null);
      if (cancelled) {
        void call('floating:widthDrag', { phase: 'cancel', edge }).catch(() => {});
      } else {
        void call('floating:widthDrag', { phase: 'end', edge })
          .then((res) => {
            if (res?.width) lastSize.current = '';
          })
          .catch(() => {});
      }
    };
    const onUp = () => finish(false);
    const onCancel = () => finish(true);
    const onMove = (ev: PointerEvent) => {
      if (ended) return;
      if ((ev.buttons & 1) === 0) {
        finish(true);
        return;
      }
      pendingMove = true;
      if (!raf && !inFlight) raf = window.requestAnimationFrame(flushMove);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
    target.addEventListener('lostpointercapture', onCancel);
  };

  // Titlebar / pill pointer drag driven by main-process `screen.getCursorScreenPoint()` so double-clicking
  // the titlebar opens the main window reliably on macOS, while missed pointerups settle in place (never hover-drag).
  const startWindowDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    if ((e.target as Element | null)?.closest('button, input, label, .floating-resize-edge')) return;
    e.preventDefault();
    const target = e.currentTarget;
    const pointerId = e.pointerId;
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    let moved = false;
    let ended = false;
    let inFlight = false;
    let pendingMove = false;
    let raf = 0;
    void call('floating:moveDrag', { phase: 'start' }).catch(() => {});
    const pumpMove = () => {
      if (ended || inFlight || !pendingMove) return;
      pendingMove = false;
      inFlight = true;
      void call('floating:moveDrag', { phase: 'move' })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
          if (!ended && pendingMove && !raf) raf = window.requestAnimationFrame(flushMove);
        });
    };
    const flushMove = () => {
      raf = 0;
      pumpMove();
    };
    const finish = (mode: 'end' | 'settle') => {
      if (ended) return;
      ended = true;
      pendingMove = false;
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onSettle);
      window.removeEventListener('blur', onSettle);
      target.removeEventListener('lostpointercapture', onSettle);
      if (moved) {
        try {
          target.releasePointerCapture(pointerId);
        } catch {
          /* ignore */
        }
        setDraggingMove(false);
        void call('floating:moveDrag', { phase: mode }).catch(() => {});
      } else {
        void call('floating:moveDrag', { phase: 'cancel' }).catch(() => {});
      }
    };
    const onUp = () => finish('end');
    const onSettle = () => finish('settle');
    const onMove = (ev: PointerEvent) => {
      if (ended) return;
      if ((ev.buttons & 1) === 0) {
        // Button already released outside the panel: settle in place without moving toward the cursor.
        finish('settle');
        return;
      }
      if (!moved) {
        if (Math.hypot(ev.clientX - startClientX, ev.clientY - startClientY) < 4) return;
        moved = true;
        setDraggingMove(true);
        try {
          target.setPointerCapture(pointerId);
        } catch {
          /* ignore */
        }
      }
      pendingMove = true;
      if (!raf && !inFlight) raf = window.requestAnimationFrame(flushMove);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onSettle);
    window.addEventListener('blur', onSettle);
    target.addEventListener('lostpointercapture', onSettle);
  };

  const openMainFromBar = (e: React.MouseEvent<HTMLElement>) => {
    if ((e.target as Element | null)?.closest('button, input, label, .floating-resize-edge')) return;
    void call('floating:focusMain', {}).catch(() => {});
  };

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

  const CustomFloating = resolved.module.slots?.Floating;

  const defaultBody = compact ? (
      <div
        className={`floating-shell floating-pill${draggingMove ? ' dragging' : ''}`}
        data-testid="floating-pill"
        data-skin="floating"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onPointerDown={startWindowDrag}
        onDoubleClick={openMainFromBar}
      >
        <div className="floating-pill-main">{summaryDots}</div>
        <div className="floating-actions">
          <button
            type="button"
            className="floating-icon-btn"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              updatePref({ compact: false });
            }}
            title={t('Expand floating overview')}
            aria-label={t('Expand floating overview')}
            data-testid="floating-expand"
          >
            <Icon name="expand" size={10} />
          </button>
          <button
            type="button"
            className="floating-icon-btn floating-hover-action"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              void call('floating:toggle', { open: false });
            }}
            title={t('Hide floating window')}
            aria-label={t('Hide floating window')}
          >
            <Icon name="x" size={10} />
          </button>
        </div>
      </div>
  ) : (
    <div
      className={`floating-shell floating-card${resizingEdge ? ' resizing' : ''}${draggingMove ? ' dragging' : ''}`}
      data-testid="floating-window"
      data-skin="floating"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div
        className={`floating-resize-edge left${resizingEdge === 'left' ? ' active' : ''}`}
        onPointerDown={startEdgeResize('left')}
        aria-hidden
      />
      <div
        className={`floating-resize-edge right${resizingEdge === 'right' ? ' active' : ''}`}
        onPointerDown={startEdgeResize('right')}
        aria-hidden
      />
      <header className="floating-head" data-skin="floating-head" onPointerDown={startWindowDrag} onDoubleClick={openMainFromBar}>
        <div className="floating-summary">
          {showPrefs ? <span className="floating-prefs-heading">{t('Settings')}</span> : summaryDots}
        </div>
        <div className="floating-actions">
          <button
            type="button"
            className={`floating-icon-btn${showPrefs ? ' on' : ' floating-hover-action'}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setShowPrefs((v) => !v);
            }}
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
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setShowPrefs(false);
              updatePref({ compact: true });
            }}
            title={t('Collapse to status bar')}
            aria-label={t('Collapse to status bar')}
            data-testid="floating-collapse"
          >
            <Icon name="collapse" size={10} />
          </button>
          <button
            type="button"
            className="floating-icon-btn"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              void call('floating:toggle', { open: false });
            }}
            title={t('Hide floating window')}
            aria-label={t('Hide floating window')}
            data-testid="floating-close"
          >
            <Icon name="x" size={10} />
          </button>
        </div>
      </header>

      {showPrefs ? (
        <div className="floating-prefs" data-testid="floating-prefs" data-skin="floating-prefs">
          <div className="floating-pref-section floating-pref-slider-section">
            <div className="floating-pref-top">
              <label htmlFor="floating-opacity-slider" className="floating-pref-label">
                {t('Opacity')}
              </label>
              <span className="floating-opacity-val mono">{opacityPct}%</span>
            </div>
            <input
              id="floating-opacity-slider"
              type="range"
              className="floating-opacity-slider"
              min={40}
              max={100}
              step={5}
              value={opacityPct}
              style={{ ['--pct' as string]: `${opacityFillPct}%` } as CSSProperties}
              onPointerDown={() => setAdjustingOpacity(true)}
              onPointerUp={() => setAdjustingOpacity(false)}
              onPointerCancel={() => setAdjustingOpacity(false)}
              onBlur={() => setAdjustingOpacity(false)}
              onChange={(e) => updatePref({ opacity: Number(e.target.value) / 100 })}
              data-testid="floating-opacity"
            />
          </div>
          <div className="floating-pref-section floating-pref-row">
            <span className="floating-pref-label">{t('Max items')}</span>
            <div className="floating-seg" role="radiogroup" aria-label={t('Max items')} data-testid="floating-max-items">
              {MAX_ITEM_OPTIONS.map((n) => (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={maxItems === n}
                  className={`floating-seg-btn${maxItems === n ? ' on' : ''}`}
                  onClick={() => updatePref({ maxItems: n })}
                  data-testid={`floating-max-items-${n}`}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
          <label className="floating-pref-section floating-pref-toggle">
            <span className="floating-pref-label">{t('Show idle & read items')}</span>
            <input
              type="checkbox"
              role="switch"
              className="switch switch-sm"
              checked={!activeOnly}
              onChange={(e) => updatePref({ activeOnly: !e.target.checked })}
              data-testid="floating-filter"
            />
          </label>
        </div>
      ) : (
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
              onDoubleClick={() => focusRow(row)}
              title={`${row.name}${row.projectName ? ` · ${row.projectName}` : ''}${row.subtitle ? `\n${row.subtitle}` : ''}`}
              data-testid="floating-row"
              data-skin="floating-row"
            >
              <div className="floating-row-top">
                <span className={`status status-${row.dotStatus}`}>
                  <span className="dot" aria-hidden />
                </span>
                {row.kind === 'team' || row.isTeamLead ? <Icon name="team" size={10} /> : null}
                <span className="floating-row-name truncate">{row.name}</span>
                {row.runningSubtasks ? (
                  <span className="floating-row-subcount" title={t('{n} sub-agents running', { n: row.runningSubtasks })}>
                    +{row.runningSubtasks}
                  </span>
                ) : null}
                {row.timeIso ? <span className="floating-row-time" data-skin-slot="floating-time">{timeAgo(row.timeIso, now)}</span> : null}
              </div>
              <div className="floating-row-bottom" data-skin-slot="floating-subtitle">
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
                      onDoubleClick={(e) => e.stopPropagation()}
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
                      onDoubleClick={(e) => e.stopPropagation()}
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
      )}
    </div>
  );

  if (CustomFloating && snapshot) {
    return (
      <SkinErrorBoundary resetKey={skinKey} fallback={defaultBody} onCrash={onSkinCrash}>
        <div
          className={`floating-shell${compact ? ' floating-pill' : ' floating-card'}${resizingEdge ? ' resizing' : ''}${draggingMove ? ' dragging' : ''}`}
          data-testid={compact ? 'floating-pill' : 'floating-window'}
          data-skin="floating"
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          {!compact ? (
            <>
              <div className={`floating-resize-edge left${resizingEdge === 'left' ? ' active' : ''}`} onPointerDown={startEdgeResize('left')} aria-hidden />
              <div className={`floating-resize-edge right${resizingEdge === 'right' ? ' active' : ''}`} onPointerDown={startEdgeResize('right')} aria-hidden />
            </>
          ) : null}
          <CustomFloating
            snapshot={snapshot}
            model={model}
            now={now}
            compact={compact}
            activeOnly={activeOnly}
            opacityPct={opacityPct}
            showPrefs={showPrefs}
            onTogglePrefs={() => setShowPrefs((v) => !v)}
            onSetCompact={(v) => (setShowPrefs(false), updatePref({ compact: v }))}
            onSetActiveOnly={(v) => updatePref({ activeOnly: v })}
            onSetOpacity={(v) => updatePref({ opacity: v })}
            onFocusRow={focusRow}
            onOpenMain={() => void call('floating:focusMain', {}).catch(() => {})}
            onHide={() => void call('floating:toggle', { open: false }).catch(() => {})}
            onApprove={(attentionId, decision) => {
              void call('attention:respond', { attentionId, decision }).catch(() => {});
            }}
            onDragStart={startWindowDrag}
            onHeaderDoubleClick={openMainFromBar}
          />
        </div>
      </SkinErrorBoundary>
    );
  }

  return defaultBody;
}
