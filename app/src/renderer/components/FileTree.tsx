import { useCallback, useEffect, useState } from 'react';
import type { Task } from '../../shared/types';
import { call, errorText } from '../api';
import { t } from '../i18n';
import { Icon } from './bits';
import { DiffStat } from './Content';

type Entry = { name: string; dir: boolean; ignored?: boolean };

/** A changed file's mark in the tree, as editors show them: its status and line counts. */
export interface Decoration {
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked';
  added?: number;
  removed?: number;
  /** Where its latest change starts (opened there). */
  line?: number;
}

const LETTER: Record<Decoration['status'], string> = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R', untracked: 'U' };

/** The folders and files of a list of paths, as a tree below `root` (paths outside it keep their own). */
function staticTree(paths: string[], root: string): Map<string, Entry[]> {
  const dirs = new Map<string, Entry[]>();
  const add = (dir: string, e: Entry) => {
    const list = dirs.get(dir) ?? [];
    if (!list.some((x) => x.name === e.name)) list.push(e);
    dirs.set(dir, list);
  };
  for (const p of paths) {
    if (p.startsWith(`${root}/`)) {
      let dir = root;
      const parts = p.slice(root.length + 1).split('/');
      parts.forEach((name, i) => {
        add(dir, { name, dir: i < parts.length - 1 });
        dir = `${dir}/${name}`;
      });
    } else {
      // Outside the agent's folder: under its own folder's full path.
      const d = p.slice(0, p.lastIndexOf('/')) || '/';
      add(root, { name: d, dir: true });
      add(d, { name: p.slice(d.length + 1), dir: false });
    }
  }
  for (const list of dirs.values()) list.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  return dirs;
}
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
export function FileTree({ task, marks, only, current, onOpen, reload }: { task: Task; marks: Map<string, Decoration>; only?: boolean; current?: string; onOpen: (path: string) => void; reload: number }) {
  const root = task.cwd;
  // Filtered to the changed files: their folders, all open (a click folds one), nothing read from disk.
  const filtered = only ? staticTree([...marks.keys()], root) : null;
  const [folded, setFolded] = useState<Set<string>>(new Set());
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
    if (only) return;
    load(root);
    for (const d of open) if (d.startsWith(`${root}/`)) load(d);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, reload, load, only]);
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
    for (const c of marks.keys()) if (c.startsWith(`${dir}/`)) return true;
    return false;
  };
  const rows = (dir: string, depth: number): React.ReactNode => {
    const got = filtered ? { entries: filtered.get(dir) ?? [] } : dirs.get(dir);
    if (!got || got === 'loading') return <div className="tree-note muted small" style={{ paddingLeft: 8 + depth * 14 }}>{t('Loading…')}</div>;
    if ('error' in got)
      return (
        <div className="tree-error" role="alert" style={{ marginLeft: 6 + depth * 14 }}>
          <Icon name="alert" size={12} />
          <span>{got.error}</span>
        </div>
      );
    const shown = got.entries.filter((e) => showIgnored || !e.ignored);
    if (!shown.length) return <div className="tree-note muted small" style={{ paddingLeft: 8 + depth * 14 }}>{t('Empty folder')}</div>;
    return shown.map((e) => {
      const full = e.name.startsWith('/') ? e.name : `${dir}/${e.name}`;
      const isOpen = e.dir && (filtered ? !folded.has(full) : open.has(full));
      const deco = e.dir ? undefined : marks.get(full);
      const inside = e.dir && holdsChange(full);
      return (
        <div key={full}>
          <button
            className={`tree-row${current === full ? ' current' : ''}${e.ignored ? ' ignored' : ''}${deco ? ` st-${deco.status}` : inside ? ' st-inside' : ''}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            onClick={() => (e.dir ? (filtered ? setFolded((f) => (f.has(full) ? new Set([...f].filter((x) => x !== full)) : new Set([...f, full]))) : toggle(full)) : onOpen(full))}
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
            {deco ? (
              <>
                <DiffStat added={deco.added ?? 0} removed={deco.removed ?? 0} />
                <span className="tree-status" title={t(deco.status)}>{LETTER[deco.status]}</span>
              </>
            ) : inside ? (
              <span className="tree-mark" aria-label={t('Holds changed files')} />
            ) : null}
          </button>
          {isOpen ? rows(full, depth + 1) : null}
        </div>
      );
    });
  };
  return (
    <div className="file-tree" data-testid="file-tree">
      {only ? null : (
      <label className="tree-ignored">
        <span>{t('Show ignored files')}</span>
        <input
          type="checkbox"
          role="switch"
          className="switch switch-sm"
          checked={showIgnored}
          onChange={(e) => {
            setShowIgnored(e.target.checked);
            localStorage.setItem(IGNORED_KEY, e.target.checked ? '1' : '0');
          }}
          data-testid="tree-show-ignored"
        />
      </label>
      )}
      {rows(root, 0)}
    </div>
  );
}
