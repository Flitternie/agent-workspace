import { useEffect, useRef, useState, type ReactNode, type WheelEvent as ReactWheelEvent } from 'react';
import { Select } from './Select';
import type { Language, MicMode, PermissionMode, ProviderCapabilities, RemoteHostStatus, WorkspaceSnapshot } from '../../shared/types';
import type { ThemePayload } from '../../shared/themes';
import { AppearanceSettings } from './AppearanceSettings';
import { useActiveSkin } from '../skins';
import { UpdateSettings } from './Update';
import { call, errorText } from '../api';
import { t } from '../i18n';
import { SkillsSettings } from './SkillsSettings';
import { defaultShortcut, MODIFIERS, recording, shortcutFrom, shortcutKeys } from '../voice/shortcut';
import { Icon, Kbd, PROVIDER_LABEL, shortVersion } from './bits';
import { PhoneAccess } from './PhoneAccess';
import { ConfirmDialog } from './Dialogs';
import { INSTALL_SCRIPT } from '../../shared/install';
import { ACP_AGENTS, isAcpProvider, type AcpAgentSpec, type AcpProvider } from '../../shared/acp-agents';
import { choiceControl } from '../choice-layout';
import { CODING_PROVIDERS, hiddenProvidersFor, isProviderHidden, setProviderHidden, visibleCodingProviders, type CodingProvider } from '../../shared/types';
import { MemorySettings } from './MemorySettings';

export const LANGUAGES: Array<{ id: Language; label: string }> = [
  { id: 'en', label: 'English' },
  { id: 'zh', label: '中文' },
];

const SIGN_IN: Record<string, string> = { claude: 'claude  →  /login', codex: 'codex login' };
/** On a machine without a browser: Claude prints a link to open here; Codex signs in with a device code. */
const REMOTE_SIGN_IN: Record<string, string> = { claude: 'claude auth login', codex: 'codex login --device-auth' };
/** How to install each CLI (also shown in the first-run guide): the official installers, no Node.js needed. */
export const INSTALL_COMMAND: Record<'claude' | 'codex', string> = INSTALL_SCRIPT;

/**
 * Getting an agent going on an SSH host, from the app: install it there (after showing the exact
 * command) and sign in without a browser on that machine. Codex shows its device code here; Claude
 * Code gives a link whose page shows a code to paste back. The terminal stays as a fallback.
 */
function HostAgentSetup({
  host,
  provider,
  state,
  switchMode = false,
  onClose,
}: {
  host: string;
  provider: 'claude' | 'codex';
  state: 'missing' | 'signed_out';
  switchMode?: boolean;
  onClose?: () => void;
}) {
  type Phase = 'idle' | 'confirm' | 'installing' | 'signing' | 'sent' | 'logging_out';
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [link, setLink] = useState<{ url?: string; code?: string }>({});
  const [paste, setPaste] = useState('');
  const [manual, setManual] = useState(false);
  const name = PROVIDER_LABEL[provider];
  const install = () => {
    setPhase('installing');
    setError('');
    call('ssh:install', { host, provider })
      .then((r) => {
        setPhase('idle');
        if (!r.ok) setError(r.error ?? t('The installer failed.'));
      })
      .catch((e) => {
        setPhase('idle');
        setError(errorText(e));
      });
  };
  const signIn = () => {
    setError('');
    setNote('');
    setLink({});
    setPhase('signing');
    call('ssh:login', { host, provider })
      .then((l) => {
        setLink(l);
        if (!l.url) setError(t('{host} did not give a sign-in link. Try in its terminal:', { host }));
        void call('provider:loginWait', { provider, host })
          .then((r) => {
            setPhase('idle');
            setLink({});
            if (r.ok) {
              setNote(t('Account updated. Paused sessions are reconnecting automatically.'));
              if (switchMode && onClose) setTimeout(onClose, 1400);
            } else if (r.error && !/cancel/i.test(r.error)) {
              setError(r.error);
            }
          })
          .catch(() => setPhase('idle'));
      })
      .catch((e) => {
        setPhase('idle');
        setError(errorText(e));
      });
  };
  const signOut = () => {
    setError('');
    setNote('');
    setPhase('logging_out');
    call('provider:logout', { provider, host })
      .then((r) => {
        setPhase('idle');
        if (!r.ok) setError(r.error ?? t('Could not sign out.'));
        else onClose?.();
      })
      .catch((e) => {
        setPhase('idle');
        setError(errorText(e));
      });
  };
  const reconnectNow = () => {
    setError('');
    setNote('');
    call('provider:refreshAccount', { provider, host })
      .then((r) =>
        setNote(
          r.recycled || r.resumed
            ? t('Reconnected {n} session(s) and resumed {m} paused turn(s).', { n: r.recycled, m: r.resumed })
            : t('Account credentials refreshed.'),
        ),
      )
      .catch((e) => setError(errorText(e)));
  };
  const cancel = () => {
    setPhase('idle');
    setLink({});
    void call('ssh:loginCancel', { host, provider }).catch(() => {});
  };
  const sendCode = () => {
    if (!paste.trim()) return;
    call('ssh:loginCode', { host, provider, code: paste.trim() })
      .then(() => setPhase('sent'))
      .catch((e) => setError(errorText(e)));
  };
  return (
    <div className={switchMode ? 'account-switch-panel' : 'host-setup'} data-testid={state === 'missing' ? 'host-install' : switchMode ? `host-switch-${provider}` : 'host-signin'} data-provider={provider} data-phase={phase}>
      {state === 'missing' ? (
        phase === 'installing' ? (
          <span className="host-setup-line">
            <span className="spinner" aria-hidden /> {t('Installing {provider} on {host}… (usually a minute or two)', { provider: name, host })}
          </span>
        ) : phase === 'confirm' ? (
          <div className="host-setup-confirm">
            <span>{t('This runs on {host} (installs to ~/.local/bin, no sudo):', { host })}</span>
            <CopyCommand command={INSTALL_COMMAND[provider]} />
            <span className="row">
              <button className="btn btn-sm btn-primary" onClick={install} data-testid="host-install-confirm">
                {t('Install')}
              </button>
              <button className="btn btn-sm btn-ghost" onClick={() => setPhase('idle')}>
                {t('Cancel')}
              </button>
            </span>
          </div>
        ) : (
          <span className="host-setup-line">
            {t('{provider} is not on {host} yet.', { provider: name, host })}
            <button className="btn btn-sm btn-primary" onClick={() => setPhase('confirm')} data-testid="host-install-start">
              {t('Install on {host}', { host })}
            </button>
            <button className="link small" onClick={() => setManual((m) => !m)}>
              {t('Install it myself')}
            </button>
          </span>
        )
      ) : phase === 'signing' || phase === 'sent' ? (
        <div className="host-setup-confirm" data-testid="host-signing">
          {provider === 'codex' && link.code ? (
            <>
              <span>{t('Open the link on this computer and enter the code:')}</span>
              <code className="device-code" data-testid="host-device-code">
                {link.code}
              </code>
            </>
          ) : null}
          {link.url ? (
            <a className="link small" href={link.url} target="_blank" rel="noreferrer" data-testid="host-signin-link">
              {t('Open the sign-in page')}
            </a>
          ) : !error ? (
            <span className="host-setup-line">
              <span className="spinner" aria-hidden /> {t('Starting the sign-in on {host}…', { host })}
            </span>
          ) : null}
          {provider === 'claude' && link.url ? (
            phase === 'sent' ? (
              <span className="muted small">{t('Code sent; this updates once {host} confirms.', { host })}</span>
            ) : (
              <form
                className="row"
                onSubmit={(e) => {
                  e.preventDefault();
                  sendCode();
                }}
              >
                <input className="input" placeholder={t('Paste the code the page shows')} value={paste} onChange={(e) => setPaste(e.target.value)} data-testid="host-signin-code" />
                <button className="btn btn-sm btn-primary" type="submit" disabled={!paste.trim()}>
                  {t('Send')}
                </button>
              </form>
            )
          ) : null}
          {provider === 'codex' ? <span className="muted small">{t('If it says device-code sign-in is off, turn it on in ChatGPT settings → Security.')}</span> : null}
          <button className="link small" onClick={cancel}>
            {t('Cancel')}
          </button>
        </div>
      ) : switchMode ? (
        <>
          <div className="account-switch-head">
            <span className="account-switch-title">
              <strong>{name}</strong>
              <span className="muted mono">{host}</span>
            </span>
            {onClose ? (
              <button type="button" className="icon-btn" onClick={onClose} title={t('Close')} aria-label={t('Close')}>
                <Icon name="x" size={13} />
              </button>
            ) : null}
          </div>
          <div className="account-switch-primary">
            <button type="button" className="btn btn-sm btn-primary" disabled={phase === 'logging_out'} onClick={signIn} data-testid="host-signin-start">
              {provider === 'codex' ? t('Sign in with device code') : t('Sign in on {host}', { host })}
            </button>
          </div>
          <div className="account-switch-footer">
            <div className="account-switch-utils">
              <button
                type="button"
                className="account-quiet-btn"
                disabled={phase === 'logging_out'}
                title={t('Reload credentials, recycle idle sessions, and resume paused turns')}
                onClick={reconnectNow}
                data-testid={`host-reconnect-${provider}`}
              >
                <Icon name="refresh" size={12} />
                {t('Reconnect sessions')}
              </button>
              <button type="button" className={`account-quiet-btn${manual ? ' on' : ''}`} onClick={() => setManual((m) => !m)}>
                <Icon name="terminal" size={12} />
                {t('Manual command')}
              </button>
            </div>
            <button type="button" className="account-quiet-btn danger" disabled={phase === 'logging_out'} onClick={signOut} data-testid={`host-logout-${provider}`}>
              {phase === 'logging_out' ? t('Signing out…') : t('Sign out')}
            </button>
          </div>
        </>
      ) : (
        <span className="host-setup-line">
          {t('{provider} on {host} is not signed in.', { provider: name, host })}
          <button className="btn btn-sm btn-primary" disabled={phase === 'logging_out'} onClick={signIn} data-testid="host-signin-start">
            {t('Sign in')}
          </button>
          <button className="link small" onClick={() => setManual((m) => !m)}>
            {t('Sign in myself')}
          </button>
        </span>
      )}
      {manual || error ? (
        <div className="muted small host-hint">
          {t('In a terminal on {host} (“Open in Terminal”):', { host })} <CopyCommand command={state === 'missing' ? INSTALL_COMMAND[provider] : REMOTE_SIGN_IN[provider]} />
        </div>
      ) : null}
      {note ? <div className="small ok-text">{note}</div> : null}
      {error ? <div className="error-text small">{error}</div> : null}
    </div>
  );
}

/** Local Claude Code / Codex in-app sign-in, account switching, sign-out, and session reconnect. */
function LocalAccountPanel({
  provider,
  signedIn,
  onClose,
}: {
  provider: 'claude' | 'codex';
  signedIn: boolean;
  onClose?: () => void;
}) {
  type Phase = 'idle' | 'signing' | 'apikey' | 'logging_out';
  const [phase, setPhase] = useState<Phase>('idle');
  const [link, setLink] = useState<{ url?: string; code?: string }>({});
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [manual, setManual] = useState(false);
  const run = useRef(0);

  const start = (method: 'claudeai' | 'console' | 'chatgpt' | 'device') => {
    const mine = ++run.current;
    setError('');
    setNote('');
    setLink({});
    setPhase('signing');
    call('provider:login', { provider, method })
      .then((l) => {
        if (mine !== run.current) return;
        setLink(l);
        void call('provider:loginWait', { provider })
          .then((r) => {
            if (mine !== run.current) return;
            setPhase('idle');
            setLink({});
            if (r.ok) {
              setNote(t('Account updated. Paused sessions are reconnecting automatically.'));
              if (signedIn && onClose) setTimeout(onClose, 1400);
            } else if (r.error && !/cancel/i.test(r.error)) {
              setError(r.error);
            }
          })
          .catch(() => {
            if (mine === run.current) setPhase('idle');
          });
      })
      .catch((e) => {
        if (mine !== run.current) return;
        setPhase('idle');
        setError(errorText(e));
      });
  };

  const cancel = () => {
    run.current++;
    setPhase('idle');
    setLink({});
    setError('');
    void call('provider:loginCancel', { provider }).catch(() => {});
  };

  const submitApiKey = () => {
    if (apiKey.trim().length < 8) return;
    setError('');
    setNote('');
    call('provider:loginApiKey', { key: apiKey.trim() })
      .then((r) => {
        if (!r.ok) return setError(r.error ?? t('Codex refused the key.'));
        setApiKey('');
        setPhase('idle');
        setNote(t('Account updated. Paused sessions are reconnecting automatically.'));
        if (signedIn && onClose) setTimeout(onClose, 1400);
      })
      .catch((e) => setError(errorText(e)));
  };

  const signOut = () => {
    setError('');
    setNote('');
    setPhase('logging_out');
    call('provider:logout', { provider })
      .then((r) => {
        setPhase('idle');
        if (!r.ok) setError(r.error ?? t('Could not sign out.'));
        else onClose?.();
      })
      .catch((e) => {
        setPhase('idle');
        setError(errorText(e));
      });
  };

  const reconnectNow = () => {
    setError('');
    setNote('');
    call('provider:refreshAccount', { provider })
      .then((r) =>
        setNote(
          r.recycled || r.resumed
            ? t('Reconnected {n} session(s) and resumed {m} paused turn(s).', { n: r.recycled, m: r.resumed })
            : t('Account credentials refreshed.'),
        ),
      )
      .catch((e) => setError(errorText(e)));
  };

  return (
    <div className="account-switch-panel" data-testid={`local-account-panel-${provider}`}>
      {phase === 'signing' ? (
        <div className="host-setup-confirm">
          {link.code ? (
            <>
              <span>{t('Open the link on this computer and enter the code:')}</span>
              <code className="device-code">{link.code}</code>
            </>
          ) : (
            <span className="host-setup-line">
              <span className="spinner" aria-hidden /> {t('Finish signing in in your browser. Paused sessions reconnect automatically once done.')}
            </span>
          )}
          <div className="account-switch-primary">
            {link.url ? (
              <a className="btn btn-sm" href={link.url} target="_blank" rel="noreferrer">
                {t('Open the sign-in page')}
              </a>
            ) : null}
            <button type="button" className="btn btn-sm btn-ghost" onClick={cancel}>
              {t('Cancel')}
            </button>
          </div>
        </div>
      ) : phase === 'apikey' ? (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            submitApiKey();
          }}
        >
          <input
            type="password"
            className="input grow"
            placeholder={t('Paste OpenAI API key (sk-…)')}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            autoFocus
            data-testid="codex-apikey-input"
          />
          <button type="submit" className="btn btn-sm btn-primary" disabled={apiKey.trim().length < 8}>
            {t('Save & sign in')}
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPhase('idle')}>
            {t('Cancel')}
          </button>
        </form>
      ) : (
        <>
          <div className="account-switch-primary">
            {provider === 'codex' ? (
              <>
                <button type="button" className="btn btn-sm btn-primary" disabled={phase === 'logging_out'} onClick={() => start('chatgpt')} data-testid="local-codex-chatgpt">
                  {t('Sign in with ChatGPT')}
                </button>
                <button type="button" className="btn btn-sm" disabled={phase === 'logging_out'} onClick={() => start('device')} data-testid="local-codex-device">
                  {t('Device code')}
                </button>
                <button type="button" className="btn btn-sm" disabled={phase === 'logging_out'} onClick={() => setPhase('apikey')} data-testid="local-codex-apikey">
                  {t('API key')}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn btn-sm btn-primary" disabled={phase === 'logging_out'} onClick={() => start('claudeai')} data-testid="local-claude-ai">
                  {t('Sign in with Claude.ai')}
                </button>
                <button type="button" className="btn btn-sm" disabled={phase === 'logging_out'} onClick={() => start('console')} data-testid="local-claude-console">
                  {t('Anthropic Console')}
                </button>
              </>
            )}
          </div>
          <div className="account-switch-footer">
            <div className="account-switch-utils">
              {signedIn ? (
                <button
                  type="button"
                  className="account-quiet-btn"
                  disabled={phase === 'logging_out'}
                  title={t('Reload credentials, recycle idle sessions, and resume paused turns')}
                  onClick={reconnectNow}
                  data-testid={`local-reconnect-${provider}`}
                >
                  <Icon name="refresh" size={12} />
                  {t('Reconnect sessions')}
                </button>
              ) : null}
              <button type="button" className={`account-quiet-btn${manual ? ' on' : ''}`} onClick={() => setManual((m) => !m)}>
                <Icon name="terminal" size={12} />
                {t('Manual command')}
              </button>
            </div>
            {signedIn ? (
              <button type="button" className="account-quiet-btn danger" disabled={phase === 'logging_out'} onClick={signOut} data-testid={`local-logout-${provider}`}>
                {phase === 'logging_out' ? t('Signing out…') : t('Sign out')}
              </button>
            ) : null}
          </div>
          {manual ? (
            <div className="muted small account-manual-cmd">
              {t('Run in a terminal, then click Recheck:')} <CopyCommand command={SIGN_IN[provider]} />
            </div>
          ) : null}
        </>
      )}
      {note ? <div className="small ok-text">{note}</div> : null}
      {error ? <div className="error-text small">{error}</div> : null}
    </div>
  );
}

/** One built-in local CLI row (Claude Code / Codex) with inline sign-in, account switch, sign-out, and hide. */
function LocalProviderRow({
  provider,
  cap,
  onHide,
}: {
  provider: 'claude' | 'codex';
  cap?: ProviderCapabilities;
  onHide: () => void;
}) {
  const state = readiness(cap);
  const [switching, setSwitching] = useState(false);
  return (
    <div className="settings-row" data-testid={`provider-${provider}`}>
      <div className="settings-row-main">
        <strong>{PROVIDER_LABEL[provider]}</strong>
        {cap?.version ? <span className="muted small mono"> {shortVersion(cap.version)}</span> : null}
        <ReadinessBadge state={state} method={cap?.auth?.method} />
        {state === 'ready' ? (
          <button
            type="button"
            className={`btn btn-sm provider-switch-btn${switching ? ' on' : ''}`}
            title={t('Switch {name} account', { name: PROVIDER_LABEL[provider] })}
            data-testid={`provider-switch-${provider}`}
            onClick={() => setSwitching((v) => !v)}
          >
            {switching ? t('Close') : t('Switch account')}
          </button>
        ) : null}
        <button
          type="button"
          className="icon-btn provider-hide-btn"
          title={t('Remove from list (nothing is uninstalled; you can add it back anytime)')}
          aria-label={t('Remove {name}', { name: PROVIDER_LABEL[provider] })}
          data-testid={`provider-hide-${provider}`}
          onClick={onHide}
        >
          <Icon name="x" size={14} />
        </button>
      </div>
      {state === 'ready' && switching ? <LocalAccountPanel provider={provider} signedIn onClose={() => setSwitching(false)} /> : null}
      {state === 'signed_out' ? <LocalAccountPanel provider={provider} signedIn={false} /> : null}
      {state === 'missing' ? <div className="small">{t('Install the {name} CLI so it is on your PATH, then click Recheck.', { name: PROVIDER_LABEL[provider] })}</div> : null}
    </div>
  );
}

/** A command with a copy button. */
export function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="copy-command">
      <code>{command}</code>
      <button
        className="btn btn-sm"
        onClick={() => {
          void navigator.clipboard.writeText(command);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? t('Copied') : t('Copy')}
      </button>
    </span>
  );
}

type Readiness = 'ready' | 'signed_out' | 'missing' | 'checking';

export function readiness(c: ProviderCapabilities | undefined): Readiness {
  if (!c) return 'checking';
  if (!c.available) return 'missing';
  return c.auth?.loggedIn === false ? 'signed_out' : 'ready';
}

/**
 * `compact`: just the state (a narrow list), the sign-in method in the tooltip. `installedOnly`: a CLI whose
 * sign-in cannot be read (OpenCode, Antigravity…), so "ready" only means it is installed.
 */
export function ReadinessBadge({ state, method, missing = 'Not installed', compact = false, installedOnly = false }: { state: Readiness; method?: string; missing?: string; compact?: boolean; installedOnly?: boolean }) {
  const text =
    state === 'ready'
      ? installedOnly
        ? t('Installed')
        : method
          ? compact
            ? t('Signed in')
            : t('Signed in · {method}', { method })
          : t('Ready')
      : state === 'signed_out'
        ? t('Not signed in')
        : state === 'missing'
          ? t(missing)
          : t('Checking…');
  return (
    <span className={`badge badge-${state}`} data-testid="readiness" data-state={state} title={compact && method && !installedOnly ? t('Signed in · {method}', { method }) : undefined}>
      {state === 'ready' ? <Icon name="check" size={12} /> : state === 'checking' ? null : <Icon name="alert" size={12} />}
      {text}
    </span>
  );
}

/**
 * Signing in to a CLI reached through ACP, its own way (main/providers/acp-login.ts): OpenCode's
 * interactive login in a Terminal window (here, or `ssh -t` to the host); Antigravity opens the
 * browser itself here, or gives a link whose page shows a code to paste back (on a host, or when
 * asked). The row updates itself once the machine is rechecked.
 */
export function AcpSignIn({ spec, host, switchMode = false, onClose }: { spec: AcpAgentSpec; host?: string; switchMode?: boolean; onClose?: () => void }) {
  type Phase = 'idle' | 'starting' | 'terminal' | 'browser' | 'code' | 'sent';
  const [phase, setPhase] = useState<Phase>('idle');
  const [url, setUrl] = useState('');
  const [paste, setPaste] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [manual, setManual] = useState(false);
  // Each start supersedes the last: an earlier one's ending (cancelled) changes nothing.
  const run = useRef(0);
  const target = { provider: spec.id as AcpProvider, ...(host ? { host } : {}) };
  const recheck = () => void (host ? call('ssh:check', { host, quiet: true }) : call('capabilities:refresh', { localOnly: true })).catch(() => {});
  const waitDone = (mine: number) =>
    call('acp:loginWait', target)
      .then((r) => {
        if (mine !== run.current) return;
        setPhase('idle');
        if (r.ok && switchMode) {
          setNote(t('Account updated. Paused sessions are reconnecting automatically.'));
          if (onClose) setTimeout(onClose, 1400);
        } else if (!r.ok && r.error && r.error !== 'Cancelled.') setError(r.error);
      })
      .catch((e) => {
        if (mine !== run.current) return;
        setPhase('idle');
        setError(errorText(e));
      });
  const start = (mode?: 'code') => {
    const mine = ++run.current;
    setError('');
    setNote('');
    setPaste('');
    setPhase('starting');
    call('acp:login', { ...target, ...(mode ? { mode } : {}) })
      .then((r) => {
        if (r.terminal) return setPhase('terminal');
        if (mine !== run.current) return;
        if (r.url) {
          setUrl(r.url);
          setPhase('code');
        } else setPhase('browser');
        void waitDone(mine);
      })
      .catch((e) => {
        if (mine !== run.current) return;
        setPhase('idle');
        setError(errorText(e));
      });
  };
  const cancel = () => {
    run.current++;
    setPhase('idle');
    void call('acp:loginCancel', target).catch(() => {});
  };
  const sendCode = () => {
    if (!paste.trim()) return;
    call('acp:loginCode', { ...target, code: paste.trim() })
      .then(() => setPhase('sent'))
      .catch((e) => setError(errorText(e)));
  };
  return (
    <div className={switchMode ? 'account-switch-panel' : 'host-setup'} data-testid={switchMode ? `acp-switch-${spec.id}` : 'acp-signin'} data-provider={spec.id} data-phase={phase}>
      {phase === 'idle' || phase === 'starting' ? (
        switchMode ? (
          <>
            {host ? (
              <div className="account-switch-head">
                <span className="account-switch-title">
                  <strong>{spec.label}</strong>
                  <span className="muted mono">{host}</span>
                </span>
                {onClose ? (
                  <button type="button" className="icon-btn" onClick={onClose} title={t('Close')} aria-label={t('Close')}>
                    <Icon name="x" size={13} />
                  </button>
                ) : null}
              </div>
            ) : null}
            <div className="account-switch-primary">
              <button type="button" className="btn btn-sm btn-primary" disabled={phase === 'starting'} onClick={() => start()} data-testid="acp-signin-start">
                {spec.signIn?.terminal ? t('Sign in in Terminal') : t('Sign in in browser')}
              </button>
            </div>
            <div className="account-switch-footer">
              <div className="account-switch-utils">
                <button
                  type="button"
                  className="account-quiet-btn"
                  title={t('Reload credentials, recycle idle sessions, and resume paused turns')}
                  onClick={() =>
                    void call('provider:refreshAccount', { provider: spec.id as CodingProvider, ...(host ? { host } : {}) })
                      .then((r) =>
                        setNote(
                          r.recycled || r.resumed
                            ? t('Reconnected {n} session(s) and resumed {m} paused turn(s).', { n: r.recycled, m: r.resumed })
                            : t('Account credentials refreshed.'),
                        ),
                      )
                      .catch((e) => setError(errorText(e)))
                  }
                >
                  <Icon name="refresh" size={12} />
                  {t('Reconnect sessions')}
                </button>
                <button type="button" className={`account-quiet-btn${manual ? ' on' : ''}`} onClick={() => setManual((m) => !m)}>
                  <Icon name="terminal" size={12} />
                  {t('Manual command')}
                </button>
              </div>
            </div>
          </>
        ) : (
          <span className="host-setup-line">
            {host ? t('{provider} on {host} is not signed in.', { provider: spec.label, host }) : t('{provider} is not signed in.', { provider: spec.label })}
            <button className="btn btn-sm btn-primary" disabled={phase === 'starting'} onClick={() => start()} data-testid="acp-signin-start">
              {spec.signIn?.terminal ? t('Sign in in Terminal') : t('Sign in')}
            </button>
            <button className="link small" onClick={() => setManual((m) => !m)}>
              {t('Sign in myself')}
            </button>
          </span>
        )
      ) : phase === 'terminal' ? (
        <span className="host-setup-line" data-testid="acp-signin-terminal">
          {t('Finish signing in in the Terminal window, then click Recheck.')}
          <button className="btn btn-sm" onClick={() => { setPhase('idle'); recheck(); }} data-testid="acp-signin-recheck">
            {t('Recheck')}
          </button>
        </span>
      ) : (
        <div className="host-setup-confirm" data-testid="acp-signing">
          {phase === 'browser' ? (
            <span className="host-setup-line">
              <span className="spinner" aria-hidden /> {t('Finish signing in in your browser; this updates by itself.')}
            </span>
          ) : (
            <a className="link small" href={url} target="_blank" rel="noreferrer" data-testid="acp-signin-link">
              {t('Open the sign-in page')}
            </a>
          )}
          {phase === 'code' ? (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                sendCode();
              }}
            >
              <input className="input" placeholder={t('Paste the code the page shows')} value={paste} onChange={(e) => setPaste(e.target.value)} data-testid="acp-signin-code" />
              <button className="btn btn-sm btn-primary" type="submit" disabled={!paste.trim()}>
                {t('Send')}
              </button>
            </form>
          ) : phase === 'sent' ? (
            <span className="muted small">{t('Code sent; this updates once it is confirmed.')}</span>
          ) : null}
          <span className="row">
            {phase === 'browser' && spec.signIn?.codeLogin ? (
              <button className="link small" onClick={() => start('code')} data-testid="acp-signin-use-code">
                {t('Browser did not open? Sign in with a code')}
              </button>
            ) : null}
            <button className="link small" onClick={cancel}>
              {t('Cancel')}
            </button>
          </span>
        </div>
      )}
      {manual || error ? (
        <div className="muted small host-hint">
          {host ? t('In a terminal on {host} (“Open in Terminal”):', { host }) : t('To sign in, run in a terminal:')} <CopyCommand command={spec.login} />
        </div>
      ) : null}
      {note ? <div className="small ok-text">{note}</div> : null}
      {error ? <div className="error-text small" data-testid="acp-signin-error">{error}</div> : null}
    </div>
  );
}

/**
 * A CLI reached through ACP (OpenCode, Antigravity…): installed or not, signed in or not (read with
 * its own commands), how to install it, and signing in from here.
 */
export function AcpAgentRow({ spec, cap, testId, onHide }: { spec: AcpAgentSpec; cap?: ProviderCapabilities; testId?: string; onHide?: () => void }) {
  const state = readiness(cap);
  const [switching, setSwitching] = useState(false);
  return (
    <div className="settings-row" data-testid={testId ?? `provider-${spec.id}`}>
      <div className="settings-row-main">
        <strong>{spec.label}</strong>
        {cap?.version ? <span className="muted small mono"> {shortVersion(cap.version)}</span> : null}
        <ReadinessBadge state={state} method={cap?.auth?.method} installedOnly={!cap?.auth} />
        {state === 'ready' && spec.signIn ? (
          <button
            type="button"
            className={`btn btn-sm provider-switch-btn${switching ? ' on' : ''}`}
            title={t('Switch {name} account', { name: spec.label })}
            data-testid={`provider-switch-${spec.id}`}
            onClick={() => setSwitching((v) => !v)}
          >
            {switching ? t('Close') : t('Switch account')}
          </button>
        ) : null}
        {onHide ? (
          <button
            type="button"
            className="icon-btn provider-hide-btn"
            title={t('Remove from list (nothing is uninstalled; you can add it back anytime)')}
            aria-label={t('Remove {name}', { name: spec.label })}
            data-testid={`provider-hide-${spec.id}`}
            onClick={onHide}
          >
            <Icon name="x" size={14} />
          </button>
        ) : null}
      </div>
      {state === 'ready' && switching && spec.signIn ? <AcpSignIn spec={spec} switchMode onClose={() => setSwitching(false)} /> : null}
      {state === 'ready' && !cap?.auth && !switching ? (
        <div className="muted small">
          {t('To sign in, run in a terminal:')} <code className="nowrap">{spec.login}</code>
        </div>
      ) : null}
      {state === 'signed_out' ? <AcpSignIn spec={spec} /> : null}
      {state === 'missing' ? (
        <div className="small">
          {t('Install it in a terminal, then click Recheck:')} <CopyCommand command={spec.install} />{' '}
          <a className="link small" href={spec.docs} target="_blank" rel="noreferrer">
            {t('Installation guide')}
          </a>
        </div>
      ) : null}
    </div>
  );
}

export const PERMISSION_MODES: Array<{ id: PermissionMode; label: string; detail: string }> = [
  {
    id: 'auto',
    label: 'Decide automatically',
    detail: 'Routine actions go through; only risky ones ask you.',
  },
  { id: 'edits', label: 'Allow file edits', detail: 'Edits inside the workspace go ahead; commands and anything else ask you first.' },
  { id: 'ask', label: 'Ask every time', detail: 'Every action that changes something waits for your approval.' },
];

export function PermissionChoice({ value, onChange }: { value: PermissionMode; onChange: (m: PermissionMode) => void }) {
  return (
    <div className="choice-list" role="radiogroup" aria-label={t('Permissions')}>
      {PERMISSION_MODES.map((m) => (
        <label key={m.id} className={`choice${value === m.id ? ' on' : ''}`} data-testid={`perm-${m.id}`}>
          <input type="radio" name="perm" checked={value === m.id} onChange={() => onChange(m.id)} />
          <span>
            <strong>{t(m.label)}</strong>
            <span className="muted small">{t(m.detail)}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

// Two separate models: one turns speech into text, the other decides which agent a
// sentence is for (and names agent roles when no Claude Code or Codex is signed in). Nothing
// rewrites what you said.
// Both are picked from scrollable card lists with 1–5 dot ratings (as in VoiceInk),
// so more models can be added without the picker getting harder to read.

interface ModelOption {
  id: string;
  label: string;
  note: string;
  accuracy?: number;
  speed?: number;
  detail?: string;
}

// Ratings come from this app's own tests (mixed Chinese/English clips, routing cases).
const CLOUD_STT: ModelOption[] = [
  { id: 'gpt-4o-transcribe', label: 'gpt-4o-transcribe', note: 'Most accurate; best with mixed Chinese and English', accuracy: 5, speed: 3 },
  { id: 'gpt-4o-mini-transcribe', label: 'gpt-4o-mini-transcribe', note: 'Faster and cheaper, slightly less accurate', accuracy: 4, speed: 4 },
  { id: 'whisper-1', label: 'whisper-1', note: 'Older Whisper model', accuracy: 3, speed: 3 },
];
const ROUTERS: ModelOption[] = [
  { id: 'gpt-5.4-mini', label: 'gpt-5.4-mini', note: 'Recommended: accurate, about 1 s', accuracy: 5, speed: 4 },
  { id: 'gpt-5.4-nano', label: 'gpt-5.4-nano', note: 'Fastest, about 0.8 s; occasionally misroutes', accuracy: 3, speed: 5 },
  { id: 'gpt-5.5', label: 'gpt-5.5', note: 'Most capable, slower', accuracy: 5, speed: 2 },
  { id: 'gpt-4.1-mini', label: 'gpt-4.1-mini', note: 'Previous default', accuracy: 3, speed: 4 },
];
const OTHER_STT = /^(gpt-[\w.-]*transcribe|whisper-\d)$/;
const OTHER_ROUTER = /^(gpt-(4\.1|4o|5)[\w.-]*|o\d(-mini)?)$/;
// gpt-4.1-nano is still listed by the API but deprecated for chat.
const NOT_ROUTER = /audio|realtime|search|transcribe|tts|image|codex|pro|chat-latest|diarize|\d{4}-\d\d-\d\d|^gpt-4\.1-nano$/;

/** "●●●●○": a rating out of five. */
function Dots({ label, value }: { label: string; value?: number }) {
  if (!value) return null;
  return (
    <span className="dots" title={`${label} ${value}/5`} aria-label={`${label} ${value}/5`}>
      <span className="dots-label">{label}</span>
      {[1, 2, 3, 4, 5].map((n) => (
        <span key={n} className={n <= value ? 'dot on' : 'dot'} />
      ))}
    </span>
  );
}

/** One selectable model: name, tags, ratings, a short note, and optional actions (download…). */
function ModelCard({ m, selected, disabled, tags, actions, onSelect, testId, children }: { m: ModelOption; selected: boolean; disabled?: boolean; tags?: ReactNode; actions?: ReactNode; onSelect?: () => void; testId: string; children?: ReactNode }) {
  return (
    <div
      className={`model-card${selected ? ' on' : ''}${disabled ? ' disabled' : ''}${onSelect && !disabled ? ' clickable' : ''}`}
      role="radio"
      aria-checked={selected}
      tabIndex={onSelect && !disabled ? 0 : -1}
      data-testid={testId}
      onClick={() => !disabled && onSelect?.()}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && !disabled && onSelect?.()}
    >
      <span className="model-radio" aria-hidden />
      <div className="model-card-main">
        <div className="model-card-title">
          <strong>{m.label}</strong>
          {tags}
        </div>
        {m.accuracy || m.speed ? (
          <div className="model-ratings">
            <Dots label={t('Accuracy')} value={m.accuracy} />
            <Dots label={t('Speed')} value={m.speed} />
          </div>
        ) : null}
        <div className="muted small">
          {m.detail ? `${m.detail} · ` : ''}
          {t(m.note)}
        </div>
        {children}
      </div>
      {actions ? (
        <div className="model-card-actions" onClick={(e) => e.stopPropagation()}>
          {actions}
        </div>
      ) : null}
    </div>
  );
}

/** Models this key can use (cached per page view). */
function useOpenAiModels(enabled: boolean): string[] | null {
  const [available, setAvailable] = useState<string[] | null>(null);
  useEffect(() => {
    if (!enabled) return;
    call('models:list', {})
      .then(setAvailable)
      .catch(() => setAvailable(null));
  }, [enabled]);
  return available;
}

function ModelPickers({ snapshot, onChange }: { snapshot: WorkspaceSnapshot; onChange: (p: { sttModel?: string; routerModel?: string }) => void }) {
  const v = snapshot.voice;
  const available = useOpenAiModels(v.cloudAvailable);
  const [moreStt, setMoreStt] = useState(false);
  const [moreRouter, setMoreRouter] = useState(false);
  const [deleting, setDeleting] = useState<{ id: string; label: string } | null>(null);
  const current = v.sttModel ?? '';
  const inUseLocal = /^local:(.+)$/.exec(current)?.[1];
  // Only offer what this key can use, once we know.
  const usable = (list: ModelOption[]) => (available ? list.filter((c) => available.includes(c.id)) : list);
  const extra = (re: RegExp, known: ModelOption[], not?: RegExp) =>
    (available ?? []).filter((id) => re.test(id) && !(not && not.test(id)) && !known.some((k) => k.id === id) && !/\d{4}-\d\d-\d\d|diarize/.test(id));

  return (
    <div className="model-picks">
      {deleting ? (
        <ConfirmDialog
          title={t('Delete {name} from this computer?', { name: deleting.label })}
          confirmLabel={t('Delete')}
          danger
          onConfirm={() => void call('stt:delete', { id: deleting.id })}
          onClose={() => setDeleting(null)}
        />
      ) : null}
      <div className="model-pick-head">
        <span>
          <strong>{t('Speech recognition model')}</strong>
          <span className="muted small">{t('Turns what you say into text.')}</span>
        </span>
      </div>
      <div className="model-list" role="radiogroup" aria-label={t('Speech recognition model')} data-testid="stt-list">
        <div className="model-group">{t('On this computer')} · <span className="muted">{t('audio never leaves the computer')}</span></div>
        {v.localModels.map((m, i) => (
          <ModelCard
            key={m.id}
            m={{ id: m.id, label: m.label, note: m.note, accuracy: m.accuracy, speed: m.speed, detail: `${t(m.languages)} · ${m.sizeMb} MB` }}
            selected={inUseLocal === m.id}
            disabled={!m.installed}
            onSelect={() => onChange({ sttModel: `local:${m.id}` })}
            testId={`local-model-${m.id}`}
            tags={i === 0 ? <span className="tag">{t('Recommended')}</span> : null}
            actions={
              m.progress !== undefined ? (
                <>
                  <span className="muted small">{Math.round(m.progress * 100)}%</span>
                  <button className="btn btn-sm" onClick={() => void call('stt:cancel', { id: m.id })}>
                    {t('Cancel')}
                  </button>
                </>
              ) : m.installed ? (
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => {
                    setDeleting({ id: m.id, label: m.label });
                  }}
                >
                  {t('Delete')}
                </button>
              ) : (
                <button className="btn btn-sm" onClick={() => void call('stt:download', { id: m.id })} data-testid={`download-${m.id}`}>
                  {t('Download')}
                </button>
              )
            }
          >
            {m.progress !== undefined ? (
              <div className="progress" aria-label={t('Downloading')}>
                <span style={{ width: `${Math.round(m.progress * 100)}%` }} />
              </div>
            ) : null}
            {m.error ? <div className="error-text small">{m.error}</div> : null}
          </ModelCard>
        ))}
        <div className="model-group">{t('Cloud')} · <span className="muted">OpenAI</span></div>
        {v.cloudAvailable ? (
          <>
            {usable(CLOUD_STT).map((m) => (
              <ModelCard key={m.id} m={m} selected={current === m.id} onSelect={() => onChange({ sttModel: m.id })} testId={`stt-${m.id}`} />
            ))}
            {moreStt
              ? extra(OTHER_STT, CLOUD_STT).map((id) => (
                  <ModelCard key={id} m={{ id, label: id, note: 'Not rated' }} selected={current === id} onSelect={() => onChange({ sttModel: id })} testId={`stt-${id}`} />
                ))
              : extra(OTHER_STT, CLOUD_STT).length ? (
                  <button className="link small model-more" onClick={() => setMoreStt(true)}>
                    {t('Show {n} more models on your key', { n: extra(OTHER_STT, CLOUD_STT).length })}
                  </button>
                ) : null}
          </>
        ) : (
          <div className="muted small model-empty">{t('No OpenAI key found. Put it in openai.key next to the app or set OPENAI_API_KEY, then restart.')}</div>
        )}
      </div>

      <div className="model-pick-head">
        <span>
          <strong>{t('Routing model')}</strong>
          <span className="muted small">{t('Picks the agent when you do not name one.')}</span>
        </span>
      </div>
      {v.cloudAvailable ? (
        <div className="model-list short" role="radiogroup" aria-label={t('Routing model')} data-testid="router-list">
          {usable(ROUTERS).map((m) => (
            <ModelCard key={m.id} m={m} selected={v.routerModel === m.id} onSelect={() => onChange({ routerModel: m.id })} testId={`router-${m.id}`} />
          ))}
          {moreRouter
            ? extra(OTHER_ROUTER, ROUTERS, NOT_ROUTER).map((id) => (
                <ModelCard key={id} m={{ id, label: id, note: 'Not rated' }} selected={v.routerModel === id} onSelect={() => onChange({ routerModel: id })} testId={`router-${id}`} />
              ))
            : extra(OTHER_ROUTER, ROUTERS, NOT_ROUTER).length ? (
                <button className="link small model-more" onClick={() => setMoreRouter(true)}>
                  {t('Show {n} more models on your key', { n: extra(OTHER_ROUTER, ROUTERS, NOT_ROUTER).length })}
                </button>
              ) : null}
        </div>
      ) : (
        <div className="muted small">{t('Without an OpenAI key, a message goes to the agent it names, or the one on screen.')}</div>
      )}
    </div>
  );
}

/**
 * The OpenAI key for cloud speech recognition and routing. It is checked against
 * the API, then stored encrypted by the main process; this page never sees it again.
 */
function OpenAiKey({ snapshot }: { snapshot: WorkspaceSnapshot }) {
  const info = snapshot.voice.openaiKey;
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const save = async () => {
    setBusy(true);
    setError('');
    setNote('');
    try {
      const r = await call('openai:setKey', { key: draft.trim() });
      if (!r.ok) setError(r.error ?? t('The key was not saved.'));
      else {
        setDraft('');
        setNote(r.overriddenByEnv ? t('Saved, but OPENAI_API_KEY in the environment is used while it is set.') : t('Saved and in use.'));
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const tail = info.last4 ? ` (…${info.last4})` : '';
  const status =
    info.source === 'env'
      ? t('Using OPENAI_API_KEY from the environment') + tail
      : info.source === 'saved'
        ? t('Saved on this computer, encrypted') + tail
        : info.source === 'file'
          ? t('Read from an openai.key file') + tail
          : info.loading ? t('Unlocking secure storage…') : t('No key yet');
  return (
    <div className="openai-key" data-testid="openai-key">
      <p className="muted small">
        {t('Optional: for cloud speech recognition and routing.')}{' '}
        <a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">
          {t('Get a key')}
        </a>
      </p>
      <div className="settings-row">
        <div className="settings-row-main">
          <strong>{t('API key')}</strong>
          <span className="small" data-testid="openai-key-status">
            {status}
          </span>
          <span className={`badge ${info.source ? 'badge-ready' : 'badge-missing'}`}>{info.source ? t('Ready') : t('Not configured')}</span>
        </div>
      </div>
      {info.error ? (
        <div className="notice-banner notice-banner-error" role="alert">
          <span className="notice-banner-text">
            <Icon name="alert" size={14} />
            <span>{t(info.error)}</span>
          </span>
          <button
            className="btn btn-sm"
            disabled={busy || info.loading}
            onClick={async () => {
              setBusy(true);
              try {
                await call('openai:retryKey', {});
              } finally {
                setBusy(false);
              }
            }}
            data-testid="openai-key-retry"
          >
            {t('Retry access')}
          </button>
        </div>
      ) : null}
      <div className="row key-row">
        <input
          className="input grow"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={info.source ? t('Paste a new key to replace it') : 'sk-…'}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && draft.trim() && void save()}
          data-testid="openai-key-input"
        />
        <button className="btn btn-primary" disabled={busy || draft.trim().length < 20} onClick={() => void save()} data-testid="openai-key-save">
          {busy ? t('Checking…') : t('Save key')}
        </button>
        {info.source === 'saved' ? (
          <button className="btn" onClick={() => void call('openai:clearKey', {})} data-testid="openai-key-remove">
            {t('Remove')}
          </button>
        ) : null}
      </div>
      {error ? <div className="error-text small">{error}</div> : null}
      {note ? <div className="small ok-text">{note}</div> : null}
      <div className="muted small">{t('Stored encrypted in the Keychain; never shown again.')}</div>
    </div>
  );
}

const SSH_STATE: Record<RemoteHostStatus['ssh'], { label: string; action?: string; hint?: string }> = {
  checking: { label: 'Checking…' },
  ok: { label: 'Connected' },
  needs_key: { label: 'Key locked', action: 'Unlock key…', hint: 'Your SSH key has a passphrase and is not in the SSH agent. Unlock it once; macOS Keychain keeps the passphrase, so it is not asked again.' },
  needs_login: { label: 'Needs login', action: 'Log in…', hint: 'This server asks for a password or a second factor. Log in once; the connection is reused for a few hours. Setting up key login (ssh-copy-id) avoids this.' },
  unknown_host_key: { label: 'Unknown host key', action: 'Check and trust…', hint: 'This app has not connected to this server before. Confirm its fingerprint once.' },
  unreachable: { label: 'Unreachable' },
};

type HostEntry = { host: string; hostName?: string; user?: string };
const address = (e?: HostEntry) => (e?.hostName ? `${e.user ? `${e.user}@` : ''}${e.hostName}` : undefined);

/**
 * Machines added from ~/.ssh/config, one line each; the rest stay behind "Add machine"
 * (a searchable list), so a long config does not fill the page.
 */
export function RemoteHosts({ snapshot, autoRecheck = false }: { snapshot: WorkspaceSnapshot; autoRecheck?: boolean }) {
  const [hosts, setHosts] = useState<HostEntry[] | null>(null);
  // While a connected machine still lacks an agent (installing or signing in over there), look again
  // now and then so it ticks off by itself (first-run guide).
  const incomplete = snapshot.remoteHosts
    .filter((h) => h.ssh === 'ok' && !CODING_PROVIDERS.some((p) => !isProviderHidden(snapshot.settings, p, h.host) && readiness(h.capabilities.find((x) => x.provider === p)) === 'ready'))
    .map((h) => h.host)
    .join(',');
  useEffect(() => {
    if (!autoRecheck || !incomplete) return;
    const id = setInterval(() => {
      // Quiet: the row keeps showing the last result while it looks (no "Checking…" flicker).
      for (const host of incomplete.split(',')) void call('ssh:check', { host, quiet: true }).catch(() => {});
    }, 15_000);
    return () => clearInterval(id);
  }, [autoRecheck, incomplete]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<{ host: string; text: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  const [switching, setSwitching] = useState<{ host: string; provider: CodingProvider } | null>(null);
  useEffect(() => {
    call('ssh:hosts', {})
      .then(setHosts)
      .catch(() => setHosts([]));
  }, []);
  const act = async (host: string, f: () => Promise<unknown>) => {
    setBusy(host);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError({ host, text: errorText(e) });
    } finally {
      setBusy('');
    }
  };
  if (!hosts) return null;
  if (!hosts.length) return <div className="muted small">{t('No hosts in ~/.ssh/config yet. Add one there (Host, HostName, User), then reopen Settings.')}</div>;
  const available = hosts.filter((e) => !snapshot.remoteHosts.some((h) => h.host === e.host));
  const q = query.trim().toLowerCase();
  const matches = available.filter((e) => !q || [e.host, e.hostName, e.user].some((v) => v?.toLowerCase().includes(q)));
  const closePicker = () => {
    setPicking(false);
    setQuery('');
  };
  const add = (host: string) => {
    closePicker();
    void act(host, () => call('ssh:setEnabled', { host, enabled: true }));
  };
  return (
    <div className="host-list">
      {snapshot.remoteHosts.map((status) => {
        const host = status.host;
        const state = SSH_STATE[status.ssh];
        const addr = address(hosts.find((e) => e.host === host));
        const hiddenOnHost = hiddenProvidersFor(snapshot.settings, host);
        const notHidden = (p: CodingProvider) => !hiddenOnHost.includes(p);
        const signedOut = status.ssh === 'ok' ? (['claude', 'codex'] as const).filter((p) => notHidden(p) && readiness(status.capabilities.find((x) => x.provider === p)) === 'signed_out') : [];
        const acpSignedOut = status.ssh === 'ok' ? ACP_AGENTS.filter((a) => notHidden(a.id) && readiness(status.capabilities.find((x) => x.provider === a.id)) === 'signed_out') : [];
        const missing = status.ssh === 'ok' ? (['claude', 'codex'] as const).filter((p) => notHidden(p) && readiness(status.capabilities.find((x) => x.provider === p)) === 'missing') : [];
        // Nothing usable there yet: say how to install, and offer a terminal on that machine.
        const shown = visibleCodingProviders(snapshot.settings, status.capabilities, host);
        const noAgent = status.ssh === 'ok' && shown.length > 0 && !shown.some((p) => readiness(status.capabilities.find((x) => x.provider === p)) === 'ready');
        return (
          <div key={host} className="settings-row" data-testid={`host-${host}`}>
            <div className="settings-row-main">
              <strong className="mono">{host}</strong>
              {addr ? <span className="muted small mono host-addr">{addr}</span> : null}
              <span className="host-actions">
                {status.ssh !== 'ok' ? (
                  <span className={`badge badge-${status.ssh === 'checking' ? 'checking' : 'signed_out'}`} data-testid="host-state" data-state={status.ssh}>
                    {t(state.label)}
                  </span>
                ) : null}
                {state.action ? (
                  <button className="btn btn-sm btn-primary" disabled={!!busy} onClick={() => void act(host, () => call('ssh:connect', { host }))} data-testid="host-connect">
                    {busy === host ? t('Waiting for you…') : t(state.action)}
                  </button>
                ) : null}
                {(status.ssh !== 'ok' && status.ssh !== 'checking') || noAgent || signedOut.length || acpSignedOut.length ? (
                  <button className="btn btn-sm" onClick={() => void act(host, () => call('ssh:terminal', { host }))} title={t('Opens Terminal with ssh {host}, for anything the app cannot handle', { host })}>
                    {t('Open in Terminal')}
                  </button>
                ) : null}
                <button className="btn btn-sm btn-ghost" disabled={!!busy || status.ssh === 'checking'} onClick={() => void act(host, () => call('ssh:check', { host }))}>
                  {t('Recheck')}
                </button>
                <button className="icon-btn" disabled={busy === host} title={t('Remove from this list (nothing changes on the machine)')} aria-label={t('Remove')} onClick={() => void act(host, () => call('ssh:setEnabled', { host, enabled: false }))} data-testid="host-remove">
                  <Icon name="x" size={14} />
                </button>
              </span>
            </div>
            {/* Its coding agents on their own line, wrapping: any number of them, the name and buttons keep theirs. */}
            {status.ssh === 'ok' ? (
              <div className="host-agents">
                {shown.map((p) => {
                  const c = status.capabilities.find((x) => x.provider === p);
                  const r = readiness(c);
                  const detail = r === 'ready' ? (isAcpProvider(p) && !c?.auth ? t('Installed') : c?.auth?.method ? t('Signed in · {method}', { method: c.auth.method }) : t('Ready')) : r === 'signed_out' ? t('Not signed in') : t('Not installed');
                  const acpSpec: AcpAgentSpec | undefined = isAcpProvider(p) ? ACP_AGENTS.find((a) => a.id === p) : undefined;
                  const canSwitch = r === 'ready' && (!acpSpec || !!acpSpec.signIn);
                  const isSwitching = switching?.host === host && switching.provider === p;
                  return (
                    <span key={p} className={`badge badge-${r} host-agent-badge`} title={r === 'ready' && c?.version ? `${PROVIDER_LABEL[p]} ${shortVersion(c.version)} · ${detail}` : detail} data-testid="readiness" data-provider={p} data-state={r}>
                      <Icon name={r === 'ready' ? 'check' : 'alert'} size={12} />
                      {PROVIDER_LABEL[p]}
                      {r !== 'ready' ? <span className="host-version">· {detail}</span> : null}
                      {canSwitch ? (
                        <button
                          type="button"
                          className={`host-agent-switch${isSwitching ? ' on' : ''}`}
                          title={t('Switch {name} account on {host}', { name: PROVIDER_LABEL[p], host })}
                          aria-label={t('Switch {name} account on {host}', { name: PROVIDER_LABEL[p], host })}
                          data-testid={`host-${host}-switch-${p}`}
                          onClick={() => setSwitching(isSwitching ? null : { host, provider: p })}
                        >
                          <Icon name="refresh" size={11} />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="host-agent-hide"
                        title={t('Remove {name} from {host} (nothing changes on the machine)', { name: PROVIDER_LABEL[p], host })}
                        aria-label={t('Remove {name}', { name: PROVIDER_LABEL[p] })}
                        data-testid={`host-${host}-hide-${p}`}
                        onClick={() =>
                          void act(host, () =>
                            call('settings:update', { hiddenProviders: setProviderHidden(snapshot.settings.hiddenProviders, p, true, host) }),
                          )
                        }
                      >
                        <Icon name="x" size={11} />
                      </button>
                    </span>
                  );
                })}
                {!shown.length ? <span className="muted small">{t('All CLIs on {host} are hidden.', { host })}</span> : null}
              </div>
            ) : null}
            {status.ssh === 'ok' && switching?.host === host ? (
              switching.provider === 'claude' || switching.provider === 'codex' ? (
                <HostAgentSetup key={`switch-${switching.provider}`} host={host} provider={switching.provider} state="signed_out" switchMode onClose={() => setSwitching(null)} />
              ) : (() => {
                const spec = ACP_AGENTS.find((a) => a.id === switching.provider);
                return spec ? <AcpSignIn key={`switch-${spec.id}`} spec={spec} host={host} switchMode onClose={() => setSwitching(null)} /> : null;
              })()
            ) : null}
            {status.ssh === 'ok' && hiddenOnHost.length ? (
              <div className="hidden-providers-bar host-hidden-providers" data-testid={`hidden-providers-${host}`}>
                <span className="muted small">{t('Removed:')}</span>
                {hiddenOnHost.map((p) => (
                  <button
                    key={p}
                    type="button"
                    className="btn btn-sm hidden-provider-chip"
                    title={t('Add {name} back on {host}', { name: PROVIDER_LABEL[p], host })}
                    data-testid={`host-${host}-restore-${p}`}
                    onClick={() =>
                      void act(host, () =>
                        call('settings:update', { hiddenProviders: setProviderHidden(snapshot.settings.hiddenProviders, p, false, host) }),
                      )
                    }
                  >
                    <Icon name="plus" size={11} /> {PROVIDER_LABEL[p]}
                  </button>
                ))}
              </div>
            ) : null}
            {signedOut.map((p) => (
              <HostAgentSetup key={p} host={host} provider={p} state="signed_out" />
            ))}
            {acpSignedOut.map((a) => (
              <AcpSignIn key={a.id} spec={a} host={host} />
            ))}
            {noAgent ? missing.map((p) => <HostAgentSetup key={p} host={host} provider={p} state="missing" />) : null}
            {state.hint ? <div className="muted small">{t(state.hint)}</div> : null}
            {status.ssh === 'unreachable' && status.error ? <div className="muted small">{status.error}</div> : null}
            {error?.host === host ? <div className="error-text small">{error.text}</div> : null}
          </div>
        );
      })}
      {picking ? (
        <div className="host-picker" data-testid="host-picker">
          <div className="row">
            <input
              className="input grow"
              autoFocus
              placeholder={t('Search {n} hosts in ~/.ssh/config', { n: available.length })}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  closePicker();
                } else if (e.key === 'Enter' && matches[0]) add(matches[0].host);
              }}
              data-testid="host-search"
            />
            <button className="btn" onClick={closePicker}>
              {t('Cancel')}
            </button>
          </div>
          <div className="host-options">
            {matches.map((e) => (
              <button key={e.host} className="host-option" onClick={() => add(e.host)} data-testid="host-option">
                <span className="mono">{e.host}</span>
                {address(e) ? <span className="muted small mono">{address(e)}</span> : null}
              </button>
            ))}
            {!matches.length ? <div className="muted small host-options-empty">{available.length ? t('No matching host.') : t('Every host in ~/.ssh/config is already added.')}</div> : null}
          </div>
        </div>
      ) : (
        <div className="host-add-row">
          <button className="btn btn-sm" onClick={() => setPicking(true)} disabled={!available.length} data-testid="host-add">
            <Icon name="plus" size={14} />
            {t('Add machine')}
          </button>
          {!snapshot.remoteHosts.length ? <span className="muted small">{t('{n} hosts found in ~/.ssh/config.', { n: hosts.length })}</span> : null}
        </div>
      )}
      {error && !snapshot.remoteHosts.some((h) => h.host === error.host) ? <div className="error-text small">{error.text}</div> : null}
    </div>
  );
}

const MIC_MODES: Array<{ id: MicMode; label: string; detail: string }> = [
  { id: 'open', label: 'Always on', detail: 'Always listening; a short pause sends. The shortcut mutes.' },
  { id: 'toggle', label: 'Press to toggle', detail: 'Press the shortcut to talk and again to stop; what you said waits in the box. The mic is off the rest of the time.' },
  { id: 'hold', label: 'Hold to talk', detail: 'Hold the shortcut while you talk; what you said waits in the box. The mic is off the rest of the time.' },
  { id: 'both', label: 'Tap or hold', detail: 'Tap to start and again to stop, or hold while you talk; what you said waits in the box.' },
];

/** Shows the microphone shortcut; click it and press new keys to change it. */
function ShortcutField({ value, onChange }: { value: string; onChange: (shortcut: string) => void }) {
  const [capturing, setCapturing] = useState(false);
  const [held, setHeld] = useState<string[]>([]);
  const [error, setError] = useState('');
  const stop = () => {
    recording.active = false;
    setCapturing(false);
    setHeld([]);
  };
  useEffect(() => () => void (recording.active = false), []);
  const modifiers = (e: React.KeyboardEvent) => shortcutKeys(`${MODIFIERS.filter((m) => ({ Meta: e.metaKey, Control: e.ctrlKey, Alt: e.altKey, Shift: e.shiftKey })[m]).join('+')}+`).filter(Boolean);
  return (
    <span className="shortcut-field">
      {error ? <span className="error-text small">{t(error)}</span> : capturing ? <span className="muted small">{t('Esc to cancel')}</span> : null}
      {!capturing && value !== defaultShortcut() ? (
        <button className="link small" onClick={() => onChange(defaultShortcut())}>
          {t('Reset')}
        </button>
      ) : null}
      <button
        className={`shortcut-btn${capturing ? ' capturing' : ''}`}
        data-testid="mic-shortcut"
        title={t('Click, then press the new keys')}
        onClick={() => {
          recording.active = true;
          setCapturing(true);
          setError('');
        }}
        onBlur={stop}
        onKeyDown={(e) => {
          if (!capturing) return;
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat) return;
          if (e.key === 'Escape') return stop();
          if (['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) return setHeld(modifiers(e));
          const r = shortcutFrom(e.nativeEvent);
          if (!r.shortcut) return setError(r.error ?? '');
          setError('');
          onChange(r.shortcut);
          stop();
        }}
        onKeyUp={(e) => capturing && setHeld(modifiers(e))}
      >
        {capturing ? (held.length ? held.map((k) => <Kbd key={k}>{k}</Kbd>) : t('Press keys…')) : shortcutKeys(value).map((k) => <Kbd key={k}>{k}</Kbd>)}
      </button>
    </span>
  );
}

export type SettingsTabId = 'general' | 'agents' | 'remote' | 'memory' | 'skills' | 'voice' | 'appearance' | 'advanced';

export const SETTINGS_TABS: Array<{ id: SettingsTabId; title: string; icon: import('./bits').IconName }> = [
  { id: 'general', title: 'General', icon: 'gear' },
  { id: 'agents', title: 'Agents', icon: 'terminal' },
  { id: 'remote', title: 'Remote & phone', icon: 'globe' },
  { id: 'memory', title: 'Memory', icon: 'bulb' },
  { id: 'skills', title: 'Skills', icon: 'zap' },
  { id: 'voice', title: 'Voice', icon: 'mic' },
  { id: 'appearance', title: 'Appearance', icon: 'spark' },
  { id: 'advanced', title: 'Advanced', icon: 'sliders' },
];

// Sections mapped to their owning tab, ordered by everyday priority.
const SECTIONS: Array<{ id: string; tab: SettingsTabId; title: string; keywords: string[] }> = [
  { id: 'language', tab: 'general', title: 'Language', keywords: ['English', '中文', 'locale'] },
  { id: 'sleep', tab: 'general', title: 'Sleep', keywords: ['Keep the computer awake while agents work', 'sleep', 'awake', 'caffeinate', 'lid'] },
  { id: 'update', tab: 'general', title: 'Updates', keywords: ['update', 'version', 'Check for updates', 'Restart to update', 'release', 'upgrade'] },
  { id: 'notifications', tab: 'general', title: 'Notifications & floating window', keywords: ['notifications', 'banner', 'popup', 'alert', 'toast', 'floating', 'mini', 'overview', 'always on top', 'HUD', '通知', '横幅', '提醒', '悬浮窗', '后台'] },
  { id: 'guide', tab: 'general', title: 'Setup guide', keywords: ['guide', 'onboarding', 'first run', 'setup', 'Open the guide'] },
  { id: 'agents', tab: 'agents', title: 'Coding agents', keywords: ['Claude Code', 'Codex', 'Signed in', 'login', 'Recheck', 'CLI'] },
  { id: 'newcli', tab: 'agents', title: 'Default agent', keywords: ['Claude Code', 'Codex', 'CLI', 'default', 'Last used', 'team'] },
  { id: 'permissions', tab: 'agents', title: 'Permissions', keywords: ['Decide automatically', 'Allow file edits', 'Ask every time', 'auto', 'approval'] },
  { id: 'main', tab: 'agents', title: 'Coordinator', keywords: ['Claude Code', 'Codex', 'Off', 'coordinator', 'dispatch', 'routing'] },
  { id: 'remote', tab: 'remote', title: 'Remote machines (SSH)', keywords: ['SSH', 'server', 'remote', 'host', '~/.ssh/config', 'password', 'key', 'Claude Code', 'Codex'] },
  { id: 'phone', tab: 'remote', title: 'Phone access (beta)', keywords: ['phone', 'mobile', 'iPhone', 'Android', 'QR', 'invite', 'remote control', 'notifications'] },
  { id: 'memory', tab: 'memory', title: 'Memory', keywords: ['User memory', 'Project memory', 'Keep user memory in sync', 'Import…', 'CLAUDE.md', 'AGENTS.md', 'notes'] },
  { id: 'skills', tab: 'skills', title: 'Skills', keywords: ['skill', 'SKILL.md', 'library', 'import', 'Claude Code', 'Codex', '~/.claude/skills', '~/.codex/skills'] },
  { id: 'voice', tab: 'voice', title: 'Voice', keywords: ['Microphone', 'Always on', 'Press to toggle', 'Hold to talk', 'Tap or hold', 'push to talk', 'Shortcut', 'hotkey', 'Speech recognition', 'Speech recognition model', 'Routing model', 'microphone', 'Send after a pause of', 'Confirm every voice send', 'OpenAI', 'On this computer', 'SenseVoice', 'Whisper', 'local', 'offline'] },
  { id: 'openai', tab: 'voice', title: 'OpenAI', keywords: ['API key', 'OPENAI_API_KEY', 'key', 'Save key', 'cloud'] },
  { id: 'appearance', tab: 'appearance', title: 'Appearance', keywords: ['theme', 'skin', 'style', 'vibe', 'CSS', 'custom', 'hot reload'] },
  { id: 'advanced', tab: 'advanced', title: 'Advanced', keywords: ['Latest turns shown in full', 'Tool call details', 'Move an agent to idle after', 'Coordinator', 'Tool calls per message', 'Forks per message', 'Timeout for commands run with !', 'Restore defaults', 'fold', 'idle', 'timeout'] },
  { id: 'data', tab: 'advanced', title: 'Data', keywords: ['Workspace data is stored in', 'demo', 'folder'] },
];

/** Maps any tab id or legacy section id (e.g. `openSettings('memory')` or `'permissions'`) to its owning tab. */
export function resolveSettingsTab(section?: string): SettingsTabId {
  if (!section) return 'general';
  const asTab = SETTINGS_TABS.find((x) => x.id === section);
  if (asTab) return asTab.id;
  const asSec = SECTIONS.find((x) => x.id === section);
  return asSec ? asSec.tab : 'general';
}

function sectionMatches(id: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const meta = SECTIONS.find((x) => x.id === id);
  if (!meta) return false;
  const tabMeta = SETTINGS_TABS.find((x) => x.id === meta.tab);
  const haystack = [meta.title, t(meta.title), tabMeta?.title ?? '', tabMeta ? t(tabMeta.title) : '', ...meta.keywords, ...meta.keywords.map((k) => t(k))].join(' ').toLowerCase();
  return haystack.includes(q);
}

/** Settings › Advanced: rarely changed, so each a quiet dropdown; unset = `def`. */
const ADVANCED: Array<{ key: 'openTurns' | 'toolsOpen' | 'idleAfterDays' | 'mainCallsPerTurn' | 'mainForksPerTurn' | 'commandTimeoutMin'; label: string; def: number | string; options: Array<{ v: number | string; label: () => string }> }> = [
  { key: 'openTurns', label: 'Latest turns shown in full', def: 1, options: [...[1, 2, 3, 4, 5].map((n) => ({ v: n, label: () => (n === 1 ? t('1 turn') : t('{n} turns', { n })) })), { v: 0, label: () => t('All') }] },
  { key: 'toolsOpen', label: 'Tool call details', def: 'folded', options: [{ v: 'folded', label: () => t('All folded') }, { v: 'failed', label: () => t('Only failed open') }, { v: 'all', label: () => t('All open') }] },
  { key: 'idleAfterDays', label: 'Move an agent to idle after', def: 3, options: [...[1, 3, 7, 14].map((n) => ({ v: n, label: () => (n === 1 ? t('1 day') : t('{n} days', { n })) })), { v: 0, label: () => t('Never') }] },
  { key: 'mainCallsPerTurn', label: 'Coordinator: tool calls per message', def: 30, options: [10, 20, 30, 50].map((n) => ({ v: n, label: () => t('{n} calls', { n }) })) },
  { key: 'mainForksPerTurn', label: 'Coordinator: forks per message', def: 3, options: [1, 2, 3, 4, 5].map((n) => ({ v: n, label: () => (n === 1 ? t('1 agent') : t('{n} agents', { n })) })) },
  { key: 'commandTimeoutMin', label: 'Timeout for commands run with !', def: 10, options: [5, 10, 30, 60].map((n) => ({ v: n, label: () => t('{n} min', { n }) })) },
];

/** A settings section; shown when its tab is active or when cross-tab search matches it. */
function Section({
  id,
  activeTab,
  query,
  actions,
  onOpenTab,
  children,
}: {
  id: string;
  activeTab: SettingsTabId;
  query: string;
  actions?: ReactNode;
  onOpenTab: (tab: SettingsTabId) => void;
  children: ReactNode;
}) {
  const meta = SECTIONS.find((x) => x.id === id)!;
  const searching = !!query.trim();
  if (searching) {
    if (!sectionMatches(id, query)) return null;
  } else if (meta.tab !== activeTab) {
    return null;
  }
  const tabMeta = SETTINGS_TABS.find((x) => x.id === meta.tab)!;
  return (
    <section className="settings-section" id={`settings-${id}`} data-testid={`settings-${id}`}>
      <div className="settings-head">
        <div className="settings-head-title">
          <h2>{t(meta.title)}</h2>
          {searching ? (
            <button type="button" className="settings-section-tab" onClick={() => onOpenTab(meta.tab)}>
              {t(tabMeta.title)}
            </button>
          ) : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** Wheel pixels of deliberate overscroll at a tab edge before stepping to the next/previous tab. */
const EDGE_PULL_THRESHOLD = 180;
/** Quiet settle window after inner scrolling hits an edge so trackpad momentum stops cleanly first. */
const EDGE_SETTLE_MS = 180;
/** Cooldown after switching tabs so leftover momentum never double-skips. */
const EDGE_SWITCH_COOLDOWN_MS = 450;

/** Returns true if an inner scrollable element between `target` and `root` can still scroll in `dir`. */
function innerCanScroll(target: EventTarget | null, root: HTMLElement, dir: 1 | -1): boolean {
  let el = target instanceof HTMLElement ? target : null;
  while (el && el !== root) {
    const oy = getComputedStyle(el).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1) {
      if (dir > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
      if (dir < 0 && el.scrollTop > 1) return true;
    }
    el = el.parentElement;
  }
  return false;
}

/**
 * Settings as a paged tab view in the main stage: each tab renders only its own clean page,
 * while pushing deliberately past the bottom/top edge (with tactile resistance feedback)
 * steps smoothly into the next or previous category.
 */
export function SettingsPage({
  snapshot,
  theme,
  activeTab,
  onSelectTab,
  section,
  onClose,
  onOpenTask,
}: {
  snapshot: WorkspaceSnapshot;
  theme: ThemePayload;
  activeTab: SettingsTabId;
  onSelectTab: (tab: SettingsTabId) => void;
  section?: string;
  onClose: () => void;
  onOpenTask?: (taskId: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [edgePull, setEdgePull] = useState<{ dir: 'next' | 'prev'; progress: number } | null>(null);
  const [transitionDir, setTransitionDir] = useState<'next' | 'prev' | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pendingScrollRef = useRef<'top' | 'bottom'>('top');
  const pullStateRef = useRef<{ dir: 'next' | 'prev' | null; amount: number; lastInnerScrollAt: number; cooldownUntil: number }>({
    dir: null,
    amount: 0,
    lastInnerScrollAt: 0,
    cooldownUntil: 0,
  });
  const decayTimerRef = useRef<number | null>(null);

  const tabIdx = Math.max(0, SETTINGS_TABS.findIndex((x) => x.id === activeTab));
  const prevTab = tabIdx > 0 ? SETTINGS_TABS[tabIdx - 1] : undefined;
  const nextTab = tabIdx < SETTINGS_TABS.length - 1 ? SETTINGS_TABS[tabIdx + 1] : undefined;

  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    if (section) {
      document.getElementById(`settings-${section}`)?.scrollIntoView({ block: 'start' });
    } else if (pendingScrollRef.current === 'bottom') {
      el.scrollTop = el.scrollHeight;
    } else {
      el.scrollTop = 0;
    }
    pendingScrollRef.current = 'top';
  }, [section, activeTab]);

  useEffect(
    () => () => {
      if (decayTimerRef.current !== null) window.clearTimeout(decayTimerRef.current);
    },
    [],
  );

  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [notifCheckNonce, setNotifCheckNonce] = useState(0);
  const s = snapshot.settings;
  const micMode = s.micMode ?? 'open';
  const update = (patch: Parameters<typeof call<'settings:update'>>[1]) => void call('settings:update', patch).catch((e) => setError(errorText(e)));
  const recheck = async () => {
    setChecking(true);
    setError('');
    await call('capabilities:refresh', {}).catch((e) => setError(errorText(e)));
    setChecking(false);
  };

  const { showHeaderExpandBtn: canToggleSidebar, toggleSidebar } = useActiveSkin();
  const searching = !!query.trim();
  const u = snapshot.update;
  const hasUpdate = !!u && (u.status === 'ready' || u.status === 'downloading' || (u.status === 'available' && u.manual));

  const visibleSectionIds = SECTIONS.filter(
    (sec) => !(snapshot.demo && sec.id === 'guide') && !(sec.id === 'update' && !snapshot.update),
  )
    .filter((sec) => (searching ? sectionMatches(sec.id, query) : sec.tab === activeTab))
    .map((sec) => sec.id);

  const resetPull = () => {
    if (decayTimerRef.current !== null) {
      window.clearTimeout(decayTimerRef.current);
      decayTimerRef.current = null;
    }
    pullStateRef.current.dir = null;
    pullStateRef.current.amount = 0;
    setEdgePull(null);
  };

  const openTab = (tab: SettingsTabId, dir: 'next' | 'prev' | null = null) => {
    if (query) setQuery('');
    resetPull();
    pendingScrollRef.current = dir === 'prev' ? 'bottom' : 'top';
    setTransitionDir(dir);
    onSelectTab(tab);
  };

  const onContentScroll = () => {
    const el = contentRef.current;
    if (!el) return;
    const atTop = el.scrollTop <= 1;
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
    if (!atTop && !atBottom) {
      pullStateRef.current.lastInnerScrollAt = Date.now();
      if (pullStateRef.current.amount > 0) resetPull();
    }
  };

  const onContentWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (searching || Math.abs(e.deltaY) < Math.abs(e.deltaX) || e.deltaY === 0) return;
    const el = contentRef.current;
    if (!el) return;
    const now = Date.now();
    const st = pullStateRef.current;
    if (now < st.cooldownUntil) return;

    const dir: 1 | -1 = e.deltaY > 0 ? 1 : -1;
    if (innerCanScroll(e.target, el, dir)) {
      st.lastInnerScrollAt = now;
      if (st.amount > 0) resetPull();
      return;
    }

    const atTop = el.scrollTop <= 1;
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
    const canStepNext = dir > 0 && atBottom && !!nextTab;
    const canStepPrev = dir < 0 && atTop && !!prevTab;

    if (!canStepNext && !canStepPrev) {
      // Still scrolling within the current tab: record activity so hitting the edge doesn't auto-jump on momentum.
      st.lastInnerScrollAt = now;
      if (st.amount > 0) resetPull();
      return;
    }

    // Brief settle resistance right after reaching the edge from normal scrolling.
    if (now - st.lastInnerScrollAt < EDGE_SETTLE_MS) return;

    const edgeDir: 'next' | 'prev' = canStepNext ? 'next' : 'prev';
    if (st.dir !== edgeDir) {
      st.dir = edgeDir;
      st.amount = 0;
    }
    const step = Math.min(90, Math.abs(e.deltaY));
    st.amount = Math.min(EDGE_PULL_THRESHOLD, st.amount + step);
    const progress = Math.min(1, st.amount / EDGE_PULL_THRESHOLD);

    if (decayTimerRef.current !== null) window.clearTimeout(decayTimerRef.current);
    if (st.amount >= EDGE_PULL_THRESHOLD) {
      st.cooldownUntil = now + EDGE_SWITCH_COOLDOWN_MS;
      const target = edgeDir === 'next' ? nextTab! : prevTab!;
      openTab(target.id, edgeDir);
      return;
    }

    setEdgePull({ dir: edgeDir, progress });
    decayTimerRef.current = window.setTimeout(() => {
      st.dir = null;
      st.amount = 0;
      setEdgePull(null);
      decayTimerRef.current = null;
    }, 240);
  };

  const secProps = { activeTab, query, onOpenTab: (tab: SettingsTabId) => openTab(tab, null) };
  const pullOffsetY = edgePull ? (edgePull.dir === 'next' ? -edgePull.progress * 12 : edgePull.progress * 12) : 0;

  return (
    <div className="settings-page" data-testid="settings-page" data-skin="settings">
      <header className="stage-head drag">
        {canToggleSidebar ? (
          <button type="button" className="btn btn-icon sidebar-toggle" onClick={toggleSidebar} title={t('Toggle sidebar')} aria-label={t('Toggle sidebar')} data-testid="toggle-sidebar">
            <Icon name="sidebar" size={14} />
          </button>
        ) : null}
        <h1>{t('Settings')}</h1>
        <input
          className="input settings-search"
          placeholder={t('Search settings')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Esc clears the search first, then closes the page.
            if (e.key !== 'Escape') return;
            if (query) setQuery('');
            else onClose();
          }}
          data-testid="settings-search"
        />
        <div className="stage-actions">
          <button className="icon-btn" aria-label={t('Close')} title={t('Close (Esc)')} onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
      </header>
      <div className="settings-layout">
        <nav className="settings-nav" role="tablist" aria-orientation="vertical" aria-label={t('Settings')} data-testid="settings-tabs">
          <div className="settings-nav-list">
            {SETTINGS_TABS.map((tab) => {
              const on = !searching && activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  className={`nav-item settings-nav-item${on ? ' active' : ''}`}
                  onClick={() => openTab(tab.id, null)}
                  data-testid={`settings-tab-${tab.id}`}
                >
                  <Icon name={tab.icon} size={14} />
                  <span className="truncate">{t(tab.title)}</span>
                  {tab.id === 'general' && hasUpdate ? <span className="settings-tab-dot" aria-label={t('Update available')} /> : null}
                </button>
              );
            })}
          </div>
          {u ? (
            <button type="button" className="settings-version-row" onClick={() => openTab('general', null)} title={t('Updates')}>
              <span className="muted small truncate">{t('Version {version}', { version: u.current })}</span>
              {u.status === 'ready' && u.latest ? <span className="settings-update-pill">{u.latest}</span> : null}
            </button>
          ) : null}
        </nav>
        <div className="settings-content" ref={contentRef} onScroll={onContentScroll} onWheel={onContentWheel} data-testid="settings-content">
          <div
            key={searching ? 'search' : activeTab}
            className={`settings-pane${transitionDir ? ` enter-${transitionDir}` : ''}`}
            style={pullOffsetY ? { transform: `translateY(${pullOffsetY.toFixed(1)}px)` } : undefined}
          >
            <Section id="language" {...secProps}>
              <div className="segmented" role="radiogroup" aria-label={t('Language')}>
                {LANGUAGES.map((l) => (
                  <button key={l.id} role="radio" aria-checked={s.language === l.id} className={s.language === l.id ? 'on' : ''} onClick={() => update({ language: l.id })} data-testid={`lang-${l.id}`}>
                    {l.label}
                  </button>
                ))}
              </div>
            </Section>
            <Section id="sleep" {...secProps}>
              <SettingSwitch checked={s.keepAwake !== false} onChange={(on) => update({ keepAwake: on })} label={t('Keep the computer awake while agents work')} hint={t('closing the lid still sleeps')} testId="keep-awake" />
            </Section>
            {snapshot.update ? (
              <Section id="update" {...secProps}>
                <UpdateSettings snapshot={snapshot} />
              </Section>
            ) : null}
            <Section id="notifications" {...secProps}>
              <SettingSwitch
                checked={!!s.floatingWindow?.autoShow}
                onChange={(on) => update({ floatingWindow: { autoShow: on } })}
                label={t('Enable floating status window')}
                hint={t('compact always-on-top status card showing active and waiting agents')}
                testId="floating-autoshow"
              />
              {s.floatingWindow?.autoShow ? (
                <div className="setting-switch-sub">
                  <SettingSwitch
                    checked={s.floatingWindow?.hideWhenMainFocused !== false}
                    onChange={(on) => update({ floatingWindow: { hideWhenMainFocused: on } })}
                    label={t('Hide floating window when main window is in front')}
                    hint={t('turn off to keep the floating card visible even while using the main window')}
                    testId="floating-hide-when-focused"
                  />
                </div>
              ) : null}
              <SettingSwitch
                checked={s.notifications?.enabled !== false}
                onChange={(on) => {
                  update({ notifications: { enabled: on } });
                  if (on) setNotifCheckNonce((n) => n + 1);
                }}
                label={t('Enable system notification banners')}
                hint={t('native macOS & Windows banners; right-click any conversation or team to mute it')}
                testId="notifications-enabled"
              />
              {s.notifications?.enabled !== false ? (
                <div className="setting-switch-sub">
                  <SettingSwitch
                    checked={s.notifications?.muteWhenMainFocused !== false}
                    onChange={(on) => update({ notifications: { muteWhenMainFocused: on } })}
                    label={t('Mute notification banners when main window is in front')}
                    hint={t('turn off to still pop system banners while the main window is focused')}
                    testId="notifications-mute-when-focused"
                  />
                  <SettingSwitch
                    checked={s.notifications?.notifyOnAttention !== false}
                    onChange={(on) => update({ notifications: { notifyOnAttention: on } })}
                    label={t('Notify when an agent needs approval, asks a question, or fails')}
                    testId="notifications-on-attention"
                  />
                  <SettingSwitch
                    checked={s.notifications?.notifyOnFinish !== false}
                    onChange={(on) => update({ notifications: { notifyOnFinish: on } })}
                    label={t('Notify when an agent finishes its turn')}
                    hint={t('notifies standalone agents, team leads, and pinned members automatically')}
                    testId="notifications-on-finish"
                  />
                  <NotificationTestBar checkNonce={notifCheckNonce} />
                </div>
              ) : null}
            </Section>
            {snapshot.demo ? null : (
              <Section id="guide" {...secProps}>
                <div className="settings-row-inline">
                  <span className="muted small">{t('Connect your coding agents, machines and voice, step by step.')}</span>
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      // The guide lives where the Overview is: back there, with the guide reopened.
                      void call('settings:update', { onboarding: { ...s.onboarding, started: true, dismissed: false } });
                      window.dispatchEvent(new CustomEvent('amw:open-guide'));
                    }}
                    data-testid="reopen-onboarding"
                  >
                    {t('Open the guide')}
                  </button>
                </div>
              </Section>
            )}
            <Section
              id="agents"
              {...secProps}
              actions={
                <button className="btn btn-sm" disabled={checking} onClick={() => void recheck()}>
                  {checking ? t('Checking…') : t('Recheck')}
                </button>
              }
            >
              <p className="muted small">
                {t(
                  'Uses the coding agents already signed in on this computer. The app never reads their credentials.',
                )}
              </p>
              {(() => {
                const hideLocal = (p: CodingProvider, hidden: boolean) => update({ hiddenProviders: setProviderHidden(s.hiddenProviders, p, hidden) });
                const activeBuiltins = (['claude', 'codex'] as const).filter((p) => !isProviderHidden(s, p));
                const activeAcp = ACP_AGENTS.filter((a) => !isProviderHidden(s, a.id));
                const hiddenLocal = CODING_PROVIDERS.filter((p) => isProviderHidden(s, p));
                return (
                  <>
                    {activeBuiltins.map((p) => (
                      <LocalProviderRow
                        key={p}
                        provider={p}
                        cap={snapshot.capabilities.find((x) => x.provider === p)}
                        onHide={() => hideLocal(p, true)}
                      />
                    ))}
                    {activeAcp.map((a) => (
                      <AcpAgentRow key={a.id} spec={a} cap={snapshot.capabilities.find((x) => x.provider === a.id)} onHide={() => hideLocal(a.id, true)} />
                    ))}
                    {!activeBuiltins.length && !activeAcp.length ? (
                      <div className="muted small">{t('All CLIs on this computer are hidden. Add one back below to use it.')}</div>
                    ) : null}
                    {hiddenLocal.length ? (
                      <div className="hidden-providers-bar" data-testid="hidden-providers-local">
                        <span className="muted small">{t('Removed CLIs:')}</span>
                        {hiddenLocal.map((p) => (
                          <button
                            key={p}
                            type="button"
                            className="btn btn-sm hidden-provider-chip"
                            title={t('Add {name} back', { name: PROVIDER_LABEL[p] })}
                            data-testid={`provider-restore-${p}`}
                            onClick={() => hideLocal(p, false)}
                          >
                            <Icon name="plus" size={12} /> {PROVIDER_LABEL[p]}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </>
                );
              })()}
            </Section>
            <Section id="newcli" {...secProps}>
              <p className="muted small">{t('New agents, a team’s agents and the agents the coordinator starts run on this one unless another is chosen.')}</p>
              {(() => {
                const clis = visibleCodingProviders(s, snapshot.capabilities);
                const ready = (p: (typeof clis)[number]) => readiness(snapshot.capabilities.find((x) => x.provider === p)) === 'ready';
                const value = s.defaultProvider ?? 'auto';
                return (
                  <Select
                    className="main-agent-select new-cli-select"
                    ariaLabel={t('Default agent')}
                    value={value}
                    onChange={(v) => update({ defaultProvider: v as typeof value })}
                    testId="new-cli-select"
                    options={[{ value: 'auto', label: t('Last used') }, ...clis.map((p) => ({ value: p, label: PROVIDER_LABEL[p], disabled: !ready(p), ...(ready(p) ? {} : { hint: t('Not installed or not signed in') }) }))]}
                  />
                );
              })()}
            </Section>
            <Section id="permissions" {...secProps}>
              <p className="muted small">{t('Default for new agents; each agent can change its own.')}</p>
              <PermissionChoice value={s.permissionMode ?? 'auto'} onChange={(m) => update({ permissionMode: m })} />
            </Section>
            <Section id="main" {...secProps}>
              <p className="muted small">
                {t('Who you talk to when no agent is selected: it passes instructions on, starts agents and answers status questions.')}
              </p>
              {(() => {
                // Claude Code and Codex always; an ACP CLI once installed, minus hidden CLIs. Many choices: a dropdown (choice-layout.ts).
                const choices = [...visibleCodingProviders(s, snapshot.capabilities), 'off' as const];
                const current = s.mainAgent ?? (snapshot.main?.provider as (typeof CODING_PROVIDERS)[number] | undefined) ?? 'off';
                const usable = (p: (typeof choices)[number]) => p === 'off' || readiness(snapshot.capabilities.find((x) => x.provider === p)) === 'ready';
                const label = (p: (typeof choices)[number]) => (p === 'off' ? t('Off') : PROVIDER_LABEL[p]);
                if (choiceControl(choices.length) === 'dropdown')
                  return (
                    <Select
                      className="main-agent-select"
                      ariaLabel={t('Coordinator')}
                      value={current}
                      onChange={(v) => update({ mainAgent: v as (typeof choices)[number] })}
                      testId="main-agent-select"
                      options={choices.map((p) => ({ value: p, label: label(p), disabled: !usable(p), ...(usable(p) ? {} : { hint: t('Not installed or not signed in') }) }))}
                    />
                  );
                return (
                  <div className="segmented" role="radiogroup" aria-label={t('Coordinator')}>
                    {choices.map((p) => (
                      <button key={p} role="radio" aria-checked={current === p} className={current === p ? 'on' : ''} disabled={!usable(p)} onClick={() => update({ mainAgent: p })} data-testid={`main-${p}`} title={usable(p) ? undefined : t('Not installed or not signed in')}>
                        {label(p)}
                      </button>
                    ))}
                  </div>
                );
              })()}
              <div className="muted small">
                {snapshot.main
                  ? t('Changing it starts a new conversation with the coordinator.')
                  : t('Off: messages are routed by name and the routing model instead.')}
              </div>
              {snapshot.main ? (
                <SettingSwitch checked={s.mainChapters !== 'off'} onChange={(on) => update({ mainChapters: on ? 'auto' : 'off' })} label={t('Start a new conversation by itself')} hint={t('after a long break or a long conversation, with a summary of where things stand')} testId="setting-main-chapters" />
              ) : null}
            </Section>
            <Section id="remote" {...secProps}>
              <p className="muted small">
                {t(
                  'Run agents on machines from your ~/.ssh/config, with the coding agents signed in there.',
                )}
              </p>
              <RemoteHosts snapshot={snapshot} />
            </Section>
            <Section id="phone" {...secProps}>
              <PhoneAccess />
            </Section>
            <Section id="memory" {...secProps}>
              <MemorySettings snapshot={snapshot} />
            </Section>
            <Section id="skills" {...secProps}>
              <SkillsSettings />
            </Section>
            <Section id="voice" {...secProps}>
              <div className="settings-row">
                <div className="settings-row-main">
                  <strong>{t('Speech recognition')}</strong>
                  <ReadinessBadge state={snapshot.voice.sttAvailable ? 'ready' : 'missing'} missing="Not configured" />
                </div>
                {!snapshot.voice.sttAvailable ? <div className="small">{t('Pick a model below or add an OpenAI key. Typing always works.')}</div> : null}
              </div>
              <div className="settings-field">
                <strong>{t('Microphone')}</strong>
                <div className="segmented" role="radiogroup" aria-label={t('Microphone')}>
                  {MIC_MODES.map((m) => (
                    <button key={m.id} role="radio" aria-checked={micMode === m.id} className={micMode === m.id ? 'on' : ''} onClick={() => update({ micMode: m.id })} data-testid={`mic-mode-${m.id}`}>
                      {t(m.label)}
                    </button>
                  ))}
                </div>
                <div className="muted small">{t(MIC_MODES.find((m) => m.id === micMode)!.detail)}</div>
              </div>
              <div className="settings-inline">
                <span>
                  {t('Shortcut')}
                  <span className="muted small"> — {t('works while this app is in front')}</span>
                </span>
                <ShortcutField value={s.micShortcut ?? defaultShortcut()} onChange={(micShortcut) => update({ micShortcut })} />
              </div>
              <ModelPickers snapshot={snapshot} onChange={update} />
              {micMode === 'open' ? (
                <SettingSwitch checked={s.autoListen} onChange={(on) => update({ autoListen: on })} label={t('Open the microphone when the app starts')} testId="setting-autolisten" />
              ) : null}
              {micMode === 'open' ? (
                <div className="settings-inline">
                  <span>
                    {t('Send after a pause of')}
                    <span className="muted small"> — {t('shorter pauses keep adding to the same message')}</span>
                  </span>
                  <div className="segmented" role="radiogroup" aria-label={t('Send after a pause of')}>
                    {[1500, 2500, 4000].map((ms) => {
                      const on = (s.voicePauseMs ?? 2500) === ms;
                      return (
                        <button key={ms} role="radio" aria-checked={on} className={on ? 'on' : ''} onClick={() => update({ voicePauseMs: ms })} data-testid={`pause-${ms}`}>
                          {t('{n} s', { n: ms / 1000 })}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
              <SettingSwitch checked={s.alwaysConfirmVoice} onChange={(on) => update({ alwaysConfirmVoice: on })} label={t('Confirm every voice send')} hint={t('off: messages that name an agent go right away')} />
            </Section>
            <Section id="openai" {...secProps}>
              <OpenAiKey snapshot={snapshot} />
            </Section>
            <Section id="appearance" {...secProps}>
              <AppearanceSettings theme={theme} snapshot={snapshot} onOpenTask={onOpenTask} />
            </Section>
            <Section
              id="advanced"
              {...secProps}
              actions={
                <button className="btn small" disabled={ADVANCED.every((a) => (s[a.key] ?? a.def) === a.def)} onClick={() => update(Object.fromEntries(ADVANCED.map((a) => [a.key, a.def])))} data-testid="advanced-reset">
                  {t('Restore defaults')}
                </button>
              }
            >
              {ADVANCED.map((a) => (
                <div className="settings-inline advanced-row" key={a.key}>
                  <span>{t(a.label)}</span>
                  <Select
                    ariaLabel={t(a.label)}
                    value={String(s[a.key] ?? a.def)}
                    onChange={(v) => update({ [a.key]: a.options.find((o) => String(o.v) === v)!.v })}
                    testId={`adv-${a.key}`}
                    options={a.options.map((o) => ({ value: String(o.v), label: o.label() }))}
                  />
                </div>
              ))}
            </Section>
            <Section id="data" {...secProps}>
              <div className="small">
                {t('Workspace data is stored in')} <code>{snapshot.dataDir}</code>
              </div>
              <div className="muted small">{snapshot.demo ? t('This is the demo entry; its data is separate from your real workspace.') : t('To try mock agents without touching this workspace, run npm run demo.')}</div>
            </Section>
            {searching && visibleSectionIds.length === 0 ? <div className="settings-empty muted small">{t('No matching settings.')}</div> : null}
            {error ? <div className="error-text">{error}</div> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/** An on/off setting: what it is (and a line on what it means), the switch on the right. */
function SettingSwitch({ checked, onChange, label, hint, testId }: { checked: boolean; onChange: (on: boolean) => void; label: string; hint?: string; testId?: string }) {
  return (
    <label className="setting-switch">
      <span className="setting-switch-text">
        <span>{label}</span>
        {hint ? <span className="setting-switch-hint">{hint}</span> : null}
      </span>
      <input type="checkbox" role="switch" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
    </label>
  );
}

/** Test-notification button and OS permission guidance when macOS/Windows blocks banners. */
function NotificationTestBar({ checkNonce }: { checkNonce: number }) {
  const [status, setStatus] = useState<{ supported: boolean; blocked: boolean; error?: string }>({ supported: true, blocked: false });
  const [feedback, setFeedback] = useState<'idle' | 'sending' | 'sent' | 'blocked'>('idle');

  useEffect(() => {
    let live = true;
    const check = () => {
      void call('notifications:status', {})
        .then((res) => {
          if (!live) return;
          setStatus(res);
          if (res.blocked) setFeedback('blocked');
        })
        .catch(() => {});
    };
    check();
    if (checkNonce > 0) {
      const timer = setTimeout(check, 900);
      return () => {
        live = false;
        clearTimeout(timer);
      };
    }
    return () => {
      live = false;
    };
  }, [checkNonce]);

  const sendTest = () => {
    setFeedback('sending');
    void call('notifications:test', {})
      .then((res) => {
        if (res.ok) {
          setStatus({ supported: true, blocked: false });
          setFeedback('sent');
        } else {
          setStatus({ supported: true, blocked: !!res.blocked, error: res.error });
          setFeedback('blocked');
        }
      })
      .catch(() => setFeedback('blocked'));
  };

  return (
    <div className="notification-test-bar" data-testid="notification-test-bar">
      <div className="notification-test-actions">
        <button type="button" className="btn btn-sm" onClick={sendTest} disabled={feedback === 'sending' || !status.supported} data-testid="notifications-send-test">
          {feedback === 'sending' ? t('Sending…') : t('Send test notification')}
        </button>
        <button
          type="button"
          className="link small"
          onClick={() => void call('notifications:openSystemSettings', {}).catch(() => {})}
          data-testid="notifications-open-system"
        >
          {t('Open system notification settings')}
        </button>
        {feedback === 'sent' ? <span className="notification-test-ok small">{t('Test notification sent')}</span> : null}
      </div>
      {status.blocked || feedback === 'blocked' ? (
        <div className="notification-permission-warn" role="alert" data-testid="notifications-blocked-warn">
          <span>{t('Notifications are currently blocked by your OS. Enable them in System Settings › Notifications.')}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void call('notifications:openSystemSettings', {}).catch(() => {})}
          >
            {t('Open System Settings')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
