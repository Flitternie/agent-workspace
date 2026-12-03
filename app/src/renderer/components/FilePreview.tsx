import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { highlightLines, shikiLang, type Token } from '../highlight';
import { PRIVATE_ERROR, SENSITIVE_ERROR, codeLanguage, openableKind, dirnamePosix, resolvePosix } from '../../shared/preview';
import type { FilePreview, Task, TranscriptItem } from '../../shared/types';
import { call, errorText } from '../api';
import { t } from '../i18n';
import { Icon } from './bits';
import { DiffStat, DiffView, touchedPaths } from './Content';
import type { FileDiff } from '../../shared/content';
import { Markdown } from './Markdown';
import { OpenInApp } from './OpenInApp';
import { SideTopRow } from './SidePanel';
import { useActiveSkin } from '../skins';

/**
 * A file the agent wrote, in the Focus view's side column. Reading goes through the
 * main process (which only serves files inside the task's folders); the file is read
 * again whenever a later tool call in the conversation touches it.
 */
/** The most of a text file "Load more" asks for (the main process's limit). */
const MAX_TEXT = 16_000_000;

function sizeText(n: number): string {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`;
}

/** Shortens a disambiguation candidate path against the agent's worktree or main repository. */
function formatCandidate(candidate: string, task: Task): { label: string; scope?: string } {
  const norm = (s: string) => s.replace(/\/+$/, '');
  const cwd = norm(task.cwd);
  if (candidate.startsWith(`${cwd}/`)) {
    return { label: candidate.slice(cwd.length + 1), scope: task.worktree ? t('Worktree') : undefined };
  }
  const repoRoot = task.worktree?.parentRepo ? norm(task.worktree.parentRepo) : '';
  if (repoRoot && candidate.startsWith(`${repoRoot}/`)) {
    return { label: candidate.slice(repoRoot.length + 1), scope: t('Main repo') };
  }
  // Handle macOS `/private/tmp` vs `/tmp` alias when matching against repoRoot.
  if (repoRoot && candidate.startsWith(`/private${repoRoot}/`)) {
    return { label: candidate.slice(repoRoot.length + 9), scope: t('Main repo') };
  }
  const parts = candidate.split('/').filter(Boolean);
  return { label: parts.slice(-2).join('/') || candidate };
}

/** Where each preview was scrolled to when its panel unmounted (taskId + path). */
const scrollKept = new Map<string, number>();

export function FilePreviewPanel({
  task,
  path,
  line,
  nonce = 0,
  again = false,
  transcript,
  width,
  maximized,
  onToggleMax,
  onClose,
  onOpenExternal,
  diffs,
  gitDiff,
  showDiff,
  onToggleDiff,
  onPick,
  strip,
}: {
  task: Task;
  path: string;
  /** Show this line (scrolled to, briefly highlighted). */
  line?: number;
  /** Bumped on every request to show this preview: a repeated request jumps and flashes again. */
  nonce?: number;
  /** The file was already shown when asked for again. */
  again?: boolean;
  transcript: TranscriptItem[];
  width?: number;
  maximized?: boolean;
  onToggleMax?: () => void;
  onClose: () => void;
  onOpenExternal?: () => void;
  /** This file's changes (latest turn or whole conversation, from the transcript): offers File / Changes. */
  diffs?: FileDiff[];
  /** Its changes are what git has not committed: read them from the repository instead. */
  gitDiff?: boolean;
  showDiff?: boolean;
  onToggleDiff?: (on: boolean) => void;
  /** Several files have this name: open the one chosen. */
  onPick?: (path: string) => void;
  /** The side column's tabs, on top. */
  strip?: React.ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const bodyBox = useRef<HTMLDivElement>(null);
  const [flash, setFlash] = useState<{ top: number; height: number; key: number } | null>(null);
  const [file, setFile] = useState<FilePreview | null>(null);
  // The path `file` was read for: a jump waits for the new file, not the one still on screen.
  const [loadedFor, setLoadedFor] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [scripts, setScripts] = useState(false);
  const [manual, setManual] = useState(0);
  // A long text file shows its start; "Load more" asks for more of it.
  const [maxBytes, setMaxBytes] = useState<number | undefined>(undefined);
  // Explicit one-click confirmation for soft-sensitive config files (.env, auth.json…). Resets on every path change.
  const [sensitiveOk, setSensitiveOk] = useState(false);
  useEffect(() => {
    setMaxBytes(undefined);
    setSensitiveOk(false);
  }, [path]);
  // Uncommitted changes, read from the repository when they are what this preview shows.
  const [repoDiff, setRepoDiff] = useState<FileDiff | null | undefined>(undefined);
  // A file outside the agent's folder and project is shown as well, without asking: it is shown only
  // to the user, here. Hard-private keys/keystores stay refused in the main process whatever is passed.
  const outsideOk = true;
  // The file as found (an agent's relative path may resolve below a folder it cd-ed into).
  const target = file?.path ?? resolvePosix(task.cwd, path);
  // Changes whenever a finished tool call writes this file (new call, or an existing one completing).
  const stamp = transcript
    .filter((i) => i.role === 'tool' && i.toolStatus === 'completed' && touchedPaths(i).some((p) => resolvePosix(task.cwd, p) === target || target.endsWith(`/${p.replace(/^\.\//, '')}`)))
    .map((i) => `${i.id}:${i.tool?.content.length ?? 0}`)
    .join('|');

  useEffect(() => {
    let live = true;
    setLoading(true);
    call('file:preview', { taskId: task.taskId, path, allowOutside: outsideOk || undefined, allowSensitive: sensitiveOk || undefined, ...(maxBytes ? { maxBytes } : {}) })
      .then((f) => live && (setFile(f), setLoadedFor(path), setError('')))
      .catch((e) => live && (setFile(null), setError(errorText(e))))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [task.taskId, path, stamp, manual, outsideOk, sensitiveOk, maxBytes]);
  useEffect(() => {
    if (!gitDiff) return setRepoDiff(undefined);
    let live = true;
    call('git:diff', { taskId: task.taskId, path: file?.path ?? resolvePosix(task.cwd, path) })
      .then((d) => live && setRepoDiff(d))
      .catch((e) => live && (setRepoDiff(null), setError(errorText(e))));
    return () => {
      live = false;
    };
  }, [gitDiff, task.taskId, task.cwd, path, file?.path, stamp, manual]);
  useEffect(() => {
    setScripts(false);
  }, [path]);
  // Changed on disk by anything (a command, the user's editor, `git checkout`), not only by the agent's
  // file tools: read again. A cheap look at its size and time: every two seconds here, every four on a host.
  const statPath = task.host ? file?.path : path;
  useEffect(() => {
    if (!file || !statPath || file.candidates) return;
    let seen: string | null = null;
    let live = true;
    const look = () =>
      call('file:stat', { taskId: task.taskId, path: statPath, allowOutside: outsideOk || undefined, allowSensitive: sensitiveOk || undefined })
        .then((st) => {
          if (!live || !st) return;
          const sig = `${st.mtimeMs}:${st.size}`;
          if (seen && sig !== seen) setManual((n) => n + 1);
          seen = sig;
        })
        .catch(() => {});
    void look();
    const id = setInterval(look, task.host ? 4000 : 2000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [task.host, task.taskId, statPath, outsideOk, sensitiveOk, !!file]);
  // Asked for again while shown: the panel flashes, as DeepSeek Harness's does.
  const [pulse, setPulse] = useState(0);
  useEffect(() => {
    if (!again) return;
    setPulse(nonce);
    panel.current?.animate([{ boxShadow: 'inset 0 0 0 2px var(--accent)' }, { boxShadow: 'inset 0 0 0 2px transparent' }], { duration: 600, easing: 'ease-out' });
  }, [again, nonce]);
  // The line highlight fades out and goes (it must not linger over a file that changed under it).
  useEffect(() => {
    if (!flash) return;
    const id = setTimeout(() => setFlash(null), 2200);
    return () => clearTimeout(id);
  }, [flash]);
  useEffect(() => setFlash(null), [path]);
  // A line to show: once the file is on screen, scroll it into view and highlight it briefly.
  // Once per request (a reload while open keeps the reader where they are).
  const jumped = useRef(-1);
  // Moving between the side column and the maximized place remounts the panel: keep the reader's place.
  useEffect(() => {
    const el = panel.current;
    const key = `${task.taskId}\n${path}`;
    return () => {
      if (el) scrollKept.set(key, el.scrollTop);
    };
  }, [task.taskId, path]);
  useEffect(() => {
    const key = `${task.taskId}\n${path}`;
    const top = scrollKept.get(key);
    if (top === undefined || !file || loadedFor !== path || (line && jumped.current !== nonce)) return;
    scrollKept.delete(key);
    requestAnimationFrame(() => panel.current && (panel.current.scrollTop = top));
  }, [file, loadedFor, path, task.taskId, line, nonce]);
  useEffect(() => {
    if (!file || loadedFor !== path || !line || jumped.current === nonce) return;
    const id = requestAnimationFrame(() => {
      const box = bodyBox.current;
      const scroller = panel.current;
      const at = box && lineBox(box, line);
      if (!box || !scroller || !at) return;
      jumped.current = nonce;
      const offset = box.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      scroller.scrollTop = Math.max(0, offset + at.top - scroller.clientHeight / 3);
      setFlash({ ...at, key: nonce });
    });
    return () => cancelAnimationFrame(id);
  }, [file, loadedFor, path, line, nonce]);

  const name = path.split('/').pop() ?? path;
  const shownDiffs = (gitDiff ? (repoDiff ? [repoDiff] : []) : diffs) ?? [];
  const scriptsToggle = file?.kind === 'html' ? (
    <label
      className={`preview-scripts-pill${scripts ? ' on' : ''}`}
      title={t('Runs the page’s own scripts, still isolated from the app and the network.')}
    >
      <input
        type="checkbox"
        role="switch"
        className="switch switch-sm"
        checked={scripts}
        onChange={(e) => setScripts(e.target.checked)}
        data-testid="preview-scripts"
      />
      <span>{t('Allow scripts')}</span>
    </label>
  ) : null;

  return (
    <aside
      ref={panel}
      className={`memory preview${strip ? ' side-panel with-tabs' : ''}${maximized ? ' maximized' : ''}`}
      data-pulse={pulse || undefined}
      aria-label={t('File preview')}
      data-testid="file-preview"
      data-path={path}
      style={width && !maximized ? { width } : undefined}
    >
      {/* With tabs: the shared browser-like top, its toolbar the file's (name, where it is, refresh, open with…). */}
      {strip ? (
        <SideTopRow
          tabs={strip}
          maximized={maximized}
          onToggleMax={onToggleMax}
          onClose={onClose}
          testIds={{ max: 'preview-maximize', close: 'preview-close' }}
          toolbar={
            <>
              <span className="side-toolbar-title" title={file?.path ?? path}>
                <span className="panel-title">{name}</span>
                <span className="side-sub mono">
                  <bdi>
                    {task.host ? `${task.host}:` : ''}
                    {file?.path ?? path}
                  </bdi>
                </span>
              </span>
              {scriptsToggle}
              <button className="icon-btn" title={t('Refresh')} aria-label={t('Refresh')} data-testid="preview-refresh" onClick={() => setManual((n) => n + 1)}>
                <Icon name="refresh" size={13} />
              </button>
              {!task.host ? (
                <OpenInApp
                  taskId={task.taskId}
                  path={path}
                  line={line}
                  allowOutside={outsideOk}
                  compact
                  extra={
                    onOpenExternal && openableKind(path)
                      ? [{ label: t('Open in default app'), run: () => (outsideOk ? void call('file:open', { taskId: task.taskId, path, allowOutside: true }).catch((e) => setError(errorText(e))) : onOpenExternal()) }]
                      : undefined
                  }
                />
              ) : null}
            </>
          }
        />
      ) : (
      <div className="preview-top">
      <div className="preview-head">
        <div className="preview-ident">
          <div className="panel-title truncate" title={file?.path ?? path}>
            {name}
          </div>
          <div className="preview-path mono truncate" title={file?.path ?? path}>
            <bdi>
              {task.host ? `${task.host}:` : ''}
              {file?.path ?? path}
            </bdi>
          </div>
        </div>
        {scriptsToggle}
        <button className="icon-btn" title={t('Refresh')} aria-label={t('Refresh')} data-testid="preview-refresh" onClick={() => setManual((n) => n + 1)}>
          <Icon name="refresh" size={13} />
        </button>
        {!task.host ? (
          <OpenInApp
            taskId={task.taskId}
            path={path}
            line={line}
            allowOutside={outsideOk}
            compact
            extra={
              onOpenExternal && openableKind(path)
                ? [{ label: t('Open in default app'), run: () => (outsideOk ? void call('file:open', { taskId: task.taskId, path, allowOutside: true }).catch((e) => setError(errorText(e))) : onOpenExternal()) }]
                : undefined
            }
          />
        ) : null}
        {onToggleMax ? (
          <button className="icon-btn" title={maximized ? t('Back to the side (Esc)') : t('Maximize')} aria-label={maximized ? t('Back to the side (Esc)') : t('Maximize')} data-testid="preview-maximize" onClick={onToggleMax}>
            <Icon name={maximized ? 'collapse' : 'expand'} size={13} />
          </button>
        ) : null}
        <button className="icon-btn" title={t('Close preview')} aria-label={t('Close preview')} data-testid="preview-close" onClick={onClose}>
          <Icon name="x" size={13} />
        </button>
      </div>
      </div>
      )}
      {error ? (
        error.includes(SENSITIVE_ERROR) ? (
          <div className="preview-notice preview-notice-warn" role="status" data-testid="preview-sensitive-notice">
            <span className="preview-notice-icon" aria-hidden>
              <Icon name="shield" size={16} />
            </span>
            <div className="preview-notice-body">
              <div className="preview-notice-title">{t(SENSITIVE_ERROR)}</div>
              <div className="preview-notice-sub">{t('Read-only preview stays local and is not sent to the agent.')}</div>
              <div className="preview-notice-actions">
                <button type="button" className="btn btn-sm" onClick={() => setSensitiveOk(true)} data-testid="preview-show-sensitive">
                  {t('Preview read-only anyway')}
                </button>
              </div>
            </div>
          </div>
        ) : error.includes(PRIVATE_ERROR) ? (
          <div className="preview-notice preview-notice-blocked" role="alert">
            <span className="preview-notice-icon" aria-hidden>
              <Icon name="shield" size={16} />
            </span>
            <div className="preview-notice-body">
              <div className="preview-notice-title">{t(PRIVATE_ERROR)}</div>
            </div>
          </div>
        ) : (
          <div className="preview-notice preview-notice-error" role="alert">
            <span className="preview-notice-icon" aria-hidden>
              <Icon name="alert" size={16} />
            </span>
            <div className="preview-notice-body">
              <div className="preview-notice-title">{error}</div>
            </div>
          </div>
        )
      ) : null}
      {!file && loading ? <div className="muted small">{t('Loading…')}</div> : null}
      {file?.candidates ? (
        <div className="preview-candidates" data-testid="preview-candidates">
          <div className="preview-candidates-head">
            <Icon name="file" size={14} />
            <span>{t('Several files are named {name}. Which one?', { name })}</span>
          </div>
          <div className="preview-candidates-list">
            {file.candidates.map((c) => {
              const info = formatCandidate(c, task);
              return (
                <button key={c} type="button" className="preview-candidate-btn" onClick={() => onPick?.(c)} title={c} data-testid="preview-candidate">
                  <span className="preview-candidate-top">
                    <Icon name="file" size={13} />
                    <span className="preview-candidate-name truncate mono">{info.label}</span>
                    {info.scope ? <span className="preview-candidate-tag">{info.scope}</span> : null}
                  </span>
                  <span className="preview-candidate-path mono">
                    <bdi>{c}</bdi>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      {(gitDiff ? repoDiff : diffs?.length) && onToggleDiff ? (
        <div className="seg preview-seg" role="tablist">
          <button role="tab" aria-selected={!showDiff} className={showDiff ? '' : 'on'} onClick={() => onToggleDiff(false)} data-testid="show-file">
            {t('File')}
          </button>
          <button role="tab" aria-selected={!!showDiff} className={showDiff ? 'on' : ''} onClick={() => onToggleDiff(true)} data-testid="show-diff">
            {t('Changes')} <DiffStat added={shownDiffs.reduce((n, d) => n + d.added, 0)} removed={shownDiffs.reduce((n, d) => n + d.removed, 0)} />
          </button>
        </div>
      ) : null}
      {showDiff && shownDiffs.length ? (
        <div className="preview-diffs" data-testid="preview-diffs">
          {shownDiffs.map((d, i) => (
            <DiffView key={i} diff={d} />
          ))}
        </div>
      ) : file?.binary ? (
        <div className="preview-notice preview-binary" data-testid="preview-binary">
          <span className="preview-notice-icon" aria-hidden>
            <Icon name="file" size={15} />
          </span>
          <div className="preview-notice-body">
            <div className="preview-notice-title">{t('Binary file, {size}. It is not shown as text.', { size: sizeText(file.size) })}</div>
          </div>
        </div>
      ) : file && !file.candidates ? (
        <div className="preview-body" ref={bodyBox}>
          <PreviewBody task={task} file={file} scripts={scripts} version={stamp + manual} outsideOk={outsideOk} />
          {file.truncated ? (
            <div className="preview-more muted small" data-testid="preview-truncated">
              <span>{t('Showing the first {shown} of {total}.', { shown: sizeText(file.truncated.shown), total: sizeText(file.truncated.total) })}</span>
              {file.truncated.shown < MAX_TEXT ? (
                <button type="button" className="btn btn-sm" onClick={() => setMaxBytes(Math.min(file.truncated!.shown * 4, MAX_TEXT))} data-testid="preview-more">
                  {t('Load more')}
                </button>
              ) : null}
            </div>
          ) : null}
          {flash ? <div key={flash.key} className="line-flash" style={{ top: flash.top, height: flash.height }} data-testid="line-flash" /> : null}
        </div>
      ) : null}
    </aside>
  );
}

function PreviewBody({ task, file, scripts, version, outsideOk }: { task: Task; file: FilePreview; scripts: boolean; version: string; outsideOk: boolean }) {
  const dir = dirnamePosix(file.path);
  // Relative images load through the same checked reader, as data URLs. `version` reloads them on refresh.
  // A document from outside the agent's folder shows its own images too (keys and credentials never).
  const image = useCallback((src: string, alt: string) => <MdImage key={`${src}@${version}`} taskId={task.taskId} dir={dir} src={src} alt={alt} outsideOk={outsideOk} />, [task.taskId, dir, version, outsideOk]);
  if (file.kind === 'image') return <img className="preview-image" src={file.dataUrl} alt={file.path} />;
  if (file.kind === 'markdown')
    return (
      <div className="preview-doc">
        <Markdown text={file.text ?? ''} image={image} />
      </div>
    );
  if (file.kind === 'html')
    // No allow-same-origin, ever: with scripts on, the page would otherwise be able to reach the app.
    return <iframe key={`${file.frameUrl}${scripts}`} className="preview-frame" title={file.path} src={file.frameUrl} sandbox={scripts ? 'allow-scripts' : ''} data-testid="preview-frame" />;
  // Chromium's own PDF viewer (a sandboxed frame would turn it off; the document runs nothing of its own).
  if (file.kind === 'pdf') return <iframe key={file.frameUrl} className="preview-frame preview-pdf" title={file.path} src={file.frameUrl} data-testid="preview-pdf" />;
  // A Word document as macOS converted it: no scripts, nothing loaded.
  if (file.kind === 'document') return <iframe key={file.frameUrl} className="preview-frame preview-document" title={file.path} src={file.frameUrl} sandbox="" data-testid="preview-frame" />;
  // A Jupyter notebook: its cells and their outputs (the JSON when it cannot be read as one).
  if (/\.ipynb$/i.test(file.path)) {
    const nb = parseNotebook(file.text ?? '');
    if (nb) return <NotebookView nb={nb} image={image} />;
  }
  // CSV / TSV: a table.
  if (/\.(csv|tsv)$/i.test(file.path) && (file.text?.length ?? 0) <= HIGHLIGHT_MAX) return <TableView text={file.text ?? ''} tab={/\.tsv$/i.test(file.path)} />;
  // Source and structured text get colours (VS Code's grammars) and line numbers; very large files stay plain.
  const lang = shikiLang(file.path) ?? codeLanguage(file.path);
  if (lang && (file.text?.length ?? 0) <= HIGHLIGHT_MAX) return <CodeView text={file.text ?? ''} lang={lang} />;
  // Plain text one line per row (so a line can be found even where rows wrap); huge files stay one block.
  const text = file.text ?? '';
  if (text.length <= HIGHLIGHT_MAX)
    return (
      <pre className="preview-text" data-testid="preview-text">
        {text.split('\n').map((l, i) => (
          <div key={i} data-line={i + 1}>
            {l || '\u200b'}
          </div>
        ))}
      </pre>
    );
  return <pre className="preview-text">{text}</pre>;
}

/** Where a line sits inside the preview body: a row that names it, or the line's text in a code block. */
function lineBox(box: HTMLElement, line: number): { top: number; height: number } | null {
  const origin = box.getBoundingClientRect().top;
  const row = box.querySelector<HTMLElement>(`[data-line="${line}"]`);
  if (row) {
    const r = row.getBoundingClientRect();
    return { top: r.top - origin, height: r.height };
  }
  const code = box.querySelector<HTMLElement>('.preview-code pre code') ?? box.querySelector<HTMLElement>('.preview-code pre');
  if (!code) return null;
  // Walk the text to the start of the line (past line-1 newlines) and measure a one-character range there.
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  let left = line - 1;
  let last: Text | null = null;
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    last = n;
    let from = 0;
    while (left > 0) {
      const k = n.data.indexOf('\n', from);
      if (k < 0) break;
      left--;
      from = k + 1;
    }
    if (left === 0 && from < n.data.length) {
      const range = document.createRange();
      range.setStart(n, from);
      range.setEnd(n, Math.min(from + 1, n.data.length));
      const r = range.getBoundingClientRect();
      const lh = parseFloat(getComputedStyle(code).lineHeight) || r.height;
      return { top: r.top + r.height / 2 - lh / 2 - origin, height: lh };
    }
    if (left === 0) continue; // the line starts in the next text node
  }
  // Past the end: the last line.
  if (!last) return null;
  const range = document.createRange();
  range.selectNodeContents(last);
  const rects = range.getClientRects();
  const r = rects[rects.length - 1];
  return r ? { top: r.top - origin, height: r.height } : null;
}

const HIGHLIGHT_MAX = 200_000;

/** A source file as a highlighted code block (with its Copy button). */
function CodeView({ text, lang }: { text: string; lang: string }) {
  const { module: activeSkin } = useActiveSkin();
  const scheme = activeSkin.scheme === 'dark' ? 'dark' : 'light';
  const lines = text.replace(/\n$/, '').split('\n');
  // Plain rows at once (the line jump can find them), coloured when the grammar has loaded.
  const [tokens, setTokens] = useState<Token[][] | null>(null);
  useEffect(() => {
    let live = true;
    setTokens(null);
    void highlightLines(text.replace(/\n$/, ''), lang, scheme).then((t) => live && setTokens(t));
    return () => {
      live = false;
    };
  }, [text, lang, scheme]);
  const [copied, setCopied] = useState(false);
  return (
    <div className="preview-code" data-testid="preview-code" data-lang={lang} data-colored={tokens ? 'true' : undefined}>
      <div className="md-code-head preview-code-head">
        <span>{lang}</span>
        <button
          className="md-copy"
          onClick={() =>
            void navigator.clipboard.writeText(text).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            })
          }
          aria-label={t('Copy')}
        >
          <Icon name={copied ? 'check' : 'file'} size={11} /> {copied ? t('Copied') : t('Copy')}
        </button>
      </div>
      <div className="preview-lines" style={{ ['--gutter' as string]: `${String(lines.length).length}ch` }}>
        {lines.map((l, i) => (
          <div key={i} className="pl" data-line={i + 1}>
            <span className="ln" aria-hidden>
              {i + 1}
            </span>
            <span className="lc">
              {tokens?.[i]
                ? tokens[i].map((tk, k) => (
                    <span key={k} style={{ color: tk.color, fontStyle: tk.fontStyle && tk.fontStyle & 1 ? 'italic' : undefined, fontWeight: tk.fontStyle && tk.fontStyle & 2 ? 600 : undefined }}>
                      {tk.content}
                    </span>
                  ))
                : l || '\u200b'}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** CSV / TSV rows as cells: quotes, escaped quotes and separators or line breaks inside quotes. */
export function parseDelimited(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const TABLE_ROWS = 2000;

function TableView({ text, tab }: { text: string; tab: boolean }) {
  const rows = useMemo(() => parseDelimited(text, tab ? '\t' : ','), [text, tab]);
  const [head, ...body] = rows;
  if (!head) return <pre className="preview-text">{text}</pre>;
  return (
    <div className="preview-table-wrap">
      <table className="preview-table" data-testid="preview-table">
        <thead>
          <tr>
            <th className="rn" aria-hidden />
            {head.map((h, i) => (
              <th key={i}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.slice(0, TABLE_ROWS).map((r, i) => (
            // data-line: the file's line for this row (the header is line 1), for the line jump.
            <tr key={i} data-line={i + 2}>
              <td className="rn">{i + 1}</td>
              {head.map((_, k) => (
                <td key={k}>{r[k] ?? ''}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {body.length > TABLE_ROWS ? <div className="muted small preview-table-more">{t('First {n} of {total} rows', { n: TABLE_ROWS, total: body.length })}</div> : null}
    </div>
  );
}

function MdImage({ taskId, dir, src, alt, outsideOk }: { taskId: string; dir: string; src: string; alt: string; outsideOk: boolean }) {
  const [url, setUrl] = useState(/^data:image\//i.test(src) ? src : '');
  const [failed, setFailed] = useState('');
  const web = /^https?:/i.test(src);
  useEffect(() => {
    if (url || web) return;
    let path = src.replace(/[?#].*$/, '');
    try {
      path = decodeURI(path);
    } catch {
      // keep as written
    }
    call('file:preview', { taskId, path: resolvePosix(dir, path), allowOutside: outsideOk || undefined })
      .then((f) => (f.kind === 'image' && f.dataUrl ? setUrl(f.dataUrl) : setFailed(t('Not an image'))))
      .catch((e) => setFailed(errorText(e)));
  }, [taskId, dir, src]);
  // Web images stay links: nothing loads from the network without a click.
  if (web)
    return (
      <a href={src} target="_blank" rel="noreferrer">
        {alt || src}
      </a>
    );
  if (url) return <img src={url} alt={alt} />;
  return (
    <span className="muted small" title={failed || src}>
      [{alt || src}]
    </span>
  );
}

interface NbCell {
  kind: 'markdown' | 'code' | 'raw';
  source: string;
  count?: number | null;
  outputs: Array<{ text?: string; image?: string; error?: string }>;
}

const joinSrc = (v: unknown) => (Array.isArray(v) ? v.join('') : typeof v === 'string' ? v : '');

/** A notebook's cells, with what each output shows (text, an image, an error); null if it is not one. */
export function parseNotebook(text: string): { lang: string; cells: NbCell[] } | null {
  let nb: { cells?: unknown[]; metadata?: { language_info?: { name?: string }; kernelspec?: { language?: string } } };
  try {
    nb = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(nb.cells)) return null;
  const lang = nb.metadata?.language_info?.name ?? nb.metadata?.kernelspec?.language ?? 'python';
  const cells = nb.cells.map((raw): NbCell => {
    const c = raw as { cell_type?: string; source?: unknown; execution_count?: number | null; outputs?: unknown[] };
    const outputs = (Array.isArray(c.outputs) ? c.outputs : []).map((o) => {
      const out = o as { output_type?: string; text?: unknown; data?: Record<string, unknown>; ename?: string; evalue?: string };
      if (out.output_type === 'error') return { error: `${out.ename ?? 'Error'}: ${out.evalue ?? ''}` };
      if (out.output_type === 'stream') return { text: joinSrc(out.text) };
      const data = out.data ?? {};
      for (const type of ['image/png', 'image/jpeg', 'image/gif']) if (typeof data[type] === 'string') return { image: `data:${type};base64,${(data[type] as string).replace(/\s+/g, '')}` };
      if (data['image/svg+xml']) return { image: `data:image/svg+xml;utf8,${encodeURIComponent(joinSrc(data['image/svg+xml']))}` };
      return { text: joinSrc(data['text/plain']) };
    });
    return { kind: c.cell_type === 'markdown' ? 'markdown' : c.cell_type === 'raw' ? 'raw' : 'code', source: joinSrc(c.source), count: c.execution_count, outputs: outputs.filter((x) => x.text || x.image || x.error) };
  });
  return { lang, cells };
}

function NotebookView({ nb, image }: { nb: { lang: string; cells: NbCell[] }; image: (src: string, alt: string) => React.ReactNode }) {
  return (
    <div className="notebook" data-testid="preview-notebook">
      {nb.cells.map((c, i) => (
        <div key={i} className={`nb-cell nb-${c.kind}`}>
          {c.kind === 'markdown' ? (
            <div className="preview-doc">
              <Markdown text={c.source} image={image} />
            </div>
          ) : (
            <>
              <div className="nb-in">
                <span className="nb-count mono">{c.kind === 'code' ? `[${c.count ?? ' '}]` : ''}</span>
                {c.source.length <= HIGHLIGHT_MAX ? <CodeView text={c.source} lang={c.kind === 'code' ? (shikiLang(`x.${nb.lang === 'python' ? 'py' : nb.lang}`) ?? nb.lang) : 'text'} /> : <pre className="preview-text">{c.source}</pre>}
              </div>
              {c.outputs.map((o, j) =>
                o.image ? (
                  <img key={j} className="nb-image" src={o.image} alt="" />
                ) : (
                  <pre key={j} className={`nb-out mono${o.error ? ' error-text' : ''}`}>
                    {(o.error ?? o.text ?? '').slice(0, 20_000)}
                  </pre>
                ),
              )}
            </>
          )}
        </div>
      ))}
    </div>
  );
}
