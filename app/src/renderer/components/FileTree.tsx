import { useCallback, useEffect, useState } from 'react';
import type { Task } from '../../shared/types';
import { call, errorText } from '../api';
import { t } from '../i18n';
import { Icon } from './bits';

type Entry = { name: string; dir: boolean; ignored?: boolean };
type Loaded = { entries: Entry[] } | { error: string } | 'loading';

const IGNORED_KEY = 'amw.tree.ignored';
/** Folders kept open per agent on this machine, so the tree is as it was when you come back. */
const openKey = (taskId: string) => `amw.tree.open.${taskId}`;

function readOpen(taskId: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(openKey(taskId)) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

/**
 * The agent's folder as a tree, read one level at a time (on its host too) and kept while open.
 * Files the agent changed are marked, and so are the folders holding them; git-ignored entries
 * stay hidden unless asked for. A file opens in the preview.
 */
export function FileTree({ task, changed, current, onOpen, reload }: { task: Task; changed: Set<string>; current?: string; onOpen: (path: string) => void; reload: number }) {
  const root = task.cwd;
  const [dirs, setDirs] = useState<Map<string, Loaded>>(new Map());
  const [open, setOpen] = useState<Set<string>>(() => readOpen(task.taskId));
  const [showIgnored, setShowIgnored] = useState(() => localStorage.getItem(IGNORED_KEY) === '1');
  const load = useCallback(
    (dir: string) => {
      setDirs((m) => new Map(m).set(dir, m.get(dir) && m.get(dir) !== 'loading' ? m.get(dir)! : 'loading'));
      call('files:list', { taskId: task.taskId, dir })
        .then((r) => setDirs((m) => new Map(m).set(dir, { entries: r.entries })))
        .catch((e) => setDirs((m) => new Map(m).set(dir, { error: errorText(e) })));
    },
    [task.taskId],
  );
  // The root and every folder left open; again on Refresh and as the agent changes files.
  useEffect(() => {
    setDirs(new Map());
    setOpen(readOpen(task.taskId));
  }, [task.taskId]);
  useEffect(() => {
    load(root);
    for (const d of open) if (d.startsWith(`${root}/`)) load(d);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, reload, load]);
  const toggle = (dir: string) => {
    const next = new Set(open);
    if (next.has(dir)) next.delete(dir);
    else {
      next.add(dir);
      if (!dirs.get(dir) || 'error' in (dirs.get(dir) as object)) load(dir);
    }
    setOpen(next);
    localStorage.setItem(openKey(task.taskId), JSON.stringify([...next].slice(-200)));
  };
  const holdsChange = (dir: string) => {
    for (const c of changed) if (c.startsWith(`${dir}/`)) return true;
    return false;
  };
  const rows = (dir: string, depth: number): React.ReactNode => {
    const got = dirs.get(dir);
    if (!got || got === 'loading') return <div className="tree-note muted small" style={{ paddingLeft: 8 + depth * 14 }}>{t('Loading…')}</div>;
    if ('error' in got) return <div className="tree-note error-text small" style={{ paddingLeft: 8 + depth * 14 }}>{got.error}</div>;
    const shown = got.entries.filter((e) => showIgnored || !e.ignored);
    if (!shown.length) return <div className="tree-note muted small" style={{ paddingLeft: 8 + depth * 14 }}>{t('Empty folder')}</div>;
    return shown.map((e) => {
      const full = `${dir}/${e.name}`;
      const isOpen = e.dir && open.has(full);
      const mark = e.dir ? holdsChange(full) : changed.has(full);
      return (
        <div key={full}>
          <button
            className={`tree-row${current === full ? ' current' : ''}${e.ignored ? ' ignored' : ''}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            onClick={() => (e.dir ? toggle(full) : onOpen(full))}
            title={full}
            data-testid="tree-row"
            data-path={full}
            aria-expanded={e.dir ? isOpen : undefined}
          >
            {e.dir ? (
              <span className={`tree-chevron${isOpen ? ' open' : ''}`} aria-hidden>
                <Icon name="chevron" size={11} />
              </span>
            ) : (
              <span className="tree-chevron" aria-hidden />
            )}
            <Icon name={e.dir ? 'folder' : 'file'} size={13} />
            <span className="tree-name truncate">{e.name}</span>
            {mark ? <span className="tree-mark" title={t('Changed by the agent')} aria-label={t('Changed by the agent')} /> : null}
          </button>
          {isOpen ? rows(full, depth + 1) : null}
        </div>
      );
    });
  };
  return (
    <div className="file-tree" data-testid="file-tree">
      <label className="check small tree-ignored">
        <input
          type="checkbox"
          checked={showIgnored}
          onChange={(e) => {
            setShowIgnored(e.target.checked);
            localStorage.setItem(IGNORED_KEY, e.target.checked ? '1' : '0');
          }}
          data-testid="tree-show-ignored"
        />{' '}
        {t('Show ignored files')}
      </label>
      {rows(root, 0)}
    </div>
  );
}
