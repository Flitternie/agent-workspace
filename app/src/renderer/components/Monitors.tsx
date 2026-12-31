import { useEffect, useRef, useState } from 'react';
import type { Task, WorkspaceSnapshot } from '../../shared/types';
import { awaitingTeamLead, etaMs, isDone, mainRow, MONITOR_TEMPLATES, ratePerMin, type Monitor, type MonitorAlert, type MonitorReading, type MonitorRow, type MonitorView } from '../../shared/monitors';
import { call, errorText } from '../api';
import { t } from '../i18n';
import { timeAgo } from '../state';
import { Icon } from './bits';
import { Modal } from './Dialogs';
import { Select } from './Select';
import { useContextMenu } from './ContextMenu';
import { SidePanel, type SideFrame } from './SidePanel';

// Monitors in the UI: a reading drawn with the app's own few widgets (bars, numbers, a sparkline, text), so
// any command's output looks at home in every skin. Each belongs to an agent: one line each above its reply
// box, as cards in its side column; any of them can be pinned to the sidebar. The cards
// are one component in both places, laid out by the room they get (container queries), not by where they are.

const ALERT_LABEL: Record<MonitorAlert, string> = { done: 'Done', stalled: 'Stalled', failing: 'Failing', warn: 'Warning', error: 'Error' };
const alertTone = (a?: MonitorAlert) => (a === 'done' ? 'ok' : a === 'warn' || a === 'stalled' ? 'warn' : a ? 'bad' : '');

const fmt = (v: number) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString() : Number.isInteger(v) ? String(v) : v.toFixed(Math.abs(v) < 10 ? 2 : 1));

function duration(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 1) return t('under a minute');
  if (m < 60) return t('{n} min', { n: m });
  const h = Math.floor(m / 60);
  return h < 48 ? t('{h} h {m} min', { h, m: m % 60 }) : t('{d} days', { d: Math.round(h / 24) });
}

/** Rate and time left, from the main value's history ("210/min · ~3 h left"). */
function pace(view: MonitorView | undefined, history: Array<[number, number]>): string {
  // Only for one count heading for its total (a job's progress); a gauge's ups and downs are not a pace.
  if (view?.rows.length !== 1 || !mainRow(view)?.max) return '';
  const rate = ratePerMin(history);
  if (rate === undefined || isDone(view)) return '';
  const eta = etaMs(view, history);
  const unit = mainRow(view)?.unit;
  return [rate !== 0 ? t('{n}/min', { n: `${rate > 0 ? '' : '−'}${fmt(Math.abs(rate))}${unit ? ` ${unit}` : ''}` }) : '', eta ? t('~{time} left', { time: duration(eta) }) : ''].filter(Boolean).join(' · ');
}

function Bar({ row }: { row: MonitorRow & { value: number; max: number } }) {
  const pct = Math.max(0, Math.min(100, (row.value / row.max) * 100));
  return (
    <span className={`mon-bar${row.status ? ` st-${row.status}` : ''}`} aria-hidden>
      <span style={{ width: `${pct}%` }} />
    </span>
  );
}

function Sparkline({ history }: { history: Array<[number, number]> }) {
  const pts = history.slice(-60);
  if (pts.length < 3) return null;
  const vs = pts.map((p) => p[1]);
  const lo = Math.min(...vs);
  const hi = Math.max(...vs);
  const w = 120;
  const h = 24;
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${((i / (pts.length - 1)) * w).toFixed(1)},${(hi === lo ? h / 2 : h - 2 - ((p[1] - lo) / (hi - lo)) * (h - 4)).toFixed(1)}`).join(' ');
  return (
    <svg className="mon-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
      <path d={d} />
    </svg>
  );
}

function value(row: MonitorRow): string {
  if (typeof row.value !== 'number') return row.value;
  return `${fmt(row.value)}${row.max ? ` / ${fmt(row.max)}` : ''}${row.unit ? ` ${row.unit}` : ''}`;
}

/** A reading, in full: each row (a bar when it has a max), a sparkline of the main value, its text. */
export function MonitorReadingView({ reading, host }: { reading?: MonitorReading; host?: string }) {
  const view = reading?.view;
  if (!reading) return <div className="muted small">{t('Waiting for the first reading…')}</div>;
  if (reading.offline && !reading.view) return <div className="muted small">{t('Cannot reach {host} yet; trying again.', { host: host ?? '' })}</div>;
  const main = mainRow(view);
  const p = pace(view, reading.history);
  return (
    <div className="mon-reading">
      {view?.rows.map((r, i) => {
        const hasBar = typeof r.value === 'number' && !!r.max;
        const label = r.label ?? (view.rows.length === 1 ? '' : `#${i + 1}`);
        const val = value(r);
        return (
          <div key={i} className={`mon-row${hasBar ? ' has-bar' : ''}${r.status ? ` st-${r.status}` : ''}`}>
            {label ? (
              <span className="mon-label truncate" title={label}>
                {label}
              </span>
            ) : null}
            {hasBar ? <Bar row={r as MonitorRow & { value: number; max: number }} /> : null}
            <span className="mon-value" title={val}>
              {val}
            </span>
          </div>
        );
      })}
      {main && !main.max && view?.rows.length === 1 ? <Sparkline history={reading.history} /> : null}
      {p ? <div className="mon-pace muted small">{p}</div> : null}
      {view?.text ? <pre className="mon-text">{view.text}</pre> : null}
      {reading.error ? <div className="mon-error small">{t(reading.error)}</div> : null}
    </div>
  );
}

/** One line: title, the main bar or value, and its pace or alert. */
export function MonitorLine({ monitor, reading, onClick, showPace = true }: { monitor: Monitor; reading?: MonitorReading; onClick?: () => void; showPace?: boolean }) {
  const main = mainRow(reading?.view);
  const first = reading?.view?.rows[0];
  const tone = !monitor.approved ? 'warn' : alertTone(reading?.alert);
  const side = awaitingTeamLead(monitor) ? t('Waiting for team lead') : !monitor.approved ? t('Waiting for you') : monitor.paused ? t('Paused') : reading?.offline ? t('Disconnected') : reading?.alert ? t(ALERT_LABEL[reading.alert]) : showPace && reading ? pace(reading.view, reading.history) : '';
  const shown = main ?? first;
  return (
    <button className={`mon-line${tone ? ` tone-${tone}` : ''}${monitor.paused ? ' paused' : ''}`} onClick={onClick} title={`${monitor.title}\n$ ${monitor.command}`} data-testid="monitor-line" data-id={monitor.id}>
      <Icon name="pulse" size={12} />
      <span className="mon-title truncate">{monitor.title}</span>
      {main?.max ? <Bar row={main as MonitorRow & { value: number; max: number }} /> : null}
      {shown ? <span className="mon-value">{main?.max ? `${Math.floor((main.value / main.max) * 100)}%` : value(shown)}</span> : reading?.view?.text ? <span className="mon-value truncate">{reading.view.text.split('\n').pop()}</span> : null}
      {side ? <span className="mon-side">{side}</span> : null}
    </button>
  );
}

/** A monitor in full, with what can be done to it. */
export function MonitorCard({ monitor, reading, onEdit, now, onCollapse, source, onOpenAgent }: { monitor: Monitor; reading?: MonitorReading; onEdit: () => void; now: number; onCollapse?: () => void; source?: string; onOpenAgent?: () => void }) {
  const [error, setError] = useState('');
  const menu = useContextMenu();
  const act = (fn: () => Promise<unknown>) => {
    setError('');
    fn().catch((e) => setError(errorText(e)));
  };
  const where = `${monitor.host ?? t('This computer')}${monitor.cwd ? ` · ${monitor.cwd}` : ''}`;
  return (
    <div className={`mon-card${reading?.alert ? ` tone-${alertTone(reading.alert)}` : ''}`} data-testid="monitor-card" data-id={monitor.id}>
      <div className="mon-card-head">
        <Icon name="pulse" size={13} />
        {onCollapse ? (
          <button className="mon-card-title mon-card-fold truncate" onClick={onCollapse} title={t('Fold')} data-testid="monitor-fold">
            {monitor.title}
          </button>
        ) : (
          <span className="mon-card-title truncate">{monitor.title}</span>
        )}
        {reading?.alert ? <span className={`mon-badge tone-${alertTone(reading.alert)}`}>{t(ALERT_LABEL[reading.alert])}</span> : null}
        <span className="mon-card-actions">
          {monitor.approved ? (
            <>
              <button className="icon-btn" title={t('Run now')} aria-label={t('Run now')} onClick={() => act(() => call('monitor:run', { id: monitor.id }))} data-testid="monitor-run">
                <Icon name="refresh" size={12} />
              </button>
              <button className="icon-btn" title={monitor.paused ? t('Resume') : t('Pause')} aria-label={monitor.paused ? t('Resume') : t('Pause')} onClick={() => act(() => call('monitor:update', { id: monitor.id, patch: { paused: !monitor.paused } }))} data-testid="monitor-pause">
                <Icon name={monitor.paused ? 'play' : 'pause'} size={12} />
              </button>
            </>
          ) : null}
          {monitor.taskId ? (
            // Where else it shows: the sidebar, its agent's card in the Overview (either, both or neither).
            <button
              className={`icon-btn${monitor.pinned || monitor.onCard ? ' on' : ''}`}
              title={t('Also show in…')}
              aria-label={t('Also show in…')}
              aria-haspopup="menu"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                menu.open({
                  x: r.left,
                  y: r.bottom + 4,
                  testId: 'monitor-pin-menu',
                  items: [
                    { id: 'pin-sidebar', label: t('Sidebar'), checked: !!monitor.pinned, onSelect: () => act(() => call('monitor:update', { id: monitor.id, patch: { pinned: !monitor.pinned } })) },
                    { id: 'pin-card', label: t('Its agent’s card in the Overview'), checked: !!monitor.onCard, onSelect: () => act(() => call('monitor:update', { id: monitor.id, patch: { onCard: !monitor.onCard } })) },
                  ],
                });
              }}
              data-testid="monitor-pin"
            >
              <Icon name="pin" size={12} />
            </button>
          ) : null}
          <button className="icon-btn" title={t('Edit')} aria-label={t('Edit')} onClick={onEdit} data-testid="monitor-edit">
            <Icon name="pencil" size={12} />
          </button>
          <button className="icon-btn" title={t('Remove')} aria-label={t('Remove')} onClick={() => act(() => call('monitor:delete', { id: monitor.id }))} data-testid="monitor-delete">
            <Icon name="trash" size={12} />
          </button>
        </span>
      </div>
      {awaitingTeamLead(monitor) ? (
        <div className="mon-ask" data-testid="monitor-team-review">
          <div className="small">{t('Waiting for team lead')}</div>
          <pre className="mon-command">{monitor.command}</pre>
        </div>
      ) : !monitor.approved ? (
        <div className="mon-ask" data-testid="monitor-ask">
          <div className="small">{t('An agent asks to run this every {n} s:', { n: monitor.intervalSec })}</div>
          <pre className="mon-command">{monitor.command}</pre>
          <div className="muted small truncate" title={where}>
            {where}
          </div>
          <div className="mon-ask-actions">
            <button className="btn btn-primary btn-sm" onClick={() => act(() => call('monitor:update', { id: monitor.id, patch: { approved: true } }))} data-testid="monitor-allow">
              {t('Allow')}
            </button>
            <button className="btn btn-sm" onClick={() => act(() => call('monitor:delete', { id: monitor.id }))} data-testid="monitor-deny">
              {t('Don’t allow')}
            </button>
          </div>
        </div>
      ) : (
        <>
          <MonitorReadingView reading={reading} host={monitor.host} />
          {source ? (
            <button className="link small mon-source-link" onClick={onOpenAgent} disabled={!onOpenAgent} data-testid="monitor-open-agent">
              {t('Open {name}', { name: source })}
            </button>
          ) : null}
          <div className="mon-foot muted small">
            <span className="truncate" title={`$ ${monitor.command}`}>
              {where} · {t('every {n} s', { n: monitor.intervalSec })}
            </span>
            {reading ? <span>{monitor.paused ? t('Paused') : reading.offline ? (reading.view ? t('{host} disconnected · read {time}', { host: monitor.host ?? '', time: timeAgo(reading.at, now) }) : t('Disconnected')) : t('read {time}', { time: timeAgo(reading.at, now) })}</span> : null}
          </div>
        </>
      )}
      {error ? <div className="error-text small">{error}</div> : null}
      {menu.element}
    </div>
  );
}

/** New monitor, or a change to one: a title, a command (or a template), where it runs, how often. */
export function MonitorDialog({ snapshot, monitor, task, onClose }: { snapshot: WorkspaceSnapshot; monitor?: Monitor; task?: Task; onClose: () => void }) {
  const [title, setTitle] = useState(monitor?.title ?? '');
  const [command, setCommand] = useState(monitor?.command ?? '');
  const [host, setHost] = useState(monitor ? (monitor.host ?? '') : (task?.host ?? ''));
  const [cwd, setCwd] = useState(monitor ? (monitor.cwd ?? '') : (task?.cwd ?? ''));
  const [interval, setIntervalSec] = useState(String(monitor?.intervalSec ?? 30));
  const [stall, setStall] = useState(String(monitor?.stallMin ?? 15));
  const [wake, setWake] = useState(monitor?.wake ?? false);
  const [tried, setTried] = useState<{ ok: boolean; view?: MonitorView; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const taskId = monitor?.taskId ?? task?.taskId;
  const hosts = [...new Set([...snapshot.remoteHosts.map((h) => h.host), ...(host ? [host] : [])])];
  const pick = (id: string) => {
    const tpl = MONITOR_TEMPLATES.find((x) => x.id === id);
    if (!tpl) return;
    setTitle(t(tpl.title));
    setCommand(tpl.command);
    setIntervalSec(String(tpl.intervalSec));
    setTried(null);
  };
  const where = { ...(host ? { host } : {}), ...(cwd ? { cwd } : {}) };
  const tryIt = async () => {
    setBusy(true);
    setError('');
    try {
      setTried(await call('monitor:try', { command, ...where }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const common = { title: title.trim() || t('Monitor'), command, intervalSec: Math.max(5, Number(interval) || 30), stallMin: Math.max(0, Number(stall) || 0), ...(taskId ? { wake } : {}) };
      if (monitor) await call('monitor:update', { id: monitor.id, patch: { ...common, host: host || null, cwd: cwd || null } });
      else await call('monitor:create', { ...common, ...where, ...(taskId ? { taskId } : {}) });
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={monitor ? t('Edit monitor') : task ? t('Monitor for {name}', { name: task.alias }) : t('New monitor')} onClose={onClose}>
      {!monitor ? (
        <div className="field">
          <label>{t('Start from')}</label>
          <div className="mon-templates" data-testid="monitor-templates">
            {MONITOR_TEMPLATES.map((tpl) => (
              <button key={tpl.id} className="chip" title={t(tpl.hint)} onClick={() => pick(tpl.id)} data-testid={`monitor-template-${tpl.id}`}>
                {t(tpl.title)}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="field">
        <label>{t('Name')}</label>
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('Queries processed')} data-testid="monitor-title" />
      </div>
      <div className="field">
        <label>{t('Command')}</label>
        <textarea
          className="input mono mon-command-input"
          rows={3}
          value={command}
          onChange={(e) => {
            setCommand(e.target.value);
            setTried(null);
          }}
          placeholder={'echo "$(wc -l < output.jsonl)/50000"'}
          spellCheck={false}
          data-testid="monitor-command"
        />
        <div className="muted small">{t('Anything that prints: a number, done/total such as 120/500, text, or JSON such as {"value": 71, "max": 80, "unit": "GB"}.')}</div>
      </div>
      <div className="mon-dialog-row">
        <div className="field">
          <label>{t('Runs on')}</label>
          <Select value={host} options={[{ value: '', label: t('This computer') }, ...hosts.map((h) => ({ value: h, label: h }))]} onChange={setHost} testId="monitor-host" />
        </div>
        <div className="field grow">
          <label>{t('In folder')}</label>
          <input className="input mono" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="~" data-testid="monitor-cwd" />
        </div>
      </div>
      <div className="mon-dialog-row">
        <div className="field">
          <label>{t('Every (seconds)')}</label>
          <input className="input" type="number" min={5} value={interval} onChange={(e) => setIntervalSec(e.target.value)} data-testid="monitor-interval" />
        </div>
        <div className="field">
          <label>{t('Stalled after (minutes)')}</label>
          <input className="input" type="number" min={0} value={stall} onChange={(e) => setStall(e.target.value)} data-testid="monitor-stall" />
        </div>
      </div>
      {taskId ? (
        <label className="check">
          <input type="checkbox" role="switch" className="switch switch-sm" checked={wake} onChange={(e) => setWake(e.target.checked)} data-testid="monitor-wake" />
          {t('Tell the agent when it finishes, stalls or fails')}
        </label>
      ) : null}
      {tried ? (
        <div className="mon-try" data-testid="monitor-tried">
          <div className="muted small">{tried.ok ? t('It prints:') : t('It failed:')}</div>
          <MonitorReadingView reading={{ at: new Date().toISOString(), ok: tried.ok, view: tried.view, error: tried.error, history: [], failures: tried.ok ? 0 : 1 }} />
        </div>
      ) : null}
      {error ? <div className="error-text">{error}</div> : null}
      <div className="modal-foot">
        <button className="btn" disabled={busy || !command.trim()} onClick={() => void tryIt()} data-testid="monitor-try">
          {t('Try it')}
        </button>
        <span className="grow" />
        <button className="btn" onClick={onClose}>
          {t('Cancel')}
        </button>
        <button className="btn btn-primary" disabled={busy || !command.trim()} onClick={() => void save()} data-testid="monitor-save">
          {monitor ? t('Save') : t('Add')}
        </button>
      </div>
    </Modal>
  );
}

/** Ticks once in a while, for "read 20 s ago". */
function useNow(ms = 5000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** A monitor as a small card in the sidebar: its title and state, then its rows (bars or values); a click opens it in full. */
function MonitorTile({ monitor, reading, source, onClick }: { monitor: Monitor; reading?: MonitorReading; source?: string; onClick: () => void }) {
  const view = reading?.view;
  const tone = !monitor.approved ? 'warn' : alertTone(reading?.alert);
  const side = awaitingTeamLead(monitor) ? t('Waiting for team lead') : !monitor.approved ? t('Waiting for you') : monitor.paused ? t('Paused') : reading?.offline ? t('Disconnected') : reading?.alert ? t(ALERT_LABEL[reading.alert]) : reading && !reading.ok ? t('Failing') : '';
  const rows = view?.rows.slice(0, 3) ?? [];
  const p = reading ? pace(view, reading.history) : '';
  return (
    <button className={`mon-tile${tone ? ` tone-${tone}` : ''}${monitor.paused ? ' paused' : ''}`} onClick={onClick} title={`${source ? `${source}\n` : ''}$ ${monitor.command}`} data-testid="monitor-line" data-id={monitor.id}>
      <span className="mon-tile-head">
        <span className="mon-title truncate">{monitor.title}</span>
        {side ? <span className="mon-side">{side}</span> : monitor.pinned && !source ? <Icon name="pin" size={11} /> : null}
      </span>
      {rows.map((r, i) => (
        <span key={i} className={`mon-tile-row${r.status ? ` st-${r.status}` : ''}`}>
          {r.label && rows.length > 1 ? <span className="mon-label truncate">{r.label}</span> : null}
          {typeof r.value === 'number' && r.max ? <Bar row={r as MonitorRow & { value: number; max: number }} /> : null}
          <span className="mon-value">{typeof r.value === 'number' && r.max ? `${Math.floor((r.value / r.max) * 100)}%` : value(r)}</span>
        </span>
      ))}
      {p ? <span className="mon-tile-pace">{p}</span> : null}
      {!rows.length && view?.text ? <span className="mon-tile-text truncate">{view.text.split('\n').pop()}</span> : null}
      {!reading && monitor.approved ? <span className="mon-tile-text muted">{t('Waiting for the first reading…')}</span> : null}
    </button>
  );
}

/**
 * Monitors as cards, dragged into the order wanted (kept): the others make way as one is dragged (its place shown
 * outlined), it is kept where it is let go, and Esc puts it back. Pointer events, not the browser's drag and drop:
 * a press only becomes a drag once it moves, so a click still opens a card. Small in the sidebar (dragged
 * anywhere; a click opens one in full, its title folds it); in full in the side column (`open`), where there is
 * room, dragged by its head so its text stays selectable. As many across as fit either way.
 */
function MonitorTiles({ list: all, readings, onEdit, sourceOf, onOpenAgent, open }: { list: Monitor[]; readings: Record<string, MonitorReading>; onEdit: (m: Monitor) => void; sourceOf?: (m: Monitor) => string | undefined; onOpenAgent?: (m: Monitor) => void; open?: boolean }) {
  const [shown, setShown] = useState<string | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  // The order shown: as dragged (live), then as let go until the snapshot has it.
  const [order, setOrder] = useState<string[] | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // A press that may become a drag; `moved` once it has (the click that follows is then not a click).
  const press = useRef<{ id: string; x: number; y: number; moved: boolean } | null>(null);
  const swallowClick = useRef(false);
  const now = useNow();
  const saved = all.map((m) => m.id);
  // The saved order, read by the pointer handlers (set up once: a snapshot arriving mid-drag must not end it).
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const list = order ? [...all].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)) : all;
  // The snapshot caught up (or changed): its order is shown again, unless a drag is under way.
  useEffect(() => {
    if (!press.current?.moved) setOrder(null);
  }, [saved.join()]);

  useEffect(() => {
    const finish = (keep: boolean) => {
      const p = press.current;
      press.current = null;
      if (!p?.moved) return;
      swallowClick.current = true;
      setTimeout(() => (swallowClick.current = false), 0);
      setDrag(null);
      document.body.classList.remove('mon-sorting');
      setOrder((cur) => {
        if (!keep || !cur || cur.join() === savedRef.current.join()) return null;
        void call('monitor:reorder', { ids: cur });
        return cur;
      });
    };
    const move = (e: PointerEvent) => {
      const p = press.current;
      if (!p) return;
      if (!p.moved) {
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 4) return;
        p.moved = true;
        setDrag(p.id);
        document.body.classList.add('mon-sorting');
      }
      // The card under the pointer: the dragged one goes before it, or after it past its middle (rightwards in a
      // row of several, downwards in a column).
      const over = (document.elementFromPoint(e.clientX, e.clientY) as Element | null)?.closest<HTMLElement>('.mon-tile-wrap');
      const target = over && box.current?.contains(over) ? over.dataset.id : undefined;
      if (!target || target === p.id) return;
      const r = over!.getBoundingClientRect();
      const across = r.width < (box.current?.clientWidth ?? 0) * 0.8;
      const after = across ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2;
      setOrder((cur) => {
        const base = savedRef.current;
        const shownNow = cur ? [...base].sort((a, b) => cur.indexOf(a) - cur.indexOf(b)) : base;
        const ids = shownNow.filter((x) => x !== p.id);
        ids.splice(ids.indexOf(target) + (after ? 1 : 0), 0, p.id);
        return ids.join() === shownNow.join() ? cur : ids;
      });
    };
    const up = () => finish(true);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !press.current?.moved) return;
      e.stopPropagation();
      finish(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('keydown', key, true);
    };
  }, []);

  return (
    <div ref={box} className={`mon-tiles${open ? ' open' : ''}${drag ? ' sorting' : ''}`}>
      {list.map((m) => (
        <div
          key={m.id}
          className={`mon-tile-wrap${shown === m.id ? ' opened' : ''}${drag === m.id ? ' dragging' : ''}`}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            const t = e.target as Element;
            // A full card by its head (not its buttons); a small one anywhere; an opened small one not at all.
            const grip = open ? !!t.closest('.mon-card-head') && !t.closest('button') : shown !== m.id;
            if (grip) press.current = { id: m.id, x: e.clientX, y: e.clientY, moved: false };
          }}
          onClickCapture={(e) => {
            if (!swallowClick.current) return;
            e.stopPropagation();
            e.preventDefault();
          }}
          data-testid="monitor-tile"
          data-id={m.id}
        >
          {open || shown === m.id ? (
            <div className="mon-pop">
              <MonitorCard monitor={m} reading={readings[m.id]} onEdit={() => onEdit(m)} now={now} onCollapse={open ? undefined : () => setShown(null)} source={sourceOf?.(m)} onOpenAgent={onOpenAgent && m.taskId ? () => onOpenAgent(m) : undefined} />
            </div>
          ) : (
            <MonitorTile monitor={m} reading={readings[m.id]} source={sourceOf?.(m)} onClick={() => setShown(m.id)} />
          )}
        </div>
      ))}
    </div>
  );
}

/** Monitors pinned to the sidebar from their agents, in its foot above Limits: dragged into order; opened, one leads back to its agent. */
export function SidebarMonitors({ snapshot, onOpenAgent }: { snapshot: WorkspaceSnapshot; onOpenAgent?: (taskId: string) => void }) {
  const [open, setOpenState] = useState(() => localStorage.getItem('amw.monitorsOpen') !== '0');
  const [editing, setEditing] = useState<Monitor | null>(null);
  const setOpen = (on: boolean) => {
    localStorage.setItem('amw.monitorsOpen', on ? '1' : '0');
    setOpenState(on);
  };
  const tasks = [...snapshot.tasks, ...(snapshot.main ? [snapshot.main] : [])];
  // Pinned ones, and (made before monitors belonged to agents) any with no agent.
  const all = (snapshot.monitors ?? []).filter((m) => m.pinned || !m.taskId);
  if (!all.length) return null;
  const readings = snapshot.monitorReadings ?? {};
  const hot = all.some((m) => (!m.approved && !awaitingTeamLead(m)) || ['failing', 'error', 'stalled'].includes(readings[m.id]?.alert ?? ''));
  const nameOf = (m: Monitor) => {
    const t = m.taskId ? tasks.find((x) => x.taskId === m.taskId) : undefined;
    return t ? (t.name && t.name !== t.alias ? `${t.alias} · ${t.name}` : t.alias) : undefined;
  };
  return (
    <div className={`account-limits sidebar-monitors${open ? ' open' : ''}`} data-testid="sidebar-monitors">
      <button className={`account-limits-head${hot ? ' hot' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} data-testid="sidebar-monitors-head">
        <span className="team-chevron" aria-hidden>
          <Icon name="chevron" size={12} />
        </span>
        <span>{t('Monitors')}</span>
        {!open ? <span className="mono">{all.length}</span> : null}
      </button>
      {open ? <MonitorTiles list={all} readings={readings} onEdit={setEditing} sourceOf={nameOf} onOpenAgent={onOpenAgent ? (m) => onOpenAgent(m.taskId!) : undefined} /> : null}
      {editing ? <MonitorDialog snapshot={snapshot} monitor={editing} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

const EXAMPLES_AGENT = ['How many queries are done', 'Errors in the log', 'GPU memory on its machine'];

/**
 * A new monitor in a sentence ("how many queries are done"): said to the agent it is for, which knows its job,
 * files and machine, and sets it up with its tools. Filling the command in by hand stays one click away.
 */
export function MonitorAskDialog({ task, onClose, onManual }: { task: Task; onClose: () => void; onManual: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState<{ to: string; queued: boolean } | null>(null);
  const who = task.alias;
  const ask = async (what = text) => {
    if (!what.trim()) return;
    setBusy(true);
    setError('');
    try {
      setSent(await call('monitor:ask', { taskId: task.taskId, text: what.trim() }));
      setTimeout(onClose, 1800);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={t('Add a monitor')} onClose={onClose}>
      <div className="mon-ask-dialog">
        {sent ? (
          <div className="mon-sent" data-testid="monitor-asked">
            <Icon name="check" size={14} /> {sent.queued ? t('Sent to {name}; it sets it up once its current turn ends.', { name: sent.to }) : t('Sent to {name}; it shows here once set up.', { name: sent.to })}
          </div>
        ) : (
          <>
            <p className="mon-ask-lead">{t('Describe what to keep an eye on; {name} writes the command and adds it.', { name: who })}</p>
            <textarea
              className="input mon-ask-input"
              rows={3}
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void ask();
                }
              }}
              placeholder={t('e.g. how many of the 50,000 queries are done')}
              data-testid="monitor-ask-input"
            />
            <div className="mon-examples">
              <span className="mon-examples-label">{t('Examples')}</span>
              {EXAMPLES_AGENT.map((x) => (
                <button key={x} className="mon-example" onClick={() => setText(t(x))} data-testid="monitor-example">
                  {t(x)}
                </button>
              ))}
            </div>
            {error ? <div className="error-text small">{error}</div> : null}
            <div className="modal-foot mon-ask-foot">
              <button className="btn btn-ghost mon-manual" onClick={onManual} data-testid="monitor-manual">
                <Icon name="terminal" size={13} /> {t('Write the command myself')}
              </button>
              <span className="grow" />
              <button className="btn" onClick={onClose}>
                {t('Cancel')}
              </button>
              <button className="btn btn-primary" disabled={busy || !text.trim()} onClick={() => void ask()} data-testid="monitor-ask-send">
                {t('Add')}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/** An agent's monitors, one line each above its reply box (as its plan is); a click opens them in full. */
export function AgentMonitorStrip({ task, snapshot, onOpen }: { task: Task; snapshot: WorkspaceSnapshot; onOpen: () => void }) {
  const list = (snapshot.monitors ?? []).filter((m) => m.taskId === task.taskId);
  if (!list.length) return null;
  return (
    <div className="pinned-monitors" data-testid="agent-monitors">
      <div className="mon-strip">
        {list.map((m) => (
          <MonitorLine key={m.id} monitor={m} reading={snapshot.monitorReadings?.[m.id]} onClick={onOpen} />
        ))}
      </div>
    </div>
  );
}

/** An agent's monitors in its side column, in full; "+" adds one. */
export function MonitorsPanel({ task, snapshot, frame }: { task: Task; snapshot: WorkspaceSnapshot; frame: SideFrame }) {
  const [editing, setEditing] = useState<Monitor | 'new' | 'manual' | null>(null);
  const list = (snapshot.monitors ?? []).filter((m) => m.taskId === task.taskId);
  return (
    <SidePanel
      title={t('Monitors')}
      label={t('Monitors')}
      testId="monitors-panel"
      frame={frame}
      actions={
        <button className="icon-btn" title={t('New monitor')} aria-label={t('New monitor')} onClick={() => setEditing('new')} data-testid="monitor-add-agent">
          <Icon name="plus" size={13} />
        </button>
      }
    >
      <div className="mon-panel">
        {list.length ? <MonitorTiles list={list} readings={snapshot.monitorReadings ?? {}} onEdit={setEditing} open /> : null}
        {!list.length ? (
          <div className="muted small pad-x">
            {t('Nothing watched yet.')}{' '}
            <button className="link" onClick={() => setEditing('new')} data-testid="monitor-add-empty">
              {t('Say what to watch')}
            </button>
          </div>
        ) : null}
      </div>
      {editing === 'new' ? <MonitorAskDialog task={task} onClose={() => setEditing(null)} onManual={() => setEditing('manual')} /> : null}
      {editing === 'manual' || (editing && typeof editing === 'object') ? <MonitorDialog snapshot={snapshot} task={task} monitor={typeof editing === 'object' ? editing : undefined} onClose={() => setEditing(null)} /> : null}
    </SidePanel>
  );
}

/** An agent's monitors chosen for its card in the Overview: one line each; a click opens the agent. */
export function CardMonitors({ task, snapshot, onOpen }: { task: Task; snapshot: Pick<WorkspaceSnapshot, 'monitors' | 'monitorReadings'>; onOpen?: () => void }) {
  const list = (snapshot.monitors ?? []).filter((m) => m.taskId === task.taskId && m.onCard);
  if (!list.length) return null;
  return (
    <div className="card-monitors" data-testid="card-monitors">
      {list.map((m) => (
        <MonitorLine key={m.id} monitor={m} reading={snapshot.monitorReadings?.[m.id]} onClick={onOpen} />
      ))}
    </div>
  );
}
