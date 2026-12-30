import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { matchCommands, menuKey, shouldShowCommandMenu } from '../../shared/commandMenu';
import { findSlashCommand, type CommandOutput, type SlashCommand, type SlashCommandKind, type TranscriptItem } from '../../shared/types';
import { t } from '../i18n';
import { Icon } from './bits';

/** The composer's "/" menu (logic in shared/commandMenu, the same in every interface). */
export function useCommandMenu(
  commands: SlashCommand[],
  box: RefObject<HTMLTextAreaElement | null>,
  draft: string,
  setDraft: (text: string) => void,
  hint?: string,
) {
  const [active, setActive] = useState(0);
  // Escape hides the menu for what is typed now; typing something else shows it again.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const items = useMemo(() => matchCommands(commands, draft), [commands, draft]);
  const open = shouldShowCommandMenu(draft, items, hint) && dismissed !== draft;
  useEffect(() => {
    if (open) setActive(0);
  }, [draft, open]);
  const choose = (command: SlashCommand) => {
    setDraft('/' + command.name + ' ');
    setDismissed(null);
    box.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent): boolean => {
    if (!open) return false;
    const action = menuKey({ key: e.key, shiftKey: e.shiftKey, altKey: e.altKey, isComposing: e.nativeEvent.isComposing }, draft, items, active);
    if (!action) return false;
    e.preventDefault();
    if (action.type === 'move') setActive(action.active);
    else if (action.type === 'hide') setDismissed(draft);
    else choose(action.command);
    return true;
  };
  return { open, items, active, setActive, choose, onKeyDown, hint };
}

export function CommandMenu({ m }: { m: ReturnType<typeof useCommandMenu> }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }, [m.active, m.items]);
  if (!m.open) return null;
  const hasSkills = m.items.some((c) => c.kind === 'skill');
  return (
    <div className="mention-pop command-pop" data-testid="command-pop" role="listbox">
      <div className="project-group">{hasSkills ? t('Commands & Skills') : t('Commands')}</div>
      <div className="project-list" ref={list}>
        {m.items.map((c, i) => (
          <button
            type="button"
            key={c.name}
            role="option"
            aria-selected={i === m.active}
            className={`project-item${i === m.active ? ' active' : ''}`}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => m.setActive(i)}
            onClick={() => m.choose(c)}
            data-testid="command-item"
          >
            <span className="project-item-text">
              <span className="project-item-name mono">
                /{c.name}
                {c.hint ? <span className="muted"> {c.hint}</span> : null}
              </span>
              {c.kind === 'skill' ? <span className="command-kind">{t('Skill')}</span> : null}
              {c.kind === 'builtin' ? <span className="command-kind">{t('Built-in')}</span> : null}
              {c.description ? <span className="project-item-path truncate">{t(c.description)}</span> : null}
            </span>
          </button>
        ))}
        {m.hint ? (
          <div className="command-hint" data-testid="command-hint">
            {t(m.hint)}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function formatTokenCount(n: number): string {
  if (n >= 100_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(n);
}

/** Structured transcript feedback for slash commands (status dividers, output cards, error cards). */
export function CommandOutputView({ text, output }: { text: string; output: CommandOutput }) {
  const [copied, setCopied] = useState(false);

  if (output.kind === 'status') {
    const tokens =
      output.preTokens && output.postTokens
        ? `${formatTokenCount(output.preTokens)} → ${formatTokenCount(output.postTokens)} tokens`
        : output.postTokens
          ? `${formatTokenCount(output.postTokens)} tokens`
          : undefined;
    return (
      <div className="chapter-divider cmd-status" data-testid="command-status">
        <span className="cmd-status-inner">
          {output.command ? <code className="cmd-badge mono">{output.command}</code> : null}
          <span>{t(text)}</span>
          {tokens ? <span className="cmd-status-meta mono">· {tokens}</span> : null}
        </span>
      </div>
    );
  }

  const isError = output.kind === 'error';
  const lines = text.split('\n');
  const foldable = lines.length > 12;
  const copy = () => {
    void navigator.clipboard?.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className={`cmd-output${isError ? ' error' : ''}`} data-testid="command-output">
      <div className="cmd-output-head">
        <span className="cmd-output-title">
          <Icon name={isError ? 'alert' : 'terminal'} size={12} />
          {output.command ? <code className="cmd-badge mono">{output.command}</code> : null}
          <span>{isError ? t('Command failed') : t('Command output')}</span>
        </span>
        {!isError ? (
          <button type="button" className="cmd-output-copy" onClick={copy} title={t('Copy')}>
            <Icon name={copied ? 'check' : 'copy'} size={11} />
          </button>
        ) : null}
      </div>
      {foldable ? (
        <details className="cmd-output-fold">
          <summary>{t('Show output ({n} lines)', { n: lines.length })}</summary>
          <pre className="cmd-output-body mono">{text}</pre>
        </details>
      ) : (
        <pre className="cmd-output-body mono">{isError ? t(text) : text}</pre>
      )}
    </div>
  );
}

/**
 * Splits a sent or replayed user message into its leading slash command chip + remaining prose,
 * so live messages ("/skill foo") and replayed Claude history ("`/skill foo`") render identically.
 */
export function splitUserCommand(
  item: Pick<TranscriptItem, 'role' | 'text' | 'slashCommand'>,
  known?: SlashCommand[],
): { name: string; kind?: SlashCommandKind; rest: string } | undefined {
  if (item.role !== 'user') return undefined;
  const trimmed = item.text.trim();
  if (!trimmed) return undefined;
  // Replayed Claude history wraps `<command-name>/<command-args>` in a single backtick span.
  const replayed = /^`\/([A-Za-z0-9][\w:.-]*)(?:\s+([\s\S]*))?`$/.exec(trimmed);
  if (replayed) {
    const name = replayed[1];
    const kind = item.slashCommand?.kind ?? known?.find((c) => c.name === name)?.kind;
    return { name, kind, rest: (replayed[2] ?? '').trim() };
  }
  const matched = item.slashCommand ?? findSlashCommand(trimmed, known);
  if (!matched) return undefined;
  const prefix = `/${matched.name}`;
  if (!trimmed.startsWith(prefix)) return undefined;
  const after = trimmed.slice(prefix.length);
  if (after && !/^\s/.test(after)) return undefined;
  const kind = matched.kind ?? known?.find((c) => c.name === matched.name)?.kind;
  return { name: matched.name, kind, rest: after.trimStart() };
}
