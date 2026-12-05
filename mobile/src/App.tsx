// The phone page: what waits on you, how the agents are doing, one agent's conversation (what was said, not
// the tools used), and a new task. Light on purpose: for checking in and deciding, not for working.
import { useEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import type { RemoteAttention, RemoteChatItem, RemoteState, RemoteTask } from '../../app/src/shared/remote-protocol';
import { enablePush, forgetPairing, Link, pairFromAddress, savedPairing, type LinkStatus } from './link';
import { t, timeAgo } from './i18n';

const route = () => {
  const m = location.hash.match(/^#\/task\/([\w-]+)/);
  return m ? { view: 'task' as const, taskId: m[1] } : location.hash === '#/new' ? { view: 'new' as const } : { view: 'home' as const };
};

export function App() {
  const [pairingError, setPairingError] = useState('');
  const [pairing, setPairing] = useState(() => savedPairing());
  const [pairingNow, setPairingNow] = useState(() => /[#&]p=/.test(location.hash));
  const [status, setStatus] = useState<LinkStatus>('connecting');
  const [state, setState] = useState<RemoteState | null>(null);
  const [cachedAt, setCachedAt] = useState<number | undefined>();
  const [chats, setChats] = useState<Record<string, RemoteChatItem[]>>({});
  const [where, setWhere] = useState(route);
  const link = useRef<Link | null>(null);

  useEffect(() => {
    const onHash = () => setWhere(route());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Opened from the QR code: pair first.
  useEffect(() => {
    if (!pairingNow) return;
    pairFromAddress()
      .then((p) => p && setPairing(p))
      .catch((e) => setPairingError((e as Error).message))
      .finally(() => setPairingNow(false));
  }, [pairingNow]);

  useEffect(() => {
    if (!pairing) return;
    const l = new Link(pairing, {
      status: setStatus,
      state: (s, at) => {
        setState(s);
        setCachedAt(at);
      },
      chat: (taskId, items) => setChats((c) => ({ ...c, [taskId]: items })),
    });
    link.current = l;
    return () => l.close();
  }, [pairing]);

  if (pairingNow) return <Centered title={t('Pairing…')} />;
  if (!pairing || status === 'revoked')
    return (
      <Centered title={status === 'revoked' ? t('This phone was removed on your computer.') : t('Pair this phone')}>
        <p className="muted">{t('On your computer, open Settings › Remote access and scan the QR code with this phone.')}</p>
        {pairingError ? <p className="error">{pairingError}</p> : null}
      </Centered>
    );

  const banner =
    status === 'connecting' && !state ? t('Connecting…') : status === 'computer-offline' ? `${t('Your computer is offline.')}${cachedAt || state ? ` ${t('Last updated {time}', { time: timeAgo(cachedAt ?? state!.at) })}` : ''}` : status === 'offline' ? t('Not connected. Retrying…') : '';
  const readOnly = status !== 'online';

  return (
    <div className="app">
      {banner ? <div className="banner">{banner}</div> : null}
      {where.view === 'task' && state ? (
        <TaskView state={state} taskId={where.taskId} items={chats[where.taskId]} link={link.current} readOnly={readOnly} />
      ) : where.view === 'new' && state ? (
        <NewTask state={state} link={link.current} readOnly={readOnly} />
      ) : (
        <Home state={state} link={link.current} readOnly={readOnly} relay={pairing.relay} />
      )}
    </div>
  );
}

function Centered({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="centered">
      <img src="/icon-192.png" alt="" width={64} height={64} />
      <h1>{title}</h1>
      {children}
    </div>
  );
}

// ------------------------------------------------------------------ home: what waits on you, then progress

function Home({ state, link, readOnly, relay }: { state: RemoteState | null; link: Link | null; readOnly: boolean; relay: string }) {
  const [push, setPush] = useState('');
  const groups = useMemo(() => {
    if (!state) return [];
    // Teams first (lead, then its agents), then each project's other agents; the Coordinator on top.
    const out: Array<{ title: string; tasks: RemoteTask[] }> = [];
    for (const team of state.teams) {
      const members = state.tasks.filter((x) => x.team?.id === team.id).sort((a, b) => Number(b.team?.role === 'lead') - Number(a.team?.role === 'lead'));
      if (members.length) out.push({ title: team.title, tasks: members });
    }
    for (const p of state.projects) {
      const rest = state.tasks.filter((x) => x.projectId === p.id && !x.team).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      if (rest.length) out.push({ title: p.host ? `${p.name} · ${p.host}` : p.name, tasks: rest });
    }
    return out;
  }, [state]);
  if (!state) return <Centered title={t('Connecting…')} />;
  const byId = new Map(state.tasks.map((x) => [x.id, x]));
  return (
    <>
      <header className="top">
        <div>
          <h1>{state.host}</h1>
          <small className="muted">Agent Workspace {state.version}</small>
        </div>
        <a className="btn primary" href="#/new" aria-disabled={readOnly}>
          {t('New task')}
        </a>
      </header>
      <section>
        <h2>{t('Waiting on you')}</h2>
        {state.attention.length ? state.attention.map((a) => <Decision key={a.id} a={a} task={byId.get(a.taskId)} link={link} readOnly={readOnly} />) : <p className="muted small">{t('Nothing waits on you.')}</p>}
      </section>
      <section>
        <h2>{t('Progress')}</h2>
        {state.coordinator ? <Row task={{ id: state.coordinator.taskId, alias: state.coordinator.alias, projectId: '', provider: '', status: 'idle', updatedAt: state.at, title: t('Coordinator') }} /> : null}
        {groups.map((g) => (
          <div key={g.title} className="group">
            <h3>{g.title}</h3>
            {g.tasks.map((x) => (
              <Row key={x.id} task={x} />
            ))}
          </div>
        ))}
      </section>
      <footer className="foot">
        {link ? (
          <button
            className="link"
            onClick={() =>
              void enablePush(link, relay).then(
                () => setPush(t('Notifications are on.')),
                (e) => setPush((e as Error).message === 'push-denied' ? t('Notifications were not allowed.') : t('Add this page to your Home Screen first, then turn notifications on from there.')),
              )
            }
          >
            {t('Turn on notifications')}
          </button>
        ) : null}
        {push ? <p className="muted small">{push}</p> : null}
        <button
          className="link muted"
          onClick={() => {
            forgetPairing();
            location.reload();
          }}
        >
          {t('Unpair')}
        </button>
      </footer>
    </>
  );
}

function Row({ task }: { task: RemoteTask }) {
  return (
    <a className="row" href={`#/task/${task.id}`}>
      <span className={`dot ${task.status}`} aria-label={t(task.status)} />
      <span className="row-text">
        <span className="row-head">
          <b>{task.alias}</b>
          {task.team?.role === 'lead' ? <span className="tag">{t('Lead')}</span> : null}
          {task.title ? <span className="muted truncate">{task.title}</span> : null}
        </span>
        {task.last ? <span className="muted small truncate">{task.last}</span> : null}
      </span>
      <span className="row-side">
        {task.unread ? <span className="unread" /> : null}
        <small className="muted">{t(task.status)}</small>
      </span>
    </a>
  );
}

/** A question or a permission request: answered right here. */
function Decision({ a, task, link, readOnly }: { a: RemoteAttention; task?: RemoteTask; link: Link | null; readOnly: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<Record<string, string>>({});
  const respond = (decision?: string, answers?: Record<string, string>) => {
    if (!link) return;
    setBusy(true);
    setError('');
    link
      .call({ op: 'respond', attentionId: a.id, ...(decision ? { decision } : {}), ...(answers ? { answers } : {}) })
      .catch((e) => setError((e as Error).message))
      .finally(() => setBusy(false));
  };
  return (
    <div className={`card${a.highRisk ? ' risk' : ''}`}>
      <a className="card-head" href={`#/task/${a.taskId}`}>
        <b>{task?.alias ?? ''}</b>
        <small className="muted">{timeAgo(a.createdAt)}</small>
      </a>
      <p className="card-title">{a.headline}</p>
      {a.details ? <p className="muted small pre">{a.details}</p> : null}
      {a.questions?.map((q) => (
        <div key={q.id} className="question">
          <p>{q.question}</p>
          <div className="choices">
            {q.options.map((o) => (
              <button key={o.id} className={`chip${picked[q.id] === o.label ? ' on' : ''}`} disabled={busy || readOnly} onClick={() => setPicked((p) => ({ ...p, [q.id]: o.label }))}>
                {o.label}
              </button>
            ))}
          </div>
        </div>
      ))}
      <div className="actions">
        {a.questions?.length ? (
          <button className="btn primary" disabled={busy || readOnly || a.questions.some((q) => !picked[q.id])} onClick={() => respond(undefined, picked)}>
            {t('Answer')}
          </button>
        ) : a.options?.length ? (
          a.options.map((o) => (
            <button key={o.id} className={`btn${o.kind?.startsWith('reject') ? '' : ' primary'}`} disabled={busy || readOnly} onClick={() => respond(o.id)}>
              {o.label}
            </button>
          ))
        ) : (
          <a className="btn" href={`#/task/${a.taskId}`}>
            {t('Answer')}
          </a>
        )}
      </div>
      {error ? <p className="error small">{error}</p> : null}
    </div>
  );
}

// ------------------------------------------------------------------ one agent: what was said

function TaskView({ state, taskId, items, link, readOnly }: { state: RemoteState; taskId: string; items?: RemoteChatItem[]; link: Link | null; readOnly: boolean }) {
  const task = state.tasks.find((x) => x.id === taskId) ?? (state.coordinator?.taskId === taskId ? ({ id: taskId, alias: state.coordinator.alias, status: 'idle' } as RemoteTask) : undefined);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!link || readOnly) return;
    void link.call({ op: 'viewed', taskId }).catch(() => {});
  }, [link, taskId, readOnly]);
  // The first page of the conversation comes as the chat call's result too.
  const [first, setFirst] = useState<RemoteChatItem[] | null>(null);
  useEffect(() => {
    if (!link || readOnly) return;
    let live = true;
    link
      .call({ op: 'chat', taskId })
      .then((r) => live && setFirst(r as RemoteChatItem[]))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [link, taskId, readOnly]);
  const shown = items ?? first ?? [];
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [shown.length]);
  const pending = state.attention.filter((a) => a.taskId === taskId);
  if (!task) return <Centered title="…" />;
  const send = () => {
    const body = text.trim();
    if (!body || !link) return;
    setSending(true);
    setError('');
    link
      .call({ op: 'send', taskId, text: body })
      .then(() => setText(''))
      .catch((e) => setError((e as Error).message))
      .finally(() => setSending(false));
  };
  return (
    <div className="task">
      <header className="top sticky">
        <a className="link" href="#/">
          ‹ {t('Back')}
        </a>
        <div className="top-mid">
          <b>{task.alias}</b>
          <small className="muted">{t(task.status)}</small>
        </div>
        {task.status === 'working' ? (
          <button className="btn small" disabled={readOnly} onClick={() => void link?.call({ op: 'stop', taskId }).catch((e) => setError((e as Error).message))}>
            {t('Stop')}
          </button>
        ) : (
          <span />
        )}
      </header>
      <div className="chat">
        {!shown.length ? <p className="muted small center">{t('No conversation yet.')}</p> : null}
        {shown.map((i) =>
          i.role === 'note' ? (
            <div key={i.id} className="note">
              {i.text.replace(/\s+/g, ' ').slice(0, 220)}
            </div>
          ) : (
            <div key={i.id} className={`msg ${i.role}`}>
              {i.role === 'user' ? <div className="pre">{i.text}</div> : <Markdown>{i.text}</Markdown>}
            </div>
          ),
        )}
        {task.status === 'working' ? <div className="note working">{t('{alias} is working…', { alias: task.alias })}</div> : null}
        {pending.map((a) => (
          <Decision key={a.id} a={a} task={task} link={link} readOnly={readOnly} />
        ))}
        <div ref={end} />
      </div>
      <footer className="composer">
        {error ? <p className="error small">{error}</p> : null}
        <div className="composer-row">
          <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={t('Message {alias}…', { alias: task.alias })} rows={1} disabled={readOnly} />
          <button className="btn primary" disabled={!text.trim() || sending || readOnly} onClick={send}>
            {t('Send')}
          </button>
        </div>
      </footer>
    </div>
  );
}

// ------------------------------------------------------------------ a new task

function NewTask({ state, link, readOnly }: { state: RemoteState; link: Link | null; readOnly: boolean }) {
  const [text, setText] = useState('');
  const [target, setTarget] = useState<'coordinator' | 'agent'>(state.coordinator ? 'coordinator' : 'agent');
  const [projectId, setProjectId] = useState(state.projects[0]?.id ?? '');
  const [provider, setProvider] = useState(state.providers[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const go = () => {
    if (!link || !text.trim()) return;
    setBusy(true);
    setMsg('');
    link
      .call({ op: 'newTask', text: text.trim(), ...(target === 'agent' ? { projectId, provider } : {}) })
      .then(() => {
        setMsg(t('Sent.'));
        setText('');
        setTimeout(() => (location.hash = '#/'), 600);
      })
      .catch((e) => setMsg((e as Error).message))
      .finally(() => setBusy(false));
  };
  return (
    <div className="new">
      <header className="top">
        <a className="link" href="#/">
          ‹ {t('Back')}
        </a>
        <b>{t('New task')}</b>
        <span />
      </header>
      <textarea className="big" value={text} onChange={(e) => setText(e.target.value)} placeholder={t('What should be done?')} rows={6} autoFocus />
      {state.coordinator ? (
        <label className="choice">
          <input type="radio" checked={target === 'coordinator'} onChange={() => setTarget('coordinator')} /> {t('To the Coordinator')}
        </label>
      ) : null}
      <label className="choice">
        <input type="radio" checked={target === 'agent'} onChange={() => setTarget('agent')} /> {t('A new agent in')}
      </label>
      {target === 'agent' ? (
        <div className="selects">
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            {state.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.host ? `${p.name} · ${p.host}` : p.name}
              </option>
            ))}
          </select>
          <span className="muted small">{t('on')}</span>
          <select value={provider} onChange={(e) => setProvider(e.target.value)}>
            {state.providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <button className="btn primary wide" disabled={busy || readOnly || !text.trim() || (target === 'agent' && (!projectId || !provider))} onClick={go}>
        {t('Send')}
      </button>
      {msg ? <p className="muted small">{msg}</p> : null}
    </div>
  );
}
