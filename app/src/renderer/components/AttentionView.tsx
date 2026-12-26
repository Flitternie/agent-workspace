import { useState } from 'react';
import { GEMINI_WEB_MODELS, type GeminiWebModel, type AttentionItem, type Task } from '../../shared/types';
import { call, errorText } from '../api';
import { timeAgo } from '../state';
import { attentionHeadline, Icon, KIND_LABEL, PROVIDER_LABEL } from './bits';
import { Markdown } from './Markdown';
import { ToolContentView } from './Content';
import { SwitchModelHint } from './Retry';
import { openSettings } from './SessionMemory';
import { t } from '../i18n';

const ACCOUNT_ISSUE_RE =
  /usage limit|hit your limit|quota|billing|credits?\b|upgrade (your|to)|access token could not be refreshed|signed in to another account|since logged out|please sign in again|failed to authenticate|login reached its time limit|invalid[_ ]grant|authentication[_ ]error|re-?authenticate/i;

/**
 * One durable attention item. Native approvals/questions are answered only with
 * the provider-offered decisions (bound to the native request id); heuristic
 * questions are answered by replying to the agent.
 */
export function AttentionView({
  item,
  task,
  compact,
  onReply,
  shown,
  now,
  flat,
  skipOptions,
}: {
  item: AttentionItem;
  task: Task;
  compact?: boolean;
  /** Under a row that already names the agent, the kind and the request: no frame, label or headline. */
  flat?: boolean;
  /** Decisions the row already offers as buttons. */
  skipOptions?: string[];
  /** The agent's message with this request is already on screen (its own conversation): don't repeat it. */
  shown?: boolean;
  onReply?: () => void;
  now: number;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const native = !!item.providerRequestId;
  const web = item.geminiWeb;
  const [model, setModel] = useState<GeminiWebModel>(web?.model ?? 'Carbon');
  const [paste, setPaste] = useState('');
  const openState = item.state === 'open';

  const act = async (fn: () => Promise<unknown>) => {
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

  const details = item.details && item.details !== item.headline ? item.details : '';
  const label = item.kind === 'approval' ? t('{name} asks permission', { name: PROVIDER_LABEL[task.provider] }) : t(KIND_LABEL[item.kind]);
  return (
    <div
      className={`attention kind-${item.kind} state-${item.state}${item.highRisk ? ' high-risk' : ''}${shown ? ' slim' : ''}${flat ? ' flat' : ''}`}
      data-testid="attention-item"
      data-attention-kind={item.kind}
      data-amw-protected=""
    >
      {flat ? null : <div className="attention-head">
        <span className="attention-kind">
          <Icon name={item.kind === 'approval' || item.kind === 'error' ? 'alert' : item.kind === 'signin' ? 'external' : 'reply'} size={12} />
          {label}
          {item.highRisk ? <span className="risk-tag">{t('high risk')}</span> : null}
        </span>
        <span className="attention-time">{openState ? timeAgo(item.createdAt, now) : `${t(item.state)} ${item.resolvedAt ? timeAgo(item.resolvedAt, now) : ''}`}</span>
      </div>}
      {shown || flat ? null : <div className="attention-headline">{attentionHeadline(item)}</div>}
      {item.signIn && openState ? (
        <div className="attention-signin" data-testid="signin">
          <div className="remote-link mono" title={item.signIn.url} data-testid="signin-url">
            {item.signIn.url}
          </div>
          {item.signIn.code ? (
            <div className="signin-code">
              <span className="muted small">{t('Code')}</span>
              <code className="mono" data-testid="signin-code">
                {item.signIn.code}
              </code>
            </div>
          ) : null}
        </div>
      ) : null}
      {item.preview?.length ? <ToolContentView content={item.preview} compact={compact && !expanded} /> : null}
      {web && openState ? (
        <div className="web-review">
          <div className="hint">{web.manual ? t('Copy the question to Gemini Web, choose a model there and paste the answer here.') : t('Only this question goes to Gemini Web in a new tab.')}</div>
          <div className="web-review-text">{item.details}</div>
          {web.state === 'draft' && (web.manual ? <>
            <div className="attention-actions">
              <button className="btn" onClick={() => act(async () => { await navigator.clipboard.writeText(item.details); setCopied(true); })}>
                {copied ? t('Copied') : t('Copy question')}
              </button>
              <a href="https://gemini.google.com/app" target="_blank" rel="noreferrer">{t('Open Gemini Web')}</a>
            </div>
            <textarea rows={4} maxLength={100000} aria-label={t('Paste answer')} placeholder={t('Paste answer')} value={paste} onChange={(e) => setPaste(e.target.value)} />
          </> : <label>{t('Web model')}{' '}
            <select value={model} disabled={busy} onChange={(e) => setModel(e.target.value as GeminiWebModel)}>
              {GEMINI_WEB_MODELS.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>)}
          {web.error && <div className="error-text">{web.error}</div>}
          {web.state === 'asking' && <span role="status">{t('Waiting for Gemini Web…')}</span>}
          {web.answer && <>
            <div className="web-review-text">{web.answer}</div>
            {!web.manual && <div className="hint">{t('Requested {model} · Browser label: {label} · Unverified', { model: web.model || t('Unknown'), label: web.labels || t('Unknown') })}</div>}
            {!web.manual && web.model !== 'auto' && (!web.labels || !web.model || !web.labels.includes(web.model) ||
              GEMINI_WEB_MODELS.some((m) => m !== web.model && web.labels?.toLowerCase().includes(m.toLowerCase()))) &&
              <div className="error-text" role="alert">{t('Check the model in the Gemini tab before returning this answer.')}</div>}
          </>}
          <div className="attention-actions">
            <button className="btn btn-primary" disabled={busy || web.state === 'asking' || web.state === 'returning' || (web.manual && !web.answer && !paste.trim())}
              onClick={() => act(() => call('attention:geminiWeb', web.answer ? { attentionId: item.id, action: 'return' }
                : web.manual ? { attentionId: item.id, action: 'paste', answer: paste.trim() } : { attentionId: item.id, action: 'ask', model }))}>
              {web.manual || web.answer ? t('Return answer to {alias}', { alias: task.alias }) : t('Send to Gemini Web')}
            </button>
            <button className="btn btn-ghost" disabled={web.state === 'returning'} onClick={() => act(() => call('attention:dismiss', { attentionId: item.id }))}>
              {t('Dismiss')}
            </button>
          </div>
        </div>
      ) : null}
      {details && !shown && !web ? (
        <div className={`attention-details${compact && !expanded ? ' clamp' : ''}`}>
          {item.kind === 'approval' ? <pre>{details}</pre> : <Markdown text={details} />}
        </div>
      ) : null}
      {!web && ((details && !shown) || item.preview?.length) && compact ? (
        <button className="link small" onClick={() => setExpanded(!expanded)}>
          {expanded ? t('Show less') : t('Show more')}
        </button>
      ) : null}
      {!openState && item.resolution ? <div className="attention-resolution">{item.resolution}</div> : null}
      {openState && item.transient ? <SwitchModelHint provider={task.provider} /> : null}

      {openState && native && item.kind === 'approval' && (item.options ?? []).some((o) => !skipOptions?.includes(o.id)) ? (
        <div className="attention-actions">
          {(item.options ?? []).filter((o) => !skipOptions?.includes(o.id)).map((o) => (
            <button
              key={o.id}
              className={(o.kind ? o.kind.startsWith('reject') : /deny|decline/.test(o.id)) ? 'btn' : o.kind === 'allow_always' ? 'btn' : 'btn btn-primary'}
              disabled={busy}
              title={o.description}
              onClick={() => act(() => call('attention:respond', { attentionId: item.id, decision: o.id }))}
            >
              {/* Option labels come from our adapters, so they have translations ("allow this program" names it). */}
              {o.id.startsWith('amw-allow-program:') ? t('Allow {program} commands for this session', { program: o.id.slice('amw-allow-program:'.length) }) : t(o.label)}
            </button>
          ))}
          {flat ? null : <span className="hint">{t('Answered natively in {name}', { name: PROVIDER_LABEL[task.provider] })}</span>}
        </div>
      ) : null}

      {openState && native && item.kind === 'question' ? (
        <div className="attention-questions">
          {(item.questions ?? []).map((q) => (
            <div key={q.id} className="question">
              {q.header ? <div className="question-header">{q.header}</div> : null}
              {(item.questions ?? []).length > 1 && q.question.trim() !== (q.header ?? '').trim() ? <div>{q.question}</div> : null}
              <div className="question-options">
                {q.options.map((o) => {
                  const picked = (answers[q.id] ?? '').split(', ').filter(Boolean);
                  const on = picked.includes(o.label);
                  return (
                    <button
                      key={o.id}
                      className={`chip${on ? ' chip-selected' : ''}`}
                      title={o.description}
                      aria-pressed={on}
                      onClick={() =>
                        setAnswers({
                          ...answers,
                          [q.id]: q.multiSelect ? (on ? picked.filter((l) => l !== o.label) : [...picked, o.label]).join(', ') : o.label,
                        })
                      }
                    >
                      {q.multiSelect ? <span className="check-box">{on ? <Icon name="check" size={10} /> : null}</span> : null}
                      {o.label}
                    </button>
                  );
                })}
              </div>
              {q.options.some((o) => o.description) ? (
                <ul className="option-notes">
                  {q.options
                    .filter((o) => o.description)
                    .map((o) => (
                      <li key={o.id}>
                        <strong>{o.label}</strong> — {o.description}
                      </li>
                    ))}
                </ul>
              ) : null}
              {q.multiSelect ? <div className="hint">{t('Pick one or more.')}</div> : null}
              {q.allowOther === false && q.options.length ? null : (
              <input
                className="input"
                type={q.isSecret ? 'password' : 'text'}
                placeholder={q.options.length ? t('Or type your own answer') : q.optional ? t('Your answer (optional)') : t('Your answer')}
                value={answers[q.id] ?? ''}
                onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
              />
              )}
            </div>
          ))}
          <div className="attention-actions">
            <button
              className="btn btn-primary"
              disabled={busy || (item.questions ?? []).some((q) => !q.optional && !answers[q.id]?.trim())}
              onClick={() => act(() => call('attention:respond', { attentionId: item.id, decision: 'answer', answers }))}
            >
              {t('Send answer')}
            </button>
            <button className="btn" disabled={busy} onClick={() => act(() => call('attention:respond', { attentionId: item.id, decision: 'deny' }))}>
              {t('Decline')}
            </button>
          </div>
        </div>
      ) : null}

      {openState && !native && !web ? (
        <div className="attention-actions">
          {item.signIn ? (
            <>
              <button className="btn btn-primary" disabled={busy} data-testid="signin-open" onClick={() => act(() => call('attention:openLink', { attentionId: item.id }))}>
                <Icon name="external" size={12} /> {t('Open in browser')}
              </button>
              {item.signIn.code ? (
                <button
                  className="btn"
                  data-testid="signin-copy"
                  onClick={() =>
                    void navigator.clipboard.writeText(item.signIn!.code!).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1200);
                    })
                  }
                >
                  <Icon name={copied ? 'check' : 'copy'} size={12} /> {copied ? t('Copied') : t('Copy code')}
                </button>
              ) : null}
            </>
          ) : null}
          {item.retryable ? (
            <button className="btn btn-primary" disabled={busy} data-testid="retry-turn" onClick={() => act(() => call('task:retry', { taskId: task.taskId }))}>
              <Icon name="history" size={12} /> {t('Retry')}
            </button>
          ) : null}
          {item.kind === 'error' && task.provider !== 'mock' && ACCOUNT_ISSUE_RE.test(`${item.headline} ${item.details}`) ? (
            <button
              className="btn"
              disabled={busy}
              data-testid="switch-account-shortcut"
              onClick={() => openSettings(task.host ? 'remote' : 'agents')}
            >
              <Icon name="refresh" size={12} /> {t('Switch account')}
            </button>
          ) : null}
          {onReply && item.kind !== 'error' && item.kind !== 'signin' ? (
            <button className="btn btn-primary" onClick={onReply}>
              {t('Reply to {alias}', { alias: task.alias })}
            </button>
          ) : null}
          {shown && item.kind === 'question' ? <span className="hint">{t('Reply in the box below')}</span> : null}
          <button className="btn btn-ghost" disabled={busy} onClick={() => act(() => call('attention:dismiss', { attentionId: item.id }))}>
            {t('Dismiss')}
          </button>
        </div>
      ) : null}
      {error ? <div className="error-text">{error}</div> : null}
    </div>
  );
}

