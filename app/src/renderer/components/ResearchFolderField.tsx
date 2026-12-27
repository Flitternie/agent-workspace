import { useEffect, useMemo, useRef, useState } from 'react';
import { isResearchDir } from '../../shared/research';
import type { WorkspaceSnapshot } from '../../shared/types';
import { call } from '../api';
import { t } from '../i18n';
import { Icon } from './bits';

type Folder = { name: string; git?: boolean; research?: boolean };

/** Clean relative folder path when the user typed a new subfolder to create (null if empty, invalid, or already exists). */
export function newResearchFolder(raw: string, existingNames: string[], parentExists: boolean, loaded: boolean): string | null {
  const clean = raw.trim().replace(/^\.\/+|\/+$/g, '');
  if (!clean || !loaded || !isResearchDir(clean)) return null;
  const leaf = clean.includes('/') ? clean.slice(clean.lastIndexOf('/') + 1) : clean;
  if (parentExists && existingNames.includes(leaf)) return null;
  return clean;
}

/**
 * Where a research is kept: a folder of its project (typed with completion, picked from the list of the
 * project's folders, or created automatically by typing a new relative path); empty is the project's own folder.
 * Deeper paths complete folder by folder.
 */
export function ResearchFolderField({ snapshot, projectId, value, onChange, testId }: { snapshot: WorkspaceSnapshot; projectId: string; value: string; onChange: (v: string) => void; testId: string }) {
  const project = snapshot.projects.find((p) => p.projectId === projectId);
  const [top, setTop] = useState<Folder[] | null>(null);
  const [deeper, setDeeper] = useState<{ parent: string; names: string[]; exists: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setTop(null);
    if (!projectId) return;
    let live = true;
    call('research:folders', { projectId })
      .then((f) => live && setTop(f))
      .catch(() => live && setTop([]));
    return () => {
      live = false;
    };
  }, [projectId]);

  // Typed past a folder ("a/b"): the folders in "a", as the project chooser lists them.
  const cut = value.lastIndexOf('/');
  const parent = cut > 0 ? value.slice(0, cut) : '';
  const prefix = (cut >= 0 ? value.slice(cut + 1) : value).toLowerCase();
  useEffect(() => {
    if (!parent || !project) return setDeeper(null);
    let live = true;
    const dir = `${project.rootPath.replace(/\/+$/, '')}/${parent}`;
    call('fs:listDirs', { dir, ...(project.host ? { host: project.host } : {}) })
      .then((r) => live && setDeeper({ parent, names: r.names.filter((n) => !n.startsWith('.')), exists: r.exists }))
      .catch(() => live && setDeeper({ parent, names: [], exists: false }));
    return () => {
      live = false;
    };
  }, [parent, project]);

  const list = parent ? (deeper?.parent === parent ? deeper.names.map((name) => ({ name })) : []) : (top ?? []);
  const loaded = parent ? deeper?.parent === parent : top !== null;
  const parentExists = parent ? !!deeper?.exists : true;
  const choices: Folder[] = useMemo(() => list.filter((f) => f.name && f.name.toLowerCase().includes(prefix)).slice(0, 200), [list, prefix]);
  const clean = value.trim().replace(/^\.\/+|\/+$/g, '');
  const createPath = useMemo(() => newResearchFolder(value, list.map((f) => f.name), parentExists, loaded), [value, list, parentExists, loaded]);
  const invalidTyped = !!clean && !isResearchDir(clean);

  type Option = { kind: 'create'; path: string } | { kind: 'folder'; folder: Folder };
  const options = useMemo<Option[]>(
    () => [
      ...(createPath ? [{ kind: 'create' as const, path: createPath }] : []),
      ...choices.map((folder) => ({ kind: 'folder' as const, folder })),
    ],
    [createPath, choices],
  );
  const usable = useMemo(() => options.filter((o) => o.kind === 'create' || !o.folder.research), [options]);
  useEffect(() => setActive(0), [value]);

  // Closed by a click elsewhere.
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', away);
    return () => window.removeEventListener('mousedown', away);
  }, [open]);

  const pick = (o: Option) => {
    if (o.kind === 'create') {
      onChange(o.path);
      setOpen(false);
      return;
    }
    if (o.folder.research) return;
    onChange(parent ? `${parent}/${o.folder.name}` : o.folder.name);
    setOpen(false);
  };

  return (
    <div className="field research-folder" ref={box}>
      <label>{t('Where it is kept')}</label>
      <input
        className="input mono"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (!open || !usable.length) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : usable.length - 1)) % usable.length);
          } else if (e.key === 'Enter' || e.key === 'Tab') {
            const current = usable[active];
            if (!current) return;
            if (current.kind === 'create') {
              if (e.key === 'Tab') return;
              e.preventDefault();
              pick(current);
            } else if (prefix !== current.folder.name.toLowerCase()) {
              e.preventDefault();
              pick(current);
            }
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            setOpen(false);
          }
        }}
        placeholder={t('The project’s own folder (or type a new subfolder name)')}
        spellCheck={false}
        data-testid={testId}
      />
      {open && projectId ? (
        <div className="project-pop research-folder-pop" data-own-esc data-testid={`${testId}-pop`}>
          <div className="project-list" role="listbox">
            {!loaded ? <div className="muted small project-loading">{t('Reading the project’s folders…')}</div> : null}
            {invalidTyped ? <div className="warn-text small project-loading">{t('Use letters, numbers, ., _, -, or / (no spaces).')}</div> : null}
            {loaded && !options.length && !invalidTyped ? (
              <div className="muted small project-loading">{t('Type a new name to create a subfolder here.')}</div>
            ) : null}
            {options.map((o) =>
              o.kind === 'create' ? (
                <button
                  key={`create:${o.path}`}
                  type="button"
                  role="option"
                  aria-selected={usable[active] === o}
                  className={`project-item${usable[active] === o ? ' active' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(o)}
                  data-testid="research-folder-create"
                >
                  <Icon name="plus" size={14} />
                  <span className="project-item-text">
                    <span className="project-item-name">
                      {t('Create folder')} <span className="mono">{o.path}</span>
                    </span>
                    <span className="project-item-path">{t('Created automatically when you create the team')}</span>
                  </span>
                  <span className="tag">{t('New')}</span>
                </button>
              ) : (
                <button
                  key={o.folder.name}
                  type="button"
                  role="option"
                  aria-selected={usable[active] === o}
                  className={`project-item${usable[active] === o ? ' active' : ''}`}
                  disabled={o.folder.research}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(o)}
                  data-testid="research-folder-option"
                >
                  <Icon name="folder" size={14} />
                  <span className="project-item-text">
                    <span className="project-item-name mono">{parent ? `${parent}/` : ''}{o.folder.name}</span>
                  </span>
                  {o.folder.research ? <span className="muted small">{t('Has a team')}</span> : o.folder.git ? <span className="tag">{t('Repository')}</span> : null}
                </button>
              ),
            )}
          </div>
        </div>
      ) : null}
      <div className="muted small">{t('The team and its agents work here; type a new name to create a subfolder, or leave empty for the project’s own folder.')}</div>
    </div>
  );
}
