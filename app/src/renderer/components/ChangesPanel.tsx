import { useEffect, useState } from 'react';
import type { GitChange, Task } from '../../shared/types';
import { resolvePosix } from '../../shared/preview';
import { call, errorText } from '../api';
import { t } from '../i18n';
import type { ChangesScope, FileChange } from '../turn-changes';
import { Icon } from './bits';
import { DiffStat } from './Content';
import { FileTree } from './FileTree';
import { SidePanel, type SideFrame } from './SidePanel';

/** One file in the list: its name, where it is, what happened to it, and its line counts. */
function Row({ path, rel, tag, added, removed, onOpen }: { path: string; rel: string; tag?: string; added?: number; removed?: number; onOpen: () => void }) {
  const name = rel.split('/').pop() ?? rel;
  const dir = rel.slice(0, rel.length - name.length).replace(/\/$/, '');
  return (
    <button className="changes-row" onClick={onOpen} title={path} data-testid="changes-row" data-path={path}>
      <span className="changes-name truncate">
        {name}
        {dir ? <span className="changes-dir"> {dir}</span> : null}
      </span>
      {tag ? <span className="changes-tag">{tag}</span> : null}
      <DiffStat added={added ?? 0} removed={removed ?? 0} />
    </button>
  );
}

const OP: Record<string, string> = { add: 'new', delete: 'deleted', move: 'moved', added: 'new', deleted: 'deleted', renamed: 'moved', untracked: 'new' };

export type ExplorerTab = 'changes' | 'files';

/**
 * The agent's files, in the side column. Changes: the files it changed in its latest turn, in the
 * whole conversation, or everything its repository has not committed (against HEAD, staged or not,
 * new files too); a file opens in the preview with its changes. Files: its folder as a tree.
 */
export function ChangesPanel({
  task,
  turn,
  session,
  scope,
  onScope,
  onOpen,
  onOpenFile,
  tab,
  onTab,
  current,
  frame,
}: {
  task: Task;
  turn: { which: 'current' | 'previous'; files: FileChange[] };
  session: FileChange[];
  scope: ChangesScope;
  onScope: (s: ChangesScope) => void;
  onOpen: (path: string, line?: number) => void;
  /** A file from the tree: opened as it is (not its changes). */
  onOpenFile: (path: string) => void;
  tab: ExplorerTab;
  onTab: (t: ExplorerTab) => void;
  /** The file the preview showed last (highlighted in the tree). */
  current?: string;
  frame: SideFrame;
}) {
  const [git, setGit] = useState<{ top: string; files: GitChange[] } | { noRepo: true } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [again, setAgain] = useState(0);
  // Read when shown, and again as the agent changes files (and on Refresh).
  const lastChange = session.at(-1)?.lastItemId ?? '';
  useEffect(() => {
    if (scope !== 'git' || tab !== 'changes') return;
    let live = true;
    setLoading(true);
    call('git:changes', { taskId: task.taskId })
      .then((g) => live && (setGit(g), setError('')))
      .catch((e) => live && setError(errorText(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [scope, tab, task.taskId, lastChange, again]);
  const rel = (p: string) => {
    const abs = resolvePosix(task.cwd, p);
    return abs.startsWith(`${task.cwd}/`) ? abs.slice(task.cwd.length + 1) : p;
  };
  const files = scope === 'turn' ? turn.files : scope === 'session' ? session : [];
  // Marked in the tree: what the agent changed in this conversation, and what git has not committed.
  const changed = new Set<string>([...session.map((f) => resolvePosix(task.cwd, f.path)), ...(git && 'files' in git ? git.files.map((f) => f.path) : [])]);
  const topTabs = (
    <div className="seg side-tabs" role="tablist" aria-label={t('Files')}>
      <button role="tab" aria-selected={tab === 'changes'} className={tab === 'changes' ? 'on' : ''} onClick={() => onTab('changes')} data-testid="explorer-changes">
        {t('Changes')}
      </button>
      <button role="tab" aria-selected={tab === 'files'} className={tab === 'files' ? 'on' : ''} onClick={() => onTab('files')} data-testid="explorer-files">
        {t('Files')}
      </button>
    </div>
  );
  const tabs = (
    <div className="seg changes-scope" role="tablist" aria-label={t('Changes')}>
      {(
        [
          ['turn', turn.which === 'previous' ? t('Last turn') : t('This turn')],
          ['session', t('This conversation')],
          ['git', t('Uncommitted')],
        ] as const
      ).map(([s, label]) => (
        <button key={s} role="tab" aria-selected={scope === s} className={scope === s ? 'on' : ''} onClick={() => onScope(s)} data-testid={`changes-scope-${s}`}>
          {label}
        </button>
      ))}
    </div>
  );
  return (
    <SidePanel
      title={tab === 'files' ? task.cwd.split('/').pop() || task.cwd : t('Changes')}
      subtitle={tab === 'files' ? `${task.host ? `${task.host}:` : ''}${task.cwd}` : undefined}
      label={tab === 'files' ? t('Files') : t('Changes')}
      testId="changes-panel"
      frame={frame}
      tabs={topTabs}
      options={tab === 'changes' ? tabs : undefined}
      actions={
        scope === 'git' || tab === 'files' ? (
          <button className="icon-btn" title={t('Refresh')} aria-label={t('Refresh')} onClick={() => setAgain((n) => n + 1)} data-testid="changes-refresh">
            <Icon name="refresh" size={13} />
          </button>
        ) : null
      }
    >
      {tab === 'files' ? <FileTree task={task} changed={changed} current={current} onOpen={onOpenFile} reload={again + session.length} /> : null}
      {tab === 'changes' ? (
      <div className="changes-list" data-testid="changes-list">
        {scope !== 'git' ? (
          files.length ? (
            [...files].reverse().map((f) => <Row key={f.path} path={resolvePosix(task.cwd, f.path)} rel={rel(f.path)} tag={OP[f.operation] ? t(OP[f.operation]) : undefined} added={f.added} removed={f.removed} onOpen={() => onOpen(f.path, f.line)} />)
          ) : (
            <div className="muted small pad-x">{scope === 'turn' ? t('No files changed in this turn.') : t('No files changed in this conversation.')}</div>
          )
        ) : error ? (
          <div className="error-text">{error}</div>
        ) : !git && loading ? (
          <div className="muted small pad-x">{t('Loading…')}</div>
        ) : git && 'noRepo' in git ? (
          <div className="muted small pad-x">{t('The agent’s folder is not a git repository.')}</div>
        ) : git && git.files.length ? (
          git.files.map((f) => <Row key={f.path} path={f.path} rel={f.rel} tag={OP[f.status] ? t(OP[f.status]) : undefined} added={f.added} removed={f.removed} onOpen={() => onOpen(f.path)} />)
        ) : git ? (
          <div className="muted small pad-x">{t('Nothing uncommitted.')}</div>
        ) : null}
      </div>
      ) : null}
    </SidePanel>
  );
}
