import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { PinnedContext, Task } from '../../shared/types';
import { call, errorText } from '../api';
import { t } from '../i18n';
import { appendPinBody } from '../pin-selection';
import { Icon, isMainAgent } from './bits';
import { Modal } from './Dialogs';
import { Markdown } from './Markdown';
import { SidePanel, type SideFrame } from './SidePanel';

/** Lightweight CJK + Latin token estimate matching main/pins.ts. */
export function estimateTokens(text: string): number {
  const s = text.trim();
  if (!s) return 0;
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x3040 && code <= 0x30ff)) cjk++;
  }
  return Math.max(1, Math.ceil(cjk * 1.2 + (s.length - cjk) / 4));
}

function pinState(task: Task, pin: PinnedContext): 'reinject' | 'pending' | 'active' {
  if (task.pinsNeedReinject) return 'reinject';
  const seen = task.pinsSeen?.[pin.id];
  if (!seen || seen.body !== pin.body || seen.title !== pin.title) return 'pending';
  return 'active';
}

/** Header chip shown when the agent has pinned context; opens the draggable Pinned Context side panel. */
export function PinChip({ task, open, onToggle }: { task: Task; open: boolean; onToggle: () => void }) {
  const pins = task.pins ?? [];
  if (isMainAgent(task) || !pins.length) return null;
  const pending = !!task.pinsNeedReinject || pins.some((p) => pinState(task, p) !== 'active');
  return (
    <button
      className={`memory-chip pin-chip${open ? ' open' : ''}${task.pinsNeedReinject ? ' reinject' : ''}`}
      onClick={onToggle}
      aria-pressed={open}
      data-testid="pin-chip"
      title={
        task.pinsNeedReinject
          ? t('Pinned context ({n}) — will re-anchor on your next message after compaction', { n: pins.length })
          : t('Pinned context: {n}', { n: pins.length })
      }
    >
      <Icon name="pin" size={11} />
      <span className="chip-full">{t('Pinned: {n}', { n: pins.length })}</span>
      <span className="chip-short">{pins.length}</span>
      {pending ? <span className="pin-chip-dot" aria-hidden /> : null}
    </button>
  );
}

/** Modal to review/trim a selected snippet (or multiple messages) before pinning or appending to an existing pin. */
export function PinDialog({
  taskId,
  initialBody,
  sourceItemId,
  existingPins = [],
  initialAppendPinId,
  onClose,
  onSaved,
}: {
  taskId: string;
  initialBody: string;
  sourceItemId?: string;
  existingPins?: PinnedContext[];
  initialAppendPinId?: string;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const canAppend = existingPins.length > 0;
  const defaultTarget =
    (initialAppendPinId && existingPins.some((p) => p.id === initialAppendPinId) ? initialAppendPinId : undefined) ??
    existingPins[existingPins.length - 1]?.id ??
    '';
  const [mode, setMode] = useState<'new' | 'append'>(canAppend && initialAppendPinId ? 'append' : 'new');
  const [targetPinId, setTargetPinId] = useState(defaultTarget);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState(initialBody.trim());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const targetPin = mode === 'append' ? existingPins.find((p) => p.id === targetPinId) ?? existingPins[existingPins.length - 1] : undefined;
  const tokens = estimateTokens(body);
  const combinedTokens = targetPin ? estimateTokens(appendPinBody(targetPin.body, body)) : tokens;

  const save = async () => {
    if (!body.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      if (mode === 'append' && targetPin) {
        await call('pin:update', {
          taskId,
          pinId: targetPin.id,
          body: appendPinBody(targetPin.body, body),
        });
      } else {
        await call('pin:add', {
          taskId,
          body: body.trim(),
          ...(title.trim() ? { title: title.trim() } : {}),
          ...(sourceItemId ? { sourceItemId } : {}),
        });
      }
      onSaved?.();
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <Modal title={mode === 'append' ? t('Append to pinned context') : t('Pin to context')} onClose={onClose}>
      <div className="pin-dialog" data-testid="pin-dialog">
        <p className="muted small pin-dialog-lead">
          {t('Stays anchored for this agent across long debugging detours and automatically re-injects after context compaction.')}
        </p>
        {canAppend ? (
          <div className="pin-mode-tabs" role="tablist" aria-label={t('Pin destination')}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'new'}
              className={`pin-mode-tab${mode === 'new' ? ' active' : ''}`}
              onClick={() => setMode('new')}
              data-testid="pin-mode-new"
            >
              {t('New pin')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'append'}
              className={`pin-mode-tab${mode === 'append' ? ' active' : ''}`}
              onClick={() => setMode('append')}
              data-testid="pin-mode-append"
            >
              {t('Append to existing')}
            </button>
          </div>
        ) : null}
        {mode === 'append' && targetPin ? (
          <label className="field">
            <span>{t('Target pin')}</span>
            <select
              className="input"
              value={targetPin.id}
              onChange={(e) => setTargetPinId(e.target.value)}
              data-testid="pin-append-target"
            >
              {existingPins.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title} (~{estimateTokens(p.body)} tok)
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className="field">
            <span>{t('Label')}</span>
            <input
              className="input"
              placeholder={t('Optional — auto-generated if left blank')}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              data-testid="pin-title-input"
            />
          </label>
        )}
        <label className="field">
          <span className="pin-field-head">
            <span>{mode === 'append' ? t('Content to append') : t('Pinned content')}</span>
            <span className="muted mono small">
              {mode === 'append' && targetPin
                ? t('+{add} tok · ~{total} tok total', { add: tokens, total: combinedTokens })
                : `~${tokens} tok`}
            </span>
          </span>
          <textarea
            className="input pin-textarea"
            rows={8}
            autoFocus
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void save();
              }
            }}
            data-testid="pin-body-input"
          />
        </label>
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('Cancel')}
          </button>
          <button type="button" className="btn btn-primary" disabled={!body.trim() || busy} onClick={() => void save()} data-testid="pin-save">
            <Icon name="pin" size={12} />
            {busy ? t('Pinning…') : mode === 'append' ? t('Append to pin') : t('Pin to context')}
          </button>
        </div>
      </div>
    </Modal>,
    document.body,
  );
}

/**
 * Draggable right-side panel for an agent's Pinned Context items (reuses SidePanel frame & resizer).
 * Lets the user inspect, edit, add, or unpin context anchors and see live sync/compaction status.
 */
export function PinnedContextPanel({ task, frame }: { task: Task; frame: SideFrame }) {
  const pins = task.pins ?? [];
  const [openIds, setOpenIds] = useState<Set<string>>(() => new Set(pins.slice(0, 2).map((p) => p.id)));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editBody, setEditBody] = useState('');
  const [adding, setAdding] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newBody, setNewBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const totalTokens = pins.reduce((sum, p) => sum + estimateTokens(p.body), 0);
  const toggleOpen = (id: string) =>
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const startEdit = (p: PinnedContext) => {
    setEditingId(p.id);
    setEditTitle(p.title);
    setEditBody(p.body);
    setOpenIds((prev) => new Set([...prev, p.id]));
    setError('');
  };

  const saveEdit = async () => {
    if (!editingId || !editBody.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await call('pin:update', { taskId: task.taskId, pinId: editingId, title: editTitle, body: editBody.trim() });
      setEditingId(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const saveNew = async () => {
    if (!newBody.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const created = await call('pin:add', {
        taskId: task.taskId,
        body: newBody.trim(),
        ...(newTitle.trim() ? { title: newTitle.trim() } : {}),
      });
      setOpenIds((prev) => new Set([...prev, created.id]));
      setNewTitle('');
      setNewBody('');
      setAdding(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (pinId: string) => {
    setBusy(true);
    setError('');
    try {
      await call('pin:remove', { taskId: task.taskId, pinId });
      if (editingId === pinId) setEditingId(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SidePanel
      title={t('Pinned context')}
      subtitle={
        <bdi>
          {pins.length
            ? task.pinsNeedReinject
              ? t('{n} pinned · ~{tok} tok · re-anchors next send', { n: pins.length, tok: totalTokens })
              : t('{n} pinned · ~{tok} tok', { n: pins.length, tok: totalTokens })
            : t('Survives context compaction')}
        </bdi>
      }
      label={t('Pinned context for this agent')}
      testId="pinned-context-panel"
      frame={frame}
      actions={
        <button
          type="button"
          className="icon-btn"
          title={t('Add pinned note')}
          aria-label={t('Add pinned note')}
          data-testid="pin-panel-add"
          onClick={() => {
            setAdding((v) => !v);
            setError('');
          }}
        >
          <Icon name="plus" size={13} />
        </button>
      }
    >
      {error ? (
        <p className="error-text small pin-panel-err" role="alert">
          {error}
        </p>
      ) : null}

      {adding ? (
        <div className="pin-editor" data-testid="pin-add-form">
          <input
            className="input"
            placeholder={t('Label (optional)')}
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            data-testid="pin-add-title"
          />
          <textarea
            className="input pin-textarea"
            rows={5}
            autoFocus
            placeholder={t('Paste a plan, constraint, or key decision to keep anchored across compactions…')}
            value={newBody}
            onChange={(e) => setNewBody(e.target.value)}
            data-testid="pin-add-body"
          />
          <div className="pin-editor-foot">
            <span className="muted mono small">~{estimateTokens(newBody)} tok</span>
            <button type="button" className="btn btn-sm" onClick={() => setAdding(false)} disabled={busy}>
              {t('Cancel')}
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void saveNew()} disabled={!newBody.trim() || busy} data-testid="pin-add-submit">
              {t('Pin')}
            </button>
          </div>
        </div>
      ) : null}

      {!pins.length && !adding ? (
        <div className="side-empty" data-testid="pinned-context-empty">
          <span className="side-empty-icon">
            <Icon name="pin" size={18} />
          </span>
          <div className="side-empty-title">{t('No pinned context yet')}</div>
          <p>{t('Select any part of a plan or right-click a message to pin it here. Pinned items stay active for this task and re-anchor automatically after context compaction.')}</p>
          <button type="button" className="btn btn-sm" onClick={() => setAdding(true)}>
            {t('Add pinned note')}
          </button>
        </div>
      ) : (
        <div className="pin-list">
          {pins.map((p) => {
            const expanded = openIds.has(p.id) || editingId === p.id;
            const state = pinState(task, p);
            const tok = estimateTokens(p.body);
            return (
              <div key={p.id} className={`am-note pin-card${expanded ? ' open' : ''}`} data-testid="pin-card">
                <button type="button" className="am-note-head" onClick={() => toggleOpen(p.id)} aria-expanded={expanded}>
                  <Icon name="chevron" size={11} />
                  <span className="am-note-title">{p.title}</span>
                  <span className={`pin-state ${state}`}>
                    {state === 'reinject' ? t('re-anchors next') : state === 'pending' ? t('syncs next') : `~${tok} tok`}
                  </span>
                </button>
                {expanded ? (
                  <div className="am-note-body pin-card-body">
                    {editingId === p.id ? (
                      <div className="pin-editor">
                        <input
                          className="input"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          data-testid="pin-edit-title"
                        />
                        <textarea
                          className="input pin-textarea"
                          rows={6}
                          value={editBody}
                          onChange={(e) => setEditBody(e.target.value)}
                          data-testid="pin-edit-body"
                        />
                        <div className="pin-editor-foot">
                          <span className="muted mono small">~{estimateTokens(editBody)} tok</span>
                          <button type="button" className="btn btn-sm" onClick={() => setEditingId(null)} disabled={busy}>
                            {t('Cancel')}
                          </button>
                          <button type="button" className="btn btn-sm btn-primary" onClick={() => void saveEdit()} disabled={!editBody.trim() || busy} data-testid="pin-edit-save">
                            {t('Save')}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <Markdown text={p.body} />
                        <div className="pin-card-actions">
                          <span className="muted mono small">~{tok} tok</span>
                          <button type="button" className="btn btn-sm btn-ghost" onClick={() => startEdit(p)} data-testid="pin-edit-btn">
                            <Icon name="pencil" size={11} /> {t('Edit')}
                          </button>
                          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void remove(p.id)} disabled={busy} data-testid="pin-remove-btn">
                            <Icon name="x" size={11} /> {t('Unpin')}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </SidePanel>
  );
}
