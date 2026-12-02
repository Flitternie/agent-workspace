import { useEffect, useRef, useState } from 'react';
import type { Task } from '../../shared/types';
import { call } from '../api';
import { t } from '../i18n';
import { Icon } from './bits';

/**
 * Quick open (⌘P): type part of a file's name or path, pick it with the arrows and Enter, and it opens
 * in the preview. Searches the agent's folder (on its host too), as the reply box's @ mentions do.
 */
export function QuickOpen({ task, onPick, onClose }: { task: Task; onPick: (path: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<string[]>([]);
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => void input.current?.focus(), []);
  useEffect(() => {
    let live = true;
    setBusy(true);
    const id = setTimeout(() => {
      call('files:search', { taskId: task.taskId, query })
        .then((r) => live && (setItems(r.filter((m) => !m.dir).map((m) => m.path).slice(0, 50)), setAt(0)))
        .catch(() => live && setItems([]))
        .finally(() => live && setBusy(false));
    }, 80);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [query, task.taskId]);
  const pick = (rel: string) => {
    onPick(rel.startsWith('/') || rel.startsWith('~/') ? rel : `${task.cwd}/${rel}`);
    onClose();
  };
  return (
    <div className="quick-open-backdrop" onMouseDown={onClose} data-testid="quick-open">
      <div className="quick-open" role="dialog" aria-label={t('Open a file')} onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={input}
          className="input quick-open-input"
          placeholder={t('Open a file by name…')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              onClose();
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setAt((n) => Math.min(n + 1, items.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setAt((n) => Math.max(n - 1, 0));
            } else if (e.key === 'Enter' && items[at]) {
              e.preventDefault();
              pick(items[at]);
            }
          }}
          data-testid="quick-open-input"
        />
        <div className="quick-open-list" role="listbox">
          {items.map((p, i) => {
            const name = p.split('/').pop() ?? p;
            return (
              <button key={p} role="option" aria-selected={i === at} className={`quick-open-item${i === at ? ' on' : ''}`} onMouseEnter={() => setAt(i)} onClick={() => pick(p)} data-testid="quick-open-item">
                <Icon name="file" size={13} />
                <span className="truncate">
                  {name} <span className="changes-dir">{p.slice(0, p.length - name.length).replace(/\/$/, '')}</span>
                </span>
              </button>
            );
          })}
          {!items.length && !busy ? <div className="muted small pad-x">{query ? t('No matching files.') : t('No files found.')}</div> : null}
        </div>
      </div>
    </div>
  );
}
