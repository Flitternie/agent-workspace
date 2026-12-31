import { useCallback, Fragment, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Select } from './Select';
import { createPortal } from 'react-dom';
import { SideSlot } from '../side-slot';
import { accountKey, commandsFor } from '../../shared/types';
import type { AttentionItem, MemoryRecord, PermissionMode, SlashCommand, Task, TranscriptItem, WorkspaceSnapshot, BtwEntry, ImageRef } from '../../shared/types';
import { PERMISSION_MODES } from './Settings';
import { call, errorText } from '../api';
import { AttentionView } from './AttentionView';
import { foldsTurn, ForceMountDetailsContext, LazyDetails, OPEN_TURNS, groupTranscript, PlanChecklist, PreviewContext, splitTurns, ToolCallRow, ToolGroup, turnSummary } from './Content';
import { FilePreviewPanel } from './FilePreview';
import { ErrorBoundary } from './ErrorBoundary';
import { AgentName, Alias, attentionHeadline, displayName, Icon, isHostOffline, isMainAgent, Kbd, PROVIDER_LABEL, ProviderTag, StatusDot, systemText, warningText } from './bits';
import { Markdown } from './Markdown';
import { ModelPicker } from './ModelPicker';
import { useStatusBarSlot } from '../theme-host';
import { useActiveSkin, type SkinFocusSlotProps } from '../skins';
import { AgentMemoryPanel, MemoryChip, RememberButton, RememberDialog } from './SessionMemory';
import { estimateTokens, PinChip, PinDialog, PinnedContextPanel } from './PinnedContext';
import { extractTranscriptSelection, formatTranscriptItemsForPin } from '../pin-selection';
import { menuAt, useContextMenu } from './ContextMenu';
import { agentMenuItems, canFork, EditableAgentName, isOverviewHidden, isOverviewPinned, isTaskNotificationMuted, RemoveAgentDialog, toggleOverviewPin, toggleTaskNotificationMute, type AgentField } from './AgentMenu';
import { RetryNotice } from './Retry';
import { UsageChips } from './SessionUsage';
import { FindBar } from './FindBar';
import { ConfirmDialog, ForkDialog } from './Dialogs';
import { RemoteControlButton } from './RemoteControl';
import { BtwPanel } from './Btw';
import { SidePanel } from './SidePanel';
import { SessionMap, SessionMiniMap } from './SessionMap';
import { MainLanes, MainLanesMini } from './MainLanes';
import { mainLanes } from '../../shared/main-lanes';
import { chapters } from '../../shared/chapters';
import { sessionMap, type MapGrouping } from '../../shared/session-map';
import { partitionApprovalTurns } from '../../shared/research';
import { sessionChanges, turnChanges } from '../turn-changes';
import { ChangesPanel, type FilesFilter } from './ChangesPanel';
import { SideTabs, type SideTabSpec, type ToolChoice } from './SideTabs';
import { AgentMonitorStrip, MonitorsPanel } from './Monitors';
import { QuickOpen } from './QuickOpen';
import { resolvePosix } from '../../shared/preview';
import { t, language } from '../i18n';
import { OpenInApp } from './OpenInApp';
import { AttachButton, AttachmentStrip, mentionPath, MessageImages, removeFileCard, useAttachments, withFiles } from './Attachments';
import { findAgentIn } from '../../shared/agent-ref';
import { mentionText } from '../../shared/file-match';
import { agentMention, fileCards, MentionHighlight, MentionMenu, useMentions } from './Mentions';
import { CommandMenu, CommandOutputView, splitUserCommand, useCommandMenu } from './CommandMenu';
import { activeSlashCommand, composerMenu } from '../../shared/commandMenu';
import { fileKey, readActive, readTabs, saveActive, savedPreview, savePreview, saveTabs, tabFile, tabTool, toolKey, withTab, type PreviewState, type TabKey, type ToolTab } from '../preview-store';
import { draftText, setDraftText, useDraft } from '../drafts';
import { useRegisterComposerVoiceSlot, useTaskTranscript } from '../state';

export function FocusView({
  snapshot,
  task,
  transcript: transcriptProp,
  now,
  onOpen,
  onOpenResearch,
  onOpenResearchApprovals,
}: {
  snapshot: WorkspaceSnapshot;
  task: Task;
  transcript?: TranscriptItem[];
  now: number;
  onOpen?: (taskId: string) => void;
  onOpenResearch?: (researchId: string) => void;
  onOpenResearchApprovals?: (researchId: string) => void;
}) {
  const liveTranscript = useTaskTranscript(transcriptProp ? null : task.taskId);
  const transcript = transcriptProp ?? liveTranscript;
  /** An @name that is another agent (dropped from the sidebar), and that agent's name as shown. */
  const isAgentRef = (ref: string) => !!findAgentIn(snapshot.tasks, ref);
  const agentNamed = (ref: string) => {
    const other = findAgentIn(snapshot.tasks, ref);
    return other ? displayName(other) : undefined;
  };
  /** Opens the agent a chip names: by name (@结账页方案), or by the session file its conversation is in. */
  const openAgent = (refOrPath: string) => {
    const other = findAgentIn(snapshot.tasks, refOrPath) ?? sessionOwner(refOrPath);
    if (other) onOpen?.(other.taskId);
  };
  /** A mentioned file that holds another agent's conversation (its CLI's session file): that agent's name. */
  const sessionOwner = (path: string) => {
    const id = /([A-Za-z0-9-]{8,80})\.jsonl$/.exec(path)?.[1];
    const session = id ? snapshot.sessions.find((s) => s.nativeSessionId && id.endsWith(s.nativeSessionId)) : undefined;
    return session ? snapshot.tasks.find((t) => t.taskId === session.taskId) : undefined;
  };
  const agentFor = (path: string) => {
    const other = sessionOwner(path);
    return other ? displayName(other) : undefined;
  };
  // Completion reports duplicate the last transcript message here; only show what needs a decision.
  const open = snapshot.attention.filter((a) => a.taskId === task.taskId && a.state === 'open' && a.kind !== 'completion');
  // A question the agent asked in its own words is its message right above: only the newest
  // shows here, as one line (older ones are earlier in the conversation). Native requests
  // (approvals, structured questions) and errors show in full, each.
  const asked = (a: AttentionItem) => a.kind === 'question' && !a.providerRequestId;
  const lastAsked = open.filter(asked).at(-1);
  const items = open.filter((a) => !asked(a) || a === lastAsked);
  const connected = snapshot.connectedTaskIds.includes(task.taskId);
  const connecting = snapshot.connectingTaskIds?.includes(task.taskId);
  const session = snapshot.sessions.find((s) => s.localId === task.sessionLocalId);
  const project = snapshot.projects.find((p) => p.projectId === task.projectId);
  const researchTeam = snapshot.research.find((r) => r.taskIds.includes(task.taskId) || r.leadTaskId === task.taskId || (task.researchId && r.id === task.researchId));
  // The side column: the tabs the user opened (tools and files), one shown, or closed (its tabs kept). Per agent.
  const [tabs, setTabsState] = useState<TabKey[]>(() => readTabs(task.taskId));
  const [active, setActiveState] = useState<TabKey | null>(() => readActive(task.taskId));
  const setTabs = (v: TabKey[]) => {
    saveTabs(task.taskId, v);
    setTabsState(v);
  };
  const setActive = (k: TabKey | null) => {
    saveActive(task.taskId, k);
    setActiveState(k);
  };
  useEffect(() => {
    setTabsState(readTabs(task.taskId));
    setActiveState(readActive(task.taskId));
  }, [task.taskId]);
  /** A tool's tab: opened (at the end) if it is not, and shown. */
  const openTool = (id: ToolTab) => {
    setTabs(withTab(readTabs(task.taskId), toolKey(id)));
    setActive(toolKey(id));
  };
  /** A tool's tab shown, or (`null`) the column closed. */
  const setSideTab = (v: ToolTab | null) => (v ? openTool(v) : setActive(null));
  const toggleTool = (id: ToolTab) => (active === toolKey(id) ? setActive(null) : openTool(id));
  const sideTab = tabTool(active) ?? (tabFile(active) ? 'file' : null);
  // The files the agent changed: in its latest turn, the whole conversation, or not committed yet. Their
  // list shares the side column; closing a file opened from it brings the list back.
  // Only recompute when user turns or diff-carrying tool calls change (not on every streaming text token).
  const diffSig = useMemo(() => {
    let users = 0;
    let tools = '';
    for (let i = 0; i < transcript.length; i++) {
      const it = transcript[i];
      if (it.role === 'user') users++;
      else if (it.role === 'tool' && it.tool) {
        let diffPart = '';
        for (const c of it.tool.content) {
          if (c.type === 'diff') diffPart += `${c.diff.path}:${c.diff.phase ?? ''}:${c.diff.added}:${c.diff.removed},`;
        }
        if (diffPart) tools += `${it.id}:${it.toolStatus ?? ''}:${diffPart};`;
      }
    }
    return `${task.taskId}|${users}|${tools}`;
  }, [task.taskId, transcript]);
  const transcriptForDiffs = useRef(transcript);
  transcriptForDiffs.current = transcript;
  const changes = useMemo(() => turnChanges(transcriptForDiffs.current), [diffSig]);
  const allChanges = useMemo(() => sessionChanges(transcriptForDiffs.current), [diffSig]);
  // The Files tab: the whole tree, or filtered to the files changed (this turn, this conversation, uncommitted).
  const [filesFilter, setFilesFilterState] = useState<FilesFilter>(() => (localStorage.getItem('amw.filesFilter') as FilesFilter | null) ?? 'all');
  const setFilesFilter = (f: FilesFilter) => {
    localStorage.setItem('amw.filesFilter', f);
    setFilesFilterState(f);
  };
  const [quickOpen, setQuickOpen] = useState(false);
  // Side questions ("btw"): asked from the reply box, read in the side column (which they open).
  const [btw, setBtw] = useState<BtwEntry[]>([]);
  const [inject, setInject] = useState({ text: '', n: 0 });
  // Main agent: the request the user unfolded in "waiting on you"; what they write is likely about it.
  const [aboutId, setAboutId] = useState<string | null>(null);
  useEffect(() => setAboutId(null), [task.taskId]);
  // Opened: start its session in the background so the first message does not wait for it.
  // The main process leaves the agent's place, status and flags as they were.
  useEffect(() => {
    void call('task:warm', { taskId: task.taskId }).catch(() => {});
  }, [task.taskId]);
  const aboutItem = aboutId ? snapshot.attention.find((a) => a.id === aboutId && a.state === 'open') : undefined;
  const aboutTask = aboutItem ? snapshot.tasks.find((x) => x.taskId === aboutItem.taskId) : undefined;
  const about = aboutItem && aboutTask ? { id: aboutItem.id, alias: aboutTask.alias, headline: aboutItem.headline } : undefined;
  const taskIdRef = useRef(task.taskId);
  taskIdRef.current = task.taskId;
  useEffect(() => {
    let live = true;
    setBtw([]);
    void call('btw:list', { taskId: task.taskId })
      .then((list) => live && setBtw(list))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [task.taskId]);
  const askBtw = (question: string) => {
    setSideTab('btw');
    if (!question) return;
    const taskId = task.taskId;
    // Shown at once, answered when the agent answers; the main conversation is not touched.
    setBtw((list) => [...list, { id: `pending-${Date.now()}`, question, askedAt: new Date().toISOString() }]);
    void call('btw:ask', { taskId, question })
      .catch(() => undefined)
      .then(() => call('btw:list', { taskId }))
      .then((list) => taskId === taskIdRef.current && setBtw(list))
      .catch(() => {});
  };
  // The session map: its turns as tasks (a model's grouping, cached; structure until then), beside the
  // conversation when the window leaves room, else in the side column.
  const threadRef = useRef<HTMLDivElement>(null);
  const turnCount = useMemo(() => transcript.filter((i) => i.role === 'user').length, [transcript]);
  const [grouping, setGrouping] = useState<MapGrouping | null>(null);
  const settled = task.status !== 'running' && task.status !== 'starting';
  useEffect(() => setGrouping(null), [task.taskId]);
  useEffect(() => {
    if (turnCount < 2 || !settled) return;
    let live = true;
    void call('session:map', { taskId: task.taskId })
      .then((g) => live && setGrouping(g))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [task.taskId, turnCount, settled]);
  const forks = useMemo(() => snapshot.tasks.filter((x) => x.forkedFrom?.taskId === task.taskId), [snapshot.tasks, task.taskId]);
  const mapTasks = useMemo(() => (turnCount >= 2 ? sessionMap(transcript, forks, grouping) : []), [transcript, forks, grouping, turnCount]);
  // The main agent's map: lanes, one per agent it handed work to (instead of one trunk of tasks).
  const main = isMainAgent(task);
  // By chapter: the map draws the current one; earlier chapters fold to a line each.
  const parts = useMemo(() => (main ? chapters(transcript) : []), [main, transcript]);
  const current = parts.at(-1)?.items ?? [];
  const lanes = useMemo(() => (main ? mainLanes(current, snapshot.tasks, snapshot.projects) : null), [main, current, snapshot.tasks, snapshot.projects]);
  // Beside the conversation the room is narrow: fewer columns, and names only on hand-offs.
  const lanesBeside = useMemo(() => (main ? mainLanes(current, snapshot.tasks, snapshot.projects, 4) : null), [main, current, snapshot.tasks, snapshot.projects]);
  const earlier = useMemo(
    () => parts.slice(0, -1).map((c) => ({ key: c.items[0]?.id ?? String(c.start), at: c.at || c.items[0]?.createdAt || '', items: c.items })),
    [parts],
  );
  const hasMap = main ? !!lanes?.lanes.length || earlier.length > 0 : mapTasks.length > 0;
  // Where each lane ends: how that agent is doing now.
  const outcomes = useMemo(() => Object.fromEntries(snapshot.tasks.map((x) => [x.taskId, { status: x.status, summary: x.summary }])), [snapshot.tasks]);
  // Forked from another agent: where this trunk came in.
  const mapOrigin = useMemo(() => {
    const from = task.forkedFrom;
    if (!from) return undefined;
    const parent = snapshot.tasks.find((x) => x.taskId === from.taskId);
    return { taskId: from.taskId, alias: parent?.alias ?? from.alias, name: parent?.name ?? from.alias };
  }, [task.forkedFrom, snapshot.tasks]);
  /** Which session-map layout fits beside the conversation (discrete enum so window resize never re-renders per pixel). */
  const MAP_ROOM = 250;
  const MINI_ROOM = 48;
  const [mapFit, setMapFit] = useState<'beside' | 'mini' | 'none'>('none');
  const [currentTask, setCurrentTask] = useState<string | null>(null);
  useEffect(() => {
    const thread = threadRef.current;
    const scroller = thread?.querySelector<HTMLElement>('.transcript');
    const inner = thread?.querySelector<HTMLElement>('.transcript-inner');
    if (!thread || !scroller || !inner) return;
    let raf = 0;
    const measure = () => {
      const w = scroller.clientWidth;
      const next: 'beside' | 'mini' | 'none' = w - MAP_ROOM - 32 >= 720 ? 'beside' : w - MINI_ROOM - 32 >= 520 ? 'mini' : 'none';
      setMapFit((cur) => (cur === next ? cur : next));
    };
    const scheduleMeasure = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    };
    const track = () => {
      // Right after a jump from the map, its choice stands (the jump's own scrolling does not overrule it).
      if (Date.now() - jumpedAt.current < 900) return;
      // The last turn starting above 40% of the view is the one being read.
      const top = scroller.getBoundingClientRect().top + scroller.clientHeight * 0.4;
      let turn: string | null = null;
      for (const el of scroller.querySelectorAll<HTMLElement>('.msg.user[data-item-id]')) {
        if (el.getBoundingClientRect().top <= top) turn = el.dataset.itemId ?? null;
        else break;
      }
      // At the end of the conversation, the latest task is the one in view (however short it is).
      const atEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
      const owner = atEnd ? mapTasks.at(-1) : (mapTasks.find((x) => turn && x.turnIds.includes(turn)) ?? mapTasks[0]);
      setCurrentTask(owner?.startItemId ?? null);
    };
    measure();
    track();
    const ro = new ResizeObserver(scheduleMeasure);
    ro.observe(scroller);
    scroller.addEventListener('scroll', track, { passive: true });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      ro.disconnect();
      scroller.removeEventListener('scroll', track);
    };
    // Width changes (a preview opening, covering) reach the ResizeObserver.
  }, [mapTasks]);
  const jumpedAt = useRef(0);
  const jumpTo = (turnId: string) => {
    // The task jumped to is the one being read, whether or not the conversation can scroll to it.
    jumpedAt.current = Date.now();
    setCurrentTask(mapTasks.find((x) => x.turnIds.includes(turnId))?.startItemId ?? null);
    window.dispatchEvent(new Event('amw:transcript-leave-end'));
    const selector = `.msg.user[data-item-id="${CSS.escape(turnId)}"]`;
    const el = threadRef.current?.querySelector<HTMLElement>(selector);
    if (el) {
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      return;
    }
    window.dispatchEvent(new CustomEvent('amw:transcript-reveal', { detail: { turnId } }));
    window.requestAnimationFrame(() => {
      threadRef.current?.querySelector<HTMLElement>(selector)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  };
  /**
   * Beside the conversation when the pane can give the map its room and still keep a readable column
   * (centred in what is left); else its outline at the edge, opening the full map in the side column.
   */
  // Opened in the side column by the user, it stays there (dragging the column narrower does not move it
  // beside the conversation under the pointer); closed, it comes back beside when there is room.
  const mapBeside = hasMap && sideTab !== 'map' && mapFit === 'beside';
  // No room for it: its outline (no words) in a strip the column gives up on its right, unless even that
  // would leave too narrow a column; then nothing (nothing floats over the messages).
  const miniFits = !mapBeside && hasMap && (mapFit === 'mini' || mapFit === 'beside');
  // A file preview takes the Memory column while open; closing it brings Memory back if it was on.
  // Kept per agent: back on this agent, its file is shown again. `nonce` marks each request, so
  // asking for the file already shown jumps to the line and flashes instead of reloading it.
  const [preview, setPreviewState] = useState<ShownPreview | null>(() => restored(task.taskId));
  // A file opened in the side column: its tab (added at the end, or the one it has) is shown.
  const setPreview = (path: string | null, opts: { line?: number; diff?: boolean } = {}) => {
    if (path) {
      setTabs(withTab(readTabs(task.taskId), fileKey(path)));
      setActive(fileKey(path));
    }
    return setPreviewState((cur) => {
      if (!path) {
        savePreview(task.taskId, null);
        return null;
      }
      savePreview(task.taskId, { path, ...(opts.line ? { line: opts.line } : {}), ...(opts.diff ? { diff: true } : {}) });
      return { path, line: opts.line, diff: opts.diff, nonce: (cur?.nonce ?? 0) + 1, again: cur?.path === path };
    });
  };
  // ⌘P: open any file of the agent's folder by name.
  useEffect(() => {
    if (isMainAgent(task)) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setQuickOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [task]);
  // The side panels go in the stage's full-height right column; the stage's width is the room the
  // conversation and the preview share, and decides the preview's width and whether it covers.
  const side = useContext(SideSlot);
  const bodyRef = useRef<HTMLDivElement>(null);
  const TOOLS_AVAILABLE = (id: ToolTab) => (id === 'map' ? hasMap : id === 'btw' ? btw.length > 0 : id === 'changes' || id === 'files' ? !main : true);
  // Which panel the side column shows: the shown tab's.
  const sideKind: 'preview' | ToolTab | null =
    sideTab === 'file' ? (preview ? 'preview' : null) : sideTab && TOOLS_AVAILABLE(sideTab) ? sideTab : null;
  // The side column's width as its share of the room, so it grows and shrinks with the window like the
  // conversation does; dragged by the user, kept for next time. A width kept by an earlier version becomes
  // its share of the first room measured.
  const [previewShare, setPreviewShare] = useState<number | null>(() => Number(localStorage.getItem('amw.previewShare')) || (localStorage.getItem('amw.previewWidth') ? null : PREVIEW_SHARE));
  const [bodyW, setBodyW] = useState(0);
  const needBodyW = sideKind !== null || previewShare === null;
  useEffect(() => {
    if (!needBodyW) return;
    const el = side?.parentElement ?? bodyRef.current;
    if (!el) return;
    let raf = 0;
    const commit = (raw: number) => {
      const next = Math.round(raw);
      setBodyW((cur) => (cur === next ? cur : next));
    };
    commit(el.clientWidth);
    const ro = new ResizeObserver(([e]) => {
      const raw = e?.contentRect.width ?? el.clientWidth;
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        commit(raw);
      });
    });
    ro.observe(el);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [side, needBodyW]);
  useEffect(() => {
    if (previewShare === null && bodyW > 0) setPreviewShare(Number(localStorage.getItem('amw.previewWidth')) / bodyW || PREVIEW_SHARE);
  }, [bodyW, previewShare]);
  // Maximized: the side panel (any kind) takes the whole conversation area until restored (Esc) or closed.
  const [previewMax, setPreviewMax] = useState(false);
  useEffect(() => {
    if (!previewMax) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setPreviewMax(false);
    };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [previewMax]);
  const setPreviewWidth = (w: number, persist = false) => {
    if (!bodyW) return;
    const share = w / bodyW;
    setPreviewShare(share);
    if (persist) localStorage.setItem('amw.previewShare', share.toFixed(4));
  };
  useEffect(() => setPreviewState(restored(task.taskId)), [task.taskId]);
  // Too narrow for both (the conversation keeps 400px, a side panel 300px): the panel covers it.
  const narrow = bodyW > 0 && bodyW < PREVIEW_MIN + CONVERSATION_MIN;
  useEffect(() => {
    setPreviewMax(false);
  }, [sideKind]);
  // Every panel alike: beside the conversation when both fit, else (or maximized) in its place.
  const covering = !!sideKind && (previewMax || narrow);
  // The room the map takes right of the conversation: all of it beside, a strip for the outline, or none
  // while the full map is open in the side column.
  const mapRoom = mapBeside ? MAP_ROOM : miniFits && sideKind !== 'map' ? MINI_ROOM : 0;
  const shownWidth = Math.min(Math.max(previewShare !== null && bodyW ? previewShare * bodyW : PREVIEW_WIDTH, PREVIEW_MIN), previewMaxWidth(bodyW));
  // The fork dialog: open, and the message it was opened from (its context menu), if any.
  const [forking, setForking] = useState<false | { fromPrompt?: string }>(false);
  const [syncing, setSyncing] = useState(false);
  // Conversations on this computer can be forked once saved, when their provider supports it.
  const forkable = canFork(snapshot, task);
  const forkFrom = useCallback((prompt: string) => setForking({ fromPrompt: prompt }), []);
  const [error, setError] = useState('');
  const run = (fn: () => Promise<unknown>) => {
    setError('');
    fn().catch((e) => setError(errorText(e)));
  };
  // "Open in default app" only for files on this computer.
  const openExternal = task.host ? undefined : (path: string) => run(() => call('file:open', { taskId: task.taskId, path }));
  const openToolRef = useRef(openTool);
  openToolRef.current = openTool;
  const onPinnedStable = useCallback(() => openToolRef.current('pins'), []);
  const researchApprovalsRef = useRef(onOpenResearchApprovals);
  researchApprovalsRef.current = onOpenResearchApprovals;
  const researchTeamId = researchTeam?.id;
  const onOpenApprovalsStable = useMemo(
    () => (researchTeamId && onOpenResearchApprovals ? () => researchApprovalsRef.current?.(researchTeamId) : undefined),
    [researchTeamId, Boolean(onOpenResearchApprovals)],
  );
  // Keep PreviewContext referentially stable so memo(Transcript) is not defeated on every tick/render.
  const previewFns = useRef({ preview: setPreview, openExternal, agentFor, agentNamed, openAgent });
  previewFns.current = { preview: setPreview, openExternal, agentFor, agentNamed, openAgent };
  const hasOpenExternal = !task.host;
  const previewCtx = useMemo(
    () => ({
      preview: (p: string, opts?: { line?: number }) => previewFns.current.preview(p, opts),
      ...(hasOpenExternal ? { openExternal: (p: string) => previewFns.current.openExternal?.(p) } : {}),
      agentFor: (p: string) => previewFns.current.agentFor(p),
      agentNamed: (r: string) => previewFns.current.agentNamed(r),
      openAgent: (r: string) => previewFns.current.openAgent(r),
    }),
    [hasOpenExternal],
  );

  // A file previewed while it has changes can show them (File / Changes): from the latest turn or the whole
  // conversation (the transcript), or uncommitted ones (read from the repository), as the changes panel shows.
  const sameFile = (p: string) => preview && (p === preview.path || resolvePosix(task.cwd, p) === resolvePosix(task.cwd, preview.path));
  const previewDiffs = !preview ? undefined : (filesFilter === 'turn' ? changes.files : allChanges).find((f) => sameFile(f.path))?.diffs;
  const previewGit = !!preview && filesFilter === 'git';
  // Closing a tab: the one to its left is shown (else the next); the last one closes the column.
  const closeTab = (k: TabKey) => {
    const list = readTabs(task.taskId);
    const at = list.indexOf(k);
    const rest = list.filter((x) => x !== k);
    setTabs(rest);
    if (active !== k) return;
    const next = rest[Math.max(0, at - 1)] ?? null;
    if (!next) return setActive(null);
    const f = tabFile(next);
    if (f) setPreview(f);
    else setActive(next);
  };
  const TOOLS: Record<ToolTab, ToolChoice<ToolTab> | null> = {
    changes: null,
    files: main ? null : { id: 'files', label: t('Files'), icon: 'folder' },
    map: hasMap ? { id: 'map', label: main ? t('Agents') : t('Task index'), icon: 'list' } : null,
    btw: btw.length ? { id: 'btw', label: t('Side questions'), icon: 'btw' } : null,
    pins: main ? null : { id: 'pins', label: t('Pinned context'), icon: 'pin' },
    memory: { id: 'memory', label: t('Memory'), icon: 'remember' },
    monitors: { id: 'monitors', label: t('Monitors'), icon: 'pulse' },
  };
  const shownTabs: SideTabSpec[] = tabs.flatMap((k): SideTabSpec[] => {
    const f = tabFile(k);
    if (f) return [{ key: k, label: f.split('/').pop() ?? f, icon: 'file', title: f }];
    const tool = TOOLS[tabTool(k)!];
    const count =
      tool?.id === 'files' && changes.which === 'current' && changes.files.length
        ? changes.files.length
        : tool?.id === 'pins' && task.pins?.length
          ? task.pins.length
          : undefined;
    return tool ? [{ key: k, label: tool.label, icon: tool.icon, ...(count ? { count } : {}) }] : [];
  });
  const choices = Object.values(TOOLS).filter((c): c is ToolChoice<ToolTab> => !!c && !tabs.includes(toolKey(c.id)));
  const tabStrip = (
    <SideTabs
      tabs={shownTabs}
      active={active}
      onSelect={(k) => (tabFile(k as TabKey) ? setPreview(tabFile(k as TabKey)!) : setActive(k as TabKey))}
      onClose={(k) => closeTab(k as TabKey)}
      choices={choices}
      onAdd={openTool}
      onQuickOpen={main ? undefined : () => setQuickOpen(true)}
    />
  );
  /** The frame every side panel shares: one width, maximize (unless it already covers), close, the tabs. */
  const frame = (onClose: () => void) => ({ width: shownWidth, maximized: covering, onToggleMax: narrow ? undefined : () => setPreviewMax(!previewMax), onClose, tabs: tabStrip });
  /** In the conversation's place, acting on the conversation closes the panel first, so it is seen. */
  const thenConversation = (fn: () => void) => {
    if (!covering) return fn();
    setSideTab(null);
    setTimeout(fn, 50);
  };
  const previewPanel = preview ? (
    <FilePreviewPanel
                task={task}
                path={preview.path}
                line={preview.line}
                nonce={preview.nonce}
                again={preview.again}
                transcript={transcript}
                width={shownWidth}
                maximized={covering}
                onToggleMax={narrow ? undefined : () => setPreviewMax(!previewMax)}
                onClose={() => setSideTab(null)}
                onOpenExternal={openExternal && (() => openExternal(preview.path))}
                diffs={previewGit ? undefined : previewDiffs}
                gitDiff={previewGit}
                showDiff={!!preview.diff && (previewGit || !!previewDiffs?.length)}
                onPick={(p) => {
                  // The chosen file takes the ambiguous name's tab.
                  setTabs(tabs.map((x) => (x === fileKey(preview.path) ? fileKey(p) : x)).filter((x, i, all) => all.indexOf(x) === i));
                  setPreview(p);
                }}
                strip={tabStrip}
                onToggleDiff={(on) => {
                  savePreview(task.taskId, { path: preview.path, ...(preview.line ? { line: preview.line } : {}), ...(on ? { diff: true } : {}) });
                  setPreviewState((cur) => (cur ? { ...cur, diff: on } : cur));
                }}
              />
  ) : null;
  const sidePanelContent =
    sideKind === 'preview' ? (
      previewPanel
    ) : sideKind === 'files' ? (
      <ChangesPanel
        task={task}
        turn={changes}
        session={allChanges}
        filter={filesFilter}
        onFilter={setFilesFilter}
        onOpen={(p, line) => setPreview(p, { line, diff: true })}
        onOpenFile={(p) => setPreview(p)}
        current={preview ? resolvePosix(task.cwd, preview.path) : undefined}
        frame={frame(() => setSideTab(null))}
      />
    ) : sideKind === 'monitors' ? (
      <MonitorsPanel task={task} snapshot={snapshot} frame={frame(() => setSideTab(null))} />
    ) : sideKind === 'map' ? (
      <SidePanel title={main ? t('Agents') : t('Task index')} label={main ? t('Agents') : t('Task index')} testId="session-map-panel" frame={frame(() => setSideTab(null))}>
        {lanes ? (
          <MainLanes earlier={earlier} tasks={snapshot.tasks} projects={snapshot.projects} lanes={lanes.lanes} rows={lanes.rows} outcomes={outcomes} onJump={(id) => thenConversation(() => jumpTo(id))} onOpenAgent={(id) => onOpen?.(id)} />
        ) : (
          <SessionMap tasks={mapTasks} current={currentTask} onJump={(id) => thenConversation(() => jumpTo(id))} onOpenAgent={(id) => onOpen?.(id)} origin={mapOrigin} />
        )}
      </SidePanel>
    ) : sideKind === 'btw' ? (
      <BtwPanel
        task={task}
        entries={btw}
        frame={frame(() => setSideTab(null))}
        onClear={() => {
          setBtw([]);
          setSideTab(null);
          void call('btw:clear', { taskId: task.taskId }).catch(() => {});
        }}
        onBring={(text) => thenConversation(() => setInject((cur) => ({ text, n: cur.n + 1 })))}
      />
    ) : sideKind === 'pins' ? (
      <PinnedContextPanel task={task} frame={frame(() => setSideTab(null))} />
    ) : sideKind === 'memory' ? (
      <AgentMemoryPanel snapshot={snapshot} task={task} frame={frame(() => setSideTab(null))} />
    ) : null;
  const sidePanel = sidePanelContent ? (
    <ErrorBoundary compact resetKey={`${task.taskId}:${sideKind}:${preview?.path ?? ''}:${preview?.nonce ?? 0}`}>
      {sidePanelContent}
    </ErrorBoundary>
  ) : null;
  const { module: activeSkin, sidebarCollapsed, toggleSidebar, showHeaderExpandBtn } = useActiveSkin();
  const statusBar = useStatusBarSlot();
  const canToggleSidebar = showHeaderExpandBtn;
  const hideHeaderControls = !!activeSkin.options?.hideHeaderControls;
  const controlsInBar = !!activeSkin.options?.bottomStatusBar;
  const ComposerControlsSlot = activeSkin.slots?.ComposerControls;
  const ComposerFooterSlot = activeSkin.slots?.ComposerFooter;
  // Shown once: a skin that puts the agent's place (folder, branch) under the composer leaves it out of the header.
  const placeInFooter = !!ComposerFooterSlot;
  const EmptyStageSlot = activeSkin.slots?.EmptyStage;
  const centeredEmpty = !!activeSkin.options?.centeredEmpty && transcript.length === 0 && items.length === 0 && !task.retry;
  const modelControl = <ModelPicker task={task} placement={ComposerControlsSlot || controlsInBar ? 'up' : 'down'} />;
  const permControl = isMainAgent(task) ? null : (
    <span className="perm" data-tip={t('Permissions')}>
      <span className="perm-icon btn btn-icon" aria-hidden>
        <Icon name="shield" />
      </span>
      <Select
        className="perm-select"
        value={task.permissionMode ?? snapshot.settings.permissionMode ?? 'auto'}
        ariaLabel={t('Permissions')}
        testId="task-permission"
        onChange={(mode) => run(() => call('task:setPermissionMode', { taskId: task.taskId, mode: mode as PermissionMode }))}
        options={PERMISSION_MODES.map((m) => ({ value: m.id, label: t(m.label), title: t(m.detail) }))}
      />
    </span>
  );

  return (
    <div className="focus">
      <section className="focus-main">
        <header className="focus-head drag" data-skin="header">
          {canToggleSidebar ? (
            <button type="button" className="btn btn-icon sidebar-toggle" onClick={toggleSidebar} title={t('Toggle sidebar')} aria-label={t('Toggle sidebar')} data-testid="toggle-sidebar">
              <Icon name="sidebar" size={14} />
            </button>
          ) : null}
          {isMainAgent(task) ? (
            <span className="alias alias-lg main-mark" aria-hidden data-skin-slot="header-avatar">
              <Icon name="hub" size={18} />
            </span>
          ) : (
            <Alias alias={task.alias} size="lg" slot="header-avatar" />
          )}
          <div className="focus-ident">
            <div className="focus-name">
              <span className="focus-title-group">
                {researchTeam ? (
                  <>
                    {onOpenResearch ? (
                      <button
                        type="button"
                        className="focus-team-crumb"
                        onClick={() => onOpenResearch(researchTeam.id)}
                        title={`${t('Team: {title}', { title: researchTeam.title })} · ${t('Open team')}`}
                        data-testid="focus-team-crumb"
                      >
                        {researchTeam.title}
                      </button>
                    ) : (
                      <span
                        className="focus-team-crumb"
                        title={t('Team: {title}', { title: researchTeam.title })}
                        data-testid="focus-team-crumb"
                      >
                        {researchTeam.title}
                      </span>
                    )}
                    <span className="focus-team-sep" aria-hidden>/</span>
                  </>
                ) : null}
                <TaskName task={task} tasks={snapshot.tasks} snapshot={snapshot} />
              </span>{' '}
              <SessionTag provider={task.provider} id={session?.nativeSessionId} mode={connected ? session?.integrationMode : undefined} /> {!hideHeaderControls ? modelControl : null} {connecting ? <span role="status" className="muted small">{t('Connecting…')}</span> : <StatusDot status={task.status} connected={connected} hostOffline={isHostOffline(task.host, snapshot.remoteHosts)} />}
            </div>
            <div className="focus-meta mono" data-skin-slot="header-meta">
              <MemoryChip
                snapshot={snapshot}
                task={task}
                open={sideKind === 'memory'}
                onToggle={() => toggleTool('memory')}
              />
              <PinChip task={task} open={sideKind === 'pins'} onToggle={() => toggleTool('pins')} />
              {researchTeam && onOpenResearchApprovals ? (
                <button
                  type="button"
                  className="meta-link"
                  title={t('View team approval log')}
                  onClick={() => onOpenResearchApprovals(researchTeam.id)}
                  data-testid="focus-open-approvals"
                >
                  <Icon name="approve" size={12} /> {t('Approvals')}
                </button>
              ) : null}
              <UsageChips task={task} limits={snapshot.limits?.[accountKey(task)]} now={now} only={['tokens']} />
              {/* Its folder: a click opens it as a tree in the side column (under the composer instead, in skins that put it there). */}
              {/* (Not the coordinator's: it belongs to no project, and its folder is the app's own.) */}
              {placeInFooter || main ? null : (
                <button className="meta-link" title={`${task.host ? `${task.host}:${task.cwd}` : task.cwd}\n${t('Show its files')}`} onClick={() => openTool('files')} data-testid="open-files">
                  <Icon name="folder" size={12} />{' '}
                  <span className="truncate">
                    {task.host ? `${task.host}:` : ''}
                    {project?.name}
                  </span>
                </button>
              )}
              {task.worktree && !placeInFooter ? (
                <span title={task.worktree.path}>
                  <Icon name="branch" size={12} /> <span className="truncate">{task.worktree.branch}</span>
                </span>
              ) : null}
            </div>
          </div>
          <div className="focus-actions">
            {/* In order of use: running it, opening its folder, its session, putting it away (remove last). */}
            {/* Permissions: a menu with its mode's name; in a narrow agent column the same menu behind a shield icon. */}
            {!hideHeaderControls ? permControl : null}
            {task.status === 'running' && connected ? (
              <button className="btn btn-icon" data-tip={t('Interrupt')} aria-label={t('Interrupt')} onClick={() => run(() => call('task:interrupt', { taskId: task.taskId }))}>
                <Icon name="pause" />
              </button>
            ) : null}
            {!connected ? (
              <button
                className="btn btn-icon"
                disabled={connecting}
                onClick={() => run(() => call('task:resume', { taskId: task.taskId }))}
                aria-label={session?.nativeSessionId ? t('Resume session') : t('Start session')}
                data-tip={session?.nativeSessionId ? t('Resume') : t('Start')}
              >
                <Icon name="play" />
              </button>
            ) : (
              <button className="btn btn-icon" data-tip={t('Stop')} aria-label={t('Stop')} onClick={() => run(() => call('task:stop', { taskId: task.taskId }))}>
                <Icon name="power" />
              </button>
            )}
            {/* The agent's folder (its worktree) in the user's own editor, Git app, terminal or Finder. */}
            {!task.host ? <OpenInApp taskId={task.taskId} iconOnly /> : null}
            {/* Sync: after going on with this session elsewhere (the terminal, a desktop or editor app), pick that up here. */}
            {!isMainAgent(task) && session?.nativeSessionId ? (
              <button
                className={`btn btn-icon${syncing ? ' busy' : ''}`}
                disabled={syncing || task.status === 'running' || task.status === 'starting' || open.some((a) => !!a.providerRequestId)}
                aria-label={t('Sync')}
                data-tip={t('Sync')}
                data-testid="sync-session"
                onClick={() => {
                  setSyncing(true);
                  run(() => call('task:sync', { taskId: task.taskId }).finally(() => setSyncing(false)));
                }}
              >
                <Icon name="refresh" />
              </button>
            ) : null}
            {/* Its folder as a tree, in the side column. */}
            {!isMainAgent(task) ? (
              <button
                className={`btn btn-icon${sideKind === 'files' ? ' on' : ''}`}
                aria-label={changes.which === 'current' && changes.files.length ? `${t('Files')} · ${t('{n} changed this turn', { n: changes.files.length })}` : t('Files')}
                aria-pressed={sideKind === 'files'}
                data-tip={t('Files')}
                data-testid="toggle-files"
                onClick={() => toggleTool('files')}
              >
                <Icon name="folder" />
                {/* Files changed this turn: a quiet dot (how many, in the Files tab). */}
                {changes.which === 'current' && changes.files.length ? <span className="btn-dot" data-testid="files-changed-dot" /> : null}
              </button>
            ) : null}
            {/* Remote Control: this agent on a phone, still running here (Claude Code: the Claude app; Codex: the ChatGPT app, with a ChatGPT login). */}
            {(task.provider === 'claude' || task.provider === 'mock' || (task.provider === 'codex' && snapshot.capabilities.find((c) => c.provider === 'codex')?.remoteControl)) && !task.host && !isMainAgent(task) ? (
              <RemoteControlButton task={task} url={snapshot.remoteControl?.[task.taskId]} codex={snapshot.codexRemote?.[task.taskId]} />
            ) : null}
            {/* The main agent: start a new chapter (a fresh session, handed over what is going on now). */}
            {isMainAgent(task) ? (
              <button className="btn btn-icon" data-tip={t('New chapter')} aria-label={t('New chapter')} data-testid="new-chapter" onClick={() => run(() => call('main:newChapter', {}))}>
                <Icon name="plus" />
              </button>
            ) : null}
          </div>
        </header>
        {task.sharedCwdWarning ? (
          <div className="warn-text pad" title={warningText(task.sharedCwdWarning)}>
            <Icon name="alert" size={12} /> {warningText(task.sharedCwdWarning, { maxNames: 3 })}
          </div>
        ) : null}
        {error ? <div className="error-text pad">{error}</div> : null}
        {quickOpen ? (
          <QuickOpen
            task={task}
            onClose={() => setQuickOpen(false)}
            onPick={(p) => setPreview(p)}
          />
        ) : null}
        {forking ? <ForkDialog snapshot={snapshot} task={task} fromPrompt={forking.fromPrompt} onClose={() => setForking(false)} onForked={(id) => onOpen?.(id)} /> : null}

        <div className={`focus-body${centeredEmpty ? ' centered-empty' : ''}`} ref={bodyRef}>
          {/* Kept mounted while the preview is maximized, so the conversation keeps its place. */}
          <div className={`focus-thread${mapRoom ? ' with-map' : ''}${centeredEmpty ? ' centered-empty' : ''}`} hidden={covering} ref={threadRef} style={mapRoom ? { ['--map-room' as string]: `${mapRoom}px` } : undefined}>
            {/* The session map in the room right of the conversation; with no room, its outline, opening the side column. */}
            {mapBeside ? (
              <div className="session-map-beside" style={{ width: MAP_ROOM - 44 }} data-testid="session-map-beside" data-skin="workmap" data-skin-slot="workmap">
                {lanes ? (
                  <MainLanes earlier={earlier} tasks={snapshot.tasks} projects={snapshot.projects} lanes={lanesBeside!.lanes} rows={lanesBeside!.rows} outcomes={outcomes} compact onJump={jumpTo} onOpenAgent={(id) => onOpen?.(id)} />
                ) : (
                  <SessionMap tasks={mapTasks} current={currentTask} onJump={jumpTo} onOpenAgent={(id) => onOpen?.(id)} origin={mapOrigin} />
                )}
              </div>
            ) : mapRoom ? (
              <div data-skin="workmap" data-skin-slot="workmap">
                {lanes ? (
                  <MainLanesMini lanes={lanes.lanes} rows={lanes.rows} onOpen={() => setSideTab('map')} />
                ) : (
                  <SessionMiniMap tasks={mapTasks} current={currentTask} onOpen={() => setSideTab('map')} />
                )}
              </div>
            ) : null}
            <PreviewContext.Provider value={previewCtx}>
              <ErrorBoundary compact resetKey={task.taskId}>
                <Transcript
                  items={transcript}
                  main={isMainAgent(task)}
                  task={task}
                  snapshot={snapshot}
                  onForkFrom={forkable ? forkFrom : undefined}
                  onPinned={onPinnedStable}
                  onOpenApprovals={onOpenApprovalsStable}
                />
              </ErrorBoundary>
            </PreviewContext.Provider>
            {/* Requests wait at the end of the conversation, where the agent asked, above the reply box. */}
            {items.length || task.retry ? (
              <div className="focus-attention" data-testid="focus-attention">
                {task.retry ? <RetryNotice retry={task.retry} /> : null}
                {items.map((i) => (
                  <AttentionView key={i.id} item={i} task={task} now={now} compact shown={asked(i)} />
                ))}
              </div>
            ) : null}
            <AgentMonitorStrip task={task} snapshot={snapshot} onOpen={() => openTool('monitors')} />
            {task.plan ? (
              <div className="pinned-plan">
                <PlanChecklist plan={task.plan} />
              </div>
            ) : null}
            {/* What the agents wait on: one line right above the reply box, unfolding to answer them here (below a
                skin's empty-conversation title, when it shows one). */}
            {isMainAgent(task) && !(centeredEmpty && EmptyStageSlot) ? <WaitingOnYou snapshot={snapshot} now={now} onOpen={onOpen} bar onPick={setAboutId} /> : null}
            {(() => {
              const contextUsage = <UsageChips task={task} limits={snapshot.limits?.[accountKey(task)]} now={now} only={['context']} />;
              const limitsUsage = <UsageChips task={task} limits={snapshot.limits?.[accountKey(task)]} now={now} only={['limits-if-hot']} />;
              const slotProps: SkinFocusSlotProps = {
                snapshot,
                task,
                project,
                transcript,
                now,
                connected,
                isMain: isMainAgent(task),
                sidebarCollapsed,
                toggleSidebar,
                modelControl,
                permControl,
                contextUsage,
                limitsUsage,
              };
              return (
                <>
                  {centeredEmpty && EmptyStageSlot ? <EmptyStageSlot {...slotProps} /> : null}
                  {centeredEmpty && EmptyStageSlot && isMainAgent(task) ? <WaitingOnYou snapshot={snapshot} now={now} onOpen={onOpen} bar onPick={setAboutId} /> : null}
                  <Composer
                    key={task.taskId}
                    task={task}
                    isAgent={isAgentRef}
                    commands={commandsFor(snapshot.commands, task)}
                    onBtw={isMainAgent(task) || snapshot.capabilities.find((c) => c.provider === task.provider)?.sideQuestions === false ? undefined : askBtw}
                    btwCount={btw.length}
                    inject={inject}
                    about={about}
                    onClearAbout={() => setAboutId(null)}
                    footerControls={ComposerControlsSlot ? <ComposerControlsSlot {...slotProps} /> : undefined}
                    side={controlsInBar ? undefined : contextUsage}
                    under={ComposerFooterSlot ? <ComposerFooterSlot {...slotProps} /> : limitsUsage}
                  />
                </>
              );
            })()}
          </div>
          {/* Maximized or too narrow, the preview takes the conversation's place under the header;
              beside it, it is a full-height column on the right (the side slot). */}
          {covering ? sidePanel : null}
        </div>
        {(() => {
          if (!controlsInBar) return null;
          const leftContent = (
            <>
              <span className="workbench-loc mono truncate" title={task.host ? `${task.host}:${task.cwd}` : task.cwd}>
                <Icon name="folder" size={11} /> {task.host ? `${task.host}:` : ''}{project?.name ?? task.cwd}
              </span>
              {task.worktree ? (
                <span className="workbench-branch mono truncate" title={task.worktree.path}>
                  <Icon name="branch" size={11} /> {task.worktree.branch}
                </span>
              ) : null}
            </>
          );
          const rightContent = (
            <>
              {modelControl}
              {permControl}
              <UsageChips task={task} limits={snapshot.limits?.[accountKey(task)]} now={now} only={['context', 'tokens']} />
            </>
          );
          if (statusBar.left && statusBar.right) {
            return (
              <>
                {createPortal(leftContent, statusBar.left)}
                {createPortal(rightContent, statusBar.right)}
              </>
            );
          }
          return (
            <footer className="workbench-bar" data-testid="workbench-bar">
              <span className="workbench-bar-group">{leftContent}</span>
              <span className="workbench-bar-group workbench-bar-right">{rightContent}</span>
            </footer>
          );
        })()}
      </section>
      {(() => {
        if (!sidePanel || covering) return null;
        const panel = (
          <>
            <PanelResizer width={shownWidth} room={bodyW} onChange={(w) => setPreviewWidth(w, false)} onCommit={(w) => setPreviewWidth(w, true)} />
            {sidePanel}
          </>
        );
        return side ? createPortal(panel, side) : panel;
      })()}
    </div>
  );
}

/** The side column's default share of the room it and the conversation split (about 460px in a laptop window). */
const PREVIEW_SHARE = 0.4;
const PREVIEW_WIDTH = 460;
/** The preview never narrower than this; the conversation keeps at least CONVERSATION_MIN. */
const PREVIEW_MIN = 300;
const CONVERSATION_MIN = 400;
/** Widest the preview may be beside the conversation: 70% of the room, leaving the conversation its minimum. */
const previewMaxWidth = (room: number) => (room ? Math.max(PREVIEW_MIN, Math.min(room * 0.7, room - CONVERSATION_MIN)) : Infinity);

interface ShownPreview extends PreviewState {
  nonce: number;
  /** Asked for while already shown: jump and flash rather than reload. */
  again: boolean;
}

function restored(taskId: string): ShownPreview | null {
  const saved = savedPreview(taskId);
  return saved ? { ...saved, nonce: 1, again: false } : null;
}

/** The bar between the conversation and the preview: drag to resize, double-click for the default width. Other pages' side columns use it too. */
export function PanelResizer({
  width,
  room,
  onChange,
  onCommit,
  reset,
  min = PREVIEW_MIN,
}: {
  width: number;
  room: number;
  onChange: (w: number) => void;
  onCommit?: (w: number) => void;
  reset?: number;
  min?: number;
}) {
  // A drag in progress ends with the bar too: if the panel goes while dragging, the pointer is not left as a resize cursor.
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  return (
    <div
      className="panel-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('Resize the side column')}
      title={t('Drag to resize; double-click to reset')}
      data-testid="panel-resizer"
      onDoubleClick={() => {
        const w = reset ?? (room ? room * PREVIEW_SHARE : PREVIEW_WIDTH);
        onChange(w);
        onCommit?.(w);
      }}
      onPointerDown={(e) => {
        e.preventDefault();
        const startX = e.clientX;
        const startW = width;
        let lastW = startW;
        let raf = 0;
        document.body.classList.add('resizing');
        const flush = () => {
          raf = 0;
          onChange(lastW);
        };
        // On the window, so a fast drag that outruns the thin bar (or outlives it) still ends.
        const move = (ev: PointerEvent) => {
          // Room for the conversation stays; the preview never gets too narrow to read.
          lastW = Math.min(previewMaxWidth(room), Math.max(min, startW + (startX - ev.clientX)));
          if (!raf) raf = window.requestAnimationFrame(flush);
        };
        const up = () => {
          if (raf) window.cancelAnimationFrame(raf);
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          window.removeEventListener('pointercancel', up);
          document.body.classList.remove('resizing');
          stop.current = null;
          onChange(lastW);
          onCommit?.(lastW);
        };
        stop.current = up;
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
      }}
    />
  );
}

/**
 * Everything the agents are waiting on, answerable right here (same buttons as on their cards),
 * or by telling the main agent. In the main agent's view (`bar`): one line above the reply box,
 * "N waiting", that unfolds into the list; nothing at all when nothing waits.
 */
export function WaitingOnYou({
  snapshot,
  now,
  onOpen,
  compact,
  limit,
  bar,
  onPick,
  only,
}: {
  snapshot: WorkspaceSnapshot;
  now: number;
  onOpen?: (taskId: string) => void;
  compact?: boolean;
  limit?: number;
  bar?: boolean;
  /** The row the user unfolded themselves (not one opened by itself), or null. */
  onPick?: (attentionId: string | null) => void;
  /** Only these agents' requests (the research page: its agents). */
  only?: (taskId: string) => boolean;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [unfolded, setUnfolded] = useState(false);
  // The bar's open row: undefined = automatic (the only one, when there is one), null = none.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const open = snapshot.attention.filter((a) => a.state === 'open' && a.kind !== 'completion' && snapshot.tasks.some((t) => t.taskId === a.taskId) && (!only || only(a.taskId)));
  // Folds again once everything is answered, so the next request arrives as one line.
  useEffect(() => {
    if (!open.length) setUnfolded(false);
    setPicked((p) => (p && !open.some((a) => a.id === p) ? undefined : p));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open.length]);
  if (!open.length) return null;
  // With several waiting, one line each (expand one to answer) so the list stays short.
  const rows = open.length > 2;
  const list = open.slice(0, limit ?? open.length).map((a) => {
    const worker = snapshot.tasks.find((x) => x.taskId === a.taskId)!;
    if (rows && expanded !== a.id)
      return (
        <div key={a.id} className={`waiting-row kind-${a.kind}`} data-testid="waiting-row">
          <button className="waiting-row-main" onClick={() => setExpanded(a.id)} title={t('Show the request')}>
            <Alias alias={worker.alias} size="sm" />
            <span className="waiting-row-name">
              <AgentName task={worker} />
            </span>
            <span className="waiting-row-text">{attentionHeadline(a)}</span>
          </button>
          {onOpen ? (
            <button className="link small" onClick={() => onOpen(worker.taskId)}>
              {t('Open')}
            </button>
          ) : null}
        </div>
      );
    return (
      <div key={a.id} className="waiting-item" data-testid="waiting-item">
        <div className="waiting-from">
          <Alias alias={worker.alias} size="sm" /> <AgentName task={worker} />
          {onOpen ? (
            <button className="link small" onClick={() => onOpen(worker.taskId)}>
              {t('Open')}
            </button>
          ) : null}
          {rows ? (
            <button className="link small" onClick={() => setExpanded(null)}>
              {t('Show less')}
            </button>
          ) : null}
        </div>
        <AttentionView item={a} task={worker} compact now={now} />
      </div>
    );
  });
  const more = limit && open.length > limit ? <div className="muted small">{t('+{n} more', { n: open.length - limit })}</div> : null;
  if (bar) {
    // Who is waiting, once each, for the folded line.
    const who = [...new Map(open.map((a) => [a.taskId, snapshot.tasks.find((x) => x.taskId === a.taskId)!])).values()];
    return (
      <div className={`waiting waiting-bar${unfolded ? ' open' : ''}`} data-testid="waiting-on-you">
        <div className="waiting-bar-box">
          <button
            className="waiting-bar-head"
            aria-expanded={unfolded}
            onClick={() => {
              // Folded, nothing is unfolded any more: messages are no longer taken as about a request.
              if (unfolded) {
                setPicked(undefined);
                onPick?.(null);
              }
              setUnfolded(!unfolded);
            }}
            data-testid="waiting-bar-toggle"
          >
            <span className="waiting-bar-dot" aria-hidden />
            <span className="waiting-bar-count">{t('{n} waiting on you', { n: open.length })}</span>
            <span className="waiting-bar-who" aria-hidden>
              {who.slice(0, 3).map((w) => (
                <Alias key={w.taskId} alias={w.alias} size="sm" />
              ))}
            </span>
            {!unfolded ? <span className="waiting-bar-peek">{attentionHeadline(open[0])}</span> : <span className="waiting-bar-peek" />}
            <span className="waiting-bar-chevron" aria-hidden>
              <Icon name="chevron" size={12} />
            </span>
          </button>
          {unfolded ? (
            <div className="waiting-bar-list" data-testid="waiting-bar-list">
              {open.map((a) => {
                const worker = snapshot.tasks.find((x) => x.taskId === a.taskId)!;
                // One at a time; a lone request opens by itself.
                const isOpen = picked === undefined ? open.length === 1 : picked === a.id;
                const toggle = () => {
                  setPicked(isOpen ? null : a.id);
                  onPick?.(isOpen ? null : a.id);
                };
                return <WaitingBarRow key={a.id} item={a} task={worker} now={now} open={isOpen} onToggle={toggle} onOpen={onOpen} />;
              })}
            </div>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <div className={`waiting${compact ? ' compact' : ''}`} data-testid="waiting-on-you">
      <div className="section-label">{t('Waiting on you · {n}', { n: open.length })}</div>
      {list}
      {more}
    </div>
  );
}

/** Short kind tags for the bar's rows. */
const KIND_TAG: Record<AttentionItem['kind'], string> = { approval: 'Permission', question: 'Question', error: 'Error', review: 'Review', completion: 'Report', signin: 'Sign-in' };

/** The decisions a permission request can take right on its row: allow (once, if offered) and deny. */
function quickOptions(item: AttentionItem): NonNullable<AttentionItem['options']> {
  if (item.kind !== 'approval' || !item.providerRequestId) return [];
  const opts = item.options ?? [];
  const rejects = (o: (typeof opts)[number]) => (o.kind ? o.kind.startsWith('reject') : /deny|decline|reject/.test(o.id));
  const allow = opts.find((o) => o.kind === 'allow_once') ?? opts.find((o) => !rejects(o) && o.kind !== 'allow_always') ?? opts.find((o) => !rejects(o));
  const deny = opts.find(rejects);
  return [allow, deny].filter((o): o is (typeof opts)[number] => !!o);
}

/**
 * One request in the bar: who, what kind, what; a permission is allowed or denied right here, anything
 * else unfolds below the row (flat, not a card inside the bar) to answer or dismiss it.
 */
function WaitingBarRow({ item, task, now, open, onToggle, onOpen }: { item: AttentionItem; task: Task; now: number; open: boolean; onToggle: () => void; onOpen?: (taskId: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const quick = quickOptions(item);
  const respond = async (decision: string) => {
    setBusy(true);
    setError('');
    try {
      await call('attention:respond', { attentionId: item.id, decision });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const rejects = (o: (typeof quick)[number]) => (o.kind ? o.kind.startsWith('reject') : /deny|decline|reject/.test(o.id));
  return (
    <div className={`wb-row kind-${item.kind}${open ? ' open' : ''}${item.highRisk ? ' high-risk' : ''}`} data-testid="waiting-row" data-kind={item.kind}>
      <div className="wb-line">
        <button className="wb-main" onClick={onToggle} aria-expanded={open} title={open ? t('Show less') : t('Show the request')}>
          <Alias alias={task.alias} size="sm" />
          <span className="wb-name">
            <AgentName task={task} />
          </span>
          <span className="wb-kind">{t(KIND_TAG[item.kind])}</span>
          {item.highRisk ? <span className="wb-risk">{t('high risk')}</span> : null}
          <span className="wb-text">{attentionHeadline(item)}</span>
        </button>
        {quick.map((o) => (
          <button key={o.id} className={`btn btn-sm${rejects(o) ? '' : ' btn-primary'}`} disabled={busy} title={o.description} onClick={() => respond(o.id)}>
            {t(o.label)}
          </button>
        ))}
        {item.kind === 'signin' && item.signIn ? (
          <button className="btn btn-sm btn-primary" disabled={busy} data-testid="signin-open-quick" onClick={() => void call('attention:openLink', { attentionId: item.id }).catch((e) => setError(errorText(e)))}>
            {t('Open in browser')}
          </button>
        ) : null}
        {!quick.length && item.kind === 'question' && item.providerRequestId && !open ? (
          <button className="btn btn-sm btn-primary" onClick={onToggle}>
            {t('Answer')}
          </button>
        ) : null}
        <button className="wb-chevron" onClick={onToggle} aria-label={open ? t('Show less') : t('Show the request')} tabIndex={-1}>
          <Icon name="chevron" size={12} />
        </button>
      </div>
      {error ? <div className="error-text wb-error">{error}</div> : null}
      {open ? (
        <div className="wb-detail" data-testid="waiting-detail">
          {/* Unfolded is asking to read it: all of it, no "Show more" (the list scrolls when it is long). */}
          <AttentionView item={item} task={task} now={now} flat skipOptions={quick.map((o) => o.id)} />
          {onOpen ? (
            <button className="link small wb-open" onClick={() => onOpen(task.taskId)}>
              {t('Open {name}', { name: displayName(task) })}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The agent's label and name in its header: double-click renames the label; right-click offers both. */
function TaskName({ task, tasks, snapshot }: { task: Task; tasks: Task[]; snapshot: WorkspaceSnapshot }) {
  const [editing, setEditing] = useState<AgentField | null>(null);
  const [removing, setRemoving] = useState(false);
  const menu = useContextMenu();
  if (isMainAgent(task))
    return (
      <span className="task-name">
        <AgentName task={task} />
      </span>
    );
  return (
    <span
      className={`task-name${editing ? ' editing' : ''}`}
      data-testid="focus-title"
      onDoubleClick={() => editing || setEditing('name')}
      onContextMenu={(e) =>
        editing ||
        menu.open(
          menuAt(
            e,
            agentMenuItems(task, {
              onRename: setEditing,
              onRemove: () => setRemoving(true),
              pinned: isOverviewPinned(snapshot.settings, task.taskId),
              hiddenFromOverview: isOverviewHidden(snapshot.settings, task.taskId),
              onTogglePin: () => void toggleOverviewPin(snapshot, task.taskId).catch(() => {}),
              notificationsMuted: isTaskNotificationMuted(snapshot.settings, task.taskId),
              onToggleMute: () => void toggleTaskNotificationMute(snapshot, task.taskId).catch(() => {}),
            }),
          ),
        )
      }
      title={editing ? undefined : t('Double-click to rename')}
    >
      <EditableAgentName task={task} tasks={tasks} editing={editing} onDone={() => setEditing(null)} />
      {menu.element}
      {removing ? <RemoveAgentDialog task={task} snapshot={snapshot} onClose={() => setRemoving(false)} /> : null}
    </span>
  );
}

const TURN_WINDOW = 40;

// Memoized: resizing the window (or unrelated workspace snapshots) never re-renders the conversation.
const Transcript = memo(function Transcript({
  items,
  main,
  task,
  snapshot,
  onForkFrom,
  onPinned,
  onOpenApprovals,
}: {
  items: TranscriptItem[];
  main?: boolean;
  task: Task;
  snapshot: WorkspaceSnapshot;
  onForkFrom?: (prompt: string) => void;
  onPinned?: () => void;
  onOpenApprovals?: () => void;
}) {
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const commands = useMemo(() => commandsFor(snapshot.commands, task), [snapshot.commands, task]);
  const [visibleParts, setVisibleParts] = useState(TURN_WINDOW);
  useEffect(() => {
    setVisibleParts(TURN_WINDOW);
  }, [task.taskId]);
  // A fork starts before one of the user's prompts after the first (the first is a new agent).
  const firstPrompt = items.find((x) => x.role === 'user')?.id;
  const ref = useRef<HTMLDivElement>(null);
  // "Keep as memory" on one of the user's messages: the dialog, and the right-click menu that opens it.
  const [remember, setRemember] = useState<string | null>(null);
  // Pending steer actions in flight (avoid double clicks while cancelling/flushing).
  const [steerBusy, setSteerBusy] = useState<string | null>(null);
  const withdrawSteer = async (itemId: string) => {
    if (steerBusy === itemId) return;
    setSteerBusy(itemId);
    try {
      const res = await call('task:cancelSteer', { taskId: task.taskId, itemId });
      if (res.cancelled && res.text) {
        const cur = draftText(task.taskId).trim();
        setDraftText(task.taskId, cur ? `${res.text}\n${cur}` : res.text);
      }
    } finally {
      setSteerBusy((cur) => (cur === itemId ? null : cur));
    }
  };
  const flushSteer = async (itemId: string) => {
    if (steerBusy === itemId) return;
    setSteerBusy(itemId);
    try {
      await call('task:flushSteer', { taskId: task.taskId, itemId });
    } finally {
      setSteerBusy((cur) => (cur === itemId ? null : cur));
    }
  };
  // "Pin to context" on a message, cross-message selection, or multi-selected messages (stays anchored across compactions).
  const existingPins = task.pins ?? [];
  const latestPinId = existingPins[existingPins.length - 1]?.id;
  const [pinDraft, setPinDraft] = useState<{ body: string; sourceItemId?: string; appendPinId?: string } | null>(null);
  // Floating "Pin selection" bar when the user highlights text within or across conversation messages.
  const [selPin, setSelPin] = useState<{ x: number; y: number; text: string; sourceItemId?: string; count: number } | null>(null);
  // Lightweight multi-message pick mode (entered from message right-click menu).
  const [pickPinIds, setPickPinIds] = useState<Set<string> | null>(null);
  useEffect(() => {
    setSelPin(null);
    setPickPinIds(null);
  }, [task.taskId]);
  useEffect(() => {
    if (!pickPinIds) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPickPinIds(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pickPinIds]);
  useEffect(() => {
    if (main) return;
    const hide = () => setSelPin(null);
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) setSelPin(null);
    };
    document.addEventListener('selectionchange', onSelectionChange);
    window.addEventListener('resize', hide);
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
      window.removeEventListener('resize', hide);
    };
  }, [main]);
  const checkSelectionPin = () => {
    if (main || pickPinIds) return setSelPin(null);
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return setSelPin(null);
    const host = ref.current;
    if (!host) return setSelPin(null);
    const range = sel.getRangeAt(0);
    const extracted = extractTranscriptSelection(range, host);
    if (!extracted || (extracted.count === 1 && extracted.text.length < 4)) return setSelPin(null);
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) return setSelPin(null);
    setSelPin({
      x: Math.max(110, Math.min(window.innerWidth - 110, rect.left + rect.width / 2)),
      y: Math.max(44, rect.top - 8),
      text: extracted.text,
      sourceItemId: extracted.sourceItemId,
      count: extracted.count,
    });
  };
  const togglePickPin = (id: string) => {
    setPickPinIds((prev) => {
      if (!prev) return null;
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const openMessageMenu = (e: React.MouseEvent, item: TranscriptItem) => {
    const sel = window.getSelection();
    const host = ref.current;
    const extracted =
      sel && !sel.isCollapsed && sel.rangeCount && host && sel.getRangeAt(0).intersectsNode(e.currentTarget)
        ? extractTranscriptSelection(sel.getRangeAt(0), host)
        : null;
    const picked = extracted?.text ?? '';
    const text = picked || item.text;
    const multiCount = extracted?.count ?? 1;
    menu.open(
      menuAt(
        e,
        [
          !main && !!text.trim() && {
            id: 'pin',
            label: picked
              ? multiCount > 1
                ? t('Pin {n} selected messages…', { n: multiCount })
                : t('Pin selection to context…')
              : t('Pin to context…'),
            icon: 'pin' as const,
            onSelect: () => {
              setSelPin(null);
              setPinDraft({ body: text, sourceItemId: extracted?.sourceItemId ?? item.id });
            },
          },
          !main && !!text.trim() && !!latestPinId && {
            id: 'pin-append',
            label: picked ? t('Append selection to pin…') : t('Append to pinned context…'),
            icon: 'plus' as const,
            onSelect: () => {
              setSelPin(null);
              setPinDraft({ body: text, sourceItemId: extracted?.sourceItemId ?? item.id, appendPinId: latestPinId });
            },
          },
          !main && !!item.text.trim() && {
            id: 'pin-multi',
            label: t('Select multiple messages to pin…'),
            icon: 'list' as const,
            onSelect: () => {
              setSelPin(null);
              window.getSelection()?.removeAllRanges();
              setPickPinIds(new Set([item.id]));
            },
          },
          item.role === 'user' && item.via !== 'main' && item.via !== 'agent' && { id: 'remember', label: t('Keep as memory…'), icon: 'remember' as const, onSelect: () => setRemember(item.id) },
          !!text.trim() && { id: 'copy', label: picked ? t('Copy selection') : t('Copy'), icon: 'copy' as const, onSelect: () => void navigator.clipboard.writeText(text).catch(() => {}) },
          item.role === 'user' && item.id !== firstPrompt && !!onForkFrom && !!item.text.trim() && { id: 'fork-from', label: t('Fork from here…'), icon: 'branch' as const, onSelect: () => onForkFrom(item.text) },
        ],
        'message-menu',
      ),
    );
  };
  // Right-click on a message: Copy, and on what the user said themselves, Keep as memory.
  const menu = useContextMenu();
  const stick = useRef(true);
  // Whether the view is at the end of the conversation: it leaves it only by moving up (content growing below,
  // as highlighting does, is no leaving), and is back when it reaches the end again.
  const atEnd = useRef(true);
  const lastTop = useRef(0);
  // ⌘F: find in this conversation (folded turns included).
  const inner = useRef<HTMLDivElement>(null);
  const [finding, setFinding] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'f' || e.shiftKey || e.altKey) return;
      e.preventDefault();
      setFinding(true);
      window.dispatchEvent(new CustomEvent('amw:find-again'));
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  // Another agent opened in this same view: it starts at its end (where the reader was in the last one,
  // scrolled up or not, says nothing about this one).
  useLayoutEffect(() => {
    stick.current = true;
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [task.taskId]);
  // A message the user just sent: back to the end, following what the agent does with it.
  const lastSent = [...items].reverse().find((i) => i.role === 'user' && i.via !== 'main' && i.via !== 'agent')?.id;
  const seenSent = useRef(lastSent);
  useLayoutEffect(() => {
    const el = ref.current;
    if (lastSent !== seenSent.current) {
      seenSent.current = lastSent;
      stick.current = true;
    }
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items]);
  // Only the reader scrolling up leaves the end: a wheel, a touch, the scrollbar or a key, just before
  // the scroll. Scrolls the view makes itself (keeping to the end while content grows, code
  // highlighted a moment later) never do, however far they move.
  const userScrolledAt = useRef(0);
  const byUser = () => (userScrolledAt.current = Date.now());
  // A jump elsewhere (the session map) is the reader's too.
  useEffect(() => {
    const leave = () => (stick.current = false);
    const reveal = () => setVisibleParts(Infinity);
    window.addEventListener('amw:transcript-leave-end', leave);
    window.addEventListener('amw:transcript-reveal', reveal);
    return () => {
      window.removeEventListener('amw:transcript-leave-end', leave);
      window.removeEventListener('amw:transcript-reveal', reveal);
    };
  }, []);
  // Also when the size changes (the preview opens or is resized, the window, images loading):
  // a conversation that was at its end stays at its end.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    // Only if the view was at its end: messages coming into view higher up take their real height then (they are
    // not laid out off screen), which must not pull a conversation read further up back to its end.
    // Coalesce into rAF to avoid synchronous scrollHeight reflows inside ResizeObserver on every drag frame.
    const keep = () => {
      if (!stick.current || !atEnd.current || raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        if (stick.current && atEnd.current) el.scrollTop = el.scrollHeight;
      });
    };
    const ro = new ResizeObserver(keep);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);
  const { order, turns, parts } = useMemo(() => {
    const shown = items.filter((i) => i.tool?.name !== 'ToolSearch');
    const ord = new Map(shown.map((x, n) => [x.id, n]));
    const trn = splitTurns(shown);
    return { order: ord, turns: trn, parts: partitionApprovalTurns(trn) };
  }, [items]);
  const hiddenParts = finding ? 0 : Math.max(0, parts.length - visibleParts);
  const shownParts = hiddenParts > 0 ? parts.slice(hiddenParts) : parts;
  const renderEntry = (entry: TranscriptItem | TranscriptItem[] | { notices: TranscriptItem[] }) => {
          if (Array.isArray(entry)) return <ToolGroup key={entry[0].id} items={entry} main={main} />;
          if ('notices' in entry) return <NoticeGroup key={entry.notices[0].id} notices={entry.notices} />;
          const item = entry;
          if (item.role === 'tool') return <ToolCallRow key={item.id} item={item} />;
          if (item.role === 'thought')
            return (
              <LazyDetails
                key={item.id}
                className="msg thought"
                summary={
                  <summary>
                    <Icon name="bulb" size={13} /> {t('Thinking')}{item.streaming ? '…' : ''}
                  </summary>
                }
              >
                {() => <Markdown text={item.text} />}
              </LazyDetails>
            );
          if (item.role === 'system' && item.chapter)
            return (
              <div key={item.id} className="chapter-divider" data-testid="chapter-divider">
                <span>
                  {t('A new chapter')} · {new Date(item.createdAt).toLocaleString(language() === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                  {item.chapter.reason === 'idle' ? ` · ${t('after a long pause')}` : item.chapter.reason === 'long' ? ` · ${t('after a long stretch')}` : ''}
                </span>
              </div>
            );
          if (item.role === 'plan') {
            const picked = !!pickPinIds?.has(item.id);
            return (
              <div
                key={item.id}
                className={`msg plan-proposal${pickPinIds ? ' pickable' : ''}${picked ? ' pick-selected' : ''}`}
                data-role="plan"
                data-item-id={item.id}
                data-testid="plan-proposal"
                onClick={
                  pickPinIds
                    ? (e) => {
                        e.preventDefault();
                        togglePickPin(item.id);
                      }
                    : undefined
                }
                onContextMenu={(e) => openMessageMenu(e, item)}
              >
                {pickPinIds ? <span className={`msg-pick-check${picked ? ' checked' : ''}`} aria-hidden>{picked ? <Icon name="check" size={10} /> : null}</span> : null}
                <div className="section-label">
                  <Icon name="list" size={12} /> {t('Proposed plan')}
                </div>
                <Markdown text={item.text} />
              </div>
            );
          }
          const pinnable = item.role === 'user' || item.role === 'assistant';
          const picked = pinnable && !!pickPinIds?.has(item.id);
          return (
            <div
              key={item.id}
              className={`msg ${item.role}${item.steerPending ? ' steer-pending' : ''}${pinnable && pickPinIds ? ' pickable' : ''}${picked ? ' pick-selected' : ''}`}
              data-role={item.role}
              data-item-id={item.id}
              onClick={
                pinnable && pickPinIds
                  ? (e) => {
                      e.preventDefault();
                      togglePickPin(item.id);
                    }
                  : undefined
              }
              onContextMenu={pinnable ? (e) => openMessageMenu(e, item) : undefined}
            >
              {pinnable && pickPinIds ? <span className={`msg-pick-check${picked ? ' checked' : ''}`} aria-hidden>{picked ? <Icon name="check" size={10} /> : null}</span> : null}
              {item.role === 'user' ? <div className="msg-via">
                  {item.via === 'main' ? t('Coordinator') : item.via === 'agent' ? t('Another agent') : t('You')}
                  {item.via === 'voice' ? ` · ${t('voice')}` : item.via === 'card' ? ` · ${t('from tile')}` : item.via === 'main' ? ` · ${t('on your behalf')}` : ''}
                  {item.delivery === 'steer' ? <span className="delivery-tag">{t('added mid-turn')}</span> : null}
                  {item.delivery === 'interrupt' ? <span className="delivery-tag interrupt">{t('stopped the turn')}</span> : null}
                  {item.steerPending || (item.via !== 'main' && item.via !== 'agent') ? (
                    <span className="msg-via-actions">
                      {item.steerPending && item.steerCanFlush ? (
                        <button
                          type="button"
                          className="msg-via-btn steer-flush"
                          disabled={steerBusy === item.id}
                          onClick={() => void flushSteer(item.id)}
                          title={t('Send immediately without waiting')}
                          aria-label={t('Send now')}
                          data-testid="steer-flush"
                        >
                          <Icon name="send" size={13} />
                        </button>
                      ) : null}
                      {item.steerPending ? (
                        <button
                          type="button"
                          className="msg-via-btn steer-withdraw"
                          disabled={steerBusy === item.id}
                          onClick={() => void withdrawSteer(item.id)}
                          title={t('Withdraw this message before the agent reads it')}
                          aria-label={t('Withdraw')}
                          data-testid="steer-withdraw"
                        >
                          <Icon name="undo" size={13} />
                        </button>
                      ) : null}
                      {/* What the user said themselves can become memory (not what the main agent relayed). */}
                      {item.via !== 'main' && item.via !== 'agent' ? <RememberButton onClick={() => setRemember(item.id)} /> : null}
                    </span>
                  ) : null}
                </div> : null}
              {item.role === 'user' && item.images?.length ? <MessageImages images={item.images} /> : null}
              {item.role === 'user' && !item.text.trim() && item.images?.length ? null : item.role === 'system' && item.memoryUpdate?.length ? (
                <details className="msg-system memory-sent" data-testid="memory-sent">
                  <summary>
                    <Icon name="spark" size={11} /> {t('Memory sent with this message: {n}', { n: item.memoryUpdate.length })}
                  </summary>
                  <ul>
                    {item.memoryUpdate.map((b, i) => (
                      <li key={i} className={b.startsWith('✕ ') ? 'gone' : ''}>
                        {b.startsWith('✕ ') ? `${t('No longer applies')}: ${b.slice(2)}` : b}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : item.role === 'system' && item.pinUpdate?.items.length ? (
                <details className="msg-system memory-sent pin-sent" data-testid="pin-sent">
                  <summary>
                    <Icon name="pin" size={11} />{' '}
                    {item.pinUpdate.reason === 'compaction'
                      ? t('Pinned context re-anchored after compaction: {n}', { n: item.pinUpdate.items.length })
                      : t('Pinned context synced with this message: {n}', { n: item.pinUpdate.items.length })}
                  </summary>
                  <ul>
                    {item.pinUpdate.items.map((b, i) => (
                      <li key={i} className={b.startsWith('✕ ') ? 'gone' : ''}>
                        {b.startsWith('✕ ') ? `${t('Unpinned')}: ${b.slice(2)}` : b}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : item.role === 'system' && item.commandOutput ? (
                <CommandOutputView text={item.text} output={item.commandOutput} />
              ) : item.role === 'system' ? (
                <div className="msg-system">{systemText(item.text)}</div>
              ) : (() => {
                const cmd = splitUserCommand(item, commands);
                if (!cmd) return <Markdown text={item.text} streaming={item.streaming} mentions={item.role === 'user'} />;
                const multiline = cmd.rest.includes('\n');
                return (
                  <div className={`user-cmd-msg${multiline ? ' multiline' : ''}`} data-testid="user-command-msg">
                    <span className={`command-chip${cmd.kind === 'skill' ? ' skill' : ''}`}>
                      <Icon name={cmd.kind === 'builtin' ? 'btw' : cmd.kind === 'skill' ? 'spark' : 'terminal'} size={11} />
                      <span className="mono">/{cmd.name}</span>
                    </span>
                    {cmd.rest ? <Markdown text={cmd.rest} streaming={item.streaming} mentions /> : null}
                  </div>
                );
              })()}
              {item.streaming ? <span className="cursor" aria-hidden /> : null}
            </div>
          );
          };
  return (
    <ForceMountDetailsContext.Provider value={finding}>
    {finding ? <FindBar scope={inner} version={`${items.length}:${hiddenParts}`} onClose={() => setFinding(false)} onJump={() => (stick.current = false)} /> : null}
    <div
      className={`transcript${pickPinIds ? ' pin-picking' : ''}`}
      ref={ref}
      data-testid="transcript"
      data-skin="chat"
      onWheel={byUser}
      onTouchMove={byUser}
      onPointerDown={byUser}
      onMouseUp={checkSelectionPin}
      onKeyDown={byUser}
      onScroll={(e) => {
        const el = e.currentTarget;
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 60) atEnd.current = true;
        else if (el.scrollTop < lastTop.current - 2) atEnd.current = false;
        lastTop.current = el.scrollTop;
        if (atEnd.current) stick.current = true;
        else if (Date.now() - userScrolledAt.current < 800) stick.current = false;
      }}
    >
      <div className="transcript-inner" ref={inner}>
        {items.length === 0 ? <div className="muted pad">{t('No messages yet.')}</div> : null}
        {hiddenParts > 0 ? (
          <div className="transcript-earlier" data-testid="transcript-earlier">
            <button type="button" className="btn btn-sm" onClick={() => setVisibleParts((n) => n + TURN_WINDOW)}>
              {t('Show {n} earlier turns', { n: Math.min(TURN_WINDOW, hiddenParts) })}
            </button>
            {hiddenParts > TURN_WINDOW ? (
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setVisibleParts(Infinity)}>
                {t('Show all ({n} hidden)', { n: hiddenParts })}
              </button>
            ) : null}
          </div>
        ) : null}
        {shownParts.map((part) => {
          const entries = (list: TranscriptItem[]) => groupNotices(groupTranscript(list, main), main).map(renderEntry);
          if (part.kind === 'approvals') {
            return (
              <LazyDetails
                key={`ap-${part.turns[0]?.user?.id ?? part.startIndex}`}
                className="turn-fold approval-turns-fold"
                data-testid="approval-turns-fold"
                summary={
                  <summary>
                    <Icon name="chevron" size={11} />
                    <Icon name="approve" size={12} />
                    <span>{t(part.turns.length === 1 ? '{n} team approval hidden from chat' : '{n} team approvals hidden from chat', { n: part.turns.length })}</span>
                    {onOpenApprovals ? (
                      <button
                        type="button"
                        className="link small approval-turns-link"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onOpenApprovals();
                        }}
                      >
                        {t('Approvals')}
                      </button>
                    ) : null}
                  </summary>
                }
              >
                {() => (
                  <div className="turn-steps">
                    {part.turns.map((turn, j) => (
                      <Fragment key={turn.user?.id ?? `ap-${part.startIndex}-${j}`}>
                        {entries([...(turn.user ? [turn.user] : []), ...turn.steps, ...(turn.final ? [turn.final] : [])].sort((x, y) => order.get(x.id)! - order.get(y.id)!))}
                      </Fragment>
                    ))}
                  </div>
                )}
              </LazyDetails>
            );
          }
          const { turn, index: i } = part;
          if (!foldsTurn(turn, i, turns.length, snapshot.settings.openTurns ?? OPEN_TURNS)) return <Fragment key={turn.user?.id ?? `t${i}`}>{entries([...(turn.user ? [turn.user] : []), ...turn.steps, ...(turn.final ? [turn.final] : [])].sort((x, y) => order.get(x.id)! - order.get(y.id)!))}</Fragment>;
          // An earlier turn: the message, what the agent did folded into one line, and its answer.
          const hasMemorySent = turn.steps.some((x) => !!x.memoryUpdate?.length);
          return (
            <Fragment key={turn.user?.id ?? `t${i}`}>
              {turn.user ? renderEntry(turn.user) : null}
              <LazyDetails
                className="turn-fold"
                data-testid="turn-fold"
                eager={hasMemorySent}
                summary={
                  <summary>
                    <Icon name="chevron" size={11} />
                    <span>{turnSummary(turn)}</span>
                    {turn.steps.some((x) => x.toolStatus === 'failed') ? <span className="turn-fold-failed" aria-hidden /> : null}
                  </summary>
                }
              >
                {() => <div className="turn-steps">{entries(turn.steps)}</div>}
              </LazyDetails>
              {turn.final ? renderEntry(turn.final) : null}
            </Fragment>
          );
        })}
      </div>
      {menu.element}
      {remember ? <RememberDialog task={task} itemId={remember} snapshot={snapshotRef.current} onClose={() => setRemember(null)} /> : null}
      {pinDraft ? (
        <PinDialog
          taskId={task.taskId}
          initialBody={pinDraft.body}
          sourceItemId={pinDraft.sourceItemId}
          existingPins={existingPins}
          initialAppendPinId={pinDraft.appendPinId}
          onClose={() => setPinDraft(null)}
          onSaved={onPinned}
        />
      ) : null}
      {pickPinIds ? (
        (() => {
          const pickedBody = formatTranscriptItemsForPin(items, pickPinIds);
          const pickedTok = estimateTokens(pickedBody);
          const firstPickedId = items.find((i) => pickPinIds.has(i.id))?.id;
          return (
            <div className="pin-pick-bar" data-testid="pin-pick-bar">
              <div className="pin-pick-info">
                <Icon name="pin" size={12} />
                <span>{t('{n} messages selected', { n: pickPinIds.size })}</span>
                {pickedTok > 0 ? <span className="muted mono small">~{pickedTok} tok</span> : null}
              </div>
              <div className="pin-pick-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setPickPinIds(null)}
                  data-testid="pin-pick-cancel"
                >
                  {t('Cancel')}
                </button>
                {latestPinId ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!pickedBody}
                    onClick={() => {
                      setPinDraft({ body: pickedBody, sourceItemId: firstPickedId, appendPinId: latestPinId });
                      setPickPinIds(null);
                    }}
                    data-testid="pin-pick-append"
                  >
                    <Icon name="plus" size={11} />
                    {t('Append to pin')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={!pickedBody}
                  onClick={() => {
                    setPinDraft({ body: pickedBody, sourceItemId: firstPickedId });
                    setPickPinIds(null);
                  }}
                  data-testid="pin-pick-confirm"
                >
                  <Icon name="pin" size={11} />
                  {t('Pin together')}
                </button>
              </div>
            </div>
          );
        })()
      ) : null}
      {selPin
        ? createPortal(
            <div
              className="pin-sel-pop"
              style={{ left: selPin.x, top: selPin.y }}
              onMouseDown={(e) => e.preventDefault()}
            >
              <button
                type="button"
                className="pin-sel-btn"
                data-testid="selection-pin-btn"
                onClick={() => {
                  setPinDraft({ body: selPin.text, sourceItemId: selPin.sourceItemId });
                  setSelPin(null);
                  window.getSelection()?.removeAllRanges();
                }}
              >
                <Icon name="pin" size={11} />
                {selPin.count > 1 ? t('Pin {n} messages', { n: selPin.count }) : t('Pin selection')}
              </button>
              {latestPinId ? (
                <>
                  <span className="pin-sel-sep" aria-hidden />
                  <button
                    type="button"
                    className="pin-sel-btn"
                    data-testid="selection-append-btn"
                    onClick={() => {
                      setPinDraft({ body: selPin.text, sourceItemId: selPin.sourceItemId, appendPinId: latestPinId });
                      setSelPin(null);
                      window.getSelection()?.removeAllRanges();
                    }}
                  >
                    <Icon name="plus" size={11} />
                    {t('Append')}
                  </button>
                </>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </div>
    </ForceMountDetailsContext.Provider>
  );
}, (prev, next) =>
  prev.items === next.items &&
  prev.main === next.main &&
  prev.task.taskId === next.task.taskId &&
  prev.task.pins === next.task.pins &&
  prev.task.provider === next.task.provider &&
  prev.task.host === next.task.host &&
  prev.snapshot.settings.openTurns === next.snapshot.settings.openTurns &&
  prev.snapshot.settings.toolsOpen === next.snapshot.settings.toolsOpen &&
  prev.snapshot.settings.language === next.snapshot.settings.language &&
  prev.snapshot.commands === next.snapshot.commands &&
  prev.onForkFrom === next.onForkFrom &&
  prev.onPinned === next.onPinned &&
  prev.onOpenApprovals === next.onOpenApprovals,
);

/** A worker's "waiting on you" / "request is settled" note in the main agent's conversation. */
const NOTICE_RE = /^(.+?)(?: is waiting on you \((?:permission|question)\): |'s request is settled: )/;

/**
 * In the main agent's conversation, consecutive worker notes fold into one line: with
 * many agents waiting they would otherwise fill the conversation, repeating the list above.
 */
function groupNotices(entries: Array<TranscriptItem | TranscriptItem[]>, main?: boolean): Array<TranscriptItem | TranscriptItem[] | { notices: TranscriptItem[] }> {
  if (!main) return entries;
  const out: Array<TranscriptItem | TranscriptItem[] | { notices: TranscriptItem[] }> = [];
  let run: TranscriptItem[] = [];
  const flush = () => {
    if (run.length >= 2) out.push({ notices: run });
    else out.push(...run);
    run = [];
  };
  for (const e of entries) {
    if (!Array.isArray(e) && e.role === 'system' && NOTICE_RE.test(e.text)) run.push(e);
    else {
      flush();
      out.push(e);
    }
  }
  flush();
  return out;
}

function NoticeGroup({ notices }: { notices: TranscriptItem[] }) {
  const waiting = notices.filter((n) => / is waiting on you \(/.test(n.text)).length;
  const settled = notices.length - waiting;
  const names = [...new Set(notices.map((n) => NOTICE_RE.exec(n.text)?.[1] ?? ''))].filter(Boolean);
  const parts = [waiting ? t('{n} requests from agents', { n: waiting }) : '', settled ? t('{n} settled', { n: settled }) : ''].filter(Boolean).join(' · ');
  return (
    <LazyDetails
      className="msg notices"
      data-testid="notice-group"
      summary={
        <summary className="msg-system">
          <Icon name="chevron" size={10} />
          {parts} — {names.slice(0, 4).join(', ')}
          {names.length > 4 ? ` +${names.length - 4}` : ''}
        </summary>
      }
    >
      {() =>
        notices.map((n) => (
          <div key={n.id} className="msg-system">
            {systemText(n.text)}
          </div>
        ))
      }
    </LazyDetails>
  );
}

/**
 * Where a box sends when it is not an agent's own (the research page): who it goes to, what to show,
 * and how to send. The box is the same; what only fits one agent's conversation (commands, side
 * questions, suggestions, stop and send) is left out.
 */
export interface ComposerTarget {
  label: ReactNode;
  placeholder: string;
  send: (text: string, images: ImageRef[]) => Promise<{ ok: boolean; error?: string }>;
  disabled?: boolean;
  /** A chip above the box: what the message is about, with a way to take it back. */
  about?: { label: string; text: string; clearLabel: string; onClear: () => void };
  /** Questions that fit here, offered while the box is empty: a click puts one in the box (to edit or send). */
  chips?: string[];
}

export function Composer({
  task,
  target,
  onBtw,
  btwCount = 0,
  inject,
  about,
  onClearAbout,
  side,
  under,
  footerControls,
  isAgent,
  voiceKey,
  commands,
}: {
  /** The agent the box is for (on the research page: the one a message would reach, if it exists yet). */
  /** Whose spoken drafts this box shows (default: its agent's; the research page names its own box). */
  voiceKey?: string;
  task?: Task;
  target?: ComposerTarget;
  /** Beside the box, outside it on the right, level with its bottom (the context used). */
  side?: ReactNode;
  /** Shown under the box, on the right (the account's limits, when close). */
  under?: ReactNode;
  /** Optional model/permission controls docked inside the composer toolbar (Codex / Claude layouts). */
  footerControls?: ReactNode;
  onBtw?: (question: string) => void;
  btwCount?: number;
  inject?: { text: string; n: number };
  /** The request the message is likely about (unfolded above): sent along as a hint, shown here. */
  about?: { id: string; alias: string; headline: string };
  onClearAbout?: () => void;
  /** Whether an @name in the box is another agent (dropped from the sidebar): marked like a file. */
  isAgent?: (ref: string) => boolean;
  /** The "/" commands the agent's CLI accepts (`commandsFor`). */
  commands?: SlashCommand[];
}) {
  const composerVoiceRef = useRegisterComposerVoiceSlot();
  // The unsent message is the agent's, not the box's: it is still there after the Overview or another
  // agent, and the agent's Overview tile shows the same text.
  // (On the research page the box may have no agent yet: its draft is the page's.)
  const draftKey = task?.taskId ?? 'research';
  const [draft, setDraft] = useDraft(draftKey);
  const box = useRef<HTMLTextAreaElement>(null);
  // Back to a message left half-written: ready to go on where it ended.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !el.value) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  /** The bubble pressed with nothing typed and nothing asked yet: say how, in the box, for a moment. */
  const [btwHint, setBtwHint] = useState(false);
  // Text handed back from elsewhere (a side answer brought into the conversation): into the box to edit.
  // Only text handed back while this box is shown: the box is made anew for each agent, and an
  // answer brought into one agent's conversation earlier must not land in the next agent's box.
  const injected = useRef(inject?.n ?? 0);
  useEffect(() => {
    if (!inject?.text || inject.n === injected.current) return;
    injected.current = inject.n;
    setDraft((d) => (d.trim() ? `${d.trimEnd()}\n\n${inject.text}` : inject.text));
  }, [inject?.n]);
  // What is being said on this page shows here as it is transcribed (the voice bar has no box of
  // its own on an agent's page). `base` is what was typed before; the spoken part follows it.
  const [voice, setVoiceState] = useState<string | null>(null);
  const voiceRef = useRef<string | null>(null);
  const setVoice = (v: string | null) => {
    voiceRef.current = v;
    setVoiceState(v);
  };
  const base = useRef('');
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => {
    const join = (a: string, b: string) => (a.trim() && b ? `${a.trimEnd()} ${b}` : a || b);
    const onDraft = (ev: Event) => {
      const { taskId, text, phase } = (ev as CustomEvent<{ taskId: string; text: string; phase: 'listening' | 'keep' | 'drop' }>).detail;
      if (taskId !== (voiceKey ?? task?.taskId)) return;
      // A new spoken draft starts after whatever is in the box now.
      if (voiceRef.current === null) base.current = draftRef.current;
      if (phase === 'listening') {
        setVoice(text);
        setDraft(join(base.current, text));
        return;
      }
      // Kept: it is part of the message now, to check and send. Dropped: back to what was typed.
      setVoice(null);
      setDraft(phase === 'keep' ? join(base.current, text) : base.current);
      if (phase === 'keep') box.current?.focus();
    };
    window.addEventListener('amw:voice-draft', onDraft);
    return () => window.removeEventListener('amw:voice-draft', onDraft);
  }, [task?.taskId, voiceKey]);
  /** Typing into, or sending, a box that holds a spoken draft takes it over: it is not sent again. */
  const takeVoice = () => {
    if (voiceRef.current === null) return;
    setVoice(null);
    window.dispatchEvent(new CustomEvent('amw:voice-taken', { detail: { taskId: voiceKey ?? task?.taskId } }));
  };
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  // Images pasted, dropped or picked go with the next message (the main agent passes them on when the work is about them).
  // @ lists the files in the agent's folder (the main agent has none: only @~/ and @/ browse there).
  const mention = useMentions(task?.taskId, box, draft, setDraft, { browseOnly: !task || isMainAgent(task), isAgent });
  // The "/" menu: the CLI's own commands & skills, plus /btw where side questions work.
  // Only in an agent's own box: the research page's box sends through the research.
  const menu = useMemo(
    () => composerMenu(task && !target && !isMainAgent(task) ? { provider: task.provider, commands } : undefined, { btw: !!onBtw }),
    [task, commands, onBtw, target],
  );
  const command = useCommandMenu(menu.commands, box, draft, setDraft, menu.hint);
  const activeCommand = useMemo(() => activeSlashCommand(menu.commands, draft), [menu.commands, draft]);
  // Other files, as cards above the text (copied to the agent's host first when it runs on one).
  const attach = useAttachments(task ? (files, add) => fileCards(task.taskId, task.host, files, add).finally(() => box.current?.focus()) : undefined, draftKey, task ? async (other) => {
    // Another agent dragged from the sidebar: the file its conversation is in, for this agent to read.
    mention.insert(await agentMention(task.taskId, other));
    box.current?.focus();
  } : undefined, task ? (path, dir) => {
    // A file or folder dragged from the file tree: its @path at the caret, as if picked from the list.
    mention.insert(mentionText({ path: mentionPath(path, task.cwd, dir), dir }));
    box.current?.focus();
  } : undefined);
  // While the agent works, Enter adds to what it is doing (read at its next step);
  // ⌘Enter stops the current turn and starts over with this message.
  const working = !target && !!task && (task.status === 'running' || task.status === 'starting');
  // `!command` runs a command in the agent's folder, as in the CLIs.
  const shell = !target && !!task && draft.trimStart().startsWith('!') && !isMainAgent(task);
  const suggestion = !target && !draft && task?.suggestion ? task.suggestion : '';
  /**
   * A side question ("btw"): the same box, another way to send (⌥↵, the bubble button, or a message
   * starting /btw). It goes to the side column, never into the conversation, and interrupts nothing.
   * The button with nothing typed just opens the side questions.
   */
  const btw = () => {
    if (!onBtw) return;
    const text = draft.trim().replace(/^\/btw\b\s*/i, '');
    // Nothing to ask and nothing asked before: no empty side column, a hint in the box instead.
    if (!text && !btwCount) {
      setBtwHint(true);
      box.current?.focus();
      setTimeout(() => setBtwHint(false), 3000);
      return;
    }
    onBtw(text);
    if (text) setDraft('');
  };
  const send = async (interrupt = false) => {
    const text = shell ? draft.trim() : withFiles(draft.trim(), attach.files);
    const images = shell ? [] : attach.refs;
    if ((!text && !images.length) || sending || attach.busy || target?.disabled) return;
    takeVoice();
    if (onBtw && /^\/btw\b/i.test(text)) return btw();
    setSending(true);
    setError('');
    try {
      const command = text.slice(1).trim();
      if (shell && !command) return;
      // A command can run for a while (its row shows it running): the box is free at once, and
      // gets the command back if it could not run.
      if (shell) setDraft('');
      const r = target
        ? await target.send(text, images)
        : !task
          ? { ok: false, error: t('Not delivered') }
          : shell
            ? await call('task:shell', { taskId: task.taskId, command })
            : await call('task:send', { taskId: task.taskId, text, via: 'text', interrupt, ...(images.length ? { images } : {}), ...(about ? { about: about.id } : {}) });
      if (r.ok) {
        if (!shell) {
          setDraft('');
          attach.clear();
        }
      } else {
        if (shell) setDraft((d) => d || text);
        setError(r.error ?? t('Not delivered'));
      }
    } catch (e) {
      if (shell) setDraft((d) => d || text);
      setError(errorText(e));
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="composer" data-skin="composer">
      {target?.about ? (
        <div className="composer-about" data-testid="composer-about">
          <span className="composer-about-label">{target.about.label}</span>
          <span className="composer-about-text">{target.about.text}</span>
          <button className="composer-about-clear" onClick={target.about.onClear} aria-label={target.about.clearLabel} title={target.about.clearLabel} data-testid="composer-about-clear">
            <Icon name="x" size={11} />
          </button>
        </div>
      ) : null}
      {about ? (
        <div className="composer-about" data-testid="composer-about">
          <span className="composer-about-label">{t('About {name}’s request', { name: about.alias })}</span>
          <span className="composer-about-text">{about.headline}</span>
          <button className="composer-about-clear" onClick={onClearAbout} aria-label={t('Not about this request')} title={t('Not about this request')} data-testid="composer-about-clear">
            <Icon name="x" size={11} />
          </button>
        </div>
      ) : null}
      {target?.chips?.length && !draft.trim() && !target.disabled ? (
        <div className="composer-chips" data-testid="composer-chips">
          {target.chips.map((c) => (
            <button
              key={c}
              className="composer-chip"
              onClick={() => {
                setDraft(c);
                box.current?.focus();
              }}
            >
              {c}
            </button>
          ))}
        </div>
      ) : null}
      <MentionMenu m={mention} />
      <CommandMenu m={command} />
      <div
        className={`composer-box${shell ? ' shell-mode' : ''}${activeCommand && !shell ? ' command-mode' : ''}${suggestion ? ' has-suggestion' : ''}${voice !== null ? ' voice-live' : ''}${attach.dragging ? ' dropping' : ''}`}
        data-voice={voice !== null || undefined}
        {...attach.dropProps}
      >
        <AttachmentStrip items={attach.items} files={attach.files} busy={attach.busy} onRemove={attach.remove} onRemoveFile={(path) => removeFileCard(task?.taskId, attach.removeFile(path))} />
        <div className="composer-field">
        <MentionHighlight text={draft} box={box} isAgent={isAgent} command={shell ? undefined : activeCommand?.name} />
        <textarea
          ref={box}
          className="composer-input"
          rows={3}
          spellCheck={shell || activeCommand ? false : undefined}
          // A new agent with nothing asked yet: ready for its first message.
          autoFocus={!!task && !target && !task.title.trim()}
          value={draft}
          disabled={target?.disabled}
          placeholder={target ? target.placeholder : btwHint ? t('Type a side question, then ⌥↵') : suggestion || t('Message {alias}…', { alias: task && isMainAgent(task) ? t('Coordinator') : (task?.alias ?? '') })}
          onChange={(e) => {
            takeVoice();
            setDraft(e.target.value);
          }}
          data-testid="composer-input"
          data-suggestion={suggestion || undefined}
          onPaste={attach.onPaste}
          onSelect={mention.update}
          onKeyDown={(e) => {
            if (command.onKeyDown(e) || mention.onKeyDown(e) || mention.onBackspace(e)) return;
            // → or Tab takes the suggested reply into the box (edit it, or Enter to send).
            if (suggestion && (e.key === 'ArrowRight' || e.key === 'Tab') && !e.shiftKey && !e.metaKey && !e.altKey && !e.ctrlKey) {
              e.preventDefault();
              setDraft(suggestion);
              return;
            }
            if (e.key === 'Enter' && e.altKey && !e.nativeEvent.isComposing && onBtw) {
              e.preventDefault();
              if (draft.trim()) btw();
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(e.metaKey || e.ctrlKey);
            }
          }}
        />
        </div>
        <div className="composer-foot">
          {/* The mic, on an agent's page: here, like the buttons on the right (VoiceDock renders into it). */}
          <span id="composer-voice" className="composer-voice" ref={composerVoiceRef} />
          {!shell ? <AttachButton imagesOnly={!task} onFiles={(files) => void attach.add(files)} /> : null}
          {footerControls ? <span className="composer-controls" data-testid="composer-controls">{footerControls}</span> : null}
          {!shell && activeCommand ? (
            <span
              className="composer-cmd-indicator"
              data-testid="composer-command-mode"
              data-command={`/${activeCommand.name}`}
              title={activeCommand.description ? `/${activeCommand.name} — ${t(activeCommand.description)}` : `/${activeCommand.name}`}
            >
              <span className="composer-cmd-pill">
                <Icon name={activeCommand.kind === 'builtin' ? 'btw' : activeCommand.kind === 'skill' ? 'spark' : 'terminal'} size={11} />
                {activeCommand.kind === 'builtin'
                  ? t('Side question')
                  : activeCommand.kind === 'skill'
                    ? t('Skill')
                    : t('Slash command')}
              </span>
              {activeCommand.description ? <span className="composer-cmd-desc">{t(activeCommand.description)}</span> : null}
            </span>
          ) : (
            <span className="to-label" data-testid="composer-target" data-skin-slot="composer-target">
              {shell ? (
                <>
                  {t('Command')} · {task.host ?? t('Local')}
                  <span className="muted">
                    {' '}
                    — {task.provider === 'codex' ? t('runs in {dir} through Codex, which sees the output', { dir: task.cwd }) : t('runs in {dir}; {alias} sees the output with your next message', { dir: task.cwd, alias: task.alias })}
                  </span>
                </>
              ) : (
                <>
                  {target ? target.label : task ? `${t('To: {alias}', { alias: isMainAgent(task) ? t('Coordinator') : task.alias })} · ${PROVIDER_LABEL[task.provider]}` : null}
                </>
              )}
            </span>
          )}
          <span className="hint" data-testid="composer-hint" data-skin-slot="composer-hints">
            {suggestion ? (
              <>
                <Kbd>→</Kbd> {t('use suggestion')}{shell || working ? ' · ' : ''}
              </>
            ) : null}
            {shell ? (
              <>
                <Kbd>↵</Kbd> {t('run')}
              </>
            ) : working ? (
              <>
                <Kbd>↵</Kbd> {t('add to current work')} · <Kbd>⌘↵</Kbd> {t('stop and send')}
              </>
            ) : null}
          </span>
          {working && !shell ? (
            <button className="btn btn-sm" disabled={(!draft.trim() && !attach.items.length && !attach.files.length) || sending || attach.busy} onClick={() => void send(true)} title={t('Stop the current turn and start over with this message')} data-testid="send-interrupt">
              {t('Stop & send')}
            </button>
          ) : null}
          {onBtw && !shell ? (
            <button className="btw-btn" aria-label={t('Side question')} data-tip={t('Side question (⌥↵): not part of the conversation, interrupts nothing')} onClick={btw} data-testid="btw-send">
              <Icon name="btw" />
            </button>
          ) : null}
          <button className="send-btn" aria-label={t('Send')} disabled={(!draft.trim() && !((attach.items.length || attach.files.length) && !shell)) || sending || attach.busy || !!target?.disabled} onClick={() => void send()} data-testid="composer-send">
            <Icon name="send" />
          </button>
        </div>
        {side ? <div className="composer-side">{side}</div> : null}
      </div>
      {under ? <div className="composer-under">{under}</div> : null}
      {sending && !shell ? <div role="status" className="muted small">{t('Sending…')}</div> : null}
      {error || attach.error ? <div className="error-text">{error || attach.error}</div> : null}
    </div>
  );
}

/** The provider's tag; it carries the native session id (in its tooltip; a click copies it). */
function SessionTag({ provider, id, mode }: { provider: Task['provider']; id?: string; mode?: string }) {
  const [copied, setCopied] = useState(false);
  if (!id) return <ProviderTag provider={provider} slot="session-tag" />;
  return (
    <button
      className="session-tag"
      data-testid="session-tag"
      data-skin-slot="session-tag"
      title={`${copied ? t('Copied') : t('Session {id} · click to copy', { id })}${mode === 'resumed' ? ` · ${t('resumed')}` : ''}`}
      onClick={() => {
        void navigator.clipboard.writeText(id).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      <ProviderTag provider={provider} />
    </button>
  );
}
