import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ModelOption, Task } from '../../shared/types';
import { call, errorText } from '../api';
import { t } from '../i18n';
import { Icon, PROVIDER_LABEL } from './bits';

const knownEffortLabels = new Map<string, string>();

/** Human-readable label for a model's thinking/reasoning effort value (supports arbitrary custom option names). */
export function effortLabel(level: string, labels?: Record<string, string>): string {
  switch (level.toLowerCase()) {
    case 'none':
    case 'off':
      return t('Off');
    case 'on':
      return t('On');
    case 'auto':
      return t('Auto');
    case 'minimal':
      return t('Minimal');
    case 'low':
      return t('Low');
    case 'medium':
      return t('Medium');
    case 'high':
      return t('High');
    case 'xhigh':
      return t('Extra high');
    case 'max':
      return t('Max');
    default: {
      const custom = labels?.[level] ?? knownEffortLabels.get(level);
      if (custom) return custom;
      const pretty = level.replace(/[_-]+/g, ' ').trim();
      return pretty ? pretty[0].toUpperCase() + pretty.slice(1) : level;
    }
  }
}

/**
 * Stepped bar slider for thinking/reasoning effort: adapts to any option count and names
 * supplied by the active model (smooth 60fps drag, single-glide click, keyboard accessible).
 */
function EffortSlider({
  efforts,
  labels,
  value,
  defaultValue,
  customized,
  onChange,
  onReset,
}: {
  efforts: string[];
  labels?: Record<string, string>;
  value: string;
  defaultValue?: string;
  customized: boolean;
  onChange: (next: string) => void;
  onReset: () => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const pointerRef = useRef<{ active: boolean; startX: number; moved: boolean }>({ active: false, startX: 0, moved: false });
  const committedIdx = Math.max(0, efforts.indexOf(value));
  const [dragFrac, setDragFrac] = useState<number | null>(null);
  const committedRatio = efforts.length > 1 ? committedIdx / (efforts.length - 1) : 0;
  const pos = dragFrac ?? committedRatio;
  const activeIdx = dragFrac !== null && efforts.length > 1 ? Math.round(dragFrac * (efforts.length - 1)) : Math.min(efforts.length - 1, committedIdx);
  const activeValue = efforts[activeIdx] ?? value;
  const activeLabel = effortLabel(activeValue, labels);

  const fracFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el || efforts.length <= 1) return 0;
    const rect = el.getBoundingClientRect();
    const pad = Math.min(8, rect.width / 2);
    const usable = Math.max(1, rect.width - pad * 2);
    return Math.max(0, Math.min(1, (clientX - rect.left - pad) / usable));
  };

  const commit = (idx: number) => {
    const target = efforts[idx];
    if (!target) return;
    if (defaultValue && target === defaultValue) {
      if (customized) onReset();
      return;
    }
    if (target === value && customized) return;
    onChange(target);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    pointerRef.current = { active: true, startX: e.clientX, moved: false };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const st = pointerRef.current;
    if (!st.active) return;
    if (!st.moved && Math.abs(e.clientX - st.startX) > 3) st.moved = true;
    if (st.moved) setDragFrac(fracFromClientX(e.clientX));
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const st = pointerRef.current;
    if (!st.active) return;
    pointerRef.current.active = false;
    const finalIdx = efforts.length > 1 ? Math.round(fracFromClientX(e.clientX) * (efforts.length - 1)) : 0;
    setDragFrac(null);
    commit(finalIdx);
  };

  const onPointerCancel = () => {
    pointerRef.current.active = false;
    setDragFrac(null);
  };

  const posExpr = `calc(8px + (100% - 16px) * ${pos})`;

  return (
    <div className="effort-section" data-testid="effort-section">
      <div className="effort-head">
        <span className="effort-head-left">
          <span className="effort-title">{t('Thinking effort')}</span>
          <button
            type="button"
            className="effort-value"
            data-testid="effort-value"
            title={t('Cycle thinking effort')}
            onClick={() => commit((activeIdx + 1) % efforts.length)}
          >
            {activeLabel}
          </button>
        </span>
        {customized ? (
          <button type="button" className="effort-reset" onClick={onReset} data-testid="effort-reset">
            {t('Reset')}
          </button>
        ) : null}
      </div>
      <div
        ref={trackRef}
        className="effort-track"
        data-dragging={dragFrac !== null ? 'true' : undefined}
        role="slider"
        tabIndex={0}
        aria-label={t('Thinking effort')}
        aria-valuemin={0}
        aria-valuemax={efforts.length - 1}
        aria-valuenow={activeIdx}
        aria-valuetext={activeLabel}
        data-testid="effort-slider"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault();
            commit(Math.max(0, activeIdx - 1));
          } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault();
            commit(Math.min(efforts.length - 1, activeIdx + 1));
          } else if (e.key === 'Home') {
            e.preventDefault();
            commit(0);
          } else if (e.key === 'End') {
            e.preventDefault();
            commit(efforts.length - 1);
          }
        }}
      >
        <div className="effort-track-bar">
          <div className="effort-fill" style={{ width: posExpr }} />
          {efforts.map((lvl, i) => {
            const r = efforts.length > 1 ? i / (efforts.length - 1) : 0;
            const state = r < pos - 0.02 ? 'filled' : Math.abs(r - pos) <= 0.02 ? 'active' : 'empty';
            return (
              <span
                key={lvl}
                className="effort-dot"
                data-state={state}
                style={{ left: `calc(8px + (100% - 16px) * ${r})` }}
                data-testid="effort-step"
                data-effort={lvl}
              />
            );
          })}
        </div>
        <span
          className="effort-thumb"
          style={{ left: posExpr }}
          data-testid="effort-thumb"
          aria-hidden
        />
      </div>
    </div>
  );
}

/** Display names already learnt from a CLI's model list (shared by every agent view). */
// Kept across restarts: the header names the model before its list is asked for again.
const KNOWN_KEY = 'amw.modelLabels';
const known = new Map<string, string>(((): Array<[string, string]> => {
  try {
    return Object.entries(JSON.parse(localStorage.getItem(KNOWN_KEY) ?? '{}') as Record<string, string>);
  } catch {
    return [];
  }
})());
function remember(id: string, label: string): void {
  if (known.get(id) === label) return;
  known.set(id, label);
  try {
    localStorage.setItem(KNOWN_KEY, JSON.stringify(Object.fromEntries([...known].slice(-300))));
  } catch {
    /* storage full: the label is still known this session */
  }
}

/** A readable name before the list is in: "claude-opus-5-5" → "Opus 5.5", "gpt-6.1-sol" → "GPT-6.1-Sol". */
export function modelName(id: string): string {
  const k = known.get(id);
  if (k) return k;
  const c = /^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:-\d{8})?$/.exec(id);
  if (c) return `${c[1][0].toUpperCase()}${c[1].slice(1)} ${c[2]}${c[3] ? `.${c[3]}` : ''}`;
  if (/^gpt-/i.test(id)) return id.split('-').map((p, i) => (i === 0 ? 'GPT' : p[0] ? p[0].toUpperCase() + p.slice(1) : p)).join('-');
  // "provider/model-name" (OpenCode and the like): as the CLIs' own lists write it, "provider/Model Name".
  const slash = /^([\w.-]+)\/([\w.:-]+)$/.exec(id);
  if (slash) return `${slash[1]}/${slash[2].split(/[-_]/).map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ')}`;
  return id;
}

const matches = (o: ModelOption, id?: string) => !!id && (o.id === id || o.resolves === id);

/**
 * In the agent's header: the model it runs on; a click lists the models its CLI offers
 * (here or on its host) and switches: Claude Code from its next request (as /model does, the running
 * turn included), Codex from its next turn. The list is read again each time it opens (a new plan or
 * another sign-in changes it); the last one shows meanwhile.
 */
export function ModelPicker({ task, placement = 'down' }: { task: Task; placement?: 'down' | 'up' }) {
  const [open, setOpen] = useState(false);
  const [models, setModels] = useState<ModelOption[] | null>(null);
  const [error, setError] = useState('');
  const [pendingEffort, setPendingEffort] = useState<{ value: string | null } | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    call('task:models', { taskId: task.taskId, fresh: true }).then(
      (list) => {
        if (!live) return;
        for (const o of list) {
          if (!o.isDefault) for (const id of [o.id, o.resolves]) if (id) remember(id, o.label);
          if (o.effortLabels) for (const [k, v] of Object.entries(o.effortLabels)) knownEffortLabels.set(k, v);
        }
        setModels(list);
        setError('');
      },
      // With a list already shown, a failed refresh leaves it as it is.
      (e) => live && setError((prev) => (models ? prev : errorText(e))),
    );
    const away = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    // Esc closes just this (before the app's Esc, which leaves the agent view).
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc, true);
    return () => {
      live = false;
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open, task.taskId]);
  useEffect(() => {
    if (!open || !models) return;
    listRef.current?.querySelector<HTMLElement>('.model-option.on')?.scrollIntoView({ block: 'nearest' });
  }, [open, models]);
  useEffect(() => {
    setOpen(false);
    setError('');
    setPendingEffort(null);
  }, [task.taskId]);
  useEffect(() => {
    if (pendingEffort && (task.effort ?? null) === pendingEffort.value) setPendingEffort(null);
  }, [task.effort, pendingEffort]);
  useEffect(() => setModels(null), [task.provider, task.host]);

  const current = task.activeModel ?? task.model;
  // A model's own name rather than "Default" (which stands for one of them).
  const listed = models?.find((o) => matches(o, current) && !o.isDefault) ?? models?.find((o) => matches(o, current));
  // One tick: the pick, else the default entry (when it is what runs), else what runs.
  const onId = task.model ?? (models?.find((o) => o.isDefault && (matches(o, current) || !current)) ?? models?.find((o) => matches(o, current)))?.id;
  const activeOption = models?.find((o) => o.id === onId) ?? listed ?? models?.find((o) => o.isDefault);
  const efforts = activeOption?.efforts && activeOption.efforts.length >= 2 ? activeOption.efforts : undefined;
  const defaultEffort = activeOption?.defaultEffort ?? (efforts ? (efforts.includes('high') ? 'high' : efforts[Math.floor(efforts.length / 2)]) : undefined);
  const effectiveEffort = pendingEffort ? pendingEffort.value : (task.effort ?? null);
  const currentEffort = efforts ? (effectiveEffort && efforts.includes(effectiveEffort) ? effectiveEffort : defaultEffort ?? efforts[0]) : undefined;
  const label = listed?.label ?? (current ? modelName(current) : t('Default model'));
  // Only Codex keeps a running turn on its model: picked meanwhile, it applies from the next turn.
  const nextTurn = task.provider === 'codex';
  const pending = nextTurn && !!task.model && !!task.activeModel && task.model !== task.activeModel && !models?.find((o) => o.id === task.model && o.resolves === task.activeModel) && (task.status === 'running' || task.status === 'starting');
  const pick = (model: string | null) => {
    setOpen(false);
    setError('');
    const nextOption = model ? models?.find((o) => o.id === model) : models?.find((o) => o.isDefault);
    call('task:setModel', { taskId: task.taskId, model }).catch((e) => setError(errorText(e)));
    if (effectiveEffort && (!nextOption?.efforts?.includes(effectiveEffort))) {
      setPendingEffort({ value: null });
      call('task:setEffort', { taskId: task.taskId, effort: null }).catch(() => setPendingEffort(null));
    }
  };
  const pickEffort = (effort: string | null) => {
    setError('');
    setPendingEffort({ value: effort });
    call('task:setEffort', { taskId: task.taskId, effort }).catch((e) => {
      setPendingEffort(null);
      setError(errorText(e));
    });
  };
  return (
    <span className="model-picker" ref={ref}>
      <button className={`model-chip${open ? ' open' : ''}`} onClick={() => setOpen(!open)} title={t('Switch model')} data-testid="model-chip">
        {label}
        {effectiveEffort ? <span className="model-chip-effort" data-testid="model-chip-effort">· {effortLabel(effectiveEffort, activeOption?.effortLabels)}</span> : null}
        {pending ? <span className="model-pending">{t('next turn')}</span> : null}
        <Icon name="chevron" size={10} />
      </button>
      {open ? (
        <div className={`model-menu${placement === 'up' ? ' up' : ''}`} data-testid="model-menu">
          <div className="model-menu-head">
            <span className="model-menu-title">{nextTurn ? t('Model for this agent · from its next turn') : t('Model for this agent')}</span>
            {models && task.model ? (
              <button
                type="button"
                className="model-reset"
                onClick={() => pick(null)}
                title={t('Back to the default of {name}', { name: PROVIDER_LABEL[task.provider] })}
                data-testid="model-reset"
              >
                {t('Reset')}
              </button>
            ) : null}
          </div>
          {error ? <div className="model-menu-status error-text small">{error}</div> : null}
          {!models && !error ? <div className="model-menu-status muted small">{t('Asking {name} for its models…', { name: PROVIDER_LABEL[task.provider] })}</div> : null}
          {models ? (
            <div className="model-menu-list" ref={listRef} data-testid="model-list">
              {models.map((o) => {
                const on = o.id === onId;
                return (
                  <button
                    key={o.id}
                    type="button"
                    className={`model-option${on ? ' on' : ''}`}
                    onClick={() => pick(o.id)}
                    title={o.description ? `${o.label} — ${o.description}` : o.label}
                    data-testid="model-option"
                    data-model={o.id}
                  >
                    <span className="model-option-check">{on ? <Icon name="check" size={12} /> : null}</span>
                    <span className="model-option-text">
                      <span className="model-option-name">
                        <strong className="model-option-label">{o.label}</strong>
                        {o.isDefault ? <span className="model-option-tag">· {t('default')}</span> : null}
                      </span>
                      {o.description ? <span className="model-option-desc">{o.description}</span> : null}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
          {efforts && currentEffort ? (
            <EffortSlider
              efforts={efforts}
              labels={activeOption?.effortLabels}
              value={currentEffort}
              defaultValue={defaultEffort}
              customized={!!effectiveEffort}
              onChange={(next) => pickEffort(next)}
              onReset={() => pickEffort(null)}
            />
          ) : null}
        </div>
      ) : null}
    </span>
  );
}
