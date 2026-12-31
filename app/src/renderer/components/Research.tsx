import { Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Select } from './Select';
import { createPortal } from 'react-dom';
import { isProviderHidden, type AgentProvider, type AttentionItem, type Task, type TranscriptItem, type WorkspaceSnapshot } from '../../shared/types';
import { pickBatchAllowOption } from '../../shared/agent-order';
import type { HealthKind } from '../../shared/research-health';
import type { MenuItem } from './ContextMenu';
import { isOverviewHidden, isOverviewPinned, toggleOverviewPin } from './AgentMenu';
import { ErrorBoundary } from './ErrorBoundary';
import {
  asksTo,
  type AsksTo,
  aspectOf,
  bestExperiment,
  childrenOf,
  contributions,
  experimentStatus,
  formatValue,
  GRAPH,
  isDelegatedApprovalPrompt,
  layoutGraph,
  ancestry,
  methodStatus,
  resultsSince,
  routeFor,
  runStats,
  taskIdsOf,
  gain,
  confidence,
  experimentsUnder,
  type GraphDepth,
  type GraphItem,
  type ResearchApprovalRecord,
  type ResearchCleanupCandidate,
  type ResearchDoc,
  type ResearchLinkKind,
  type ResearchMetric,
  type ResearchNode,
  type ResearchNote,
  type ResearchNotes,
  type ResearchRetireResult,
  type ResearchStatus,
  researchColor,
  researchId,
  parseResearchId,
} from '../../shared/research';
import { call, errorText } from '../api';
import { language as currentLanguage, t } from '../i18n';
import { SideSlot } from '../side-slot';
import { Alias, attentionHeadline, Icon, iconPath, PROVIDER_LABEL, ProviderIcon, ProviderTag, STATUS_LABEL as AGENT_STATUS } from './bits';
import { AttentionView } from './AttentionView';
import { Markdown } from './Markdown';
import { timeAgo, useTaskTranscript, useTick } from '../state';
import { Modal } from './Dialogs';
import { Composer, PanelResizer, WaitingOnYou, type ComposerTarget } from './FocusView';
import { SidePanel } from './SidePanel';
import { SideTabs, type SideTabSpec } from './SideTabs';
import { ChangesPanel, type FilesFilter } from './ChangesPanel';
import { FilePreviewPanel } from './FilePreview';
import { QuickOpen } from './QuickOpen';
import { PreviewContext } from './filePaths';
import { defaultProject, ProjectChooser } from './ProjectChooser';
import { menuAt, useContextMenu } from './ContextMenu';
import { ResearchFolderField } from './ResearchFolderField';
import { parseUi, statText, type ResearchUi, type UiNodeField } from '../../shared/research-ui';
import { defaultView, levelOf, liveTable, parseView, templatesFor, viewKey, type TableSpec, type ViewBlockKind, type ViewLevel } from '../../shared/research-views';

const STATUS_LABEL: Record<ResearchStatus, string> = { idea: 'Not tried', running: 'Running', pass: 'Works', fail: 'Does not work', unclear: 'Unclear', error: 'No result' };

// The research's own interface settings (.research/ui.json, research-ui.ts), as read for the page being
// drawn: names of levels and states, each level's question, what nodes show, totals, default views.
let UI: ResearchUi = {};
const statusName = (st: ResearchStatus) => UI.statuses?.[st] ?? t(STATUS_LABEL[st]);
const LEVEL_NAME = { aspect: 'Aspect', method: 'Method', experiment: 'Experiment' } as const;
const LEVEL_PLURAL = { aspect: 'Aspects', method: 'Methods', experiment: 'Experiments' } as const;
const levelLabel = (l: 'aspect' | 'method' | 'experiment') => UI.labels?.[l] ?? t(LEVEL_NAME[l]);
const levelPlural = (l: 'aspect' | 'method' | 'experiment') => UI.plural?.[l] ?? UI.labels?.[l] ?? t(LEVEL_PLURAL[l]);
const LINK_LABEL: Record<ResearchLinkKind, string> = { combine: 'Combined', mutate: 'Mutated', borrow: 'Borrows' };
const PANEL_W = 380;
/** The graph keeps at least this much beside the side column. */
const GRAPH_MIN = 360;

/**
 * A project's research as a graph: the goal, its aspects, their methods and experiments, with
 * combinations, mutations and borrowed ideas drawn across. What is selected decides both the side
 * column (each level its own question) and who the box at the bottom talks to (its agent).
 */
export function ResearchView({
  snapshot,
  researchId,
  onOpenAgent,
  openTabRequest,
}: {
  snapshot: WorkspaceSnapshot;
  researchId: string;
  onOpenAgent: (taskId: string) => void;
  openTabRequest?: { tab: 'view' | 'chat' | 'approvals'; nonce: number };
}) {
  const summary = snapshot.research.find((r) => r.id === researchId);
  const project = snapshot.projects.find((p) => p.projectId === summary?.projectId);
  const [doc, setDoc] = useState<ResearchDoc | null | undefined>(undefined);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [depth, setDepth] = useState<GraphDepth>('method');
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState<string[]>([]);
  const [panel, setPanel] = useState(true);
  const [panelW, setPanelW] = useState(PANEL_W);
  // Maximized: the panel takes the graph's place (as a side panel does a conversation's) until Esc or restored.
  const [panelMax, setPanelMax] = useState(false);
  useEffect(() => {
    if (!panelMax) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setPanelMax(false);
    };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [panelMax]);
  const side = useContext(SideSlot);
  // What is new since the user last had this research open (kept on this Mac): marked until looked at.
  const seenKey = `amw.research.seen.${researchId}`;
  const lastSeen = useMemo(() => localStorage.getItem(seenKey) ?? new Date().toISOString(), [seenKey]);
  const [looked, setLooked] = useState<ReadonlySet<string>>(new Set());
  /** Nodes to bring into view (the graph pans to them): a click on a count at the top. */
  const [look, setLook] = useState<{ ids: string[]; n: number }>({ ids: [], n: 0 });
  // The side column, by the agent column's rules: the tabs the user opened (View, Chat, Files, files), in the
  // order opened, each closable; one shown. Kept per research. Selecting a node brings up View; sending, Chat.
  const { dir: researchDir } = parseResearchId(researchId);
  const researchRoot = project ? (researchDir ? `${project.rootPath.replace(/\/+$/, '')}/${researchDir}` : project.rootPath) : '';
  const scope = useMemo(() => ({ taskId: `research:${researchId}`, projectId: project?.projectId ?? '', cwd: researchRoot, ...(project?.host ? { host: project.host } : {}) }) as unknown as Task, [researchId, project?.projectId, project?.host, researchRoot]);
  const tabsKey = `amw.research.tabs.${researchId}`;
  const readRtabs = (): string[] => {
    try {
      const v = JSON.parse(localStorage.getItem(tabsKey) ?? 'null') as unknown;
      if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && (['view', 'chat', 'approvals', 'files'].includes(x) || x.startsWith('file:')));
    } catch {
      /* below */
    }
    return ['view'];
  };
  const [rtabKeys, setRtabKeysState] = useState<string[]>(readRtabs);
  const setRtabKeys = (v: string[]) => {
    localStorage.setItem(tabsKey, JSON.stringify(v));
    setRtabKeysState(v);
  };
  const [rActive, setRActive] = useState<string | null>(() => readRtabs()[0] ?? null);
  useEffect(() => {
    const keys = readRtabs();
    setRtabKeysState(keys);
    setRActive(keys[0] ?? null);
    setRpreview(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [researchId]);
  const tab: 'view' | 'chat' | 'approvals' = rActive === 'chat' ? 'chat' : rActive === 'approvals' ? 'approvals' : 'view';
  const rside: 'tab' | 'files' | 'file' = rActive === 'files' ? 'files' : rActive?.startsWith('file:') ? 'file' : 'tab';
  const [rpreview, setRpreview] = useState<{ path: string; line?: number; diff?: boolean; git?: boolean; nonce: number } | null>(null);
  const [rfilter, setRfilter] = useState<FilesFilter>('all');
  const [quick, setQuick] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [nodeAction, setNodeAction] = useState<{ kind: 'release' | 'archive' | 'delete'; node: ResearchNode; task?: Task; idleSubtreeIds?: string[] } | null>(null);
  const [approvalScope, setApprovalScope] = useState<'all' | 'selection'>('all');
  /** A tab opened (at the end, if it is not open) and shown, the column with it. Past 8 files the oldest goes. */
  const openRtab = (k: string) => {
    const cur = readRtabs();
    if (!cur.includes(k)) {
      const next = [...cur, k];
      const files = next.filter((x) => x.startsWith('file:'));
      setRtabKeys(files.length > 8 ? next.filter((x) => x !== files[0]) : next);
    }
    setRActive(k);
    setPanel(true);
  };
  useEffect(() => {
    if (!openTabRequest) return;
    if (openTabRequest.tab === 'approvals') setApprovalScope('all');
    openRtab(openTabRequest.tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openTabRequest?.nonce, researchId]);
  const setTab = (v: 'view' | 'chat') => openRtab(v);
  const openFile = (path: string, opts: { line?: number; diff?: boolean } = {}) => {
    setRpreview((p) => ({ path, line: opts.line, diff: opts.diff, git: opts.diff, nonce: (p?.nonce ?? 0) + 1 }));
    openRtab(`file:${path}`);
  };
  const openTree = () => openRtab('files');
  // A node picked in the graph is shown: its View comes up unless Chat or Approvals is already showing.
  const picked = sel.join(',');
  useEffect(() => {
    setApprovalScope(picked ? 'selection' : 'all');
    if (!picked || rActive === 'view' || rActive === 'chat' || rActive === 'approvals') return;
    openRtab('view');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked]);
  /** Closing a tab: the one to its left is shown (else the next); the last one hides the column. */
  const closeRtab = (k: string) => {
    const cur = readRtabs();
    const at = cur.indexOf(k);
    const rest = cur.filter((x) => x !== k);
    setRtabKeys(rest);
    if (rActive !== k) return;
    const next = rest[Math.max(0, at - 1)] ?? null;
    if (!next) {
      setRActive(null);
      setPanel(false);
    } else if (next.startsWith('file:')) openFile(next.slice(5));
    else setRActive(next);
  };
  const menu = useContextMenu();
  useEffect(() => {
    setLooked(new Set());
    const leave = () => localStorage.setItem(seenKey, new Date().toISOString());
    window.addEventListener('beforeunload', leave);
    return () => {
      leave();
      window.removeEventListener('beforeunload', leave);
    };
  }, [seenKey]);
  // The room the page and its side column share: the column never takes so much that the graph (or the
  // column's own title row, with its buttons) is pushed out; a narrower window narrows it too.
  const rootRef = useRef<HTMLDivElement>(null);
  // Only measure when the side panel is actually open, coalesced to rAF so window resize never re-renders the SVG tree per pixel.
  const [maxPanel, setMaxPanel] = useState<number>(Infinity);
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el || !panel) return;
    let raf = 0;
    const measure = () => {
      const room = Math.max(0, window.innerWidth - el.getBoundingClientRect().left);
      const next = room ? Math.round(Math.max(320, Math.min(room * 0.7, room - GRAPH_MIN))) : Infinity;
      setMaxPanel((cur) => (cur === next ? cur : next));
    };
    const schedule = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(document.body);
    measure();
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [!!doc, panel]);
  const shownW = Math.min(panelW, maxPanel);

  // Read again whenever the tree changes (an agent's tool call writes it; the summary's stamp moves).
  const stamp = summary?.updatedAt;
  const notesStamp = summary?.notesAt;
  const [notes, setNotes] = useState<ResearchNotes>({ aspects: {} });
  const [approvals, setApprovals] = useState<ResearchApprovalRecord[]>([]);
  const reloadApprovals = () => {
    void call('research:approvals', { researchId })
      .then((list) => setApprovals(list))
      .catch(() => {});
  };
  useEffect(() => {
    let live = true;
    call('research:approvals', { researchId })
      .then((list) => live && setApprovals(list))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [researchId, stamp, snapshot.attention, rActive === 'approvals']);
  useEffect(() => {
    let live = true;
    call('research:notes', { researchId })
      .then((n) => live && setNotes(n))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [researchId, notesStamp]);
  useEffect(() => {
    setSel([]);
    setDoc(undefined);
  }, [researchId]);
  useEffect(() => {
    let live = true;
    call('research:get', { researchId })
      .then((d) => live && setDoc(d))
      .catch((e) => live && (setError(errorText(e)), setDoc(null)));
    return () => {
      live = false;
    };
  }, [researchId, stamp, summary?.cached, reload]);

  const taskOf = (id?: string) => (id ? snapshot.tasks.find((x) => x.taskId === id) : undefined);
  const statusOf = (n: ResearchNode): ResearchStatus => (n.type === 'experiment' ? experimentStatus(n, taskOf(n.taskId)?.status) : n.type === 'method' && doc ? methodStatus(doc, n, statusOf) : n.status);

  if (!project) return null;
  if (doc === undefined) return <div className="research-empty muted">{t('Loading…')}</div>;
  if (!doc) return <div className="research-empty muted">
    <p>{error || t(project.host || summary?.cached ? 'Team data could not be loaded. Check the connection and retry.' : 'This project has no team yet.')}</p>
    {project.host || error ? <button type="button" className="btn btn-sm" onClick={() => {
      setError('');
      setDoc(undefined);
      void call('research:refresh', { projectId: project.projectId }).then(() => setReload((value) => value + 1)).catch((reason) => { setError(errorText(reason)); setDoc(null); });
    }}>{t('Retry')}</button> : null}
  </div>;

  // Read as the settings are now (an agent's change shows at the next render).
  UI = parseUi(notes.ui?.text);
  const selected = sel.map((id) => doc.nodes.find((n) => n.id === id)).filter((n): n is ResearchNode => !!n);
  const exps = doc.nodes.filter((n) => n.type === 'experiment');
  const count = (s: ResearchStatus) => exps.filter((e) => statusOf(e) === s).length;
  const select = (id: string, add: boolean) => {
    if (id) setLooked((l) => new Set(l).add(id));
    setSel((cur) => (add ? (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]) : cur.length === 1 && cur[0] === id ? [] : [id]));
  };
  // Who is at work and who waits on the user: what the graph unfolds, and the counts at the top.
  const asking = new Set(snapshot.attention.filter((a) => a.state === 'open' && a.kind !== 'completion').map((a) => a.taskId));
  const busy = (id?: string) => ['running', 'starting'].includes(taskOf(id)?.status ?? '');
  const inResearch = taskIdsOf(doc);
  const runningTasks = inResearch.filter((id) => busy(id));
  const waitingTasks = inResearch.filter((id) => asking.has(id));
  const active = new Set<string>();
  for (const n of doc.nodes) if ((n.taskId && (busy(n.taskId) || asking.has(n.taskId))) || (n.type === 'experiment' && statusOf(n) === 'running')) for (const a of ancestry(doc, n)) active.add(a.id);
  const fresh = new Set(exps.filter((e) => e.resultAt && e.resultAt > lastSeen && !looked.has(e.id)).map((e) => e.id));
  /** Rings the nodes of these agents (the lead's is the goal: nothing selected). */
  const ring = (taskIds: string[]) => {
    const ids = doc.nodes.filter((n) => n.taskId && taskIds.includes(n.taskId)).map((n) => n.id);
    setSel(ids);
    setLook((l) => ({ ids, n: l.n + 1 }));
  };
  // The CLIs this research's agents can run on: where its project is (this computer, or its host), signed in.
  const host = snapshot.projects.find((p) => p.projectId === parseResearchId(researchId).projectId)?.host;
  const clis: AgentProvider[] = (host ? (snapshot.remoteHosts.find((h) => h.host === host)?.capabilities ?? []) : snapshot.capabilities)
    .filter((c) => c.available && c.auth?.loggedIn !== false && !isProviderHidden(snapshot.settings, c.provider, host) && (c.provider !== 'mock' || snapshot.demo))
    .map((c) => c.provider);
  /**
   * A right-click on a node: its agent's conversation, going on in another CLI, taking it out of the research (it is an
   * ordinary agent again; the node stays); on an aspect or the goal, which CLI new agents there start on.
   */
  const nodeMenu = (e: ReactMouseEvent, n?: ResearchNode) => {
    const task = taskOf(n ? n.taskId : doc.leadTaskId);
    const items: Array<MenuItem | '-'> = [];
    if (task) {
      const busy = task.status === 'running' || task.status === 'starting';
      const pinned = isOverviewPinned(snapshot.settings, task.taskId);
      const hidden = isOverviewHidden(snapshot.settings, task.taskId);
      items.push({ id: 'node-open', label: t('Open {alias}’s conversation', { alias: task.alias }), onSelect: () => onOpenAgent(task.taskId) });
      items.push({
        id: 'node-pin-overview',
        label: pinned ? t('Unpin from Overview') : hidden ? t('Show in Overview') : t('Pin to Overview'),
        icon: 'pin',
        onSelect: () => void toggleOverviewPin(snapshot, task.taskId).catch((err) => setError(errorText(err))),
      });
      const others = clis.filter((p) => p !== task.provider);
      // Going on in another CLI: one item, its CLIs beside it.
      if (others.length)
        items.push({
          id: 'node-switch',
          label: t('Go on in another CLI'),
          icon: 'branch',
          disabled: busy,
          items: others.map((p) => ({ id: `node-switch-${p}`, label: PROVIDER_LABEL[p], onSelect: () => void call('research:switchAgent', { researchId, taskId: task.taskId, provider: p }).catch((err) => setError(errorText(err))) })),
        });
    }
    // Which CLI new agents start on: the research's, or an aspect's own (or as the research).
    if (!n || n.type === 'aspect') {
      const now = n ? n.provider : doc.policy?.provider;
      const set = (p: AgentProvider | null) => void call('research:setProvider', { researchId, ...(n ? { nodeId: n.id } : {}), provider: p }).catch((err) => setError(errorText(err)));
      items.push({
        id: 'cli',
        label: n ? t('New agents here start on') : t('New agents in this team start on'),
        items: [
          ...(n ? [{ id: 'cli-inherit', label: t('As the team'), checked: !now, onSelect: () => set(null) }] : []),
          // Unset for the team: the user's preferred CLI (as for any new agent), shown as such.
          ...clis.map((p) => {
            const byDefault = !n && !now && p === snapshot.preferredProvider;
            return { id: `cli-${p}`, label: byDefault ? t('{cli} (default)', { cli: PROVIDER_LABEL[p] }) : PROVIDER_LABEL[p], checked: now === p || byDefault, onSelect: () => set(p) };
          }),
        ],
      });
    }
    // On the goal: where all its agents' questions and permission requests go. Picking one sets every agent to it
    // (their own settings cleared); with agents set apart, neither is ticked.
    if (!n) {
      const now = asksTo(doc);
      const apart = doc.nodes.some((x) => x.asks && x.asks !== now);
      const set = (v: AsksTo) => void call('research:save', { researchId, doc: { ...doc, policy: { ...doc.policy, approvals: v }, nodes: doc.nodes.map(({ asks: _asks, ...x }) => x), updatedAt: new Date().toISOString() } }).catch((err) => setError(errorText(err)));
      items.push({
        id: 'approvals',
        label: t('Questions and requests go to'),
        items: [
          { id: 'approvals-tree', label: t('Up the team'), checked: !apart && now === 'tree', onSelect: () => set('tree') },
          { id: 'approvals-lead', label: t('The team lead'), checked: !apart && now === 'lead', onSelect: () => set('lead') },
          { id: 'approvals-user', label: t('Me'), checked: !apart && now === 'user', onSelect: () => set('user') },
        ],
      });
    }
    // On an agent's node: where its questions and permission requests go (the research's way, its lead, or the user).
    if (n && (n.type === 'aspect' || n.type === 'experiment')) {
      // The same as the research's is no setting of its own.
      const set = (v: AsksTo) => void call('research:save', { researchId, doc: { ...doc, nodes: doc.nodes.map((x) => (x.id === n.id ? { ...x, asks: v === asksTo(doc) ? undefined : v } : x)), updatedAt: new Date().toISOString() } }).catch((err) => setError(errorText(err)));
      const mine = asksTo(doc, n);
      items.push({
        id: 'asks',
        label: t('Questions and requests go to'),
        items: [
          { id: 'asks-tree', label: t('Up the team'), checked: mine === 'tree', onSelect: () => set('tree') },
          { id: 'asks-lead', label: t('The team lead'), checked: mine === 'lead', onSelect: () => set('lead') },
          { id: 'asks-user', label: t('Me'), checked: mine === 'user', onSelect: () => set('user') },
        ],
      });
    }
    if (task || n) items.push('-');
    if (task && n) {
      const busyTask = task.status === 'running' || task.status === 'starting' || asking.has(task.taskId);
      items.push({
        id: 'node-release',
        label: t('Release {alias} (keep results)', { alias: task.alias }),
        icon: 'archive',
        disabled: busyTask,
        onSelect: () => setNodeAction({ kind: 'release', node: n, task }),
      });
    }
    if (n) {
      const idleSubtree = (() => {
        if (n.archived) return [];
        const ids = new Set<string>([n.id]);
        let grew = true;
        while (grew) {
          grew = false;
          for (const x of doc.nodes) if (x.parent && ids.has(x.parent) && !ids.has(x.id)) (ids.add(x.id), (grew = true));
        }
        return doc.nodes
          .filter((x) => ids.has(x.id) && x.taskId && x.taskId !== doc.leadTaskId)
          .filter((x) => {
            const tk = taskOf(x.taskId);
            return tk && tk.status !== 'running' && tk.status !== 'starting' && !asking.has(tk.taskId);
          })
          .map((x) => x.id);
      })();
      items.push({
        id: 'node-archive',
        label: n.archived ? t('Restore to graph') : t('Archive branch'),
        icon: 'archive',
        onSelect: () => {
          if (!n.archived && idleSubtree.length > 0) {
            setNodeAction({ kind: 'archive', node: n, task, idleSubtreeIds: idleSubtree });
            return;
          }
          void call('research:save', {
            researchId,
            doc: {
              ...doc,
              nodes: doc.nodes.map((x) => (x.id === n.id ? { ...x, archived: n.archived ? undefined : true } : x)),
              updatedAt: new Date().toISOString(),
            },
          }).catch((err) => setError(errorText(err)));
        },
      });
    }
    if (task) {
      items.push({
        id: 'node-out',
        label: t('Move {alias} to sidebar', { alias: task.alias }),
        onSelect: () =>
          void call('research:save', {
            researchId,
            doc: {
              ...(n
                ? { ...doc, nodes: doc.nodes.map((x) => (x.id === n.id ? { ...x, taskId: undefined, session: undefined } : x)) }
                : { ...doc, leadTaskId: undefined, leadSession: undefined }),
              updatedAt: new Date().toISOString(),
            },
          }).catch((err) => setError(errorText(err))),
      });
    }
    if (n) {
      items.push({
        id: 'node-delete',
        label: t('Delete'),
        icon: 'trash',
        danger: true,
        onSelect: () => setNodeAction({ kind: 'delete', node: n, task }),
      });
    }
    if (items.length) menu.open(menuAt(e, items, 'research-node-menu'));
  };
  const ringFresh = () => {
    setOpened((o) => new Set([...o, ...exps.filter((e) => fresh.has(e.id)).map((e) => e.parent!)]));
    setSel([...fresh]);
    setLook((l) => ({ ids: [...fresh], n: l.n + 1 }));
    setLooked((l) => new Set([...l, ...fresh]));
  };

  const ctx: Ctx = { snapshot, research: researchId, doc, notes, statusOf, taskOf, select: (id) => setSel(id ? [id] : []), onOpenAgent, setError };
  /** A double-click opens the node's agent (a method's is its aspect's); with none yet, it just selects the node. */
  const openNode = (n?: ResearchNode) => {
    // The goal (no node) is the lead's.
    const id = !n ? doc.leadTaskId : n.type === 'method' ? aspectOf(doc, n)?.taskId : n.taskId;
    if (id && taskOf(id)) onOpenAgent(id);
    else setSel(n ? [n.id] : []);
  };
  // Whom the column's conversation is with: whom the box would write to (the agent over the selection).
  const chatRoute = routeFor(doc, selected);
  const chatTask = chatRoute.kind === 'experiment' ? taskOf(chatRoute.node.taskId) : chatRoute.kind === 'aspect' ? taskOf(chatRoute.aspect.taskId) : taskOf(doc.leadTaskId);
  const chatUnread = !!chatTask?.unread;
  const teamTaskIds = new Set(taskIdsOf(doc));
  const pendingAttention = snapshot.attention
    .filter((a) => a.state === 'open' && a.kind !== 'completion' && teamTaskIds.has(a.taskId))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const RTOOLS: Record<string, { label: string; icon: 'grid' | 'chat' | 'approve' | 'folder'; testId?: string }> = {
    view: { label: t('Node view'), icon: 'grid', testId: 'research-tab-view' },
    chat: { label: chatTask ? t('Chat · {alias}', { alias: chatTask.alias }) : t('Chat'), icon: 'chat', testId: 'research-tab-chat' },
    approvals: { label: t('Approvals'), icon: 'approve', testId: 'research-tab-approvals' },
    files: { label: t('Files'), icon: 'folder' },
  };
  const rtabs: SideTabSpec[] = rtabKeys.map((k) => {
    if (k.startsWith('file:')) return { key: k, label: k.slice(5).split('/').pop() ?? k, icon: 'file' as const, title: k.slice(5) };
    const tool = RTOOLS[k];
    return {
      key: k,
      label: tool.label,
      icon: tool.icon,
      ...(tool.testId ? { testId: tool.testId } : {}),
      ...(k === 'approvals' && (pendingAttention.length || approvals.length) ? { count: pendingAttention.length || approvals.length } : {}),
      ...(k === 'approvals' && pendingAttention.length && rActive !== 'approvals' ? { mark: 'fresh' as const } : {}),
      ...(k === 'chat' && chatTask && ['running', 'starting'].includes(chatTask.status) ? { mark: 'running' as const } : k === 'chat' && chatUnread && rActive !== 'chat' ? { mark: 'fresh' as const } : {}),
    };
  });
  const tabs = (
    <SideTabs
      tabs={rtabs}
      active={rActive}
      onSelect={(k) => (k.startsWith('file:') ? openFile(k.slice(5)) : openRtab(k))}
      onClose={closeRtab}
      choices={(['view', 'chat', 'approvals', 'files'] as const).filter((k) => !rtabKeys.includes(k)).map((k) => ({ id: k, label: RTOOLS[k].label, icon: RTOOLS[k].icon }))}
      onAdd={(id) => openRtab(id)}
      onQuickOpen={() => setQuick(true)}
    />
  );
  const rframe = { width: shownW, maximized: panelMax, onToggleMax: () => setPanelMax(!panelMax), onClose: () => (setPanel(false), setPanelMax(false)) };
  const sidePanel = !panel ? null : rside === 'files' ? (
    <ChangesPanel
      task={scope}
      turn={{ which: 'current', files: [] }}
      session={[]}
      filter={rfilter}
      onFilter={setRfilter}
      filters={['all', 'git']}
      onOpen={(p, line) => openFile(p, { line, diff: true })}
      onOpenFile={(p) => openFile(p)}
      current={rpreview?.path}
      frame={{ ...rframe, tabs }}
    />
  ) : rside === 'file' && rpreview ? (
    <FilePreviewPanel
      key={rpreview.path}
      task={scope}
      path={rpreview.path}
      line={rpreview.line}
      nonce={rpreview.nonce}
      transcript={[]}
      width={shownW}
      maximized={panelMax}
      onToggleMax={rframe.onToggleMax}
      onClose={rframe.onClose}
      gitDiff={!!rpreview.git}
      showDiff={!!rpreview.diff}
      onToggleDiff={(on) => setRpreview((p) => (p ? { ...p, diff: on } : p))}
      onPick={(p) => openFile(p)}
      strip={tabs}
    />
  ) : (
    <SidePanel
      tabs={tabs}
      title={tab === 'approvals' ? t('Approvals') : selected.length > 1 ? t('{n} selected', { n: selected.length }) : selected[0] ? selected[0].title : doc.title}
      subtitle={
        tab === 'approvals'
          ? selected.length > 0 && approvalScope === 'selection'
            ? selected.length === 1
              ? selected[0].title
              : t('{n} selected', { n: selected.length })
            : t('Full team')
          : levelName(selected)
      }
      label={t('Team details')}
      testId="research-panel"
      frame={{ width: shownW, maximized: panelMax, onToggleMax: () => setPanelMax(!panelMax), onClose: () => (setPanel(false), setPanelMax(false)) }}
    >
      <div className="research-side">
        <ErrorBoundary compact resetKey={`${researchId}:${tab}:${selected.map((n) => n.id).join(',')}`}>
          {tab === 'chat' ? (
            <AgentChat
              ctx={ctx}
              task={chatTask}
              none={chatRoute.kind === 'lead' ? t('No team lead yet: what you say below starts one; lay the team out with it step by step.') : t('No agent yet: the first thing you say to it below starts one.')}
              onOpenApprovals={() => openRtab('approvals')}
            />
          ) : tab === 'approvals' ? (
            <ApprovalsPanel
              doc={doc}
              snapshot={snapshot}
              selected={selected}
              scope={selected.length ? approvalScope : 'all'}
              onScope={setApprovalScope}
              pending={pendingAttention}
              records={approvals}
              onSelectNode={(id) => {
                setSel([id]);
                openRtab('view');
              }}
              onOpenAgent={onOpenAgent}
              onRefresh={reloadApprovals}
            />
          ) : selected.length > 1 ? (
            <MultiPanel ctx={ctx} nodes={selected} />
          ) : (
            <NodeView
              ctx={ctx}
              node={selected[0]}
              onToggleArchive={(n) =>
                void call('research:save', {
                  researchId,
                  doc: { ...doc, nodes: doc.nodes.map((x) => (x.id === n.id ? { ...x, archived: n.archived ? undefined : true } : x)), updatedAt: new Date().toISOString() },
                }).catch((err) => setError(errorText(err)))
              }
            />
          )}
        </ErrorBoundary>
      </div>
    </SidePanel>
  );

  // A file named in a node's view or a conversation opens in the side column, beside View and Chat.
  const previewCtx = { preview: (p: string, opts?: { line?: number }) => openFile(p, opts) };
  return (
    <PreviewContext.Provider value={previewCtx}>
    {quick ? <QuickOpen task={scope} onClose={() => setQuick(false)} onPick={(p) => openFile(p)} /> : null}
    <div className="research" ref={rootRef} data-testid="research" style={{ ['--research-color' as string]: researchColor(summary ?? { id: researchId }) }}>
      <header className="stage-head drag research-head">
        <div className="research-title">
          <h1 className="truncate">{doc.title}</h1>
          <div className="research-goal truncate" title={doc.goal}>
            {doc.goal}
          </div>
        </div>
        <div className="research-progress" title={t('{a} running · {b} work · {c} do not work', { a: count('running'), b: count('pass'), c: count('fail') + count('error') })} data-testid="research-progress">
          <span>{t('{n} experiments', { n: exps.length })}</span>
          <span className="research-bar">
            {(['pass', 'unclear', 'running', 'fail', 'error'] as const).map((s) => (count(s) ? <i key={s} className={`st-${s}`} style={{ width: `${(count(s) / exps.length) * 100}%` }} /> : null))}
          </span>
          <span className="muted">{t('{n} work', { n: count('pass') })}</span>
        </div>
        {/* What is going on, at a glance; a click rings those nodes in the graph. */}
        {runningTasks.length || waitingTasks.length || fresh.size || UI.header?.some((h) => statText(doc, undefined, h)) ? (
          <div className="research-now" data-testid="research-now">
            {(UI.header ?? []).map((h, i) =>
              statText(doc, undefined, h) ? (
                <span key={i} className="research-chip total" data-testid="research-total">
                  {statText(doc, undefined, h)}
                </span>
              ) : null,
            )}
            {runningTasks.length ? (
              <button className="research-chip run" onClick={() => ring(runningTasks)} data-testid="research-now-running">
                <i className="rg-dot st-running" /> {t('{n} running', { n: runningTasks.length })}
              </button>
            ) : null}
            {waitingTasks.length ? (
              <button
                className="research-chip wait"
                onClick={() => {
                  ring(waitingTasks);
                  setApprovalScope('all');
                  openRtab('approvals');
                }}
                title={t('Open unified pending approvals for this team')}
                data-testid="research-now-waiting"
              >
                ⚑ {t('{n} waiting on you', { n: waitingTasks.length })}
              </button>
            ) : null}
            {fresh.size ? (
              <button className="research-chip new" onClick={ringFresh} title={t('Results recorded since you last had this team open')} data-testid="research-now-new">
                <i className="rg-fresh-dot" /> {fresh.size === 1 ? t('1 new result') : t('{n} new results', { n: fresh.size })}
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="stage-actions">
          <button
            className={`btn btn-sm btn-ghost rs-approvals-btn${pendingAttention.length ? ' has-pending' : ''}`}
            onClick={() => {
              setApprovalScope('all');
              openRtab('approvals');
            }}
            title={pendingAttention.length ? t('Review and approve {n} pending team requests', { n: pendingAttention.length }) : t('View team approval log')}
            data-testid="research-approvals-open"
          >
            <Icon name="approve" size={13} /> {t('Approvals')}
            {pendingAttention.length ? (
              <span className="rs-pending-pill" data-testid="research-pending-count">
                ⚑ {pendingAttention.length}
              </span>
            ) : approvals.length ? (
              ` (${approvals.length})`
            ) : null}
          </button>
          <button
            className="btn btn-sm btn-ghost"
            onClick={() => setCleanupOpen(true)}
            title={t('Clean up finished agents and free disk space while keeping results')}
            data-testid="research-cleanup-open"
          >
            <Icon name="archive" size={13} /> {t('Clean up')}
          </button>
          {panel ? null : (
            <button className="btn" onClick={() => openRtab(rActive ?? 'view')} data-testid="research-panel-open">
              {t('Details')}
            </button>
          )}
        </div>
      </header>
      {error ? <div className="error-text pad">{error}</div> : null}
      {cleanupOpen ? (
        <CleanupModal
          researchId={researchId}
          onClose={() => setCleanupOpen(false)}
          onDone={() => {
            void call('research:get', { researchId }).then((d) => d && setDoc(d)).catch(() => {});
          }}
        />
      ) : null}
      {nodeAction ? (
        <NodeActionModal
          researchId={researchId}
          doc={doc}
          action={nodeAction}
          onClose={() => setNodeAction(null)}
          onDone={() => {
            setNodeAction(null);
            if (nodeAction.kind === 'delete') setSel((s) => s.filter((id) => id !== nodeAction.node.id));
            void call('research:get', { researchId }).then((d) => d && setDoc(d)).catch(() => {});
          }}
        />
      ) : null}
      {/* The graph fills the page; the box floats on it at the bottom, as on an agent's page (no band of its own). */}
      {panelMax ? sidePanel : null}
      <div className="research-stage" hidden={panelMax}>
      <Graph
        doc={doc}
        depth={depth}
        setDepth={setDepth}
        openNode={openNode}
        opened={opened}
        toggleOpen={(id) => setOpened((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; })}
        sel={sel}
        select={select}
        statusOf={statusOf}
        taskOf={taskOf}
        snapshot={snapshot}
        active={active}
        fresh={fresh}
        onMenu={nodeMenu}
        look={look}
        showArchived={showArchived}
        setShowArchived={setShowArchived}
      />
      {menu.element}
      <ResearchComposer ctx={ctx} selected={selected} onClear={() => setSel([])} onSent={() => (setPanel(true), setTab('chat'))} />
      </div>
      {sidePanel && !panelMax
        ? side
          ? createPortal(
              <>
                <PanelResizer width={shownW} room={0} onChange={(w) => setPanelW(Math.min(w, maxPanel))} reset={PANEL_W} min={320} />
                {sidePanel}
              </>,
              side,
            )
          : sidePanel
        : null}
    </div>
    </PreviewContext.Provider>
  );
}

interface Ctx {
  snapshot: WorkspaceSnapshot;
  /** The research's id. */
  research: string;
  doc: ResearchDoc;
  notes: ResearchNotes;
  statusOf: (n: ResearchNode) => ResearchStatus;
  taskOf: (id?: string) => Task | undefined;
  select: (id: string | null) => void;
  onOpenAgent: (taskId: string) => void;
  setError: (e: string) => void;
}

function levelName(sel: ResearchNode[]): string {
  if (sel.length > 1) return t('Several nodes');
  const n = sel[0];
  if (!n) return t('Goal');
  return n.type === 'aspect' && n.combos ? t('Across aspects') : levelLabel(n.type);
}

// ------------------------------------------------------------------ graph

function Graph({
  doc,
  depth,
  setDepth,
  openNode,
  opened,
  toggleOpen,
  sel,
  select,
  statusOf,
  taskOf,
  snapshot,
  active,
  fresh,
  onMenu,
  look,
  showArchived,
  setShowArchived,
}: {
  doc: ResearchDoc;
  depth: GraphDepth;
  setDepth: (d: GraphDepth) => void;
  openNode: (n?: ResearchNode) => void;
  opened: Set<string>;
  toggleOpen: (id: string) => void;
  sel: string[];
  select: (id: string, add: boolean) => void;
  statusOf: (n: ResearchNode) => ResearchStatus;
  taskOf: (id?: string) => Task | undefined;
  snapshot: WorkspaceSnapshot;
  /** Nodes with an agent at work or waiting on the user, and their ancestors: always unfolded. */
  active: ReadonlySet<string>;
  /** Experiments with a result the user has not looked at. */
  fresh: ReadonlySet<string>;
  onMenu: (e: ReactMouseEvent, n?: ResearchNode) => void;
  /** Nodes to bring into view (each new `n` pans once). */
  look: { ids: string[]; n: number };
  showArchived: boolean;
  setShowArchived: (v: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [only, setOnly] = useState(false);
  const archivedCount = doc.nodes.filter((n) => n.archived).length;
  const activeKey = [...active].sort().join(',');
  const L = useMemo(() => layoutGraph(doc, depth, opened, { active, only, hideArchived: !showArchived }), [doc, depth, opened, activeKey, only, showArchived]);
  const [view, setView] = useState({ x: 24, y: 60, k: 1 });
  const [legend, setLegend] = useState(false);
  const fitted = useRef('');
  const fit = () => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    const w = L.width + 60, h = L.height + 90;
    // Room left above the box floating at the bottom.
    const below = box.current?.parentElement?.querySelector('.research-composer')?.getBoundingClientRect().height ?? 0;
    // Never below a readable size: a tree too big for the page is panned (and zoomed out by hand), not shrunk unreadable.
    const k = Math.min(1.1, Math.max(0.75, Math.min(r.width / w, h > (r.height - 40 - below) * 1.6 ? Infinity : (r.height - 40 - below) / h)));
    setView({ x: 24, y: 60, k });
  };
  // Fit when the graph's shape changes level, not on every edit (the view stays where the user put it).
  useLayoutEffect(() => {
    if (fitted.current !== `${depth}:${only}:${showArchived}`) {
      fitted.current = `${depth}:${only}:${showArchived}`;
      fit();
    }
  });
  // Asked to look at some nodes: pan so they sit in the room above the box (their middle at the middle).
  useEffect(() => {
    if (!look.n) return;
    const r = box.current?.getBoundingClientRect();
    const its = look.ids.map((id) => L.at.get(id)).filter((x): x is GraphItem => !!x);
    if (!r || !its.length) return;
    const below = box.current?.parentElement?.querySelector('.research-composer')?.getBoundingClientRect().height ?? 0;
    setView((v) => {
      const x0 = Math.min(...its.map((i) => i.x)), x1 = Math.max(...its.map((i) => i.x)) + GRAPH.nodeW;
      const y0 = Math.min(...its.map((i) => i.y)), y1 = Math.max(...its.map((i) => i.y)) + GRAPH.nodeH;
      return { k: v.k, x: r.width / 2 - ((x0 + x1) / 2) * v.k, y: (r.height - below) / 2 - ((y0 + y1) / 2) * v.k };
    });
  }, [look.n]);
  const zoom = (f: number, cx?: number, cy?: number) =>
    setView((v) => {
      const r = box.current!.getBoundingClientRect();
      const x0 = cx ?? r.width / 2, y0 = cy ?? r.height / 2;
      const k = Math.min(2, Math.max(0.25, v.k * f));
      const g = k / v.k;
      return { k, x: x0 - (x0 - v.x) * g, y: y0 - (y0 - v.y) * g };
    });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      // Pinch (ctrl+wheel) and the wheel zoom; a trackpad's two-finger scroll pans.
      if (e.ctrlKey || Math.abs(e.deltaY) > 40 && !e.deltaX) zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top);
      else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });
  const pan = (e: ReactPointerEvent) => {
    if ((e.target as Element).closest('.rg-node,.research-tools')) return;
    const sx = e.clientX, sy = e.clientY, o = view;
    box.current!.classList.add('panning');
    const move = (ev: PointerEvent) => setView({ ...o, x: o.x + ev.clientX - sx, y: o.y + ev.clientY - sy });
    const up = () => {
      box.current?.classList.remove('panning');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const { nodeW: W, nodeH: H } = GRAPH;
  const edges: ReactNode[] = [];
  for (const it of L.items)
    for (const k of it.children) {
      const a = { x: it.x + W, y: it.y + H / 2 }, b = { x: k.x, y: k.y + H / 2 }, mx = (a.x + b.x) / 2;
      const idea = k.node && statusOf(k.node) === 'idea';
      edges.push(<path key={`${it.id}>${k.id}`} className={`rg-edge${idea ? ' idea' : ''}`} d={`M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}`} />);
    }
  const cross: ReactNode[] = [];
  for (const it of L.items)
    if (it.node?.type === 'method')
      for (const l of it.node.links ?? []) {
        const src = L.at.get(l.from);
        if (!src) continue;
        const lit = sel.includes(it.node.id) || sel.includes(l.from);
        const down = it.y > src.y;
        const p1 = { x: src.x + W / 2, y: down ? src.y + H : src.y }, p2 = { x: it.x + W / 2, y: down ? it.y : it.y + H };
        const cx = Math.max(p1.x, p2.x) + 96;
        cross.push(
          <g key={`${l.from}~${it.id}`} className={`rg-link ${l.kind}${lit ? ' lit' : ''}`}>
            <path d={`M${p1.x},${p1.y} C${cx},${p1.y} ${cx},${p2.y} ${p2.x},${p2.y}`}>
              <title>{l.note ? `${t(LINK_LABEL[l.kind])}: ${l.note}` : t(LINK_LABEL[l.kind])}</title>
            </path>
            {lit ? (
              <g transform={`translate(${cx - 10},${(p1.y + p2.y) / 2})`}>
                <rect x={-4} y={-11} width={t(LINK_LABEL[l.kind]).length * 7 + 14} height={16} rx={8} className="rg-link-tag" />
                <text x={3} y={1}>
                  {t(LINK_LABEL[l.kind])}
                </text>
              </g>
            ) : null}
          </g>,
        );
      }

  return (
    <div className="research-canvas" ref={box} onPointerDown={pan} data-testid="research-canvas">
      <div className="research-tools">
        <div className="seg" role="group" aria-label={t('Show down to')}>
          <span className="seg-label">{t('Show down to')}</span>
          {(
            [
              ['aspect', levelPlural('aspect')],
              ['method', levelPlural('method')],
              ['experiment', levelPlural('experiment')],
            ] as const
          ).map(([d, l]) => (
            <button key={d} className={depth === d ? 'on' : ''} aria-pressed={depth === d} onClick={() => setDepth(d)} data-testid={`research-depth-${d}`}>
              {l}
            </button>
          ))}
        </div>
        <button className={`btn btn-sm btn-ghost research-only${only ? ' on' : ''}`} onClick={() => setOnly(!only)} aria-pressed={only} title={t('Show only what has an agent at work or waiting on you')} data-testid="research-only">
          {t('In progress only')}
        </button>
        {archivedCount > 0 ? (
          <button
            className={`btn btn-sm btn-ghost research-only${showArchived ? ' on' : ''}`}
            onClick={() => setShowArchived(!showArchived)}
            aria-pressed={showArchived}
            title={showArchived ? t('Hide archived nodes') : t('Show archived nodes')}
            data-testid="research-archived-toggle"
          >
            <Icon name="archive" size={12} /> {t('Archived ({n})', { n: archivedCount })}
          </button>
        ) : null}
        <div className="research-zoom">
          <button className="icon-btn" onClick={() => zoom(1.2)} aria-label={t('Zoom in')} title={t('Zoom in')}>
            +
          </button>
          <button className="icon-btn" onClick={() => zoom(1 / 1.2)} aria-label={t('Zoom out')} title={t('Zoom out')}>
            −
          </button>
          <button className="icon-btn" onClick={fit} aria-label={t('Fit')} title={t('Fit')} data-testid="research-fit">
            <Icon name="expand" size={12} />
          </button>
          <button className={`btn btn-sm btn-ghost${legend ? ' on' : ''}`} onClick={() => setLegend(!legend)} aria-expanded={legend} data-testid="research-legend-toggle">
            {t('Legend')}
          </button>
        </div>
      </div>
      <svg className="research-svg">
        <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
          {edges}
          {/* Under the nodes, so they never cover a title or a number; a selected method's own links come forward. */}
          <g className={`rg-links${sel.length ? ' has-sel' : ''}`}>{cross}</g>
          {L.items.map((it) => (
            <GraphNode key={it.id} it={it} doc={doc} sel={sel} select={select} toggleOpen={toggleOpen} openNode={openNode} statusOf={statusOf} taskOf={taskOf} snapshot={snapshot} fresh={fresh} onMenu={onMenu} />
          ))}
        </g>
      </svg>
      {legend ? (
      <div className="research-legend" data-testid="research-legend">
        {(['running', 'pass', 'fail', 'unclear', 'idea'] as const).map((s) => (
          <span key={s}>
            <i className={`rg-dot st-${s}`} /> {statusName(s)}
          </span>
        ))}
        <span className="lk combine">┅ {t('Combined')}</span>
        <span className="lk mutate">┅ {t('Mutated')}</span>
        <span className="lk borrow">┈ {t('Borrows')}</span>
        <span className="lk finding">◆ {t('Finding')}</span>
        <span className="lk-how">{t('Click: talk to its agent · ⇧-click: several · double-click: open its conversation')}</span>
      </div>
      ) : null}
      {only && !active.size ? <div className="research-hint">{t('Nothing in progress right now.')}</div> : null}
      {!childrenOf(doc, null).length ? <div className="research-hint">{t('Ask below to add the aspects that may move the result: data, model, training…')}</div> : null}
    </div>
  );
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Clipped to a width: a CJK character counts as two. */
const clipW = (s: string, units: number) => {
  let w = 0;
  for (let i = 0; i < s.length; i++) {
    w += s.charCodeAt(i) > 0x2e7f ? 2 : 1;
    if (w > units) return `${s.slice(0, Math.max(0, i - 1))}…`;
  }
  return s;
};
/** Short names of what the health checks find (shared/research-health.ts). */
const HEALTH_LABEL: Record<HealthKind, string> = { exited: 'CLI ended', gone: 'process gone', stalled: 'quiet a long time', waiting: 'waiting too long', failed: 'stopped on an error', blocked: 'waiting for the app' };

const sinceText = (iso?: string) => {
  const m = iso ? Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000)) : 0;
  return m < 1 ? '' : m < 60 ? t('{n} min', { n: m }) : t('{n} h', { n: (m / 60).toFixed(1) });
};

function GraphNode({ it, doc, sel, select, toggleOpen, openNode, statusOf, taskOf, snapshot, fresh, onMenu }: { it: GraphItem; doc: ResearchDoc; sel: string[]; select: (id: string, add: boolean) => void; toggleOpen: (id: string) => void; openNode: (n?: ResearchNode) => void; statusOf: (n: ResearchNode) => ResearchStatus; taskOf: (id?: string) => Task | undefined; snapshot: WorkspaceSnapshot; fresh: ReadonlySet<string>; onMenu: (e: ReactMouseEvent, n?: ResearchNode) => void }) {
  const { nodeW: W, nodeH: H } = GRAPH;
  const lead = taskOf(doc.leadTaskId);
  const leadCli = lead && lead.provider !== 'mock' ? lead.provider : undefined;
  const waiting = (taskId?: string) => (taskId ? snapshot.attention.filter((a) => a.taskId === taskId && a.state === 'open' && a.kind !== 'completion').length : 0);
  /** What an agent is up to, as far as the user cares: waiting on them, or running (for how long); else nothing. */
  const doing = (task?: Task): string => {
    if (!task) return '';
    const h = snapshot.researchHealth?.[task.taskId];
    if (h) return `${task.alias} · ${t(HEALTH_LABEL[h.kind])}`;
    if (waiting(task.taskId)) return `${task.alias} · ${t('waiting on you')}`;
    if (task.status === 'running' || task.status === 'starting') return [task.alias, t('running'), sinceText(task.statusSince)].filter(Boolean).join(' · ');
    return '';
  };
  /** The node's second line as the research's settings say (when they do), from its built-in pieces and its results. */
  const custom = (n: ResearchNode, pieces: { agent?: string; tally?: string; findings?: number }): string | null => {
    const fields: UiNodeField[] | undefined = UI.node?.[n.type];
    if (!fields) return null;
    return fields
      .map((f) => (f === 'takeaway' ? (n.takeaway ?? '') : f === 'agent' ? (pieces.agent ?? '') : f === 'tally' ? (pieces.tally ?? '') : f === 'findings' ? (pieces.findings ? `◆${pieces.findings}` : '') : statText(doc, n, f)))
      .filter(Boolean)
      .join(' · ');
  };
  /** A result not looked at yet: on the node itself, or under it when nothing is drawn below it. */
  const under = (id: string): string[] => doc.nodes.filter((x) => x.parent === id).flatMap((x) => [x.id, ...under(x.id)]);
  const isFresh = it.kind === 'runs' ? it.runs!.some((e) => fresh.has(e.id)) : it.node ? fresh.has(it.node.id) || (!it.children.length && under(it.node.id).some((id) => fresh.has(id))) : false;
  const freshDot = isFresh ? <circle cx={W - 1} cy={H - 1} r={4.5} className="rg-fresh" /> : null;
  const at = `translate(${it.x},${it.y})`;
  /** An agent set apart from its research (its questions and requests go elsewhere): a small round mark at its top left. */
  const apart = (n: ResearchNode) =>
    n.asks && n.asks !== asksTo(doc) ? (
      <g transform="translate(3,3)" className={`rg-asks to-${n.asks}`} data-testid="research-asks">
        <title>{n.asks === 'user' ? t('Its questions and requests come to you') : n.asks === 'lead' ? t('Its questions and requests go to the team lead') : t('Its questions and requests go up the team')}</title>
        <circle r={9} />
        <svg x={-6} y={-6} width={12} height={12} viewBox="0 0 24 24">
          <path d={iconPath('approve')} />
        </svg>
      </g>
    ) : null;
  /** A problem the health checks found with its agent (it failed, stalled, waits too long…): a red mark at its bottom left. */
  const ailing = (taskId?: string) => {
    const h = taskId ? snapshot.researchHealth?.[taskId] : undefined;
    return h ? (
      <g transform={`translate(3,${H - 3})`} className="rg-health" data-testid="research-health" data-kind={h.kind}>
        <title>{`${t(HEALTH_LABEL[h.kind])}: ${h.detail}`}</title>
        <circle r={7} />
        <text y={4}>!</text>
      </g>
    ) : null;
  };
  const badge = (n: number) =>
    n ? (
      <g transform={`translate(${W - 6},-6)`} className="rg-badge">
        <circle r={9} />
        <text y={4}>{n}</text>
      </g>
    ) : null;
  if (it.kind === 'goal')
    return (
      <g className={`rg-node goal${sel.length ? '' : ' sel'}`} transform={at} onClick={() => select('', false)} onDoubleClick={() => openNode()} onContextMenu={(e) => onMenu(e)} data-testid="research-node" data-kind="goal">
        <rect className="box" width={W} height={H} rx={10} />
        <text x={12} y={22} className="t1 inv">
          {clip(doc.title, 16)}
        </text>
        {leadCli ? (
          <g className="rg-cli">
            <title>{PROVIDER_LABEL[leadCli]}</title>
            <circle cx={19} cy={37} r={8} fill="#fff" />
            <g transform="translate(13.5,31.5)">
              <ProviderIcon provider={leadCli} size={11} />
            </g>
          </g>
        ) : null}
        <text x={leadCli ? 32 : 12} y={41} className="t2 inv">
          {lead ? `${leadCli ? '' : '◇ '}${lead.alias} · ${t('team lead')}` : t('Which aspects move the result?')}
        </text>
      </g>
    );
  if (it.kind === 'runs') {
    const runs = it.runs!;
    const method = doc.nodes.find((n) => `runs:${n.id}` === it.id)!;
    const best = bestExperiment(doc, method);
    const metric = aspectOf(doc, method)?.metric;
    const found = runs.reduce((s, e) => s + (e.findings?.length ?? 0), 0);
    const running = runs.filter((e) => statusOf(e) === 'running').length;
    return (
      <g className="rg-node runs" transform={at} onClick={() => toggleOpen(method.id)} data-testid="research-node" data-kind="runs">
        <rect className="box" width={W} height={H} rx={10} />
        <text x={12} y={21} className="t1">
          {runs.length === 1 ? t('1 experiment') : t('{n} experiments', { n: runs.length })}
        </text>
        {best ? (
          <text x={W - 10} y={21} className="t-val pass" textAnchor="end">
            {t('best {v}', { v: formatValue(metric, best.value) })}
          </text>
        ) : null}
        {runs.slice(0, 9).map((e, i) => (
          <circle key={e.id} cx={16 + i * 11} cy={38} r={4} className={`st-${statusOf(e)}`} />
        ))}
        <text x={W - 10} y={41} className={running ? 't2 run' : found ? 't-find' : 't-more'} textAnchor="end">
          {running ? t('{n} running', { n: running }) : found ? `◆ ${found}` : t('Show ›')}
        </text>
        {badge(runs.reduce((s, e) => s + waiting(e.taskId), 0))}
        {freshDot}
      </g>
    );
  }
  const n = it.node!;
  const st = statusOf(n);
  const isSel = sel.includes(n.id);
  const click = (e: ReactMouseEvent) => select(n.id, e.shiftKey || e.metaKey);
  const dbl = () => openNode(n);
  // Counts of what is under a node (as Arbor's tree shows them): ✓ works · ✗ does not · ≈ unclear · ▸ running.
  const tally = (exps: ResearchNode[]) => {
    const c = (x: ResearchStatus) => exps.filter((e) => statusOf(e) === x).length;
    return [c('pass') ? `✓${c('pass')}` : '', c('fail') + c('error') ? `✗${c('fail') + c('error')}` : '', c('unclear') ? `≈${c('unclear')}` : '', c('running') ? `▸${c('running')}` : ''].filter(Boolean).join(' ');
  };
  const pct = (g: number | null) => (g == null ? '' : `${g >= 0 ? '+' : ''}${(g * 100).toFixed(Math.abs(g) < 0.1 ? 1 : 0)}%`);
  const tip = (lines: Array<string | false | undefined | null>) => <title>{lines.filter(Boolean).join('\n')}</title>;
  if (n.type === 'aspect') {
    const methods = childrenOf(doc, n.id);
    const agent = taskOf(n.taskId);
    const exps = experimentsUnder(doc, n);
    const bestG = Math.max(-Infinity, ...exps.filter((e) => statusOf(e) === 'pass').map((e) => gain(n.metric, e.value) ?? -Infinity));
    const own = custom(n, { agent: agent?.alias, tally: tally(exps), findings: exps.reduce((a, e) => a + (e.findings?.length ?? 0), 0) });
    /** The CLI its agent works on: one team mixes them. */
    const cli = agent && agent.provider !== 'mock' ? agent.provider : n.provider;
    return (
      <g className={`rg-node aspect${n.combos ? ' combos' : ''}${n.archived ? ' archived' : ''}${isSel ? ' sel' : ''}${waiting(n.taskId) ? ' waiting' : ''}`} transform={at} onClick={click} onDoubleClick={dbl} onContextMenu={(e) => onMenu(e, n)} data-testid="research-node" data-kind="aspect" data-title={n.title}>
        {tip([n.title, n.takeaway, n.metric ? `${n.metric.name} (${n.metric.higherIsBetter ? '↑' : '↓'})` : t('judged by hand'), agent ? `${agent.alias} · ${t(AGENT_STATUS[agent.status])}` : t('no agent yet'), tally(exps)])}
        <rect className="box" width={W} height={H} rx={10} />
        {cli ? (
          <g transform="translate(12,11)" className="rg-cli">
            <title>{PROVIDER_LABEL[cli]}</title>
            <ProviderIcon provider={cli} size={13} />
          </g>
        ) : null}
        <text x={cli ? 30 : 12} y={22} className="t1 strong">
          {clip(n.title, cli ? 12 : 13)}
        </text>
        <text x={W - 10} y={22} className={`t2${bestG > -Infinity ? ' gain' : ''}`} textAnchor="end">
          {bestG > -Infinity ? pct(bestG) : methods.length === 1 ? t('1 method') : t('{n} methods', { n: methods.length })}
        </text>
        <text x={12} y={41} className="t2">
          {doing(agent) ? clipW(doing(agent), 34) : own != null ? clipW(own, 34) : n.takeaway ? clipW(n.takeaway, 34) : clip(`${agent ? agent.alias : t('no agent yet')} · ${n.metric ? n.metric.name : t('judged by hand')}`, 22)}
        </text>
        {doing(agent) || own != null || n.takeaway ? null : (
          <text x={W - 10} y={41} className="t2 tally" textAnchor="end">
            {tally(exps)}
          </text>
        )}
        {badge(waiting(n.taskId))}
        {apart(n)}
        {ailing(n.taskId)}
        {freshDot}
      </g>
    );
  }
  const metric = aspectOf(doc, n)?.metric;
  if (n.type === 'method') {
    const best = bestExperiment(doc, n);
    const link = n.links?.[0];
    const exps = childrenOf(doc, n.id);
    const found = exps.reduce((s, e) => s + (e.findings?.length ?? 0), 0);
    const g = best && statusOf(best) !== 'fail' ? gain(metric, best.value) : null;
    const lastFinding = exps.flatMap((e) => e.findings ?? []).at(-1);
    const own = custom(n, { agent: taskOf(aspectOf(doc, n)?.taskId)?.alias, tally: tally(exps), findings: found });
    return (
      <g className={`rg-node method ns-${st}${n.archived ? ' archived' : ''}${isSel ? ' sel' : ''}`} transform={at} onClick={click} onDoubleClick={dbl} onContextMenu={(e) => onMenu(e, n)} data-testid="research-node" data-kind="method" data-title={n.title}>
        {tip([n.title, n.takeaway, statusName(st), best ? `${t('best {v} ({name})', { v: formatValue(metric, best.value), name: best.title })}${g != null ? ` · ${pct(g)}` : ''}` : '', link ? `${t(LINK_LABEL[link.kind])}: ${doc.nodes.find((x) => x.id === link.from)?.title ?? ''}` : '', lastFinding ? `◆ ${lastFinding.text}` : '', n.design])}
        <rect className="box" width={W} height={H} rx={10} />
        <circle cx={14} cy={17} r={4.8} className={`st-${st}`} />
        <text x={25} y={21} className="t1">
          {clip(n.title, 13)}
        </text>
        <text x={W - 10} y={21} className={`t-val ${st}`} textAnchor="end">
          {best ? formatValue(metric, best.value) : st === 'running' ? '…' : ''}
        </text>
        <text x={12} y={41} className="t2">
          {own != null ? clipW(own, 34) : n.takeaway ? clipW(n.takeaway, 34) : clip(st === 'idea' ? (n.source ?? t('Not tried')) : [link ? t(LINK_LABEL[link.kind]) : '', tally(exps), found ? `◆${found}` : ''].filter(Boolean).join(' · '), 26)}
        </text>
        {freshDot}
        {g != null && !n.takeaway && own == null ? (
          <text x={W - 10} y={41} className={`t2 ${g >= 0 ? 'gain' : 'loss'}`} textAnchor="end">
            {pct(g)}
          </text>
        ) : null}
      </g>
    );
  }
  const agent = taskOf(n.taskId);
  const method = doc.nodes.find((x) => x.id === n.parent);
  const isBest = !!method && bestExperiment(doc, method)?.id === n.id && st === 'pass';
  const g = gain(metric, n.value);
  const spread = n.runs && n.runs.length > 1 ? runStats(n.runs) : undefined;
  const own = custom(n, { agent: agent?.alias, findings: n.findings?.length });
  return (
    <g className={`rg-node experiment ns-${st}${n.archived ? ' archived' : ''}${isSel ? ' sel' : ''}${isBest ? ' best' : ''}${waiting(n.taskId) ? ' waiting' : ''}`} transform={at} onClick={click} onDoubleClick={dbl} onContextMenu={(e) => onMenu(e, n)} data-testid="research-node" data-kind="experiment" data-title={n.title}>
      {tip([`${isBest ? '★ ' : ''}${n.title}`, n.takeaway, statusName(st), n.value != null ? `${formatValue(metric, n.value)}${spread ? ` ± ${formatValue(metric, spread.sd)} (${spread.n})` : ''}${g != null ? ` · ${pct(g)}` : ''}` : '', agent ? `${agent.alias} · ${t(AGENT_STATUS[agent.status])}` : n.retiredAt ? t('Agent released · results kept') : '', n.findings?.at(-1) ? `◆ ${n.findings.at(-1)!.text}` : ''])}
      <rect className="box" width={W} height={H} rx={10} />
      <circle cx={14} cy={17} r={4.8} className={`st-${st}`} />
      <text x={25} y={21} className="t1">
        {isBest ? '★ ' : ''}
        {clip(n.title, isBest ? 12 : 14)}
      </text>
      <text x={W - 10} y={21} className={`t-val ${st}`} textAnchor="end">
        {n.value != null ? `${formatValue(metric, n.value)}${spread ? ` ±${formatValue(metric, spread.sd)}` : ''}` : st === 'running' ? '…' : ''}
      </text>
      <text x={12} y={41} className="t2">
        {doing(agent) ? clipW(doing(agent), 34) : own != null ? clipW(own, 34) : n.takeaway ? clipW(n.takeaway, 34) : agent ? agent.alias : n.retiredAt ? t('Results kept') : st === 'running' ? t('running') : t('no agent')}
      </text>
      {doing(agent) || own != null || n.takeaway ? null : (
        <text x={W - 10} y={41} className={n.findings?.length ? 't-find' : `t2 ${g != null && g >= 0 ? 'gain' : 'loss'}`} textAnchor="end">
          {n.findings?.length ? `◆ ${n.findings.length}` : pct(g)}
        </text>
      )}
      {badge(waiting(n.taskId))}
      {apart(n)}
      {freshDot}
    </g>
  );
}

// ------------------------------------------------------------------ side column: each level its question, to read
// Changes are made by talking (the box below, to the right agent, which has the research tools);
// the column shows where things stand and opens an agent's conversation when its context is wanted.

function Question({ children }: { children: ReactNode }) {
  return <div className="rs-question">{children}</div>;
}

function AgentLine({ ctx, task, role, none }: { ctx: Ctx; task?: Task; role: string; none: string }) {
  if (!task) return <div className="rs-agent none muted">{none}</div>;
  return (
    <div className="rs-agent">
      <Alias alias={task.alias} size="sm" />
      <span className="rs-agent-text">
        <b>{task.alias}</b>
        <small>
          {role} · {PROVIDER_LABEL[task.provider]} · {t(AGENT_STATUS[task.status])}
        </small>
      </span>
      <button className="link small" onClick={() => ctx.onOpenAgent(task.taskId)} data-testid="research-open-agent">
        {t('Open conversation')}
      </button>
    </div>
  );
}

function Findings({ ctx, items }: { ctx: Ctx; items: Array<{ text: string; by?: string; id: string; on?: ResearchNode }> }) {
  if (!items.length) return null;
  return (
    <>
      <div className="rs-sec">{t('Findings')}</div>
      {items.map((f) => (
        <div key={f.id} className="rs-finding">
          {f.text}
          {f.on ? (
            <button className="link small" onClick={() => ctx.select(f.on!.id)}>
              {' '}
              — {f.by ? `${f.by}, ` : ''}
              {f.on.title}
            </button>
          ) : f.by ? (
            <span className="muted"> — {f.by}</span>
          ) : null}
        </div>
      ))}
    </>
  );
}

/** A markdown note kept by the agents, with how fresh it is against the results recorded since. */
/** `of`: the name the note is about; a first heading repeating it is left out (the panel says it already). */
function NoteCard({ title, of, note, behind, empty, testId }: { title: string; of?: string; note?: ResearchNote; behind: number; empty: string; testId: string }) {
  return (
    <div className="rs-note" data-testid={testId}>
      <div className="rs-note-head">
        <span className="rs-note-title">{title}</span>
        {note ? (
          <span className={`rs-note-age${behind ? ' behind' : ''}`}>
            {t('updated {ago}', { ago: timeAgo(note.updatedAt) })}
            {behind ? ` · ${behind === 1 ? t('1 new result since') : t('{n} new results since', { n: behind })}` : ''}
          </span>
        ) : null}
      </div>
      {note ? (
        <div className="rs-note-body">
          <Markdown text={of && note.text.trimStart().startsWith(`# ${of}\n`) ? note.text.trimStart().slice(of.length + 3) : note.text} />
        </div>
      ) : (
        <div className="muted small">{empty}</div>
      )}
    </div>
  );
}


// ------------------------------------------------------------------ a node's view: blocks, from its view file or its level's template

/** What a node's panel shows: who works on it (fixed), then its view (research-views.ts), which agents and people rewrite. */
function NodeView({ ctx, node, onToggleArchive }: { ctx: Ctx; node?: ResearchNode; onToggleArchive?: (n: ResearchNode) => void }) {
  const { doc } = ctx;
  const level = levelOf(node);
  const key = viewKey(node);
  const own = ctx.notes.views?.[key];
  const text = own?.text ?? UI.views?.[level] ?? defaultView(level);
  const aspect = node ? aspectOf(doc, node) : undefined;
  const method = node?.type === 'experiment' ? doc.nodes.find((n) => n.id === node.parent) : undefined;
  const lead = { task: ctx.taskOf(doc.leadTaskId), role: t('team lead'), none: t('No team lead yet: what you say below starts one; lay the team out with it step by step.') };
  const who = !node
    ? lead
    : node.type === 'experiment'
      ? { task: ctx.taskOf(node.taskId), role: ctx.taskOf(node.taskId)?.worktree ? t('one variant, own worktree') : t('one variant'), none: node.retiredAt ? t('Agent released · results kept') : t('No agent on this one.') }
      : aspect?.combos
        ? { ...lead, none: t('The team lead looks after combinations across aspects.') }
        : { task: ctx.taskOf(aspect?.taskId), role: node.type === 'aspect' ? t('owns this aspect') : t('owns "{aspect}"', { aspect: aspect?.title ?? '' }), none: node.retiredAt ? t('Agent released · results kept') : t('No agent yet: the first thing you say to it below starts one.') };
  const asked = UI.questions?.[level]?.replaceAll('{title}', node?.title ?? doc.title);
  const question = asked ? asked : !node
    ? t('Which aspects move the end result?')
    : node.type === 'aspect'
      ? node.combos
        ? t('How do methods from different aspects work together?')
        : t('Which methods are there for "{aspect}"?', { aspect: node.title })
      : node.type === 'method'
        ? t('How is "{method}" designed, and how well does it work?', { method: node.title })
        : node.title;
  return (
    <>
      <Question>{question}</Question>
      {node?.archived ? (
        <div className="rs-archived-banner" data-testid="research-node-archived">
          <span><Icon name="archive" size={12} /> {t('Archived node')}</span>
          {onToggleArchive ? (
            <button className="link small" onClick={() => onToggleArchive(node)}>
              {t('Unarchive')}
            </button>
          ) : null}
        </div>
      ) : null}
      {!node ? <div className="rs-text">{doc.goal}</div> : null}
      {method ? (
        <div className="muted small">
          {t('Variant of')}{' '}
          <button className="link small" onClick={() => ctx.select(method.id)}>
            {method.title}
          </button>{' '}
          · {aspect?.title}
        </div>
      ) : null}
      <AgentLine ctx={ctx} task={who.task} role={who.role} none={who.none} />
      {/* What holds for this research, whatever its view shows: on the goal, folded to a line. */}
      {!node && ctx.notes.memory?.text.trim() ? <MemoryCard text={ctx.notes.memory.text} /> : null}
      <ViewBar ctx={ctx} level={level} viewKey={key} text={text} own={!!own} />
      <div className="rs-view" data-testid="research-view">
        {parseView(text).map((part, i) =>
          part.type === 'md' ? (
            <div key={i} className="rs-view-md">
              <Markdown text={part.text} />
            </div>
          ) : part.type === 'html' ? (
            <HtmlBlock key={i} html={part.html} height={part.height} />
          ) : part.error ? (
            <div key={i} className="error-text small">
              {part.error}
            </div>
          ) : (
            <Fragment key={i}>{renderBlock(ctx, node, part.kind, part.options)}</Fragment>
          ),
        )}
      </div>
    </>
  );
}

/** The research's own memory (memory.md): its rules and definitions, every agent's brief; folded to a count. */
function MemoryCard({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const entries = text.split('\n').filter((l) => /^\s*[-*]\s/.test(l)).length || text.split('\n').filter((l) => l.trim() && !l.startsWith('#')).length;
  return (
    <div className="rs-memory" data-testid="research-memory">
      <button className="rs-memory-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name="remember" size={13} />
        <span>{t('This team’s memory')}</span>
        <span className="muted small">{t('{n} entries', { n: entries })}</span>
        <span className={`rs-memory-chevron${open ? ' open' : ''}`} aria-hidden>
          <Icon name="chevron" size={11} />
        </span>
      </button>
      {open ? (
        <div className="rs-memory-body">
          <Markdown text={text.replace(/^\s*# [^\n]*\n+/, '')} />
        </div>
      ) : null}
    </div>
  );
}

/** Which view it is (its own, or a template), and putting a template in place. Asking below rewrites it. */
function ViewBar({ ctx, level, viewKey: key, text, own }: { ctx: Ctx; level: ViewLevel; viewKey: string; text: string; own: boolean }) {
  const list = templatesFor(level);
  const at = list.find((v) => v.text.trim() === text.trim());
  const lang = currentLanguage() === 'zh' ? 'zh' : 'en';
  return (
    <div className="rs-viewbar" title={t('What this panel shows is a view an agent can rewrite: ask below for what you want to see.')}>
      <span className="muted small">{t('Panel view')}</span>
      <Select
        className="rs-viewpick"
        value={at?.id ?? ''}
        onChange={(id) => {
          const v = list.find((x) => x.id === id);
          if (v) void call('research:view', { researchId: ctx.research, key, text: v.text }).catch((err) => ctx.setError(String((err as Error).message)));
        }}
        testId="research-view-pick"
        options={[...(at ? [] : [{ value: '', label: own ? t('Its own view') : t('Template') }]), ...list.map((v) => ({ value: v.id, label: v.name[lang] }))]}
      />
    </div>
  );
}

/** A view's live block, drawn from the tree as it is now. */
function renderBlock(ctx: Ctx, node: ResearchNode | undefined, kind: ViewBlockKind, options: Record<string, unknown>): ReactNode {
  const { doc } = ctx;
  const aspect = node ? aspectOf(doc, node) : undefined;
  const m = aspect?.metric ?? (!node ? doc.endMetric : undefined);
  const exps = !node ? doc.nodes.filter((n) => n.type === 'experiment') : node.type === 'experiment' ? [node] : node.type === 'method' ? childrenOf(doc, node.id) : experimentsUnder(doc, node);
  switch (kind) {
    case 'summary':
      return <SummaryNote ctx={ctx} />;
    case 'memory':
      return ctx.notes.memory?.text.trim() ? (
        <NoteCard title={t('This team’s memory')} note={ctx.notes.memory} behind={0} empty="" testId="research-memory" />
      ) : null;
    case 'notes':
      return !aspect ? <SummaryNote ctx={ctx} /> : aspect.combos ? null : (
        <NoteCard title={t('Notes')} of={aspect.title} note={ctx.notes.aspects[aspect.id]} behind={resultsSince(doc, ctx.notes.aspects[aspect.id]?.updatedAt, aspect.id)} empty={t('No notes yet. Its agent writes them when a batch of experiments has its results.')} testId="research-notes" />
      );
    case 'kpis':
      return exps.length ? (
        <>
          <Kpis metric={m} exps={exps} statusOf={ctx.statusOf} />
          <Confidence metric={m} exps={exps} />
        </>
      ) : null;
    case 'children':
      return <ChildrenBlock ctx={ctx} node={node} />;
    case 'table':
      return <LiveTableBlock ctx={ctx} node={node} spec={options as TableSpec} />;
    case 'findings':
      return <Findings ctx={ctx} items={(node ? (node.type === 'experiment' ? [node] : exps) : exps).flatMap((e) => (e.findings ?? []).map((f) => ({ ...f, on: node?.id === e.id ? undefined : e })))} />;
    case 'design':
      return <DesignBlock ctx={ctx} node={node} />;
    case 'result':
      return node?.type === 'experiment' ? <ResultBlock ctx={ctx} node={node} /> : null;
    case 'evidence':
      return <EvidenceBlock ctx={ctx} />;
  }
}

function SummaryNote({ ctx }: { ctx: Ctx }) {
  const { doc } = ctx;
  return (
    <NoteCard
      title={t('Summary')}
      of={doc.title}
      note={ctx.notes.summary}
      behind={resultsSince(doc, ctx.notes.summary?.updatedAt)}
      empty={t('No summary yet. The team lead writes it from the aspects’ notes as results come in; you can also ask it below.')}
      testId="research-summary"
    />
  );
}

/** The nodes under it: aspects (goal), methods (aspect), variants (method). */
function ChildrenBlock({ ctx, node }: { ctx: Ctx; node?: ResearchNode }) {
  const { doc } = ctx;
  if (node?.type === 'experiment') return null;
  if (node?.type === 'method') {
    const exps = childrenOf(doc, node.id);
    return exps.length ? <ResultTable ctx={ctx} aspect={aspectOf(doc, node)!} exps={exps} best={bestExperiment(doc, node)} /> : <div className="muted small">{t('Not tried yet.')}</div>;
  }
  const kids = childrenOf(doc, node?.id ?? null);
  if (!kids.length) return <div className="muted small">{node ? t('No methods yet.') : t('No aspects yet.')}</div>;
  const m = node?.metric;
  const top = Math.max(0.0001, ...kids.map((x) => Math.abs(gain(m, bestExperiment(doc, x)?.value) ?? 0)));
  return (
    <table className="rs-table">
      <thead>
        <tr>
          <th>{node ? levelLabel('method') : levelLabel('aspect')}</th>
          {m ? <th className="num">{t('Best')}</th> : null}
          {m?.baseline != null ? <th className="num">{t('vs start')}</th> : null}
          <th className="num">{node ? levelPlural('experiment') : levelPlural('method')}</th>
        </tr>
      </thead>
      <tbody>
        {kids.map((x) => {
          const st = ctx.statusOf(x);
          const best = node ? bestExperiment(doc, x) : undefined;
          return (
            <tr key={x.id} className="clickable" onClick={() => ctx.select(x.id)}>
              <td>
                <i className={`rg-dot st-${st}`} title={statusName(st)} /> {x.title}
                {x.links?.[0] ? <span className={`pill link-${x.links[0].kind}`}>{t(LINK_LABEL[x.links[0].kind])}</span> : null}
              </td>
              {m ? <td className="num">{best ? formatValue(m, best.value) : '—'}</td> : null}
              {m?.baseline != null ? <HeatCell g={best ? gain(m, best.value) : null} top={top} /> : null}
              <td className="num">{childrenOf(doc, x.id).length}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** How it is validated (aspect), designed and linked (method), or configured (variant). */
function DesignBlock({ ctx, node }: { ctx: Ctx; node?: ResearchNode }) {
  const { doc } = ctx;
  if (!node) return null;
  if (node.type === 'aspect') {
    const m = node.metric;
    return (
      <div className="rs-kv">
        <span>{t('Validated by')}</span>
        <span>
          {m ? `${m.name} · ${m.higherIsBetter ? t('higher is better') : t('lower is better')}${m.baseline != null ? ` · ${t('starts at {v}', { v: formatValue(m, m.baseline) })}` : ''}${m.noise ? ` · ${t('noise ±{v}', { v: formatValue(m, m.noise) })}` : ''}` : t('judged by hand')}
          {node.metrics?.length ? <span className="muted"> · {t('also watched: {list}', { list: node.metrics.map((x) => x.name).join(', ') })}</span> : null}
        </span>
      </div>
    );
  }
  if (node.type === 'experiment') return node.config && node.config !== node.title ? <Clamp text={node.config} /> : null;
  return (
    <>
      {node.links?.length ? (
        <div className="rs-links">
          {node.links.map((l) => (
            <div key={l.from}>
              <span className={`pill link-${l.kind}`}>{t(LINK_LABEL[l.kind])}</span>{' '}
              <button className="link" onClick={() => ctx.select(l.from)}>
                {doc.nodes.find((x) => x.id === l.from)?.title}
              </button>
              {l.note ? <span className="muted"> · {l.note}</span> : null}
            </div>
          ))}
        </div>
      ) : null}
      {node.design ? <Clamp text={node.design} /> : null}
      {node.source && ctx.statusOf(node) === 'idea' ? <div className="muted small">{t('Idea from: {source}', { source: node.source })}</div> : null}
    </>
  );
}

/** A variant's numbers: status, its result against the start, runs, other metrics, results by dataset. */
function ResultBlock({ ctx, node }: { ctx: Ctx; node: ResearchNode }) {
  const { doc } = ctx;
  const aspect = aspectOf(doc, node);
  const m = aspect?.metric;
  const st = ctx.statusOf(node);
  return (
    <div className="rs-kv">
      <span>{t('Status')}</span>
      <span>
        <i className={`rg-dot st-${st}`} /> {statusName(st)}
      </span>
      <span>{t('Result')}</span>
      <span>
        {node.value != null ? <b>{formatValue(m, node.value)}</b> : '—'}
        {node.runs && node.runs.length > 1 ? <span className="muted"> ± {formatValue(m, runStats(node.runs).sd)}</span> : null}
        {gain(m, node.value) != null ? <span className={gain(m, node.value)! >= 0 ? 'gain' : 'loss'}> {pctOf(gain(m, node.value))}</span> : null}
        {m?.baseline != null ? <span className="muted"> · {t('start {v}', { v: formatValue(m, m.baseline) })}</span> : null}
        {m ? <span className="muted rs-metric">{m.name}</span> : null}
      </span>
      {node.runs && node.runs.length > 1 ? (
        <>
          <span>{t('Runs')}</span>
          <span className="rs-runs">{node.runs.map((v) => formatValue(m, v)).join(' · ')}</span>
        </>
      ) : null}
      {Object.entries(node.values ?? {}).map(([k, v]) => (
        <Fragment key={k}>
          <span>{k}</span>
          <span>{formatValue(aspect?.metrics?.find((x) => x.name === k), v)}</span>
        </Fragment>
      ))}
      {(node.results ?? []).map((r) => (
        <Fragment key={`${r.metric}@${r.dataset ?? ''}`}>
          <span>{r.dataset ? `${r.metric} · ${r.dataset}` : r.metric}</span>
          <span>{formatValue(undefined, r.value)}</span>
        </Fragment>
      ))}
      {node.provenance ? (
        <>
          <span>{t('From')}</span>
          <span className="rs-provenance" data-testid="research-provenance">
            {node.provenance.commit ? (
              <code>
                {node.provenance.commit}
                {node.provenance.branch ? ` · ${node.provenance.branch}` : ''}
              </code>
            ) : null}
            {node.provenance.dirty ? <span className="muted"> {t('with uncommitted changes')}</span> : null}
            {node.provenance.command ? <code className="rs-provenance-line">{node.provenance.command}</code> : null}
            {node.provenance.log ? <span className="muted rs-provenance-line">{node.provenance.log}</span> : null}
          </span>
        </>
      ) : null}
    </div>
  );
}

/** End-to-end runs and ablations, and what they say each aspect contributes. */
function EvidenceBlock({ ctx }: { ctx: Ctx }) {
  const { doc } = ctx;
  if (!doc.evidence.length) return null;
  const rows = contributions(doc);
  const max = Math.max(0.0001, ...rows.map((r) => Math.abs(r.estimate ?? 0)));
  const m = doc.endMetric;
  return (
    <>
      {rows.length ? (
        <div className="rs-contrib" data-testid="research-contrib">
          {rows.map((r) => (
            <div key={r.aspect.id} className="rs-contrib-row">
              <button className="link" onClick={() => ctx.select(r.aspect.id)}>
                {r.aspect.title}
              </button>
              <span className="rs-contrib-bar" title={r.evidence < 2 ? t('One ablation: a hint, not yet believable') : t('{n} ablations', { n: r.evidence })}>
                {r.estimate != null ? <i className={r.evidence < 2 ? 'unsure' : ''} style={{ width: `${(Math.abs(r.estimate) / max) * 100}%` }} /> : null}
              </span>
              <span className="rs-contrib-val">
                {r.estimate != null ? `${r.estimate >= 0 ? '+' : ''}${formatValue(m, r.estimate)}` : '—'}
                <small>{r.evidence === 1 ? t('1 ablation') : r.evidence ? t('{n} ablations', { n: r.evidence }) : t('no evidence')}</small>
              </span>
            </div>
          ))}
        </div>
      ) : null}
      <div className="rs-sec">{t('Evidence: end-to-end runs and ablations')}</div>
      <table className="rs-table">
        <tbody>
          {doc.evidence.map((e) => (
            <tr key={e.id}>
              <td>
                <span className={`pill${e.kind === 'ablation' ? '' : ' pill-e2e'}`}>{e.kind === 'ablation' ? t('Ablation') : t('End to end')}</span> {e.title}
              </td>
              <td>{formatValue(m, e.value)}</td>
              <td className={e.delta >= 0 ? 'up' : 'down'}>
                {e.delta >= 0 ? '+' : ''}
                {formatValue(m, e.delta)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

/** A live table of recorded results (shared/research-views.ts liveTable): new methods add rows, new datasets columns. */
function LiveTableBlock({ ctx, node, spec }: { ctx: Ctx; node?: ResearchNode; spec: TableSpec }) {
  const tb = liveTable(ctx.doc, node, spec);
  if (!tb.columns.length) return <div className="muted small">{t('No results recorded for this table yet.')}</div>;
  const metrics = [...new Set(tb.columns.map((c) => c.metric))];
  const grouped = tb.columns.some((c) => c.dataset);
  // One number of decimals per column (as many as its values use, at most 3), so a column reads straight down.
  const places = tb.columns.map((_, j) => Math.min(3, Math.max(0, ...tb.rows.map((r) => (r.cells[j] == null ? 0 : (String(r.cells[j]).split('.')[1] ?? '').length)))));
  return (
    <div className="rs-live" data-testid="research-live-table">
      {tb.title ? <div className="rs-sec">{tb.title}</div> : null}
      <div className="rs-live-scroll">
        <table className="rs-table">
          <thead>
            {grouped ? (
              <tr>
                <th />
                {metrics.map((mt) => (
                  <th key={mt} className="num rs-live-group" colSpan={tb.columns.filter((c) => c.metric === mt).length}>
                    {mt}
                    {tb.columns.find((c) => c.metric === mt)?.lowerIsBetter ? ' ↓' : ''}
                  </th>
                ))}
              </tr>
            ) : null}
            <tr>
              <th>{spec.rows === 'experiments' ? levelLabel('experiment') : spec.rows === 'aspects' ? levelLabel('aspect') : levelLabel('method')}</th>
              {tb.columns.map((c, j) => (
                <th key={j} className="num">
                  {grouped ? (c.dataset ?? t('no dataset')) : `${c.metric}${c.lowerIsBetter ? ' ↓' : ''}`}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tb.rows.map((r, i) => (
              <tr key={r.node.id} className="clickable" onClick={() => ctx.select(r.node.id)}>
                <td className="rs-live-name" title={r.node.title}>
                  <i className={`rg-dot st-${ctx.statusOf(r.node)}`} /> {r.node.title}
                </td>
                {r.cells.map((v, j) => (
                  <td key={j} className={`num${tb.best[j] === i ? ' rs-live-best' : ''}`}>
                    {v == null ? '—' : v.toFixed(places[j])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * An agent's own HTML, isolated (no access to the app, no network), styled like the panel and as wide
 * as it; it grows to its content.
 */
function HtmlBlock({ html, height }: { html: string; height?: number }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [h, setH] = useState(height ?? 120);
  useEffect(() => {
    if (height) return;
    const onMsg = (e: MessageEvent) => {
      if (e.source === ref.current?.contentWindow && typeof e.data?.amwHeight === 'number') setH(Math.min(2000, Math.max(40, e.data.amwHeight)));
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [height]);
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  const doc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:">
<style>
:root{color-scheme:light dark}
body{margin:0;font:13px/1.55 ${v('--font') || '-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif'};color:${v('--text') || '#1f2328'};background:transparent;overflow:hidden}
table{border-collapse:collapse;width:100%;font-size:12px;font-variant-numeric:tabular-nums}
th,td{text-align:left;padding:5px 6px;border-bottom:1px solid ${v('--border') || '#e5e7eb'}}
th{font-size:11px;font-weight:600;color:${v('--text-3') || '#6b7280'}}
h1,h2,h3{font-size:13px;margin:12px 0 6px} p{margin:6px 0} code{font-family:${v('--mono') || 'ui-monospace, monospace'};font-size:12px}
svg{max-width:100%;height:auto}
</style></head><body>${html}<script>
new ResizeObserver(()=>parent.postMessage({amwHeight:document.documentElement.scrollHeight},'*')).observe(document.body);
</script></body></html>`;
  // Served from amw-preview:// (as HTML previews are): a srcdoc frame would inherit the app's CSP and run no script.
  const [src, setSrc] = useState('');
  useEffect(() => {
    let live = true;
    void call('research:html', { html: doc }).then((u) => live && setSrc(u)).catch(() => {});
    return () => {
      live = false;
    };
  }, [doc]);
  return <iframe ref={ref} className="rs-html" sandbox="allow-scripts" src={src || 'about:blank'} style={{ height: h }} title="view" data-testid="research-html" />;
}

/** Change from the start as a percentage, positive when better. */
const pctOf = (g: number | null) => (g == null ? '' : `${g >= 0 ? '+' : ''}${(g * 100).toFixed(Math.abs(g) < 0.1 ? 1 : 0)}%`);

/**
 * Advisory, as pi-autoresearch shows it: how far the best working result stands out from the spread
 * (≥2 likely real, 1–2 marginal, <1 within the noise). It never decides anything.
 */
function Confidence({ metric, exps }: { metric?: ResearchMetric; exps: ResearchNode[] }) {
  const c = confidence(metric, exps);
  if (c == null) return null;
  const level = c >= 2 ? 'good' : c >= 1 ? 'marginal' : 'noise';
  const say = { good: t('likely real'), marginal: t('above the noise, marginal'), noise: t('within the noise: a rerun would tell') }[level];
  return (
    <span className={`rs-conf ${level}`} title={t('Best working result against the spread of all results (|best − start| / median deviation). A hint, not a verdict.')} data-testid="research-confidence">
      {t('confidence {x}×', { x: c.toFixed(1) })} · {say}
    </span>
  );
}

/** Start → best, the change, how many ran, how many work: one row of numbers (as autoresearch dashboards lead with). */
function Kpis({ metric, exps, statusOf }: { metric?: ResearchMetric; exps: ResearchNode[]; statusOf: (n: ResearchNode) => ResearchStatus }) {
  const done = exps.filter((e) => e.value != null && statusOf(e) !== 'error');
  const passed = exps.filter((e) => statusOf(e) === 'pass');
  // The best is among those that work and have a value on the metric (a check that works has none).
  const scored = passed.filter((e) => e.value != null);
  const best = metric && scored.length ? scored.reduce((b, e) => ((metric.higherIsBetter ? e.value! > b.value! : e.value! < b.value!) ? e : b)) : undefined;
  return (
    <div className="rs-kpis" data-testid="research-kpis">
      {metric ? (
        <div>
          <small>{t('start → best')}</small>
          <b>
            {formatValue(metric, metric.baseline)} → {best ? formatValue(metric, best.value) : '—'}
          </b>
        </div>
      ) : null}
      {metric && best ? (
        <div>
          <small>{t('change')}</small>
          <b className="gain">{pctOf(gain(metric, best.value))}</b>
        </div>
      ) : null}
      <div>
        <small>{t('experiments')}</small>
        <b>{exps.length}</b>
      </div>
      <div>
        <small>{t('work')}</small>
        <b>
          {passed.length}/{done.length || exps.length}
        </b>
      </div>
    </div>
  );
}

/**
 * Variants with their results: the change from the start in a cell tinted by its size (green better,
 * red worse, as autoresearcherUI's table does), repeated runs as mean ± spread, other metrics as columns.
 */
/** A change against the start, tinted by its size (green better, red worse) among the rows'. */
function HeatCell({ g, top }: { g: number | null; top: number }) {
  return (
    <td className="rs-heat num" style={g != null ? { background: `${g >= 0 ? 'rgba(22,163,74,' : 'rgba(192,38,45,'}${0.08 + 0.3 * (Math.abs(g) / top)})` } : undefined}>
      {g != null ? pctOf(g) : '—'}
    </td>
  );
}

/** A method's design or a variant's config: prose, a few lines, the rest on a click. */
function Clamp({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 280 || text.split('\n').length > 5;
  return (
    <div>
      <div className={`rs-design${long && !open ? ' clamped' : ''}`}>{text}</div>
      {long ? (
        <button className="link small rs-more" onClick={() => setOpen(!open)}>
          {open ? t('Show less') : t('Show more')}
        </button>
      ) : null}
    </div>
  );
}

function ResultTable({ ctx, aspect, exps, best }: { ctx: Ctx; aspect: ResearchNode; exps: ResearchNode[]; best?: ResearchNode }) {
  const m = aspect.metric;
  const others = aspect.metrics ?? [];
  const gains = exps.map((e) => gain(m, e.value)).filter((g): g is number => g != null);
  const top = Math.max(0.0001, ...gains.map(Math.abs));
  const agents = exps.some((e) => ctx.taskOf(e.taskId));
  return (
    <table className="rs-table" data-testid="research-results">
      <thead>
        <tr>
          <th>{UI.labels?.experiment ?? t('Variant')}</th>
          <th className="num">{t('Result')}</th>
          {m?.baseline != null ? <th>{t('vs start')}</th> : null}
          {others.map((o) => (
            <th key={o.name}>{o.name}</th>
          ))}
          {agents ? <th>{t('Agent')}</th> : null}
        </tr>
      </thead>
      <tbody>
        {exps.map((e) => {
          const st = ctx.statusOf(e);
          const g = gain(m, e.value);
          const spread = e.runs && e.runs.length > 1 ? runStats(e.runs) : undefined;
          return (
            <tr key={e.id} className="clickable" onClick={() => ctx.select(e.id)}>
              <td>
                <i className={`rg-dot st-${st}`} title={statusName(st)} /> {best?.id === e.id && st === 'pass' ? '★ ' : ''}
                {e.title}
                {e.findings?.length ? <span className="rs-find-count">◆ {e.findings.length}</span> : null}
              </td>
              <td className="num">
                {e.value != null ? formatValue(m, e.value) : statusName(st)}
                {spread ? <span className="muted"> ±{formatValue(m, spread.sd)} ({spread.n})</span> : null}
              </td>
              {m?.baseline != null ? <HeatCell g={g} top={top} /> : null}
              {others.map((o) => (
                <td key={o.name}>{e.values?.[o.name] != null ? formatValue(o, e.values[o.name]) : '—'}</td>
              ))}
              {agents ? <td className="muted">{ctx.taskOf(e.taskId)?.alias ?? ''}</td> : null}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function MultiPanel({ ctx, nodes }: { ctx: Ctx; nodes: ResearchNode[] }) {
  const { doc } = ctx;
  return (
    <>
      <Question>{t('{n} selected', { n: nodes.length })}</Question>
      {nodes.map((n) => (
        <div key={n.id}>
          {n.title} <span className="muted">· {aspectOf(doc, n)?.title ?? ''}</span>
        </div>
      ))}
      <div className="rs-tip">{t('Ask below about them together, e.g. to combine them into a new method.')}</div>
    </>
  );
}

// ------------------------------------------------------------------ the column's conversation with an agent

/** Messages between a research's agents and the app's own notes to them: a line, not a message. */
const NOTE = /^(【来自 [^】]+】|\[From [^\]]+\]|【权限请求|\[Permission request|【监控审批|\[Monitor approval|【提问 |\[Question |「[^」]+」(里有实验出结果了|的结论更新了|的笔记更新了|这一批)|Results came in under|The takeaway of|The notes for|All \d+ experiments of|研究方式改了|How this research runs has changed)/;

/**
 * The conversation with the agent over the selection, as chat only: what the user said and what the agent
 * replied (no tool calls, no thinking); messages from other agents and the app's notes as short lines;
 * delegated team approval exchanges collapsed into a single quiet link; the first, long brief folded.
 */
const RESEARCH_CHAT_WINDOW = 40;

function AgentChat({ ctx, task, none, onOpenApprovals }: { ctx: Ctx; task?: Task; none: string; onOpenApprovals?: () => void }) {
  const items = useTaskTranscript(task?.taskId);
  const [briefOpen, setBriefOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(RESEARCH_CHAT_WINDOW);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setVisibleCount(RESEARCH_CHAT_WINDOW);
  }, [task?.taskId]);
  // Opened, its reply is seen: as when its conversation is opened.
  useEffect(() => {
    if (task?.unread) void call('task:viewed', { taskId: task.taskId }).catch(() => {});
  }, [task?.taskId, task?.unread]);
  // Group consecutive delegated approval turns (injected approval prompt + lead's assistant reply)
  // into a single quiet link to Approvals so approval decisions never clutter the chat column.
  const entries = useMemo(() => {
    const shown = items.filter((i) => (i.role === 'user' || i.role === 'assistant') && i.text?.trim());
    const out: Array<{ kind: 'item'; item: TranscriptItem; index: number } | { kind: 'approvals'; key: string; count: number }> = [];
    let approvalCount = 0;
    let approvalKey = '';
    let inApprovalTurn = false;
    const flushApprovals = () => {
      if (!approvalCount) return;
      out.push({ kind: 'approvals', key: approvalKey, count: approvalCount });
      approvalCount = 0;
      approvalKey = '';
    };
    shown.forEach((i, index) => {
      if (i.role === 'user') {
        if (isDelegatedApprovalPrompt(i.text)) {
          if (!approvalCount) approvalKey = `ap-${i.id}`;
          approvalCount += 1;
          inApprovalTurn = true;
          return;
        }
        inApprovalTurn = false;
        flushApprovals();
        out.push({ kind: 'item', item: i, index });
      } else if (!inApprovalTurn) {
        flushApprovals();
        out.push({ kind: 'item', item: i, index });
      }
    });
    flushApprovals();
    return out;
  }, [items]);
  const hiddenEntries = Math.max(0, entries.length - visibleCount);
  const shownEntries = hiddenEntries > 0 ? entries.slice(hiddenEntries) : entries;
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [entries.length, task?.taskId]);
  if (!task) return <div className="rs-agent none muted">{none}</div>;
  const working = ['running', 'starting'].includes(task.status);
  return (
    <div className="rs-chat" data-testid="research-chat">
      <div className="rs-chat-head">
        <Alias alias={task.alias} size="sm" />
        <span className="rs-agent-text">
          <b>{task.alias}</b>
          <small>{t(AGENT_STATUS[task.status])}</small>
        </span>
        <button className="link small" onClick={() => ctx.onOpenAgent(task.taskId)} data-testid="research-chat-open">
          {t('Open the whole conversation')}
        </button>
      </div>
      {hiddenEntries > 0 ? (
        <div className="transcript-earlier">
          <button type="button" className="btn btn-sm" onClick={() => setVisibleCount((n) => n + RESEARCH_CHAT_WINDOW)}>
            {t('Show {n} earlier messages', { n: Math.min(RESEARCH_CHAT_WINDOW, hiddenEntries) })}
          </button>
        </div>
      ) : null}
      {shownEntries.map((entry) => {
        if (entry.kind === 'approvals')
          return (
            <div key={entry.key} className="rs-chat-note" data-testid="research-chat-approval-fold">
              <span>{t(entry.count === 1 ? '{n} team approval hidden from chat' : '{n} team approvals hidden from chat', { n: entry.count })}</span>
              {onOpenApprovals ? (
                <button className="link small rs-chat-note-link" onClick={onOpenApprovals}>
                  {t('Approvals')}
                </button>
              ) : null}
            </div>
          );
        const { item: i, index: n } = entry;
        if (i.role === 'user' && n === 0 && i.text.length > 400)
          return (
            <button key={i.id} className="rs-chat-brief" onClick={() => setBriefOpen(!briefOpen)} data-testid="research-chat-brief">
              {briefOpen ? <Markdown text={i.text} /> : <span className="truncate">{t('Brief')} · {i.text.replace(/\s+/g, ' ').slice(0, 80)}…</span>}
            </button>
          );
        if (i.role === 'user' && NOTE.test(i.text.trim()))
          return (
            <div key={i.id} className="rs-chat-note" data-testid="research-chat-note">
              <span>{i.text.replace(/\s+/g, ' ').slice(0, 220)}</span>
            </div>
          );
        return (
          <div key={i.id} className={`rs-chat-msg ${i.role}`} data-testid={`research-chat-${i.role}`}>
            {i.role === 'user' ? <div className="rs-chat-text">{i.text}</div> : <Markdown text={i.text} />}
          </div>
        );
      })}
      {working ? <div className="rs-chat-note working">{t('{alias} is working…', { alias: task.alias })}</div> : null}
      <div ref={end} />
    </div>
  );
}

// ------------------------------------------------------------------ the box: what is selected is who it talks to

function ResearchComposer({ ctx, selected, onClear, onSent }: { ctx: Ctx; selected: ResearchNode[]; onClear: () => void; onSent: () => void }) {
  const { doc, snapshot } = ctx;
  const [sent, setSent] = useState<{ to: string; taskId: string } | null>(null);
  // Where it went: said for a moment, then out of the way of the graph.
  useEffect(() => {
    if (!sent) return;
    const t = setTimeout(() => setSent(null), 8000);
    return () => clearTimeout(t);
  }, [sent]);
  const one = selected.length === 1 ? selected[0] : undefined;
  const ids = new Set(taskIdsOf(doc));
  // A request unfolded in the bar above: the box replies to it (to its agent), as on an agent's page.
  const [replyId, setReplyId] = useState<string | null>(null);
  const replyItem = replyId ? snapshot.attention.find((a) => a.id === replyId && a.state === 'open') : undefined;
  const replyTask = replyItem ? ctx.taskOf(replyItem.taskId) : undefined;
  // Who gets it (decided again in the main process when sent): the agent of the nearest node over the selection.
  const route = routeFor(doc, selected);
  const routed: Task | undefined = route.kind === 'experiment' ? ctx.taskOf(route.node.taskId) : route.kind === 'aspect' ? ctx.taskOf(route.aspect.taskId) : ctx.taskOf(doc.leadTaskId);
  const to =
    route.kind === 'experiment'
      ? t('{agent} (experiment "{name}")', { agent: routed?.alias ?? '', name: clip(route.node.title, 14) })
      : route.kind === 'aspect'
        ? routed
          ? t('{agent} ({aspect} aspect)', { agent: routed.alias, aspect: route.aspect.title })
          : t('a new agent for "{aspect}"', { aspect: route.aspect.title })
        : routed
          ? t('{agent} (team lead)', { agent: routed.alias })
          : t('a new team lead');
  const replying: ComposerTarget | undefined =
    replyItem && replyTask
      ? {
          label: <span data-testid="research-to">{t('To: {alias}', { alias: replyTask.alias })}</span>,
          placeholder: t('Reply to {alias}', { alias: replyTask.alias }),
          about: { label: t('Replying to'), text: clip(replyItem.headline, 60), clearLabel: t('Back to the selection'), onClear: () => setReplyId(null) },
          send: async (text, images) => {
            try {
              await call('task:send', { taskId: replyTask.taskId, text, via: 'text', about: replyItem.id, ...(images.length ? { images } : {}) });
              setSent({ to: replyTask.alias, taskId: replyTask.taskId });
              setReplyId(null);
              return { ok: true };
            } catch (e) {
              return { ok: false, error: errorText(e) };
            }
          },
        }
      : undefined;
  const target: ComposerTarget = {
    label: (
      <span data-testid="research-to">
        {t('To: {alias}', { alias: to })}
        {routed ? ` · ${PROVIDER_LABEL[routed.provider]}` : ''}
      </span>
    ),
    // A few questions that fit where one is (as Arbor's and autoresearcherUI's boxes offer): a click puts one in the box.
    chips:
      route.kind === 'experiment' || one?.type === 'experiment'
        ? [t('What did it find?'), t('Rerun it to confirm')]
        : one?.type === 'method'
          ? [t('How is this method doing?'), t('Which variants next?')]
          : one?.type === 'aspect'
            ? [t('Which methods would you try first?'), t('What has worked so far?')]
            : selected.length > 1
              ? [t('Compare these'), t('Combine these into one method')]
              : doc.nodes.length
                ? [t('Where do things stand?'), t('Which aspect deserves the next experiments?')]
                : [t('Help me lay out this team'), t('Turn earlier conversations into this tree')],
    placeholder: selected.length > 1
        ? t('e.g. Combine these into one method')
        : one?.type === 'aspect'
          ? t('e.g. Which methods would you try first?')
          : one?.type === 'method'
            ? t('e.g. Try two more variants of this in parallel')
            : one?.type === 'experiment'
              ? t('e.g. Run it again to confirm')
              : doc.nodes.length
                ? t('e.g. Add an aspect, or record an end-to-end run')
                : t('Tell the lead what the team is about; lay out its aspects together'),
    // The selection is what the message is about: shown above the box, as on an agent's page.
    about: selected.length
      ? {
          label: t('About'),
          text: selected.length === 1 ? selected[0].title : t('{first} and {n} more', { first: selected[0].title, n: selected.length - 1 }),
          clearLabel: t('Clear the selection'),
          onClear,
        }
      : undefined,
    send: async (text, images) => {
      try {
        const r = await call('research:message', { researchId: ctx.research, nodeIds: selected.map((n) => n.id), text, ...(images.length ? { images } : {}) });
        setSent({ to: r.alias, taskId: r.taskId });
        onSent();
        return { ok: true };
      } catch (e) {
        return { ok: false, error: errorText(e) };
      }
    },
  };
  return (
    <div className="research-composer">
      {sent ? (
        <div className="research-sent" data-testid="research-sent">
          {t('Sent to {agent}.', { agent: sent.to })}{' '}
          <button className="link small" onClick={() => ctx.onOpenAgent(sent.taskId)}>
            {t('Open conversation')}
          </button>
          <button className="icon-btn" aria-label={t('Close')} onClick={() => setSent(null)}>
            <Icon name="x" size={11} />
          </button>
        </div>
      ) : null}
      {/* What the research's agents wait on, answerable here: the agent page's own bar, for this research's agents. */}
      <WaitingOnYou snapshot={snapshot} now={Date.now()} onOpen={ctx.onOpenAgent} bar only={(id) => ids.has(id)} onPick={setReplyId} />
      {/* The same box as on an agent's page (attachments, @ files of the agent it reaches), sending through the research. */}
      <Composer task={replying ? replyTask : routed} target={replying ?? target} voiceKey={researchVoiceKey(ctx.research)} />
    </div>
  );
}

/** The research page's box, as the voice dock names it: what is said there goes into it. */
export const researchVoiceKey = (id: string) => `research:${id}`;

// ------------------------------------------------------------------ starting one

/** A research already in a project's files (made elsewhere): picked from the project's, opened, its agents taken up again. */
export function ImportResearchPanel({ snapshot, onClose, onImported }: { snapshot: WorkspaceSnapshot; onClose: () => void; onImported: (researchId: string) => void }) {
  const [projectId, setProjectId] = useState(defaultProject(snapshot));
  const [found, setFound] = useState<Array<{ name: string }> | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setFound(null);
    setPick(null);
    if (!projectId) return;
    let live = true;
    call('research:folders', { projectId })
      .then((f) => {
        if (!live) return;
        const r = f.filter((x) => x.research);
        setFound(r);
        setPick(r[0]?.name ?? null);
      })
      .catch((e) => live && (setFound([]), setError(errorText(e))));
    return () => {
      live = false;
    };
  }, [projectId]);
  const run = () => {
    if (!projectId || pick === null) return;
    setBusy(true);
    setError('');
    call('research:import', { projectId, ...(pick ? { dir: pick } : {}) })
      .then((r) => onImported(r.researchId))
      .catch((e) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <p className="muted small">{t('A team kept in a project’s files, with its agents’ conversations.')}</p>
      <ProjectChooser snapshot={snapshot} value={projectId} onChange={setProjectId} />
      <div className="field" data-testid="research-import">
        <label>{t('Teams in this project')}</label>
        {found === null && projectId ? <div className="muted small">{t('Reading the project’s folders…')}</div> : null}
        {found && !found.length ? <div className="muted small">{t('No team in this project.')}</div> : null}
        {found?.map((f) => {
          const id = researchId(projectId, f.name || undefined);
          const shown = snapshot.research.find((r) => r.id === id);
          return (
            <label key={f.name || '.'} className={`radio${pick === f.name ? ' selected' : ''}`} data-testid="research-import-option">
              <input type="radio" name="research-import" checked={pick === f.name} onChange={() => setPick(f.name)} />{' '}
              <span className="mono">{f.name || t('The project’s own folder')}</span>
              {shown ? <span className="muted small"> · {shown.title}</span> : null}
            </label>
          );
        })}
      </div>
      {error ? <div className="error-text">{error}</div> : null}
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>
          {t('Cancel')}
        </button>
        <button className="btn btn-primary" disabled={busy || !projectId || pick === null} onClick={run} data-testid="research-import-ok">
          {t('Import')}
        </button>
      </div>
    </>
  );
}

/** `onContinue`: bring in a research that already exists instead (as New agent offers continuing a session). */
export function NewResearchDialog({ snapshot, projectId: suggested, onClose, onCreated, onContinue }: { snapshot: WorkspaceSnapshot; projectId: string; onClose: () => void; onCreated: (researchId: string) => void; onContinue?: () => void }) {
  const [projectId, setProjectId] = useState(suggested || defaultProject(snapshot));
  const [title, setTitle] = useState('');
  const [dir, setDir] = useState('');
  const [error, setError] = useState('');
  const folder = dir.trim().replace(/^\.\/+|\/+$/g, '');
  const create = () =>
    // Its goal and how it is run are laid out with its lead afterwards: only where it goes and what it is called here.
    call('research:create', { projectId, title: title.trim(), goal: '', sample: false, ...(folder ? { dir: folder } : {}) })
      .then(() => onCreated(researchId(projectId, folder || undefined)))
      .catch((e) => setError(errorText(e)));
  return (
    <Modal title={t('New team')} onClose={onClose}>
      {onContinue ? (
        <div className="hint new-continue" data-testid="new-continue-research-hint">
          {t('Continuing a team you already have?')}{' '}
          <button className="link" onClick={onContinue} data-testid="new-continue-research">
            {t('Continue a team…')}
          </button>
        </div>
      ) : null}
      <ProjectChooser snapshot={snapshot} value={projectId} onChange={setProjectId} />
      <div className="field" data-testid="research-new">
        <label>{t('Title')}</label>
        <input className="input" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('e.g. Pretraining quality')} />
      </div>
      <ResearchFolderField snapshot={snapshot} projectId={projectId} value={dir} onChange={setDir} testId="research-new-dir" />
      {error ? <div className="error-text">{error}</div> : null}
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>
          {t('Cancel')}
        </button>
        <button className="btn btn-primary" onClick={create} disabled={!projectId || !title.trim()} data-testid="research-create">
          {t('Create')}
        </button>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ approvals log panel (inside existing SidePanel)

type ApprovalFilter = 'all' | 'allowed' | 'denied' | 'escalated';

function ApprovalsPanel({
  doc,
  snapshot,
  selected,
  scope,
  onScope,
  pending,
  records,
  onSelectNode,
  onOpenAgent,
  onRefresh,
}: {
  doc: ResearchDoc;
  snapshot: WorkspaceSnapshot;
  selected: ResearchNode[];
  scope: 'all' | 'selection';
  onScope: (s: 'all' | 'selection') => void;
  pending: AttentionItem[];
  records: ResearchApprovalRecord[];
  onSelectNode: (nodeId: string) => void;
  onOpenAgent: (taskId: string) => void;
  onRefresh: () => void;
}) {
  const [filter, setFilter] = useState<ApprovalFilter>('all');
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState('');
  const now = useTick(30_000);

  const selectionScope = useMemo(() => {
    if (!selected.length) return null;
    const nodeIds = new Set<string>(selected.map((n) => n.id));
    let grew = true;
    while (grew) {
      grew = false;
      for (const n of doc.nodes) {
        if (n.parent && nodeIds.has(n.parent) && !nodeIds.has(n.id)) {
          nodeIds.add(n.id);
          grew = true;
        }
      }
    }
    const taskIds = new Set<string>(
      doc.nodes.filter((n) => nodeIds.has(n.id) && n.taskId).map((n) => n.taskId!),
    );
    return { nodeIds, taskIds };
  }, [doc.nodes, selected]);

  const scopedPending = useMemo(
    () => (selectionScope ? pending.filter((a) => selectionScope.taskIds.has(a.taskId)) : pending),
    [selectionScope, pending],
  );

  const scoped = useMemo(() => {
    if (!selectionScope) return records;
    return records.filter(
      (r) =>
        (r.nodeId && selectionScope.nodeIds.has(r.nodeId)) ||
        selectionScope.taskIds.has(r.taskId) ||
        (r.decidedByTaskId && selectionScope.taskIds.has(r.decidedByTaskId)),
    );
  }, [selectionScope, records]);

  const activePending = scope === 'selection' && selected.length > 0 ? scopedPending : pending;
  const activeBase = scope === 'selection' && selected.length > 0 ? scoped : records;

  const approvable = useMemo(
    () =>
      activePending.flatMap((item) => {
        const opt = pickBatchAllowOption(item);
        return opt ? [{ item, opt }] : [];
      }),
    [activePending],
  );
  const safeApprovable = useMemo(() => approvable.filter((x) => !x.item.highRisk), [approvable]);
  const highRiskCount = approvable.length - safeApprovable.length;

  const batchApprove = async (targets: Array<{ item: AttentionItem; opt: { id: string } }>) => {
    if (!targets.length || batchBusy) return;
    setBatchBusy(true);
    setBatchError('');
    try {
      const results = await Promise.allSettled(
        targets.map(({ item, opt }) => call('attention:respond', { attentionId: item.id, decision: opt.id })),
      );
      const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failures.length) {
        setBatchError(
          failures.length === 1
            ? errorText(failures[0].reason)
            : t('{n} approvals could not be submitted.', { n: failures.length }),
        );
      }
      onRefresh();
    } finally {
      setBatchBusy(false);
    }
  };

  const filtered = useMemo(() => {
    const rev = [...activeBase].reverse();
    if (filter === 'all') return rev;
    if (filter === 'allowed') return rev.filter((r) => r.decision === 'allow' || r.decision === 'auto');
    if (filter === 'denied') return rev.filter((r) => r.decision === 'deny');
    return rev.filter((r) => r.decision === 'ask_user');
  }, [activeBase, filter]);

  const countOf = (f: ApprovalFilter) => {
    if (f === 'all') return activeBase.length;
    if (f === 'allowed') return activeBase.filter((r) => r.decision === 'allow' || r.decision === 'auto').length;
    if (f === 'denied') return activeBase.filter((r) => r.decision === 'deny').length;
    return activeBase.filter((r) => r.decision === 'ask_user').length;
  };

  const decisionLabel = (d: ResearchApprovalRecord['decision']) => {
    if (d === 'allow') return t('Allowed');
    if (d === 'auto') return t('Auto-allowed');
    if (d === 'deny') return t('Denied');
    if (d === 'ask_user') return t('Escalated');
    return t('Closed');
  };

  const scopeLabel =
    selected.length === 1
      ? selected[0].type === 'experiment'
        ? selected[0].title
        : t('{title} & subtree', { title: selected[0].title })
      : t('{n} selected', { n: selected.length });

  const nodeOfTask = (taskId: string): ResearchNode | undefined => doc.nodes.find((n) => n.taskId === taskId);
  const deciderNodeOf = (r: ResearchApprovalRecord): ResearchNode | undefined =>
    r.decidedByTaskId ? doc.nodes.find((n) => n.taskId === r.decidedByTaskId) : undefined;

  return (
    <div className="rs-approvals" data-testid="research-approvals">
      {selected.length > 0 ? (
        <div className="rs-approvals-scope" role="group" aria-label={t('Approval scope')} data-testid="approvals-scope">
          <button
            className={`rs-scope-btn${scope === 'selection' ? ' on' : ''}`}
            onClick={() => onScope('selection')}
            aria-pressed={scope === 'selection'}
            data-testid="approvals-scope-selection"
          >
            <span className="truncate">{scopeLabel}</span>
            {scopedPending.length ? <span className="rs-pending-pill">⚑ {scopedPending.length}</span> : null}
            <span className="rs-filter-count">{scoped.length}</span>
          </button>
          <button
            className={`rs-scope-btn${scope === 'all' ? ' on' : ''}`}
            onClick={() => onScope('all')}
            aria-pressed={scope === 'all'}
            data-testid="approvals-scope-all"
          >
            <span>{t('Full team')}</span>
            {pending.length ? <span className="rs-pending-pill">⚑ {pending.length}</span> : null}
            <span className="rs-filter-count">{records.length}</span>
          </button>
        </div>
      ) : null}

      {activePending.length > 0 ? (
        <section className="rs-pending-section" data-testid="research-pending-queue" aria-label={t('Pending your approval')}>
          <div className="rs-pending-head">
            <span className="rs-pending-title">
              <span>⚑ {t('Pending your approval')}</span>
              <span className="rs-pending-pill">{activePending.length}</span>
            </span>
            {approvable.length > 0 ? (
              <div className="rs-pending-batch">
                {highRiskCount === 0 ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={batchBusy}
                    onClick={() => void batchApprove(approvable)}
                    data-testid="approve-all-btn"
                  >
                    {batchBusy ? t('Approving…') : t('Approve all ({n})', { n: approvable.length })}
                  </button>
                ) : (
                  <>
                    {safeApprovable.length > 0 ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={batchBusy}
                        onClick={() => void batchApprove(safeApprovable)}
                        data-testid="approve-safe-btn"
                      >
                        {batchBusy ? t('Approving…') : t('Approve safe ({n})', { n: safeApprovable.length })}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn-sm rs-approve-risk-btn"
                      disabled={batchBusy}
                      title={t('Includes {n} high-risk request(s)', { n: highRiskCount })}
                      onClick={() => void batchApprove(approvable)}
                      data-testid="approve-all-btn"
                    >
                      {batchBusy ? t('Approving…') : t('Approve all ({n})', { n: approvable.length })}
                    </button>
                  </>
                )}
              </div>
            ) : null}
          </div>
          {batchError ? <div className="error-text small">{batchError}</div> : null}
          <div className="rs-pending-list">
            {activePending.map((item) => {
              const task = snapshot.tasks.find((x) => x.taskId === item.taskId);
              if (!task) return null;
              const node = nodeOfTask(task.taskId);
              const isLead = doc.leadTaskId === task.taskId;
              return (
                <div
                  key={item.id}
                  className={`rs-pending-card${item.highRisk ? ' high-risk' : ''}`}
                  data-testid="research-pending-item"
                  data-task-id={task.taskId}
                >
                  <div className="rs-pending-card-top">
                    <Alias alias={task.alias} size="xs" />
                    <span className="rs-pending-who truncate">
                      <b>{task.alias}</b>
                      {isLead ? (
                        <span className="muted"> ({t('team lead')})</span>
                      ) : node ? (
                        <>
                          {' · '}
                          <button type="button" className="link small" onClick={() => onSelectNode(node.id)}>
                            {node.title}
                          </button>
                        </>
                      ) : null}
                    </span>
                    <ProviderTag provider={task.provider} />
                    {item.highRisk ? <span className="risk-tag">{t('high risk')}</span> : null}
                    <span className="muted small rs-approval-at">{timeAgo(item.createdAt, now)}</span>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => onOpenAgent(task.taskId)}
                      title={t('Open {alias}’s conversation', { alias: task.alias })}
                      aria-label={t('Open {alias}’s conversation', { alias: task.alias })}
                    >
                      <Icon name="expand" size={11} />
                    </button>
                  </div>
                  <div className="rs-pending-headline">{attentionHeadline(item)}</div>
                  <AttentionView item={item} task={task} compact flat now={now} onReply={() => onOpenAgent(task.taskId)} />
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {activePending.length > 0 ? (
        <div className="rs-approvals-divider">
          <span>{t('Team approval log')}</span>
        </div>
      ) : null}

      <div className="rs-approvals-bar">
        <div className="rs-approvals-filters" role="group" aria-label={t('Filter approvals')}>
          {(['all', 'allowed', 'denied', 'escalated'] as const).map((f) => {
            const label = f === 'all' ? t('All') : f === 'allowed' ? t('Allowed') : f === 'denied' ? t('Denied') : t('Escalated');
            const c = countOf(f);
            return (
              <button
                key={f}
                className={`rs-filter-pill${filter === f ? ' on' : ''}`}
                onClick={() => setFilter(f)}
                aria-pressed={filter === f}
                data-testid={`approvals-filter-${f}`}
              >
                {label}
                {c ? <span className="rs-filter-count">{c}</span> : null}
              </button>
            );
          })}
        </div>
        <button className="icon-btn" onClick={onRefresh} title={t('Refresh')} aria-label={t('Refresh')}>
          <Icon name="refresh" size={12} />
        </button>
      </div>
      {!filtered.length ? (
        <div className="rs-approvals-empty muted small" data-testid="research-approvals-empty">
          {scope === 'selection' && selected.length > 0 && records.length > 0
            ? t('No approval records in this selection.')
            : records.length
              ? t('No approval records match this filter.')
              : t('No team approvals yet. Routine approvals handled quietly by the lead or auto-rules are logged here instead of cluttering chat.')}
        </div>
      ) : (
        <div className="rs-approvals-list">
          {filtered.map((r) => {
            const deciderNode = deciderNodeOf(r);
            const isLeadDecider = !!r.decidedByTaskId && r.decidedByTaskId === doc.leadTaskId;
            return (
              <div key={r.id} className={`rs-approval-item dec-${r.decision}`} data-testid="research-approval-item">
                <div className="rs-approval-top">
                  <span className={`rs-approval-badge dec-${r.decision}`}>{decisionLabel(r.decision)}</span>
                  {r.sideChannel ? <span className="rs-approval-side" title={t('Evaluated on a read-only side channel without entering main chat')}>{t('Quiet')}</span> : null}
                  <span className="muted small rs-approval-at" title={r.at}>
                    {timeAgo(r.at)}
                  </span>
                </div>
                <div className="rs-approval-flow" data-testid="research-approval-flow">
                  <span className="rs-approval-party">
                    <b>{r.alias}</b>
                    {r.nodeId && r.nodeTitle ? (
                      <>
                        {' ('}
                        <button className="link small" onClick={() => onSelectNode(r.nodeId!)}>
                          {r.nodeTitle}
                        </button>
                        {')'}
                      </>
                    ) : null}
                  </span>
                  <span className="rs-approval-arrow" aria-hidden>→</span>
                  <span className="rs-approval-party">
                    {r.decidedBy === 'auto' ? (
                      <span className="muted">{t('auto rule')}</span>
                    ) : (
                      <>
                        <b>{r.decidedBy}</b>
                        {isLeadDecider ? (
                          <span className="muted"> ({t('team lead')})</span>
                        ) : deciderNode ? (
                          <>
                            {' ('}
                            <button className="link small" onClick={() => onSelectNode(deciderNode.id)}>
                              {deciderNode.title}
                            </button>
                            {')'}
                          </>
                        ) : null}
                      </>
                    )}
                  </span>
                </div>
                <div className="rs-approval-head">{r.headline}</div>
                {r.details ? <pre className="rs-approval-details">{r.details}</pre> : null}
                {r.reason ? <div className="rs-approval-reason">{r.reason}</div> : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ streamlined cleanup & node action modals

function CleanupModal({ researchId, onClose, onDone }: { researchId: string; onClose: () => void; onDone: () => void }) {
  const [loading, setLoading] = useState(true);
  const [candidates, setCandidates] = useState<ResearchCleanupCandidate[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [view, setView] = useState<'ready' | 'stale' | 'all'>('all');
  const [archiveNodes, setArchiveNodes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ResearchRetireResult | null>(null);

  const load = () => {
    setLoading(true);
    setError('');
    void call('research:cleanupCandidates', { researchId })
      .then((list) => {
        setCandidates(list);
        // Pre-select safe finished experiments only; anything with unsaved code or aspect managers stays unchecked.
        setSelected(new Set(list.filter((c) => c.category === 'clean_experiment' && c.nodeStatus !== 'running').map((c) => c.nodeId)));
      })
      .catch((e) => setError(errorText(e)))
      .finally(() => setLoading(false));
  };

  useEffect(load, [researchId]);

  const activeCount = candidates.filter((c) => c.category === 'running_or_waiting').length;
  const eligible = useMemo(() => candidates.filter((c) => c.category !== 'running_or_waiting'), [candidates]);
  const visible = useMemo(() => {
    if (view === 'ready') return eligible.filter((c) => c.category === 'clean_experiment');
    if (view === 'stale') return eligible.filter((c) => c.idleDays >= 7);
    return eligible;
  }, [eligible, view]);

  const readyList = visible.filter((c) => c.category === 'clean_experiment');
  const cautionList = visible.filter((c) => c.category !== 'clean_experiment');
  const chosenIds = visible.filter((c) => selected.has(c.nodeId)).map((c) => c.nodeId);

  const toggle = (nodeId: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });

  const runClean = async () => {
    if (!chosenIds.length) return;
    setBusy(true);
    setError('');
    try {
      // Bulk cleanup always preserves dirty worktrees on disk so users never lose unsaved code by accident.
      const res = await call('research:retire', { researchId, nodeIds: chosenIds, archiveNodes, forceWorktree: false });
      setResult(res);
      onDone();
      load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const renderRow = (c: ResearchCleanupCandidate) => {
    const dirty = c.uncommitted > 0 || c.unmerged > 0;
    const age = c.idleDays === 0 ? t('today') : t('{n}d ago', { n: c.idleDays });
    const note = dirty
      ? t('Has unsaved changes (folder will be kept)')
      : c.category === 'idle_aspect'
        ? t('Aspect manager')
        : c.hasWorktree
          ? t('Finished · clean folder will be removed')
          : t('Finished');
    return (
      <label key={c.nodeId} className={`rs-cleanup-row${dirty ? ' dirty' : ''}`} data-testid="research-cleanup-row">
        <input type="checkbox" checked={selected.has(c.nodeId)} onChange={() => toggle(c.nodeId)} />
        <div className="rs-cleanup-main">
          <div className="rs-cleanup-top">
            <b>{c.alias}</b>
            <span className="muted small">· {c.nodeTitle}</span>
            <span className="muted small rs-cleanup-age">{age}</span>
          </div>
          <div className={`small ${dirty ? 'rs-cleanup-note-warn' : 'muted'}`}>{note}</div>
        </div>
      </label>
    );
  };

  return (
    <Modal title={t('Clean up finished agents')} onClose={onClose}>
      <div className="rs-cleanup" data-testid="research-cleanup-modal">
        <div className="muted small">
          {t('Frees finished agents and clean worktree folders. Every result, metric and finding stays on the graph.')}
        </div>
        {eligible.length > 0 ? (
          <div className="rs-cleanup-filters">
            <div className="rs-approvals-filters">
              {(['all', 'ready', 'stale'] as const).map((k) => (
                <button key={k} className={`rs-filter-pill${view === k ? ' on' : ''}`} onClick={() => setView(k)}>
                  {k === 'all' ? t('All') : k === 'ready' ? t('Ready to clean') : t('7d+ idle')}
                </button>
              ))}
            </div>
            <div className="rs-cleanup-quick">
              <button
                className="link small"
                onClick={() =>
                  setSelected(
                    chosenIds.length === readyList.length && readyList.every((c) => selected.has(c.nodeId))
                      ? new Set()
                      : new Set(readyList.map((c) => c.nodeId)),
                  )
                }
              >
                {chosenIds.length ? t('Clear') : t('Select recommended')}
              </button>
            </div>
          </div>
        ) : null}

        {result ? (
          <div className="rs-cleanup-result" data-testid="research-cleanup-result">
            {t('Cleaned up {n} agent(s), freed {w} folder(s)', {
              n: result.retired.length,
              w: result.retired.filter((r) => r.worktreeRemoved).length,
            })}
            {result.archivedCount ? ` · ${t('archived {n} node(s)', { n: result.archivedCount })}` : ''}
          </div>
        ) : null}

        {loading ? (
          <div className="muted small pad">{t('Checking agents and folders…')}</div>
        ) : !visible.length ? (
          <div className="muted small pad" data-testid="research-cleanup-empty">
            {t('Everything looks clean already.')}
          </div>
        ) : (
          <div className="rs-cleanup-list">
            {readyList.length ? (
              <>
                <div className="rs-cleanup-group">{t('Ready to clean ({n})', { n: readyList.length })}</div>
                {readyList.map(renderRow)}
              </>
            ) : null}
            {cautionList.length ? (
              <>
                <div className="rs-cleanup-group">{t('Review before cleaning ({n})', { n: cautionList.length })}</div>
                {cautionList.map(renderRow)}
              </>
            ) : null}
          </div>
        )}

        {activeCount > 0 ? (
          <div className="muted small">{t('{n} active agent(s) are skipped automatically.', { n: activeCount })}</div>
        ) : null}

        {eligible.length > 0 ? (
          <div className="rs-cleanup-opts">
            <label className="check">
              <input type="checkbox" checked={archiveNodes} onChange={(e) => setArchiveNodes(e.target.checked)} />
              <span>{t('Also hide these nodes from the graph (archive)')}</span>
            </label>
          </div>
        ) : null}

        {error ? <div className="error-text">{error}</div> : null}
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>
            {t('Close')}
          </button>
          <button className="btn btn-primary" disabled={busy || !chosenIds.length} onClick={() => void runClean()} data-testid="research-cleanup-run">
            {busy ? t('Working…') : t('Clean up {n} agent(s)', { n: chosenIds.length })}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function NodeActionModal({
  researchId,
  doc,
  action,
  onClose,
  onDone,
}: {
  researchId: string;
  doc: ResearchDoc;
  action: { kind: 'release' | 'archive' | 'delete'; node: ResearchNode; task?: Task; idleSubtreeIds?: string[] };
  onClose: () => void;
  onDone: () => void;
}) {
  const [releaseOnArchive, setReleaseOnArchive] = useState(true);
  const [archiveNode, setArchiveNode] = useState(false);
  const [forceWorktree, setForceWorktree] = useState(false);
  const [dirtyInfo, setDirtyInfo] = useState<{ uncommitted: number; unmerged: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (action.kind === 'archive') return;
    void call('research:cleanupCandidates', { researchId })
      .then((list) => {
        const hit = list.find((c) => c.nodeId === action.node.id);
        if (hit && (hit.uncommitted > 0 || hit.unmerged > 0)) setDirtyInfo({ uncommitted: hit.uncommitted, unmerged: hit.unmerged });
      })
      .catch(() => {});
  }, [researchId, action.node.id, action.kind]);

  const descendants = useMemo(() => {
    const ids = new Set<string>([action.node.id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const n of doc.nodes) if (n.parent && ids.has(n.parent) && !ids.has(n.id)) (ids.add(n.id), (grew = true));
    }
    return ids.size - 1;
  }, [doc, action.node.id]);

  const run = async () => {
    setBusy(true);
    setError('');
    try {
      if (action.kind === 'archive') {
        if (releaseOnArchive && action.idleSubtreeIds?.length) {
          await call('research:retire', { researchId, nodeIds: action.idleSubtreeIds, forceWorktree: false });
        }
        const fresh = (await call('research:get', { researchId })) ?? doc;
        await call('research:save', {
          researchId,
          doc: {
            ...fresh,
            nodes: fresh.nodes.map((x) => (x.id === action.node.id ? { ...x, archived: true } : x)),
            updatedAt: new Date().toISOString(),
          },
        });
        onDone();
        return;
      }
      const res = await call('research:retire', {
        researchId,
        nodeIds: [action.node.id],
        archiveNodes: action.kind === 'release' ? archiveNode : false,
        deleteNodes: action.kind === 'delete',
        forceWorktree,
      });
      if (res.skipped.length) {
        setError(res.skipped.map((s) => s.reason).join('; '));
        return;
      }
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const title =
    action.kind === 'release'
      ? t('Release {alias}', { alias: action.task?.alias ?? action.node.title })
      : action.kind === 'archive'
        ? t('Archive "{title}"', { title: action.node.title })
        : t('Delete "{title}"', { title: action.node.title });

  const idleCount = action.idleSubtreeIds?.length ?? 0;

  return (
    <Modal title={title} onClose={onClose}>
      <div className="rs-cleanup">
        <div className="small">
          {action.kind === 'release'
            ? t('Stops and removes this agent and frees its folder if clean. Results and findings stay on the graph.')
            : action.kind === 'archive'
              ? t('Hides this branch from the active graph (you can restore it anytime from Archived). All results stay saved.')
              : descendants > 0
                ? t('Deletes this node, its {n} child node(s), and any idle agents attached to them.', { n: descendants })
                : t('Deletes this node and any idle agent attached to it.')}
        </div>
        {action.kind === 'archive' && idleCount > 0 ? (
          <label className="check">
            <input type="checkbox" checked={releaseOnArchive} onChange={(e) => setReleaseOnArchive(e.target.checked)} />
            <span>{t('Also clean up {n} finished agent(s) under this branch', { n: idleCount })}</span>
          </label>
        ) : null}
        {dirtyInfo ? (
          <div className="rs-cleanup-warn small">
            {t('This folder has {c} uncommitted change(s) and {m} unmerged commit(s). By default it will be kept on disk.', {
              c: dirtyInfo.uncommitted,
              m: dirtyInfo.unmerged,
            })}
          </div>
        ) : null}
        {action.kind === 'release' ? (
          <label className="check">
            <input type="checkbox" checked={archiveNode} onChange={(e) => setArchiveNode(e.target.checked)} />
            <span>{t('Also hide this node from the graph (archive)')}</span>
          </label>
        ) : null}
        {dirtyInfo ? (
          <label className="check warn">
            <input type="checkbox" checked={forceWorktree} onChange={(e) => setForceWorktree(e.target.checked)} />
            <span>{t('Force delete folder and discard unsaved changes')}</span>
          </label>
        ) : null}
        {error ? <div className="error-text">{error}</div> : null}
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button className={`btn ${action.kind === 'delete' ? 'btn-danger' : 'btn-primary'}`} disabled={busy} onClick={() => void run()} data-testid="research-node-action-ok">
            {busy ? t('Working…') : action.kind === 'release' ? t('Release') : action.kind === 'archive' ? t('Archive') : t('Delete')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
