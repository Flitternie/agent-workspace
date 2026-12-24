import { useMemo, useState } from 'react';
import { visibleCodingProviders, type AgentProvider, type WorkspaceSnapshot } from '../../shared/types';
import { ACP_IDS, isAcpProvider } from '../../shared/acp-agents';
import { call, errorText } from '../api';
import { t } from '../i18n';
import { AttachButton, AttachmentStrip, useAttachments } from './Attachments';
import { Icon } from './bits';
import { Modal } from './Dialogs';
import { ProviderPicker } from './ProviderPicker';

export interface VibeSkinTarget {
  /** Present when refining an existing custom `.css` file or Skin Pack; undefined when creating a new skin. */
  existingFile?: string;
  label?: string;
  kind?: 'css' | 'pack';
}

interface VibePreset {
  id: string;
  label: string;
  name: string;
  prompt: string;
}

const VIBE_PRESETS: VibePreset[] = [
  {
    id: 'warm-paper',
    label: 'Warm Paper',
    name: 'Warm Paper',
    prompt: 'Warm editorial paper aesthetic: creamy off-white background, warm stone sidebar rail, terracotta accent, generous spacing, subtle floating side panel.',
  },
  {
    id: 'cyber-terminal',
    label: 'Cyber Terminal',
    name: 'Cyber Terminal',
    prompt: 'Crisp dark terminal aesthetic: deep obsidian background, subtle emerald accent, sharp compact radii, high-contrast monospace touches, bottom status bar.',
  },
  {
    id: 'frosted-minimal',
    label: 'Frosted Minimal',
    name: 'Frosted Minimal',
    prompt: 'Minimalist macOS frosted glass aesthetic: airy neutral canvas, soft sidebar vibrancy, crisp monochrome ink accent, elevated rounded composer.',
  },
  {
    id: 'kyoto-matcha',
    label: 'Kyoto Matcha',
    name: 'Kyoto Matcha',
    prompt: 'Calm Kyoto matcha aesthetic: soft sage-tinted warm canvas, muted forest green accent, gentle hairline borders, cozy editorial reading rhythm.',
  },
];

export function VibeSkinModal({
  snapshot,
  target,
  onClose,
  onStarted,
}: {
  snapshot: WorkspaceSnapshot;
  target: VibeSkinTarget;
  onClose: () => void;
  onStarted: (taskId: string) => void;
}) {
  const editing = !!target.existingFile;
  const [name, setName] = useState(target.label ?? '');
  const [kind, setKind] = useState<'css' | 'pack'>(target.kind ?? 'css');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attach = useAttachments();

  const capOf = (p: AgentProvider) => snapshot.capabilities.find((c) => c.provider === p);
  const usable = (p: AgentProvider) => !!capOf(p)?.available;
  const providers: AgentProvider[] = useMemo(
    () => [...visibleCodingProviders(snapshot.settings, snapshot.capabilities), ...(snapshot.demo ? (['mock'] as const) : [])],
    [snapshot.settings, snapshot.capabilities, snapshot.demo],
  );
  const [provider, setProvider] = useState<AgentProvider>(
    () =>
      [...visibleCodingProviders(snapshot.settings, snapshot.capabilities), ...(snapshot.demo ? (['mock'] as const) : [])].find((p) =>
        snapshot.capabilities.find((c) => c.provider === p)?.available,
      ) ?? (snapshot.demo ? 'mock' : 'claude'),
  );

  const canSubmit = !busy && !attach.busy && !!prompt.trim() && usable(provider);

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError('');
    try {
      const res = await call('theme:vibeStart', {
        provider,
        prompt: prompt.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
        kind,
        ...(target.existingFile ? { existingFile: target.existingFile } : {}),
        ...(attach.refs.length ? { images: attach.refs } : {}),
      });
      attach.clear();
      onClose();
      onStarted(res.task.taskId);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const title = editing
    ? t('Vibe edit “{name}”', { name: target.label ?? target.existingFile ?? '' })
    : t('Vibe create skin');

  return (
    <Modal title={title} onClose={onClose}>
      <div className="vibe-modal" data-testid="vibe-skin-modal">
        <p className="muted small vibe-lead">
          {t('Describe the visual mood you want. An agent will edit the skin live with instant hot reload — keep chatting to refine colors, layout, or attach reference screenshots.')}
        </p>

        {!editing ? (
          <div className="vibe-row">
            <label className="field vibe-name-field">
              <span>{t('Skin name')}</span>
              <input
                className="input"
                placeholder={t('Optional, e.g. Kyoto Matcha')}
                value={name}
                onChange={(e) => setName(e.target.value)}
                data-testid="vibe-skin-name"
              />
            </label>
            <div className="field vibe-kind-field">
              <span>{t('Format')}</span>
              <div className="segmented" role="radiogroup" aria-label={t('Format')}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={kind === 'css'}
                  className={kind === 'css' ? 'on' : ''}
                  onClick={() => setKind('css')}
                  data-testid="vibe-kind-css"
                >
                  {t('CSS skin')}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={kind === 'pack'}
                  className={kind === 'pack' ? 'on' : ''}
                  onClick={() => setKind('pack')}
                  data-testid="vibe-kind-pack"
                >
                  {t('TSX Pack')}
                </button>
              </div>
            </div>
          </div>
        ) : null}

        <div className="field">
          <span>{editing ? t('What would you like to change?') : t('Describe the vibe')}</span>
          <div className={`vibe-prompt-box${attach.dragging ? ' dropping' : ''}`} {...attach.dropProps}>
            <AttachmentStrip items={attach.items} busy={attach.busy} onRemove={attach.remove} />
            <textarea
              className="vibe-prompt-input"
              rows={4}
              autoFocus
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onPaste={attach.onPaste}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void submit();
                }
              }}
              placeholder={
                editing
                  ? t('e.g. Make the sidebar slightly darker, rounder composer, warmer accent color…')
                  : t('e.g. Warm Kyoto matcha paper look, collapsible slim sidebar, floating preview panel… (⌘V to paste a reference screenshot)')
              }
              data-testid="vibe-skin-prompt"
            />
            <div className="vibe-prompt-foot">
              <AttachButton onFiles={(files) => void attach.add(files)} />
              <span className="muted small">{t('Paste or attach reference screenshots')}</span>
            </div>
          </div>
          {attach.error ? <p className="error-text small">{attach.error}</p> : null}
          {!editing ? (
            <div className="vibe-presets" data-testid="vibe-presets">
              {VIBE_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="vibe-preset-chip"
                  onClick={() => {
                    if (!name.trim()) setName(t(p.name));
                    setPrompt(t(p.prompt));
                  }}
                >
                  {t(p.label)}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="field">
          <span>{t('Agent')}</span>
          <ProviderPicker
            providers={providers}
            value={provider}
            onChange={setProvider}
            capOf={capOf}
            usable={usable}
            name="vibe-provider"
            testId="vibe-provider-picker"
          />
        </div>

        {error ? (
          <p className="error-text" role="alert" data-testid="vibe-skin-error">
            {error}
          </p>
        ) : null}

        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('Cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canSubmit}
            onClick={() => void submit()}
            data-testid="vibe-skin-start"
          >
            <Icon name="spark" size={13} />
            {busy ? t('Starting…') : editing ? t('Start refining') : t('Start creating')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
