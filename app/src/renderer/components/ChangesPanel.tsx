import { useEffect, useState } from 'react';
import type { GitChange, Task } from '../../shared/types';
import { resolvePosix } from '../../shared/preview';
import { call, errorText } from '../api';
import { t } from '../i18n';
import type { ChangesScope, FileChange } from '../turn-changes';
import { Icon } from './bits';
import { FileTree, type Decoration } from './FileTree';
import { SidePanel, type SideFrame } from './SidePanel';

/** What the Files tab shows: the whole tree, or only the files changed (in this turn, this conversation, or not committed). */
export type FilesFilter = 'all' | ChangesScope;

const STATUS: Record<string, Decoration['status']> = { add: 'added', delete: 'deleted', move: 'renamed', modify: 'modified', added: 'added', deleted: 'deleted', renamed: 'renamed', modified: 'modified', untracked: 'untracked' };

/**
 * The agent's folder, in the side column, as an editor's explorer: the whole tree, or filtered to the
 * files it changed. Either way a changed file shows its status (M, A, U, D) and line counts, and the
 * folders holding changes are marked; a changed file opens with its changes, any other as it is.
 */
export function ChangesPanel({
  task,
  turn,
  session,
  filter,
  onFilter,
  onOpen,
  onOpenFile,
  current,
  frame,
  filters: offered = ['all', 'turn', 'session', 'git'],
}: {
  task: Task;
  turn: { which: 'current' | 'previous'; files: FileChange[] };
  session: FileChange[];
  filter: FilesFilter;
  onFilter: (f: FilesFilter) => void;
  /** A changed file: opened with its changes. */
  onOpen: (path: string, line?: number) => void;
  /** Any other file: opened as it is. */
  onOpenFile: (path: string) => void;
  /** The file the preview shows (highlighted). */
  current?: string;
  frame: SideFrame;
  /** The filters offered (a research has no single conversation: all files and uncommitted). */
  filters?: FilesFilter[];
}) {
  const [git, setGit] = useState<{ top: string; files: GitChange[] } | { noRepo: true } | null>(null);
  const [error, setError] = useState('');
  const [again, setAgain] = useState(0);
  // What git has not committed: read for its filter, and for the tree's marks; again as the agent changes files.
  const lastChange = session.at(-1)?.lastItemId ?? '';
  useEffect(() => {
    let live = true;
    call('git:changes', { taskId: task.taskId })
      .then((g) => live && (setGit(g), setError('')))
      .catch((e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [task.taskId, lastChange, again]);
  const abs = (p: string) => resolvePosix(task.cwd, p);
  const fromTranscript = (list: FileChange[]) =>
    new Map(list.map((f): [string, Decoration] => [abs(f.path), { status: STATUS[f.operation] ?? 'modified', added: f.added, removed: f.removed, line: f.line }]));
  const fromGit = () => new Map(git && 'files' in git ? git.files.map((f): [string, Decoration] => [f.path, { status: STATUS[f.status] ?? 'modified', added: f.added, removed: f.removed }]) : []);
  // The marks in the whole tree: what git has not committed, and the conversation's changes.
  const marks = filter === 'all' ? new Map([...fromGit(), ...fromTranscript(session)]) : filter === 'git' ? fromGit() : fromTranscript(filter === 'turn' ? turn.files : session);
  const filters = (
    <div className="seg changes-scope" role="tablist" aria-label={t('Show')}>
      {(
        [
          ['all', t('All files')],
          ['turn', turn.which === 'previous' ? t('Last turn') : t('This turn')],
          ['session', t('This conversation')],
          ['git', t('Uncommitted')],
        ] as const
      ).filter(([f]) => offered.includes(f)).map(([f, label]) => (
        <button key={f} role="tab" aria-selected={filter === f} className={filter === f ? 'on' : ''} onClick={() => onFilter(f)} data-testid={`files-filter-${f}`}>
          {label}
        </button>
      ))}
    </div>
  );
  const open = (path: string) => {
    const d = marks.get(path);
    if (d) onOpen(path, d.line);
    else onOpenFile(path);
  };
  const empty = filter !== 'all' && !marks.size && !(filter === 'git' && (!git || 'noRepo' in git));
  return (
    <SidePanel
      title={task.cwd.split('/').pop() || task.cwd}
      subtitle={`${task.host ? `${task.host}:` : ''}${task.cwd}`}
      label={t('Files')}
      testId="files-panel"
      frame={frame}
      options={filters}
      actions={
        <button className="icon-btn" title={t('Refresh')} aria-label={t('Refresh')} onClick={() => setAgain((n) => n + 1)} data-testid="files-refresh">
          <Icon name="refresh" size={13} />
        </button>
      }
    >
      {filter === 'git' && error ? (
        <div className="preview-notice preview-notice-error" role="alert">
          <span className="preview-notice-icon" aria-hidden>
            <Icon name="alert" size={15} />
          </span>
          <div className="preview-notice-body">
            <div className="preview-notice-title">{error}</div>
          </div>
        </div>
      ) : null}
      {filter === 'git' && git && 'noRepo' in git ? (
        <div className="side-empty">
          <span className="side-empty-icon" aria-hidden>
            <Icon name="folder" size={18} />
          </span>
          <p>{t('The agent’s folder is not a git repository.')}</p>
        </div>
      ) : null}
      {empty ? (
        <div className="side-empty">
          <span className="side-empty-icon" aria-hidden>
            <Icon name="diff" size={18} />
          </span>
          <p>{filter === 'turn' ? t('No files changed in this turn.') : filter === 'session' ? t('No files changed in this conversation.') : t('Nothing uncommitted.')}</p>
        </div>
      ) : null}
      {!empty ? <FileTree task={task} marks={marks} only={filter !== 'all'} current={current} onOpen={open} reload={again + session.length} /> : null}
    </SidePanel>
  );
}
