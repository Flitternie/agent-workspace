// The phone page: what waits on you, how the agents are doing, one agent's conversation (what was said, not
// the tools used), and a new task. Light on purpose: for checking in and deciding, not for working.
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Md } from './Md';
import { setTheme, themeChoice, type ThemeChoice } from './theme';
import type { RemoteAttention, RemoteChatItem, RemoteState, RemoteTask } from '../../app/src/shared/remote-protocol';
import { enablePush, forgetPairing, Link, pairFromAddress, savedPairing, standalone, type LinkStatus, type ServerInfo } from './link';
import { PairingScreen } from './Pairing';
import { t, timeAgo } from './i18n';
import { Avatar, Dot, Icon, StatusPill, CliIcon } from './ui';

/** Asks for something, on behalf of one agent: the computer, or its host's server while the computer is away. */
type Caller = { call: Link['call'] };
/** For an agent: whom to ask (null: nobody can act on it now) . */
type Router = { caller(taskId?: string): Caller | null };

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
  // Developing: /?demo shows a made-up workspace (never in a build).
  const demo = import.meta.env.DEV && new URLSearchParams(location.search).has('demo');
  useEffect(() => {
    if (!demo) return;
    void import('./demo').then((d) => {
      setState(d.demoState);
      setChats(() => ({ t1: d.demoChat }));
      setStatus('online');
    });
  }, [demo]);
  const [cachedAt, setCachedAt] = useState<number | undefined>();
  // Conversations seen here (and left by the computer), kept on the phone: there while the computer is away.
  const [chats, setChatsState] = useState<Record<string, RemoteChatItem[]>>(() => {
    try {
      return JSON.parse(localStorage.getItem('amw.phone.chats') ?? '{}') as Record<string, RemoteChatItem[]>;
    } catch {
      return {};
    }
  });
  const setChats = (update: (c: Record<string, RemoteChatItem[]>) => Record<string, RemoteChatItem[]>) =>
    setChatsState((c) => {
      const next = update(c);
      try {
        // The 30 most recently added, their latest 40 each.
        const keep = Object.fromEntries(Object.entries(next).slice(-30).map(([k, v]) => [k, v.slice(-40)]));
        localStorage.setItem('amw.phone.chats', JSON.stringify(keep));
      } catch {
        /* storage full or private */
      }
      return next;
    });
  const [servers, setServers] = useState<ServerInfo[]>([]);
  const [serverStates, setServerStates] = useState<Record<string, RemoteState>>({});
  const pollServers = useRef<() => Promise<void>>(async () => {});
  const [where, setWhere] = useState(route);
  const [drawer, setDrawer] = useState(false);
  // From the left edge, a swipe to the right opens the drawer (as in the apps people use).
  useEffect(() => {
    let x0: number | null = null;
    let y0 = 0;
    const down = (e: TouchEvent) => {
      const t0 = e.touches[0];
      x0 = t0.clientX < 24 ? t0.clientX : null;
      y0 = t0.clientY;
    };
    const up = (e: TouchEvent) => {
      const t1 = e.changedTouches[0];
      if (x0 !== null && t1.clientX - x0 > 60 && Math.abs(t1.clientY - y0) < 60) setDrawer(true);
      x0 = null;
    };
    window.addEventListener('touchstart', down, { passive: true });
    window.addEventListener('touchend', up, { passive: true });
    return () => {
      window.removeEventListener('touchstart', down);
      window.removeEventListener('touchend', up);
    };
  }, []);
  const link = useRef<Link | null>(null);

  useEffect(() => {
    const onHash = () => {
      setWhere(route());
      // A new screen starts at its top (a conversation then scrolls to its end).
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Opened from the QR code in the camera app: pair first.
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
      chats: (left) => setChats((c) => ({ ...c, ...left })),
      servers: setServers,
    });
    link.current = l;
    return () => l.close();
  }, [pairing]);

  // The computer away: each of its servers that is online answers for the agents on its host.
  const away = status === 'computer-offline';
  const liveServers = servers.filter((x) => x.online);
  useEffect(() => {
    if (!away || !liveServers.length || !link.current) {
      setServerStates({});
      return;
    }
    let live = true;
    const poll = () =>
      Promise.all(
        liveServers.map((srv) =>
          link.current
            ?.call({ op: 'state' }, srv.id)
            .then((st) => live && setServerStates((m) => ({ ...m, [srv.id]: st as RemoteState })))
            .catch(() => {}),
        ),
      ).then(() => {});
    pollServers.current = poll;
    void poll();
    const timer = setInterval(poll, 8000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [away, liveServers.map((x) => x.id).join(',')]);

  // What the phone shows: the computer's view, and while it is away, its servers' live view of their agents.
  const shown = useMemo(() => {
    if (!state || !away || !Object.keys(serverStates).length) return state;
    const tasks = new Map(state.tasks.map((x) => [x.id, x]));
    const attention = state.attention.filter((a) => !tasks.get(a.taskId)?.server || !serverStates[tasks.get(a.taskId)!.server!]);
    for (const [sid, st] of Object.entries(serverStates)) {
      for (const x of st.tasks) tasks.set(x.id, { ...tasks.get(x.id), ...x, server: sid, team: tasks.get(x.id)?.team ?? x.team });
      attention.push(...st.attention);
    }
    const projects = new Map(state.projects.map((p) => [p.id, p]));
    for (const st of Object.values(serverStates)) for (const p of st.projects) if (!projects.has(p.id)) projects.set(p.id, p);
    return { ...state, tasks: [...tasks.values()], attention, projects: [...projects.values()] };
  }, [state, serverStates, away]);

  // Where a new agent can start: with the computer on, every machine it knows; while it is away, the SSH
  // hosts whose server answers (with the CLIs installed there).
  const machines = useMemo(() => {
    const known = state?.machines?.length ? state.machines : state ? [{ id: 'local', name: state.host, online: true, clis: state.providers }] : [];
    if (status === 'online') return known.map((m) => ({ ...m, via: undefined as string | undefined }));
    const list = known.map((m) => {
      const srv = m.id !== 'local' ? liveServers.find((x) => x.name === m.id) : undefined;
      const st = srv ? serverStates[srv.id] : undefined;
      return { ...m, online: !!srv, clis: st?.machines?.[0]?.clis ?? m.clis, via: srv?.id };
    });
    for (const srv of liveServers) if (!list.some((m) => m.via === srv.id)) list.push({ id: srv.name, name: srv.name, online: true, clis: serverStates[srv.id]?.machines?.[0]?.clis ?? [], via: srv.id });
    return list;
  }, [state, status, serverStates, liveServers.map((x) => x.id).join(',')]);

  // The Home Screen icon's badge: how many things wait on you (where the phone supports it).
  const waitingCount = shown?.attention.length ?? 0;
  useEffect(() => {
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (waitingCount) void nav.setAppBadge?.(waitingCount).catch(() => {});
    else void nav.clearAppBadge?.().catch(() => {});
  }, [waitingCount]);

  const router: Router = {
    caller: (taskId) => {
      const l = link.current;
      if (!l) return null;
      if (status === 'online') return l;
      const task = taskId ? shown?.tasks.find((x) => x.id === taskId) : undefined;
      const sid = task?.server;
      if (away && sid && liveServers.some((x) => x.id === sid)) return { call: (req) => l.call(req, sid) };
      return null;
    },
  };

  if (pairingNow)
    return (
      <div className="splash">
        <div className="spinner" />
        <p className="muted">{t('Pairing…')}</p>
      </div>
    );
  if ((!pairing && !demo) || status === 'revoked') return <PairingScreen revoked={status === 'revoked'} error={pairingError} onPaired={() => setPairing(savedPairing())} />;

  const readOnly = status !== 'online';
  const banner =
    status === 'computer-offline'
      ? liveServers.length
        ? t('Your computer is offline. Agents on {hosts} still answer.', { hosts: liveServers.map((x) => x.name).join(', ') })
        : `${t('Your computer is offline.')}${cachedAt || state ? ` ${t('Last updated {time}', { time: timeAgo(cachedAt ?? state!.at) })}` : ''}`
      : status === 'offline'
        ? t('Not connected. Retrying…')
        : '';

  return (
    <div className="app">
      {banner ? <div className="banner">{banner}</div> : null}
      {shown ? <Drawer state={shown} status={status} current={where.view === 'task' ? where.taskId : undefined} open={drawer} onClose={() => setDrawer(false)} link={link.current} relay={pairing?.relay ?? ''} /> : null}
      <PullToRefresh disabled={drawer} />
      {!shown ? (
        <div className="splash">
          <div className="spinner" />
          <p className="muted">{t('Connecting…')}</p>
        </div>
      ) : where.view === 'task' ? (
        <TaskView onMenu={() => setDrawer(true)} state={shown} taskId={where.taskId} items={chats[where.taskId]} live={status === 'online'} router={router} onItems={(items) => setChats((c) => ({ ...c, [where.taskId]: items }))} />
      ) : where.view === 'new' ? (
        <NewTask
          onMenu={() => setDrawer(true)}
          state={shown}
          machines={machines}
          caller={(m) => {
            const l = link.current;
            const via = machines.find((x) => x.id === m)?.via;
            return !l ? null : status === 'online' ? l : via ? { call: (req) => l.call(req, via) } : null;
          }}
          // Made on a server: its state, with the new agent, before its conversation opens.
          onCreated={() => (status === 'online' ? Promise.resolve() : pollServers.current())}
        />
      ) : (
        <Home onMenu={() => setDrawer(true)} state={shown} status={status} link={link.current} router={router} readOnly={readOnly} canCreate={machines.some((m) => m.online)} relay={pairing?.relay ?? ''} />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ home: what waits on you, then progress

/** Most pressing first: waiting on you, working, failed, done, idle. */
const RANK: Record<string, number> = { waiting: 0, working: 1, failed: 2, done: 3, idle: 4 };
const byUrgency = (a: RemoteTask, b: RemoteTask) => (RANK[a.status] ?? 5) - (RANK[b.status] ?? 5) || b.updatedAt.localeCompare(a.updatedAt);
type Filter = 'all' | 'waiting' | 'working' | 'failed';
const FOLD_AT = 4;

type Group = { key: string; title: string; sub?: string; team: boolean; tasks: RemoteTask[] };

/** Each team (its lead first), then each project's other agents; busiest groups first. Home and the drawer share it. */
function groupAgents(state: RemoteState): Group[] {
  const waitingIds = new Set(state.attention.map((a) => a.taskId));
  const out: Group[] = [];
  for (const team of state.teams) {
    const members = state.tasks.filter((x) => x.team?.id === team.id).sort((a, b) => Number(b.team?.role === 'lead') - Number(a.team?.role === 'lead') || byUrgency(a, b));
    const project = state.projects.find((p) => p.id === team.projectId);
    if (members.length) out.push({ key: `team:${team.id}`, title: team.title, sub: project?.host ? `${project.name} · ${project.host}` : project?.name, team: true, tasks: members });
  }
  for (const p of state.projects) {
    const rest = state.tasks.filter((x) => x.projectId === p.id && !x.team).sort(byUrgency);
    if (rest.length) out.push({ key: `project:${p.id}`, title: p.name, sub: p.host, team: false, tasks: rest });
  }
  const score = (g: Group) => Math.min(...g.tasks.map((x) => (waitingIds.has(x.id) ? -1 : (RANK[x.status] ?? 5))));
  const latest = (g: Group) => g.tasks.reduce((m, x) => (x.updatedAt > m ? x.updatedAt : m), '');
  return out.sort((a, b) => score(a) - score(b) || latest(b).localeCompare(latest(a)));
}

/** The drawer (as in ChatGPT's and Codex's apps): the overview, a new task, and every agent, to go straight to one. */
function Drawer({ state, status, current, open, onClose, link, relay }: { state: RemoteState; status: LinkStatus; current?: string; open: boolean; onClose: () => void; link: Link | null; relay: string }) {
  const [theme, setThemeState] = useState<ThemeChoice>(themeChoice);
  // A team shows its lead; its other agents unfold on a tap (remembered).
  const [openTeams, setOpenTeams] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem('amw.phone.drawerTeams') ?? '[]') as string[]);
    } catch {
      return new Set();
    }
  });
  const toggleTeam = (key: string) =>
    setOpenTeams((s0) => {
      const next = new Set(s0);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        localStorage.setItem('amw.phone.drawerTeams', JSON.stringify([...next]));
      } catch {
        /* private mode */
      }
      return next;
    });
  const [push, setPush] = useState('');
  const groups = useMemo(() => groupAgents(state), [state]);
  const waiting = new Set(state.attention.map((a) => a.taskId));
  const go = (hash: string) => {
    location.hash = hash;
    onClose();
  };
  // Swiped to the left: closed.
  const start = useRef<number | null>(null);
  return (
    <>
      <div className={`drawer-scrim${open ? ' open' : ''}`} onClick={onClose} aria-hidden />
      <nav
        className={`drawer${open ? ' open' : ''}`}
        aria-hidden={!open}
        onTouchStart={(e) => (start.current = e.touches[0].clientX)}
        onTouchEnd={(e) => {
          if (start.current !== null && start.current - e.changedTouches[0].clientX > 60) onClose();
          start.current = null;
        }}
      >
        <div className="drawer-head">
          <span className={`conn conn-${status}`} />
          <b className="truncate">{state.host}</b>
        </div>
        <button className={`drawer-item${!current ? ' on' : ''}`} onClick={() => go('#/')}>
          <Icon name="home" size={18} />
          <span>{t('Overview')}</span>
          {state.attention.length ? <span className="drawer-badge">{state.attention.length}</span> : null}
        </button>
        <button className="drawer-item" onClick={() => go('#/new')}>
          <Icon name="plus" size={18} />
          <span>{t('New task')}</span>
        </button>
        {state.coordinator ? (
          <button className={`drawer-agent${current === state.coordinator.taskId ? ' on' : ''}`} onClick={() => go(`#/task/${state.coordinator!.taskId}`)}>
            <Avatar alias={state.coordinator.alias} size={26} />
            <span className="truncate">{state.coordinator.alias}</span>
          </button>
        ) : null}
        <div className="drawer-list">
          {groups.map((g) => (
            <div key={g.key} className="drawer-group">
              <p className="drawer-group-title">
                <Icon name={g.team ? 'team' : 'folder'} size={13} /> <span className="truncate">{g.title}</span>
              </p>
              {g.tasks
                .filter((x) => !g.team || x.team?.role === 'lead' || openTeams.has(g.key) || current === x.id || !g.tasks.some((y) => y.team?.role === 'lead'))
                .map((x) => (
                <button key={x.id} className={`drawer-agent${current === x.id ? ' on' : ''}${g.team && x.team?.role !== 'lead' ? ' member' : ''}`} onClick={() => go(`#/task/${x.id}`)}>
                  <span className="row-avatar">
                    <Avatar alias={x.alias} size={26} />
                    <Dot status={x.status} />
                  </span>
                  <span className="truncate">
                    {x.alias}
                    {x.title ? <span className="muted"> · {x.title}</span> : null}
                  </span>
                  {waiting.has(x.id) ? <span className="drawer-badge small">!</span> : x.unread ? <span className="unread" /> : null}
                </button>
              ))}
              {g.team && g.tasks.length > 1 && g.tasks.some((y) => y.team?.role === 'lead') ? (
                <button className="drawer-more" onClick={() => toggleTeam(g.key)}>
                  <Icon name={openTeams.has(g.key) ? 'up' : 'down'} size={14} />
                  {openTeams.has(g.key) ? t('Show less') : t('{n} more in the team', { n: g.tasks.length - 1 })}
                  {!openTeams.has(g.key) && g.tasks.some((y) => y.team?.role !== 'lead' && waiting.has(y.id)) ? <span className="drawer-badge small">!</span> : null}
                </button>
              ) : null}
            </div>
          ))}
        </div>
        <div className="drawer-foot">
          <div className="segmented small" role="radiogroup" aria-label={t('Appearance')}>
            {(['system', 'light', 'dark'] as const).map((c) => (
              <button
                key={c}
                role="radio"
                aria-checked={theme === c}
                className={theme === c ? 'on' : ''}
                onClick={() => {
                  setTheme(c);
                  setThemeState(c);
                }}
              >
                <Icon name={c === 'system' ? 'auto' : c === 'light' ? 'sun' : 'moon'} size={14} /> {t(c === 'system' ? 'Auto' : c === 'light' ? 'Light' : 'Dark')}
              </button>
            ))}
          </div>
          <div className="drawer-actions">
            <button className="drawer-item" onClick={() => location.reload()}>
              <Icon name="refresh" size={18} />
              <span>{t('Refresh')}</span>
            </button>
            {link ? (
              <button
                className="drawer-item"
                onClick={() =>
                  void enablePush(link, relay).then(
                    () => setPush(t('Notifications are on.')),
                    (e) => setPush((e as Error).message === 'push-denied' ? t('Notifications were not allowed.') : t('Add this page to your Home Screen first, then turn notifications on from there.')),
                  )
                }
              >
                <Icon name="bell" size={18} />
                <span>{t('Turn on notifications')}</span>
              </button>
            ) : null}
            {push ? <p className="muted small drawer-note">{push}</p> : null}
            <button
              className="drawer-item danger"
              onClick={() => {
                if (!confirm(t('Unpair this phone?'))) return;
                forgetPairing();
                location.reload();
              }}
            >
              <Icon name="x" size={18} />
              <span>{t('Unpair')}</span>
            </button>
          </div>
        </div>
      </nav>
    </>
  );
}

/** Pulled down at the top of the page: reloaded (the latest state, and the latest version of this page). */
function PullToRefresh({ disabled }: { disabled: boolean }) {
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  const THRESHOLD = 70;
  useEffect(() => {
    let y0: number | null = null;
    let dist = 0;
    const down = (e: TouchEvent) => {
      y0 = !disabled && window.scrollY <= 0 && e.touches.length === 1 ? e.touches[0].clientY : null;
      dist = 0;
    };
    const move = (e: TouchEvent) => {
      if (y0 === null) return;
      dist = Math.max(0, e.touches[0].clientY - y0);
      // Resistance: the indicator follows, more slowly the further it goes.
      setPull(Math.min(110, dist * 0.55));
    };
    const up = () => {
      if (y0 !== null && dist * 0.55 >= THRESHOLD) {
        setBusy(true);
        setTimeout(() => location.reload(), 150);
      } else setPull(0);
      y0 = null;
    };
    window.addEventListener('touchstart', down, { passive: true });
    window.addEventListener('touchmove', move, { passive: true });
    window.addEventListener('touchend', up, { passive: true });
    return () => {
      window.removeEventListener('touchstart', down);
      window.removeEventListener('touchmove', move);
      window.removeEventListener('touchend', up);
    };
  }, [disabled]);
  if (!pull && !busy) return null;
  const ready = pull >= THRESHOLD;
  return (
    <div className="ptr" style={{ transform: `translate(-50%, ${busy ? 64 : pull - 12}px)` }} aria-hidden>
      <span className={`ptr-icon${busy ? ' spin' : ''}${ready ? ' ready' : ''}`} style={busy ? undefined : { transform: `rotate(${pull * 3}deg)` }}>
        <Icon name="refresh" size={18} />
      </span>
    </div>
  );
}

function readCollapsed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem('amw.phone.collapsed') ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

function Home({ state, status, link, router, readOnly, canCreate, relay, onMenu }: { state: RemoteState; status: LinkStatus; link: Link | null; router: Router; readOnly: boolean; canCreate: boolean; relay: string; onMenu: () => void }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const byId = new Map(state.tasks.map((x) => [x.id, x]));
  const waitingIds = new Set(state.attention.map((a) => a.taskId));
  const counts = useMemo(() => {
    const c = { working: 0, waiting: 0, done: 0, failed: 0 };
    for (const x of state.tasks) if (x.status in c) c[x.status as keyof typeof c]++;
    c.waiting = Math.max(c.waiting, state.attention.length);
    return c;
  }, [state]);
  const matches = (x: RemoteTask) => filter === 'all' || (filter === 'waiting' ? x.status === 'waiting' || waitingIds.has(x.id) : x.status === filter);
  const groups = useMemo(() => groupAgents(state), [state]);
  const toggle = (key: string) => {
    const next = new Set(collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setCollapsed(next);
    try {
      localStorage.setItem('amw.phone.collapsed', JSON.stringify([...next]));
    } catch {
      /* private mode */
    }
  };
  const chips: Array<{ id: Filter; n: number; label: string }> = [
    { id: 'waiting', n: counts.waiting, label: t('need you') },
    { id: 'working', n: counts.working, label: t('working') },
    { id: 'failed', n: counts.failed, label: t('failed') },
  ];
  const shownGroups = groups.map((g) => ({ ...g, tasks: g.tasks.filter(matches) })).filter((g) => g.tasks.length);
  return (
    <div className="home">
      <header className="home-head">
        <div className="home-top">
          <button className="icon-btn menu-btn" onClick={onMenu} aria-label={t('Menu')}>
            <Icon name="menu" size={22} />
          </button>
          <a className="fab" href="#/new" aria-label={t('New task')} aria-disabled={!canCreate}>
            <Icon name="plus" size={22} />
          </a>
        </div>
        <p className="eyebrow">
          <span className={`conn conn-${status}`} /> {state.host}
        </p>
        <h1>{t('Agents')}</h1>
      </header>
      <div className="summary" role="tablist">
        <button role="tab" aria-selected={filter === 'all'} className={`sum${filter === 'all' ? ' on' : ''}`} onClick={() => setFilter('all')}>
          <b>{state.tasks.length}</b> {t('all')}
        </button>
        {chips
          .filter((c) => c.n > 0 || c.id !== 'failed')
          .map((c) => (
            <button key={c.id} role="tab" aria-selected={filter === c.id} className={`sum sum-${c.id}${filter === c.id ? ' on' : ''}`} onClick={() => setFilter(filter === c.id ? 'all' : c.id)}>
              <b>{c.n}</b> {c.label}
            </button>
          ))}
      </div>

      {filter === 'all' || filter === 'waiting' ? (
        <section>
          <h2>{t('Waiting on you')}</h2>
          {state.attention.length ? (
            state.attention.map((a) => <Decision key={a.id} a={a} task={byId.get(a.taskId)} caller={router.caller(a.taskId)} />)
          ) : (
            <div className="empty">
              <Icon name="check" size={18} />
              <span>{t('Nothing waits on you.')}</span>
            </div>
          )}
        </section>
      ) : null}

      <section>
        <h2>{t('Progress')}</h2>
        {state.coordinator && filter === 'all' ? (
          <div className="list">
            <Row task={{ id: state.coordinator.taskId, alias: state.coordinator.alias, projectId: '', provider: '', status: 'idle', updatedAt: state.at, title: t('Coordinator') }} />
          </div>
        ) : null}
        {shownGroups.map((g) => {
          const isCollapsed = collapsed.has(g.key) && filter === 'all';
          const open = expanded.has(g.key) || filter !== 'all';
          // A team shows its lead; its other agents fold under it (what they ask is in "Waiting on you").
          const lead = g.team ? g.tasks.find((x) => x.team?.role === 'lead') : undefined;
          const rows = open ? g.tasks : g.team && lead ? [lead] : g.tasks.slice(0, FOLD_AT);
          const tally = (['waiting', 'working', 'failed', 'done'] as const).map((st) => [st, g.tasks.filter((x) => x.status === st).length] as const).filter(([, n]) => n);
          const counts = (['waiting', 'working', 'failed', 'done'] as const).map((st) => [st, g.tasks.filter((x) => (st === 'waiting' ? x.status === 'waiting' || waitingIds.has(x.id) : x.status === st)).length] as const).filter(([, n]) => n);
          const others = g.tasks.length - rows.length;
          const fold = (
            <>
              {expanded.has(g.key) && filter === 'all' && g.tasks.length > (g.team && lead ? 1 : FOLD_AT) ? (
                <button className="more" onClick={() => setExpanded((e) => new Set([...e].filter((k) => k !== g.key)))}>
                  {t('Show less')}
                </button>
              ) : null}
              {others > 0 ? (
                <button className="more" onClick={() => setExpanded((e) => new Set([...e, g.key]))}>
                  {g.team && lead ? t('Show the team’s other {n} agents', { n: others }) : t('Show {n} more', { n: others })}
                </button>
              ) : null}
            </>
          );
          // A team is one card: how it is doing at a glance, its lead (whom one talks to), its agents folded.
          if (g.team)
            return (
              <div key={g.key} className="group">
                <div className="list team-card">
                  <button className="team-head" onClick={() => toggle(g.key)} aria-expanded={!isCollapsed}>
                    <span className="team-icon">
                      <Icon name="team" size={16} />
                    </span>
                    <span className="team-text">
                      <b className="truncate">{g.title}</b>
                      <span className="team-progress">
                        {counts.length
                          ? counts.map(([st, n], i) => (
                              <span key={st} className={`tp tp-${st}`}>
                                {i ? ' · ' : ''}
                                {t(`{n} ${st}`, { n })}
                              </span>
                            ))
                          : t('{n} agents', { n: g.tasks.length })}
                        {g.sub ? <span className="muted"> · {g.sub}</span> : null}
                      </span>
                    </span>
                    <span className={`chev${isCollapsed ? '' : ' open'}`}>
                      <Icon name="back" size={14} />
                    </span>
                  </button>
                  {isCollapsed ? null : (
                    <>
                      {rows.map((x) => (x.team?.role === 'lead' ? <Row key={x.id} task={x} lead /> : <Row key={x.id} task={x} compact />))}
                      {fold}
                    </>
                  )}
                </div>
              </div>
            );
          return (
            <div key={g.key} className="group">
              <button className="group-head" onClick={() => toggle(g.key)} aria-expanded={!isCollapsed}>
                <span className={`chev${isCollapsed ? '' : ' open'}`}>
                  <Icon name="back" size={14} />
                </span>
                <Icon name="folder" size={15} />
                <span className="group-title truncate">
                  <b>{g.title}</b>
                  {g.sub ? <span className="muted"> · {g.sub}</span> : null}
                </span>
                <span className="tally">
                  {tally.map(([st, n]) => (
                    <span key={st} className={`tally-item t-${st}`}>
                      <Dot status={st} />
                      {n}
                    </span>
                  ))}
                </span>
              </button>
              {isCollapsed ? null : (
                <div className="list">
                  {rows.map((x) => (
                    <Row key={x.id} task={x} />
                  ))}
                  {fold}
                </div>
              )}
            </div>
          );
        })}
        {!shownGroups.length ? <p className="muted small">{filter === 'all' ? t('No agents yet.') : t('None right now.')}</p> : null}
      </section>

    </div>
  );
}

const KIND_ICON: Record<string, string> = { execute: 'terminal', edit: 'pencil', delete: 'pencil', move: 'pencil', read: 'file', search: 'search', fetch: 'globe', think: 'spark' };

/**
 * An agent in a list: while it works, what it is doing now (its latest step); otherwise its latest result.
 * A team's lead shows more of it; the team's other agents are compact.
 */
function Row({ task, lead, compact }: { task: RemoteTask; lead?: boolean; compact?: boolean }) {
  const working = task.status === 'working';
  return (
    <a className={`row${lead ? ' row-lead' : ''}${compact ? ' row-compact' : ''}`} href={`#/task/${task.id}`}>
      <span className="row-avatar">
        <Avatar alias={task.alias} size={compact ? 32 : 40} />
        <Dot status={task.status} />
      </span>
      <span className="row-body">
        <span className="row-line">
          <b className="truncate">{task.alias}</b>
          {task.team?.role === 'lead' ? <span className="tag">{t('Lead')}</span> : null}
          {compact && task.title ? <span className="muted truncate row-inline-title">{task.title}</span> : null}
          {task.unread ? <span className="unread" aria-label={t('New reply')} /> : null}
          <span className="row-time muted">{task.provider ? timeAgo(task.updatedAt) : ''}</span>
        </span>
        {!compact && task.title ? <span className="row-title truncate">{task.title}</span> : null}
        {working ? (
          <span className="row-activity truncate">
            <Icon name={KIND_ICON[task.activity?.kind ?? ''] ?? 'tool'} size={13} />
            {task.activity?.text ?? t('Working…')}
          </span>
        ) : task.last ? (
          <span className={`row-last muted${lead ? ' lead' : compact ? ' one' : ''}`}>{task.last}</span>
        ) : null}
      </span>
    </a>
  );
}

/** A question or a permission request: answered right here. */
/** Same words, give or take spacing and punctuation (a question the reply above already asks). */
const said = (text: string | undefined, headline: string) => {
  const norm = (x: string) => x.replace(/[\s"“”'‘’`*_]+/g, '').replace(/[?？。.!！]+$/, '');
  return !!text && !!headline && norm(text).includes(norm(headline));
};

/** A question with nothing to pick: the agent's reply asks it, and the message box answers it. */
export const textOnly = (a: RemoteAttention) => a.kind === 'question' && !a.options?.length && !a.questions?.length;

function Decision({ a, task, caller, inChat, lastReply }: { a: RemoteAttention; task?: RemoteTask; caller: Caller | null; inChat?: boolean; lastReply?: string }) {
  const link = caller;
  const readOnly = !caller;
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
  const approval = a.kind === 'approval';
  const oneTap = a.questions?.length === 1 && !a.questions[0].multiSelect;
  // In a conversation the agent is the one above: no name or time again, nor a question its reply just asked.
  const repeat = inChat && !approval && said(lastReply, a.headline);
  return (
    <div className={`card decision${a.highRisk ? ' risk' : ''}${inChat ? ' inline' : ''}${inChat && oneTap && repeat ? ' quick' : ''}`}>
      {inChat ? (
        approval ? (
          <span className="kind kind-approval">
            <Icon name="shield" size={12} /> {t('Needs your approval')}
          </span>
        ) : null
      ) : (
        <a className="card-head" href={`#/task/${a.taskId}`}>
          {task ? <Avatar alias={task.alias} size={28} /> : null}
          <b>{task?.alias ?? ''}</b>
          <span className={`kind kind-${approval ? 'approval' : 'question'}`}>
            <Icon name={approval ? 'shield' : 'question'} size={12} /> {approval ? t('Approval') : t('Question')}
          </span>
          <small className="muted card-time">{timeAgo(a.createdAt)}</small>
        </a>
      )}
      {repeat ? null : <p className="card-title">{a.headline}</p>}
      {a.details ? (
        inChat ? (
          <details className="card-more">
            <summary>{t('Details')}</summary>
            <p className="card-details">{a.details}</p>
          </details>
        ) : (
          <p className="card-details">{a.details}</p>
        )
      ) : null}
      {a.questions?.map((q) => (
        <div key={q.id} className="question">
          {q.question.trim() !== a.headline.trim() && !(inChat && said(lastReply, q.question)) ? <p>{q.question}</p> : null}
          <div className="choices">
            {q.options.map((o) => (
              <button
                key={o.id}
                className={`chip${picked[q.id] === o.label ? ' on' : ''}`}
                disabled={busy || readOnly}
                // One question, one choice: picking it is the answer.
                onClick={() => (oneTap ? respond(undefined, { [q.id]: o.label }) : setPicked((p) => ({ ...p, [q.id]: o.label })))}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      ))}
      {a.questions?.length && oneTap ? null : (
      <div className="actions">
        {a.questions?.length ? (
          oneTap ? null : (
            <button className="btn btn-primary" disabled={busy || readOnly || a.questions.some((q) => !q.optional && !picked[q.id])} onClick={() => respond(undefined, picked)}>
              {t('Answer')}
            </button>
          )
        ) : a.options?.length ? (
          a.options.map((o) => (
            <button key={o.id} className={`btn ${o.kind?.startsWith('reject') || o.kind === 'allow_always' ? 'btn-secondary' : 'btn-primary'}`} disabled={busy || readOnly} onClick={() => respond(o.id)}>
              {o.id.startsWith('amw-allow-program:') ? t('Allow {program} commands for this session', { program: o.id.slice('amw-allow-program:'.length) }) : t(o.label)}
            </button>
          ))
        ) : (
          <a className="btn btn-secondary" href={`#/task/${a.taskId}`}>
            {t('Reply')}
          </a>
        )}
      </div>
      )}
      {error ? <p className="error small">{error}</p> : null}
    </div>
  );
}

// ------------------------------------------------------------------ one agent: what was said

function TaskView({ state, taskId, items, live, router, onItems, onMenu }: { state: RemoteState; taskId: string; items?: RemoteChatItem[]; live: boolean; router: Router; onItems: (items: RemoteChatItem[]) => void; onMenu: () => void }) {
  const link = router.caller(taskId);
  const readOnly = !link;
  const viaServer = !!link && !(link instanceof Link);
  const task = state.tasks.find((x) => x.id === taskId) ?? (state.coordinator?.taskId === taskId ? ({ id: taskId, alias: state.coordinator.alias, status: 'idle', title: t('Coordinator') } as RemoteTask) : undefined);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [first, setFirst] = useState<RemoteChatItem[] | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!link) return;
    let alive = true;
    void link.call({ op: 'viewed', taskId }).catch(() => {});
    const load = () =>
      link
        .call({ op: 'chat', taskId })
        .then((r) => {
          if (!alive) return;
          if (viaServer) setFirst(r as RemoteChatItem[]);
          else onItems(r as RemoteChatItem[]);
        })
        .catch(() => {});
    load();
    // A server does not push a conversation as it changes: read again every few seconds.
    const timer = viaServer ? setInterval(load, 5000) : undefined;
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [!!link, viaServer, taskId]);
  // The computer away: what was kept, then what the agent's host adds (its replies, and what was sent from here).
  const shown = useMemo(() => {
    const kept = items ?? [];
    if (live || !viaServer || !first?.length) return kept;
    // What the host read from the agent's own session is the conversation; what was kept adds only what is newer
    // (a message sent from here that the session does not show yet).
    const known = new Set(first.map((i) => `${i.role}:${i.text}`));
    const last = first.at(-1)!.at;
    return [...first, ...kept.filter((i) => !known.has(`${i.role}:${i.text}`) && i.at > last)];
  }, [items, first, live, viaServer]);
  // To the end when the conversation opens (once laid out: replies, maths), and with each new message while
  // the reader is already there; reading further up is left alone.
  const atEnd = useRef(true);
  useEffect(() => {
    const onScroll = () => (atEnd.current = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 120);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  const toEnd = () => requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo({ top: document.documentElement.scrollHeight })));
  useEffect(() => {
    atEnd.current = true;
    toEnd();
    // Late layout (fonts, KaTeX) on a first open.
    const late = setTimeout(toEnd, 350);
    return () => clearTimeout(late);
  }, [taskId]);
  useEffect(() => {
    if (atEnd.current) toEnd();
  }, [shown.length, shown.at(-1)?.text.length, state.attention.filter((a) => a.taskId === taskId).length]);
  // The box grows with what is typed, up to a few lines.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [text]);
  const pending = state.attention.filter((a) => a.taskId === taskId);
  const lastReplyItem = [...shown].reverse().find((i) => i.role === 'assistant');
  const lastReply = lastReplyItem?.text;
  const lastReplyId = lastReplyItem?.id;
  const awaitsReply = pending.some(textOnly);
  if (!task)
    return (
      <div className="splash">
        <p className="muted">{t('This agent is not here any more.')}</p>
        <a className="btn btn-secondary" href="#/">
          {t('Back')}
        </a>
      </div>
    );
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
      <header className="bar">
        <button className="icon-btn" onClick={onMenu} aria-label={t('Menu')}>
          <Icon name="menu" size={22} />
        </button>
        <div className="bar-title">
          <Avatar alias={task.alias} size={30} />
          <div>
            <b>{task.alias}</b>
            <small className="muted truncate">{task.title ?? ''}</small>
          </div>
        </div>
        {task.status === 'working' ? (
          <button className="btn btn-stop" disabled={readOnly} onClick={() => void link?.call({ op: 'stop', taskId }).catch((e) => setError((e as Error).message))}>
            <Icon name="stop" size={12} /> {t('Stop')}
          </button>
        ) : (
          <StatusPill status={task.status} />
        )}
      </header>
      <div className="chat">
        {!shown.length ? <p className="muted small center pad">{t('No conversation yet.')}</p> : null}
        {shown.map((i) =>
          i.role === 'note' ? (
            <div key={i.id} className="note">
              {i.text.replace(/\s+/g, ' ').slice(0, 220)}
            </div>
          ) : (
            <div key={i.id} className={`msg msg-${i.role}`}>
              {i.role === 'user' ? <div className="pre">{i.text}</div> : <Reply text={i.text} fold={i.id !== lastReplyId} />}
            </div>
          ),
        )}
        {task.status === 'working' ? (
          <div className="typing" aria-label={t('{alias} is working…', { alias: task.alias })}>
            <span />
            <span />
            <span />
          </div>
        ) : null}
        {pending
          .filter((a) => !textOnly(a))
          .map((a) => (
            <Decision key={a.id} a={a} task={task} caller={link} inChat lastReply={lastReply} />
          ))}
        <div ref={end} />
      </div>
      <footer className="composer">
        {error ? <p className="error small">{error}</p> : null}
        {awaitsReply ? (
          <p className="awaits">
            <span className="dot dot-waiting" /> {t('{alias} is waiting for your reply', { alias: task.alias })}
          </p>
        ) : null}
        <div className="composer-box">
          <textarea ref={box} value={text} onChange={(e) => setText(e.target.value)} placeholder={awaitsReply ? t('Reply to {alias}…', { alias: task.alias }) : t('Message {alias}…', { alias: task.alias })} rows={1} disabled={readOnly} />
          <button className="send" disabled={!text.trim() || sending || readOnly} onClick={send} aria-label={t('Send')}>
            <Icon name="send" size={18} />
          </button>
        </div>
      </footer>
    </div>
  );
}

/** A reply: the latest in full; an earlier long one folded to its first lines, opened with a tap. */
function Reply({ text, fold }: { text: string; fold: boolean }) {
  const long = text.length > 700 || text.split('\n').length > 14;
  const [open, setOpen] = useState(false);
  if (!fold || !long || open) return <Md text={text} />;
  return (
    <div className="reply-fold">
      <div className="reply-clip">
        <Md text={text} />
      </div>
      <button className="reply-more" onClick={() => setOpen(true)}>
        {t('Show more')}
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ a new task

type Machine = NonNullable<RemoteState['machines']>[number] & { via?: string };

function NewTask({ state, machines, caller, onCreated, onMenu }: { state: RemoteState; machines: Machine[]; caller: (machine: string) => Caller | null; onCreated: () => Promise<void>; onMenu: () => void }) {
  // Where it runs: the machine, the folder, the CLI. What to do is said once it is open.
  const [machine, setMachine] = useState(() => (machines.find((m) => m.online) ?? machines[0])?.id ?? 'local');
  const here = (m: string) => state.projects.filter((p) => (p.host ?? 'local') === m);
  const [place, setPlace] = useState<{ projectId?: string; path?: string; label: string } | null>(() => {
    const p = here(machine)[0];
    return p ? { projectId: p.id, label: p.name } : null;
  });
  const clis = machines.find((m) => m.id === machine)?.clis ?? [];
  const [provider, setProvider] = useState(clis[0]?.id ?? '');
  const [isolate, setIsolate] = useState(true);
  const [browsing, setBrowsing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const pickMachine = (m: string) => {
    setMachine(m);
    const p = here(m)[0];
    setPlace(p ? { projectId: p.id, label: p.name } : null);
    setProvider(machines.find((x) => x.id === m)?.clis[0]?.id ?? '');
  };
  const link = caller(machine);
  // The CLIs as the machine reports them (they arrive with its state).
  useEffect(() => {
    if (clis.length && !clis.some((c) => c.id === provider)) setProvider(clis[0].id);
  }, [clis.map((c) => c.id).join(',')]);
  const create = () => {
    if (!link || !place || !provider) return;
    setBusy(true);
    setMsg('');
    link
      .call({ op: 'newAgent', ...(place.projectId ? { projectId: place.projectId } : { machine, path: place.path }), provider, isolate })
      .then(async (r) => {
        await onCreated();
        location.hash = `#/task/${(r as { taskId: string }).taskId}`;
      })
      .catch((e) => setMsg((e as Error).message))
      .finally(() => setBusy(false));
  };
  const m = machines.find((x) => x.id === machine);
  if (browsing && link)
    return (
      <FolderPicker
        link={link}
        machine={machine}
        machineName={m?.name ?? machine}
        onCancel={() => setBrowsing(false)}
        onPick={(path) => {
          setPlace({ path, label: path });
          setBrowsing(false);
        }}
      />
    );
  return (
    <div className="new">
      <header className="bar">
        <button className="icon-btn" onClick={() => (location.hash = '#/')} aria-label={t('Back')}>
          <Icon name="back" size={22} />
        </button>
        <div className="bar-title">
          <b>{t('New agent')}</b>
        </div>
        <span className="bar-spacer" />
      </header>

      <div className="form-section">
        <p className="form-label">{t('Machine')}</p>
        <Picker
          value={machine}
          onChange={pickMachine}
          search={t('Find a machine')}
          items={[...machines]
            .sort((a, b) => (a.id === 'local' ? -1 : b.id === 'local' ? 1 : Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)))
            .map((x) => ({
              id: x.id,
              name: x.id === 'local' ? t('This computer') : x.name,
              icon: <Icon name={x.id === 'local' ? 'computer' : 'server'} size={18} />,
              ...(x.online ? { sub: x.id === 'local' ? x.name : t('{n} CLIs', { n: x.clis.length }) } : { sub: t('offline'), disabled: true }),
            }))}
        />
      </div>

      <div className="form-section">
        <p className="form-label">{t('Folder')}</p>
        <div className="form">
          {here(machine).map((p) => (
            <button key={p.id} className={`pick-row${place?.projectId === p.id ? ' on' : ''}`} onClick={() => setPlace({ projectId: p.id, label: p.name })}>
              <Icon name="folder" size={16} />
              <span className="truncate">{p.name}</span>
              {place?.projectId === p.id ? <Icon name="check" size={16} /> : null}
            </button>
          ))}
          {place?.path ? (
            <button className="pick-row on">
              <Icon name="folder" size={16} />
              <span className="truncate mono">{place.path}</span>
              <Icon name="check" size={16} />
            </button>
          ) : null}
          <button className="pick-row more-row" onClick={() => setBrowsing(true)} disabled={!link}>
            <Icon name="plus" size={16} />
            <span>{t('Another folder…')}</span>
          </button>
        </div>
        <label className="toggle-row">
          <span>
            <b>{t('Own workspace')}</b>
            <small className="muted">{t('A git worktree')}</small>
          </span>
          <input type="checkbox" role="switch" className="ios-switch" checked={isolate} onChange={(e) => setIsolate(e.target.checked)} />
        </label>
      </div>

      <div className="form-section">
        <p className="form-label">CLI</p>
        {clis.length ? <Picker value={provider} onChange={setProvider} items={clis.map((c) => ({ id: c.id, name: c.name, icon: <CliIcon id={c.id} /> }))} /> : <p className="muted small">{t('No CLI is ready on this machine.')}</p>}
      </div>

      <div className="form-section">
        <button className="btn btn-primary btn-lg wide-full" disabled={busy || !link || !place || !provider} onClick={create}>
          <Icon name="plus" size={18} /> {t('Create agent')}
        </button>
        {msg ? <p className="error small center">{msg}</p> : null}
      </div>
    </div>
  );
}

type PickItem = { id: string; name: string; icon: ReactNode; sub?: string; disabled?: boolean };

/**
 * A choice for a new agent (its machine, its CLI) as a dropdown: the chosen one with its icon; a tap opens the
 * list. A long list (many SSH hosts) scrolls, with a search field to find one.
 */
function Picker({ items, value, onChange, search }: { items: PickItem[]; value: string; onChange: (id: string) => void; search?: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const cur = items.find((x) => x.id === value) ?? items[0];
  const many = !!search && items.length > 6;
  const shown = q.trim() ? items.filter((x) => `${x.name} ${x.id}`.toLowerCase().includes(q.trim().toLowerCase())) : items;
  const close = () => {
    setOpen(false);
    setQ('');
  };
  if (!cur) return null;
  return (
    <div className="cli-menu">
      <button className={`cli-current${open ? ' open' : ''}`} onClick={() => (open ? close() : setOpen(true))} aria-haspopup="listbox" aria-expanded={open}>
        <span className="cli-mark">{cur.icon}</span>
        <span className="cli-name">
          {cur.name}
          {cur.sub ? <small className="muted">{cur.sub}</small> : null}
        </span>
        <Icon name={open ? 'up' : 'down'} size={18} />
      </button>
      {open ? (
        <>
          <div className="cli-scrim" onClick={close} />
          <div className="cli-list">
            {many ? (
              <div className="cli-search">
                <Icon name="search" size={16} />
                <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={search} />
              </div>
            ) : null}
            <ul role="listbox">
              {shown.map((x) => (
                <li key={x.id}>
                  <button
                    role="option"
                    aria-selected={x.id === cur.id}
                    className={x.id === cur.id ? 'on' : ''}
                    disabled={x.disabled}
                    onClick={() => {
                      onChange(x.id);
                      close();
                    }}
                  >
                    <span className="cli-mark">{x.icon}</span>
                    <span className="cli-name">
                      {x.name}
                      {x.sub ? <small className="muted">{x.sub}</small> : null}
                    </span>
                    {x.id === cur.id ? <Icon name="check" size={18} /> : null}
                  </button>
                </li>
              ))}
              {!shown.length ? <li className="muted small pad center">{t('Nothing matches.')}</li> : null}
            </ul>
          </div>
        </>
      ) : null}
    </div>
  );
}

/** A machine's folders, one level at a time, to pick where a new agent works. */
function FolderPicker({ link, machine, machineName, onPick, onCancel }: { link: Caller; machine: string; machineName: string; onPick: (path: string) => void; onCancel: () => void }) {
  const [dir, setDir] = useState('~');
  const [shown, setShown] = useState<{ dir: string; names: string[] } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setShown(null);
    setError('');
    link
      .call({ op: 'dirs', machine, dir })
      .then((r) => live && setShown(r as { dir: string; names: string[] }))
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [dir, machine]);
  const at = shown?.dir ?? dir;
  const up = at.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/';
  return (
    <div className="new">
      <header className="bar">
        <button className="icon-btn" onClick={onCancel} aria-label={t('Back')}>
          <Icon name="back" size={22} />
        </button>
        <div className="bar-title">
          <div>
            <b>{t('Pick a folder')}</b>
            <small className="muted truncate mono">
              {machine === 'local' ? t('This computer') : machineName}: {at}
            </small>
          </div>
        </div>
        <span className="bar-spacer" />
      </header>
      <div className="form-section">
        <div className="form">
          {at !== '/' ? (
            <button className="pick-row" onClick={() => setDir(up)}>
              <Icon name="back" size={16} />
              <span className="muted">{t('Up')}</span>
            </button>
          ) : null}
          {!shown && !error ? <p className="muted small pad center">{t('Loading…')}</p> : null}
          {error ? <p className="error small pad center">{error}</p> : null}
          {shown?.names.map((n) => (
            <button key={n} className="pick-row" onClick={() => setDir(`${at.replace(/\/+$/, '')}/${n}`)}>
              <Icon name="folder" size={16} />
              <span className="truncate">{n}</span>
              <span className="chev-right">
                <Icon name="back" size={14} />
              </span>
            </button>
          ))}
          {shown && !shown.names.length ? <p className="muted small pad center">{t('No folders here.')}</p> : null}
        </div>
      </div>
      <div className="sheet-foot">
        <button className="btn btn-primary btn-lg wide-full" disabled={!shown} onClick={() => onPick(at)}>
          {t('Use this folder')}
        </button>
      </div>
    </div>
  );
}
