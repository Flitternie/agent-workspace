import { useCallback, useEffect, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import type { Task } from '../../shared/types';
import { call, errorText } from '../api';
import { t } from '../i18n';
import { Icon } from './bits';
import { DiffStat } from './Content';
import { menuAt, useContextMenu } from './ContextMenu';
import { ConfirmDialog, Modal } from './Dialogs';
import { PATH_DRAG } from './Attachments';
import { maxChatUploadBytes, maxChatUploadCount } from '../../shared/chat-uploads';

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
  // ---- files in and out: dropped on a folder or "Upload files here…"; downloads from a host; paths.
  const menu = useContextMenu();
  const picker = useRef<HTMLInputElement>(null);
  const pickFor = useRef(root);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [status, setStatus] = useState<{ text: string; error?: boolean; undo?: () => void } | null>(null);
  /** A file or folder waiting for "Delete?" to be answered. */
  const [deleting, setDeleting] = useState<{ path: string; dir: boolean } | null>(null);
  /** The row being renamed in place. */
  const [renaming, setRenaming] = useState<string | null>(null);
  /** The row being dragged (to move it within the tree). */
  const dragging = useRef<{ path: string; dir: boolean } | null>(null);
  const [conflict, setConflict] = useState<{ names: string[]; decide: (choice: 'replace' | 'keep' | null) => void } | null>(null);
  const showFolder = (dir: string) => {
    if (dir !== root && !open.has(dir)) toggle(dir);
    load(dir);
  };
  const uploadTo = async (dir: string, files: File[]) => {
    if (!files.length) return;
    if (files.length > maxChatUploadCount) return setStatus({ text: t('Add at most {n} files at a time.', { n: maxChatUploadCount }), error: true });
    try {
      const taken = await call('files:existing', { taskId: task.taskId, dir, names: files.map((f) => f.name) });
      let replace = false;
      if (taken.length) {
        const choice = await new Promise<'replace' | 'keep' | null>((decide) => setConflict({ names: taken, decide }));
        setConflict(null);
        if (!choice) return;
        replace = choice === 'replace';
      }
      for (const [i, file] of files.entries()) {
        setStatus({ text: files.length > 1 ? t('Uploading {name} ({i} of {n})…', { name: file.name, i: i + 1, n: files.length }) : t('Uploading {name}…', { name: file.name }) });
        const path = window.amw.pathForFile(file);
        let bytes: Uint8Array<ArrayBuffer> | undefined;
        if (!path) {
          if (file.size > maxChatUploadBytes) throw new Error(t('{name} is larger than {n} MB.', { name: file.name, n: maxChatUploadBytes / 1_000_000 }));
          bytes = new Uint8Array(await file.arrayBuffer());
        }
        await call('files:uploadTo', { taskId: task.taskId, dir, name: file.name, replace, ...(path ? { path } : { bytes }) });
      }
      setStatus({ text: files.length > 1 ? t('Uploaded {n} files.', { n: files.length }) : t('Uploaded {name}.', { name: files[0].name }) });
    } catch (e) {
      setStatus({ text: t(errorText(e)), error: true });
    } finally {
      showFolder(dir);
    }
  };
  const download = async (path: string, dir: boolean) => {
    setStatus({ text: t('Downloading {name}…', { name: path.split('/').pop() ?? path }) });
    try {
      const saved = await call('files:download', { taskId: task.taskId, path, dir });
      setStatus(saved ? { text: t('Downloaded {name}.', { name: path.split('/').pop() ?? path }) } : null);
    } catch (e) {
      setStatus({ text: t(errorText(e)), error: true });
    }
  };
  const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
  const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
  /** Asks, when `names` are taken in `dir`, whether to replace them or keep both; null: cancelled. */
  const askConflict = async (dir: string, names: string[]): Promise<'replace' | 'keep' | 'fail' | null> => {
    const taken = await call('files:existing', { taskId: task.taskId, dir, names });
    if (!taken.length) return 'fail';
    const choice = await new Promise<'replace' | 'keep' | null>((decide) => setConflict({ names: taken, decide }));
    setConflict(null);
    return choice;
  };
  /** Moves (or renames) a file or folder of the agent's, then offers to put it back. */
  const move = async (from: string, toDir: string, name: string, onConflict: 'fail' | 'replace' | 'keep', verb: 'move' | 'rename') => {
    try {
      const to = await call('files:move', { taskId: task.taskId, from, toDir, name, onConflict });
      load(parentOf(from));
      showFolder(toDir);
      if (to === from) return setStatus(null);
      const back = () => void move(to, parentOf(from), nameOf(from), 'fail', verb).then(() => setStatus(null));
      setStatus({
        text: verb === 'rename' ? t('Renamed to {name}.', { name: nameOf(to) }) : t('Moved {name} to {dir}.', { name: nameOf(to), dir: nameOf(toDir) || toDir }),
        // A replaced file is gone: nothing to put back then.
        ...(onConflict === 'replace' ? {} : { undo: back }),
      });
    } catch (e) {
      setStatus({ text: t(errorText(e)), error: true });
    }
  };
  const moveInto = async (dir: string, from: string) => {
    if (dir === parentOf(from) || dir === from || dir.startsWith(`${from}/`)) return;
    const choice = await askConflict(dir, [nameOf(from)]).catch((e) => (setStatus({ text: t(errorText(e)), error: true }), null));
    if (choice) await move(from, dir, nameOf(from), choice, 'move');
  };
  const rename = async (from: string, name: string) => {
    setRenaming(null);
    const next = name.trim();
    if (!next || next === nameOf(from)) return;
    await move(from, parentOf(from), next, 'fail', 'rename');
  };
  const newFolder = async (dir: string) => {
    try {
      const made = await call('files:mkdir', { taskId: task.taskId, dir, name: t('New folder') });
      showFolder(dir);
      setRenaming(made);
    } catch (e) {
      setStatus({ text: t(errorText(e)), error: true });
    }
  };
  /** Deletes (after "Delete?"): to the Trash here; on a host to its trash folder, with Undo. */
  const remove = async (path: string) => {
    try {
      const { trashed } = await call('files:delete', { taskId: task.taskId, path });
      load(parentOf(path));
      setStatus(
        trashed
          ? {
              text: t('Deleted {name}.', { name: nameOf(path) }),
              undo: () =>
                void call('files:restore', { taskId: task.taskId, trashed, path })
                  .then(() => (load(parentOf(path)), setStatus(null)))
                  .catch((e) => setStatus({ text: t(errorText(e)), error: true })),
            }
          : { text: t('Moved {name} to the Trash.', { name: nameOf(path) }) },
      );
    } catch (e) {
      setStatus({ text: t(errorText(e)), error: true });
    }
  };
  const rowMenu = (e: ReactMouseEvent, path: string, dir: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    const folder = dir ? path : path.slice(0, path.lastIndexOf('/')) || root;
    menu.open(
      menuAt(
        e,
        [
          { id: 'upload', label: t('Upload files here…'), icon: 'attach', onSelect: () => ((pickFor.current = folder), picker.current?.click()) },
          { id: 'new-folder', label: t('New folder'), icon: 'folder', onSelect: () => void newFolder(folder) },
          path !== root ? { id: 'rename', label: t('Rename'), icon: 'pencil', onSelect: () => setRenaming(path) } : null,
          task.host ? { id: 'download', label: dir ? t('Download (as .zip)') : t('Download'), icon: 'download', onSelect: () => void download(path, dir) } : null,
          '-',
          { id: 'copy-path', label: t('Copy path'), icon: 'copy', onSelect: () => void navigator.clipboard.writeText(path) },
          !task.host ? { id: 'reveal', label: t('Show in Finder'), icon: 'external', onSelect: () => void call('files:reveal', { taskId: task.taskId, path }).catch((err) => setStatus({ text: errorText(err), error: true })) } : null,
          path !== root ? '-' : null,
          path !== root ? { id: 'delete', label: t('Delete'), icon: 'trash', danger: true, onSelect: () => setDeleting({ path, dir }) } : null,
        ],
        'tree-menu',
      ),
    );
  };
  // Files from Finder, or a row of this tree being moved.
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files') || (!!dragging.current && Array.from(e.dataTransfer.types).includes(PATH_DRAG));
  /**
   * Dropped on a folder row: into it; on a file row: into its folder; elsewhere in the tree: into the agent's
   * folder. Files from Finder are uploaded there; a row of this tree is moved there.
   */
  const dropProps = (target: string) => ({
    onDragOver: (e: DragEvent) => {
      if (!hasFiles(e) || only) return;
      const moving = dragging.current;
      if (moving && (target === parentOf(moving.path) || target === moving.path || target.startsWith(`${moving.path}/`))) return;
      e.preventDefault();
      e.stopPropagation();
      setDropOn(target);
    },
    onDragLeave: (e: DragEvent) => {
      if (!(e.currentTarget as Node).contains(e.relatedTarget as Node)) setDropOn((d) => (d === target ? null : d));
    },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e) || only) return;
      e.preventDefault();
      e.stopPropagation();
      setDropOn(null);
      const moving = dragging.current;
      dragging.current = null;
      if (moving) void moveInto(target, moving.path);
      else void uploadTo(target, Array.from(e.dataTransfer.files));
    },
  });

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
      // A row being renamed holds a text box: not a button then (a box inside a button does not take typing everywhere).
      const Row = renaming === full ? 'div' : 'button';
      return (
        <div key={full}>
          <Row
            className={`tree-row${current === full ? ' current' : ''}${e.ignored ? ' ignored' : ''}${deco ? ` st-${deco.status}` : inside ? ' st-inside' : ''}${dropOn === (e.dir ? full : dir) ? ' drop-target' : ''}`}
            onContextMenu={(ev) => rowMenu(ev, full, e.dir)}
            draggable={renaming !== full}
            onDragStart={(ev) => {
              // Into a message box: its @path at the caret.
              // Into a message box: its @path; onto a folder of this tree: moved there.
              ev.dataTransfer.setData(PATH_DRAG, JSON.stringify({ path: full, dir: e.dir }));
              ev.dataTransfer.setData('text/plain', full);
              ev.dataTransfer.effectAllowed = 'copyMove';
              dragging.current = { path: full, dir: e.dir };
            }}
            onDragEnd={() => {
              dragging.current = null;
              setDropOn(null);
            }}
            onKeyDown={(ev) => {
              if (ev.key === 'F2' && !only) {
                ev.preventDefault();
                setRenaming(full);
              }
              if ((ev.key === 'Delete' || (ev.key === 'Backspace' && ev.metaKey)) && !only) {
                ev.preventDefault();
                setDeleting({ path: full, dir: e.dir });
              }
            }}
            {...dropProps(e.dir ? full : dir)}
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
            {renaming === full ? (
              <RenameInput name={e.name} dir={e.dir} onDone={(name) => void (name === null ? setRenaming(null) : rename(full, name))} />
            ) : (
              <span className="tree-name truncate">{e.name}</span>
            )}
            {deco ? (
              <>
                <DiffStat added={deco.added ?? 0} removed={deco.removed ?? 0} />
                <span className="tree-status" title={t(deco.status)}>{LETTER[deco.status]}</span>
              </>
            ) : inside ? (
              <span className="tree-mark" aria-label={t('Holds changed files')} />
            ) : null}
          </Row>
          {isOpen ? rows(full, depth + 1) : null}
        </div>
      );
    });
  };
  return (
    <div className={`file-tree${dropOn === root ? ' drop-target' : ''}`} data-testid="file-tree" {...dropProps(root)} onContextMenu={(e) => !only && rowMenu(e, root, true)}>
      {menu.element}
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        data-testid="tree-upload-input"
        onChange={(e) => {
          void uploadTo(pickFor.current, Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      {status ? (
        <div className={`tree-status-line${status.error ? ' error' : ''}`} role={status.error ? 'alert' : 'status'} data-testid="tree-status">
          <span className="truncate">{status.text}</span>
          {status.undo ? (
            <button className="link-btn" onClick={status.undo} data-testid="tree-undo">
              {t('Undo')}
            </button>
          ) : null}
          <button className="icon-btn" aria-label={t('Dismiss')} onClick={() => setStatus(null)}>
            <Icon name="x" size={10} />
          </button>
        </div>
      ) : null}
      {deleting ? (
        <ConfirmDialog
          title={t('Delete {name}?', { name: nameOf(deleting.path) })}
          message={
            <>
              {deleting.dir ? t('The folder and everything in it will be deleted.') : null}{' '}
              {task.host ? t('It goes to a trash folder on {host}: Undo puts it back, and it is cleared after 30 days.', { host: task.host }) : t('It goes to the Trash, where you can get it back.')}
            </>
          }
          confirmLabel={task.host ? t('Delete') : t('Move to Trash')}
          danger
          onConfirm={() => void remove(deleting.path)}
          onClose={() => setDeleting(null)}
        />
      ) : null}
      {conflict ? (
        <Modal title={t('Replace existing files?')} onClose={() => conflict.decide(null)}>
          <div className="confirm" data-testid="upload-conflict">
            <p className="confirm-message">
              {conflict.names.length === 1 ? t('{name} is already in this folder.', { name: conflict.names[0] }) : t('{n} of these files are already in this folder: {names}', { n: conflict.names.length, names: conflict.names.join(', ') })}
            </p>
            <div className="modal-foot">
              <button className="btn" onClick={() => conflict.decide(null)} data-testid="conflict-cancel">
                {t('Cancel')}
              </button>
              <button className="btn" onClick={() => conflict.decide('keep')} data-testid="conflict-keep">
                {t('Keep both')}
              </button>
              <button className="btn btn-primary" autoFocus onClick={() => conflict.decide('replace')} data-testid="conflict-replace">
                {t('Replace')}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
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

/** A row's name being edited in place: Enter (or leaving it) keeps the new name, Esc goes back. A file's extension starts unselected. */
function RenameInput({ name, dir, onDone }: { name: string; dir: boolean; onDone: (name: string | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    const dot = dir ? -1 : name.lastIndexOf('.');
    el.setSelectionRange(0, dot > 0 ? dot : name.length);
  }, [name, dir]);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(value);
  };
  return (
    <input
      ref={input}
      className="tree-rename"
      defaultValue={name}
      aria-label={t('New name')}
      data-testid="tree-rename"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(e.currentTarget.value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(null);
        }
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}
