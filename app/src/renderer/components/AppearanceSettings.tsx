import { useRef, useState } from 'react';
import {
  MAX_THEME_BYTES,
  validateThemeCss,
  type BuiltinThemeId,
  type ThemePayload,
  type ThemeSwatch,
} from '../../shared/themes';
import type { WorkspaceSnapshot } from '../../shared/types';
import { call, errorText } from '../api';
import { t } from '../i18n';
import { Icon } from './bits';
import { VibeSkinModal, type VibeSkinTarget } from './VibeSkinModal';

interface BuiltinCardSpec {
  id: BuiltinThemeId;
  label: string;
  desc: string;
  swatch: ThemeSwatch;
}

const BUILTIN_CARDS: BuiltinCardSpec[] = [
  {
    id: 'standard',
    label: 'Standard',
    desc: 'Classic left sidebar, header controls',
    swatch: { sidebar: '#eceef2', bg: '#ffffff', bubble: '#eef1f6', composer: '#ffffff', accent: '#2563eb', line: '#d4d8e0', shell: 'sidebar' },
  },
  {
    id: 'standard-dark',
    label: 'Standard Dark',
    desc: 'Classic left sidebar in dark slate',
    swatch: { sidebar: '#111317', bg: '#16181d', bubble: '#222630', composer: '#1d2027', accent: '#60a5fa', line: '#2b303b', shell: 'sidebar', dark: true },
  },
  {
    id: 'studio',
    label: 'Studio',
    desc: 'Frosted frame, floating canvas & composer',
    swatch: { sidebar: '#f3f3f4', bg: '#ffffff', bubble: '#f0f0f2', composer: '#ffffff', accent: '#171717', line: '#dcdce0', shell: 'sidebar', inset: true },
  },
  {
    id: 'studio-dark',
    label: 'Studio Dark',
    desc: 'Dark frosted frame, floating dark canvas',
    swatch: { sidebar: '#111113', bg: '#18181b', bubble: '#27272c', composer: '#202024', accent: '#f4f4f5', line: '#303036', shell: 'sidebar', inset: true, dark: true },
  },
  {
    id: 'editorial',
    label: 'Editorial',
    desc: 'Collapsible rail, hover peek & floating panel',
    swatch: { sidebar: '#f3f1ea', bg: '#faf9f5', bubble: '#efeae0', composer: '#ffffff', accent: '#d97757', line: '#e2dcd0', shell: 'rail', floatingSide: true },
  },
  {
    id: 'editorial-dark',
    label: 'Editorial Dark',
    desc: 'Collapsible rail, warm charcoal editorial',
    swatch: { sidebar: '#181714', bg: '#1f1e1b', bubble: '#2c2a25', composer: '#282622', accent: '#d97757', line: '#38352f', shell: 'rail', floatingSide: true, dark: true },
  },
];

function ThemeMiniPreview({ swatch }: { swatch: ThemeSwatch }) {
  const shell = swatch.shell ?? 'sidebar';
  const main = (
    <span
      className="theme-preview-main"
      style={{ background: swatch.bg, ...(swatch.inset ? { borderColor: swatch.line } : {}) }}
    >
      <span
        className="theme-preview-bubble"
        style={{
          background: swatch.bubble,
          ...(swatch.sharp ? { borderLeft: `2px solid ${swatch.accent}` } : {}),
        }}
      />
      <span className="theme-preview-reply">
        <i style={{ background: swatch.line }} />
        <i style={{ background: swatch.line, width: '66%' }} />
      </span>
      <span className="theme-preview-input" style={{ background: swatch.composer, borderColor: swatch.line }}>
        <i style={{ background: swatch.accent }} />
      </span>
    </span>
  );

  if (shell === 'tabs') {
    return (
      <span
        className={`theme-preview shell-tabs-mini${swatch.sharp ? ' sharp' : ''}${swatch.dark ? ' dark' : ''}`}
        aria-hidden
        style={{ background: swatch.bg }}
      >
        <span className="theme-preview-tabs" style={{ background: swatch.sidebar, borderColor: swatch.line }}>
          <i style={{ background: swatch.accent }} />
          <i style={{ background: swatch.line }} />
          <i style={{ background: swatch.line }} />
        </span>
        <span className="theme-preview-body">
          <span className="theme-preview-side" style={{ background: swatch.sidebar, borderRight: `1px solid ${swatch.line}` }}>
            <i style={{ background: swatch.line }} />
            <i style={{ background: swatch.accent, opacity: 0.75 }} />
          </span>
          {main}
        </span>
        {swatch.statusbar ? (
          <span className="theme-preview-status" style={{ background: swatch.sidebar, borderColor: swatch.line }}>
            <i style={{ background: swatch.accent }} />
            <i style={{ background: swatch.line, marginLeft: 'auto' }} />
          </span>
        ) : null}
      </span>
    );
  }

  const side = (
    <span className="theme-preview-side" style={{ background: swatch.sidebar }}>
      <i style={{ background: swatch.line }} />
      <i style={{ background: swatch.accent, opacity: 0.75 }} />
      <i style={{ background: swatch.line }} />
    </span>
  );

  return (
    <span
      className={`theme-preview shell-${shell}-mini${swatch.inset ? ' inset' : ''}${swatch.sharp ? ' sharp' : ''}${swatch.dark ? ' dark' : ''}`}
      aria-hidden
      style={{ background: swatch.inset ? swatch.sidebar : swatch.bg }}
    >
      {shell === 'right' ? (
        <>
          {main}
          {side}
        </>
      ) : (
        <>
          {side}
          {main}
        </>
      )}
    </span>
  );
}

/**
 * Settings › Appearance: one unified single-select skin gallery.
 * Each built-in preset or user `.css` skin cohesively defines its outer window shell (`@shell:`),
 * inner layout harness (`@layout:`), palette, right side panel, workmap, and optional slots.
 */
export function AppearanceSettings({
  theme,
  snapshot,
  onOpenTask,
}: {
  theme: ThemePayload;
  snapshot?: WorkspaceSnapshot;
  onOpenTask?: (taskId: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pendingTrust, setPendingTrust] = useState<{ id: string; label: string } | null>(null);
  const [vibeTarget, setVibeTarget] = useState<VibeSkinTarget | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const custom = theme.customCss;
  const files = theme.availableFiles ?? [];
  const customActive = !!custom?.enabled;
  const activeFile = customActive ? (custom.file ?? 'custom.css') : '';
  const shownError = error || theme.error || '';
  const nonDefault = customActive || theme.theme !== 'standard';

  return (
    <div className="appearance-stack" data-testid="appearance-settings">
      <div className="appearance-bar">
        <div className="appearance-tools">
          {snapshot && onOpenTask ? (
            <button
              type="button"
              className="btn btn-sm btn-primary vibe-create-btn"
              disabled={busy}
              data-testid="vibe-create-skin"
              onClick={() => setVibeTarget({})}
            >
              <Icon name="spark" size={12} />
              {t('Vibe create')}
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busy}
            data-testid="custom-theme-starter-pack"
            onClick={() => void run(() => call('theme:createStarterPack', {}))}
          >
            {t('New Pack (.tsx)')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busy}
            data-testid="custom-theme-starter"
            onClick={() => void run(() => call('theme:createStarter', {}))}
          >
            {t('New CSS')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busy}
            data-testid="custom-theme-import"
            onClick={() => input.current?.click()}
          >
            {t('Import…')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busy}
            data-testid="custom-theme-dir"
            title={theme.themesDir}
            onClick={() => void run(() => call('theme:openDir', {}))}
          >
            {t('Open folder')}
          </button>
        </div>
      </div>

      {(() => {
        const trustTarget =
          pendingTrust ??
          (theme.scriptUntrusted && theme.packId ? { id: theme.packId, label: theme.customCss?.name ?? theme.packId } : null);
        if (!trustTarget) return null;
        return (
          <div className="skin-trust-bar" role="alert" data-testid="skin-trust-bar" data-amw-protected="">
            <span className="small truncate">
              {t('Trust script in "{name}"?', { name: trustTarget.label })}
            </span>
            <div className="row">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy}
                data-testid="skin-trust-confirm"
                onClick={() =>
                  void run(async () => {
                    await call('theme:trustPack', { packId: trustTarget.id, trusted: true, activate: true });
                    setPendingTrust(null);
                  })
                }
              >
                {t('Trust & Enable')}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void run(() => call('theme:openFile', { file: trustTarget.id, target: 'script' }))}
              >
                {t('Inspect')}
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPendingTrust(null)}>
                {t('Cancel')}
              </button>
            </div>
          </div>
        );
      })()}

      <div className="theme-cards" role="radiogroup" aria-label={t('Theme')}>
        {BUILTIN_CARDS.map((item) => {
          const selected = !customActive && theme.theme === item.id;
          return (
            <div key={item.id} className={`theme-card-wrap${selected ? ' on' : ''}`}>
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                className="theme-card-btn"
                disabled={busy}
                data-testid={`theme-${item.id}`}
                onClick={() => void run(() => call('theme:set', { theme: item.id }))}
              >
                <ThemeMiniPreview swatch={item.swatch} />
                <span className="theme-card-meta">
                  <span className="theme-card-title">
                    <span className="truncate">{item.id === 'standard' ? t('Standard') : item.label}</span>
                    {selected ? <span className="theme-card-dot" aria-hidden /> : null}
                  </span>
                  <span className="theme-card-desc truncate">{t(item.desc)}</span>
                </span>
              </button>
            </div>
          );
        })}

        {files.map((f) => {
          const selected = f.file === activeFile;
          const isPack = f.kind === 'pack';
          const needsTrust = isPack && !!f.hasScript && !f.trusted;
          const tag = isPack ? (f.hasScript ? 'TSX' : 'PACK') : 'CSS';
          return (
            <div key={`custom-${f.file}`} className={`theme-card-wrap custom${selected ? ' on' : ''}`}>
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                aria-pressed={selected}
                className="theme-card-btn"
                disabled={busy}
                data-testid={`custom-skin-${f.file}`}
                onClick={() => {
                  if (needsTrust) {
                    setPendingTrust({ id: f.file, label: f.label });
                    return;
                  }
                  setPendingTrust(null);
                  void run(() =>
                    selected ? call('theme:setCustomEnabled', { enabled: false }) : call('theme:selectCustom', { file: f.file }),
                  );
                }}
              >
                <ThemeMiniPreview swatch={f.swatch} />
                <span className="theme-card-meta">
                  <span className="theme-card-title">
                    <span className="truncate">{f.label}</span>
                    {selected ? <span className="theme-card-dot live" title={t('Live reload')} /> : <span className="theme-card-tag">{tag}</span>}
                  </span>
                  <span className="theme-card-desc mono truncate" title={f.description ?? f.filePath}>
                    {f.description ?? f.file}
                  </span>
                </span>
              </button>
              <div className="theme-card-foot">
                {snapshot && onOpenTask ? (
                  <button
                    type="button"
                    className="theme-card-act vibe"
                    disabled={busy}
                    data-testid={`custom-skin-vibe-${f.file}`}
                    onClick={() => setVibeTarget({ existingFile: f.file, label: f.label, kind: isPack ? 'pack' : 'css' })}
                  >
                    <Icon name="spark" size={10} />
                    {t('Vibe')}
                  </button>
                ) : null}
                {isPack && f.hasScript ? (
                  <button
                    type="button"
                    className="theme-card-act"
                    disabled={busy}
                    data-testid={`custom-skin-edit-script-${f.file}`}
                    onClick={() => void run(() => call('theme:openFile', { file: f.file, target: 'script' }))}
                  >
                    TSX
                  </button>
                ) : null}
                {!isPack || f.stylePath ? (
                  <button
                    type="button"
                    className="theme-card-act"
                    disabled={busy}
                    data-testid={`custom-skin-edit-${f.file}`}
                    onClick={() => void run(() => call('theme:openFile', { file: f.file, target: 'css' }))}
                  >
                    {isPack ? 'CSS' : t('Edit')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="theme-card-act"
                  disabled={busy}
                  data-testid={`custom-skin-remove-${f.file}`}
                  onClick={() => void run(() => call('theme:removeCustom', { file: f.file }))}
                >
                  {t('Remove')}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <input
        ref={input}
        type="file"
        accept=".css,text/css"
        hidden
        data-testid="custom-theme-file"
        aria-label={t('Import custom CSS file')}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          await run(async () => {
            if (file.size > MAX_THEME_BYTES) throw new Error('Choose a CSS text file smaller than 128 KB.');
            const valid = validateThemeCss(file.name, await file.text());
            await call('theme:import', valid);
          });
        }}
      />

      <div className="appearance-escape" data-testid="appearance-escape" data-amw-protected="">
        <p className="muted small">
          {t('Drop .css or skin packs into themes/ for hot reload (⌘,).')}
        </p>
        {nonDefault ? (
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            data-testid="theme-reset"
            onClick={() => void run(() => call('theme:reset', {}))}
          >
            {t('Reset to Standard')}
          </button>
        ) : null}
      </div>

      {shownError ? (
        <p className="error-text" role="alert" data-testid="custom-theme-error">
          {t(shownError)}
        </p>
      ) : null}

      {vibeTarget && snapshot && onOpenTask ? (
        <VibeSkinModal
          snapshot={snapshot}
          target={vibeTarget}
          onClose={() => setVibeTarget(null)}
          onStarted={(taskId) => {
            setVibeTarget(null);
            onOpenTask(taskId);
          }}
        />
      ) : null}
    </div>
  );
}
