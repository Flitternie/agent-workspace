import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { visibleCodingProviders, type AttentionItem, type Project } from '../shared/types';
import { isAcpProvider } from '../shared/acp-agents';
import { archivedProjectIds, fillSlots, IDLE_AFTER_MS, OVERVIEW_SLOTS, overviewCandidates, projectAgents, reorderIds, researchMemberIds, slotsFor, teams, visibleOrder } from '../shared/agent-order';
import { call, errorText } from './api';
import { AgentCard, OVERVIEW_TILE_DRAG } from './components/AgentCard';
import { AGENT_DRAG } from './components/Attachments';
import { removeFromOverview, toggleOverviewPin } from './components/AgentMenu';
import { AwayBriefingBanner } from './components/AwayBriefing';
import { savePreview } from './preview-store';
import { SideSlot } from './side-slot';
import { Icon } from './components/bits';
import { ImportDialog, NewTaskDialog } from './components/Dialogs';
import { readiness, ReadinessBadge, resolveSettingsTab, SettingsPage, type SettingsTabId } from './components/Settings';
import { PROVIDER_LABEL } from './components/bits';
import { FocusView } from './components/FocusView';
import { NewResearchDialog, ResearchView, researchVoiceKey } from './components/Research';
import { SubtaskView } from './components/SubtaskView';
import { Onboarding } from './components/Onboarding';
import { Sidebar } from './components/Sidebar';
import { VoiceDock } from './components/VoiceDock';
import { setLanguage, t } from './i18n';
import { useTick, useWorkspace } from './state';
import { useTeamExpansion } from './teams';
import { pruneDrafts } from './drafts';
import { ToolsOpenContext } from './components/Content';
import { useThemeHost, StatusBarSlot } from './theme-host';
import { ActiveSkinContext, SkinErrorBoundary, StandardShell, useActiveSkin } from './skins';
import type { SkinBlocks, SkinWorkspaceActions, SkinWorkspaceState } from './skins/sdk';

interface HostBlocksRuntime {
  renderSidebar: (opts?: { hideHeader?: boolean; hideSettings?: boolean; onCollapse?: () => void }) => ReactNode;
  renderResizer: (side?: 'left' | 'right') => ReactNode;
  renderMainStage: (showExpandToggle?: boolean) => ReactNode;
  setStatusLeftEl: (el: HTMLSpanElement | null) => void;
  setStatusRightEl: (el: HTMLSpanElement | null) => void;
}

const HostBlocksContext = createContext<HostBlocksRuntime | null>(null);

function HostSidebar(props: { hideHeader?: boolean; hideSettings?: boolean; onCollapse?: () => void }) {
  const ctx = useContext(HostBlocksContext);
  return <>{ctx?.renderSidebar(props)}</>;
}

function HostSidebarResizer({ side = 'left' }: { side?: 'left' | 'right' }) {
  const ctx = useContext(HostBlocksContext);
  return <>{ctx?.renderResizer(side)}</>;
}

function HostMainStage({ showExpandToggle = false }: { showExpandToggle?: boolean }) {
  const ctx = useContext(HostBlocksContext);
  const parent = useActiveSkin();
  const nested = useMemo(
    () => ({ ...parent, showHeaderExpandBtn: showExpandToggle }),
    [parent, showExpandToggle],
  );
  return <ActiveSkinContext.Provider value={nested}>{ctx?.renderMainStage(showExpandToggle)}</ActiveSkinContext.Provider>;
}

function HostStatusBarLeft({ className }: { className?: string }) {
  const ctx = useContext(HostBlocksContext);
  return <span className={className} ref={ctx?.setStatusLeftEl} />;
}

function HostStatusBarRight({ className }: { className?: string }) {
  const ctx = useContext(HostBlocksContext);
  return <span className={className} ref={ctx?.setStatusRightEl} />;
}

/** Referentially stable block kit passed to every Skin Module so child views never remount on state ticks. */
const HOST_BLOCKS: SkinBlocks = {
  Sidebar: HostSidebar,
  SidebarResizer: HostSidebarResizer,
  MainStage: HostMainStage,
  StatusBarPortalLeft: HostStatusBarLeft,
  StatusBarPortalRight: HostStatusBarRight,
};

interface Toast {
  id: number;
  text: string;
  taskId?: string;
}

const SIDEBAR_KEY = 'amw.sidebar.width';
const SIDEBAR_WIDTH = 252;
/** Never narrower than its header needs (the name beside the window buttons): `min`, measured once shown. */
const clampSidebar = (w: number, min = 224) => Math.min(460, Math.max(min, Math.round(w)));

/** The sidebar's edge: drag to widen (long labels), double-click for the default width. */
function SidebarResizer({ width, min, onChange, side = 'left' }: { width: number; min: number; onChange: (w: number) => void; side?: 'left' | 'right' }) {
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const save = (w: number) => {
    onChange(w);
    localStorage.setItem(SIDEBAR_KEY, String(w));
  };
  return (
    <div
      className="sidebar-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('Resize the sidebar')}
      title={t('Drag to resize; double-click to reset')}
      data-testid="sidebar-resizer"
      onDoubleClick={() => save(clampSidebar(SIDEBAR_WIDTH, min))}
      onPointerDown={(e) => {
        e.preventDefault();
        stop.current?.();
        const appEl = e.currentTarget.closest<HTMLElement>('.app');
        const startX = e.clientX;
        const startW = width;
        let w = width;
        let raf = 0;
        document.body.classList.add('resizing');
        const applyWidth = () => {
          raf = 0;
          // Mutate the CSS custom property directly during drag to avoid full-App React re-renders per mousemove.
          if (appEl) appEl.style.setProperty('--sidebar-w', `${w}px`);
          else onChange(w);
        };
        // On the window, so a fast drag that outruns the thin bar keeps going.
        const move = (ev: PointerEvent) => {
          const delta = side === 'right' ? startX - ev.clientX : ev.clientX - startX;
          w = clampSidebar(startW + delta, min);
          if (!raf) raf = window.requestAnimationFrame(applyWidth);
        };
        const up = () => {
          if (raf) window.cancelAnimationFrame(raf);
          document.body.classList.remove('resizing');
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          window.removeEventListener('pointercancel', up);
          window.removeEventListener('blur', up);
          stop.current = null;
          save(w);
        };
        stop.current = up;
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
        window.addEventListener('blur', up);
      }}
    />
  );
}

/**
 * Layouts are the tile counts that fill a whole grid (1, 2×1, 2×2, 3×2, 3×3); any other count leaves
 * a hole. Shown as little grids, so the choice reads as a layout, not a number.
 */
const LAYOUT_COLUMNS: Record<number, number> = { 1: 1, 2: 2, 4: 2, 6: 3, 9: 3 };
const GRID_LABEL: Record<number, string> = { 1: '1×1', 2: '2×1', 4: '2×2', 6: '3×2', 9: '3×3' };

function LayoutGlyph({ slots }: { slots: number }) {
  const cols = LAYOUT_COLUMNS[slots];
  const rows = Math.ceil(slots / cols);
  const gap = 1.5;
  const w = (16 - gap * (cols - 1)) / cols;
  const h = (12 - gap * (rows - 1)) / rows;
  return (
    <svg className="layout-glyph" width="16" height="12" viewBox="0 0 16 12" aria-hidden>
      {Array.from({ length: slots }, (_, i) => (
        <rect key={i} x={(i % cols) * (w + gap)} y={Math.floor(i / cols) * (h + gap)} width={w} height={h} rx="1" />
      ))}
    </svg>
  );
}

/** Narrowest a tile gets before the Overview uses fewer columns. */
const MIN_TILE = 320;
const GALLERY_GAP = 12;

/** How many tiles of at least MIN_TILE fit across `width` (the gallery's content box). */
function fitColumns(width: number): number {
  return Math.max(1, Math.floor((width + GALLERY_GAP) / (MIN_TILE + GALLERY_GAP)));
}

/** Maximum tile columns fitting the gallery width (only triggers re-render when the integer column count changes). */
function useGalleryColumns(el: HTMLElement | null): number {
  const [cols, setCols] = useState(0);
  useEffect(() => {
    if (!el) return;
    let raf = 0;
    const update = (w: number) => {
      if (w <= 0) return;
      const next = fitColumns(w);
      setCols((cur) => (cur === next ? cur : next));
    };
    update(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => {
      const w = entry?.contentRect.width ?? el.clientWidth;
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        update(w);
      });
    });
    ro.observe(el);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [el]);
  return cols;
}

/** Gallery columns like a video call: fill the window, keep tiles roughly square-ish. */
function columnsFor(n: number): number {
  if (n <= 1) return 1;
  if (n === 2 || n === 4) return 2;
  if (n <= 6) return 3;
  return 4;
}

const EMPTY_ATTENTION: AttentionItem[] = [];

export function App() {
  const [sideEl, setSideEl] = useState<HTMLDivElement | null>(null);
  const [statusLeftEl, setStatusLeftEl] = useState<HTMLSpanElement | null>(null);
  const [statusRightEl, setStatusRightEl] = useState<HTMLSpanElement | null>(null);
  const snapshot = useWorkspace();
  // Merging tasks in a session map is gone (it could not be undone): earlier merges stop applying.
  useEffect(() => {
    for (const k of Object.keys(localStorage)) if (k.startsWith('amw.mapEdits.')) localStorage.removeItem(k);
  }, []);
  // Every launch starts in Overview (spec 02).
  const [focusId, setFocusId] = useState<string | null>(null);
  // A task created from a dialog shows up with the next snapshot; focus it then.
  const [pendingFocus, setPendingFocus] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'new' | 'import' | 'import-research' | null>(null);
  // A project's research page, and the project a new research is being started in.
  const [researchOf, setResearchOf] = useState<string | null>(null);
  const [researchTabReq, setResearchTabReq] = useState<{ tab: 'view' | 'chat' | 'approvals'; nonce: number } | undefined>(undefined);
  /** The new-research dialog: open with a project suggested ('' for the most recent). */
  const [newResearchIn, setNewResearchIn] = useState<string | null>(null);
  // Settings is a tabbed page in the main area; the workspace sidebar stays live on the left.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>('general');
  const { payload: themePayload, resolved: resolvedSkin, skinKey, recoveryNotice, onSkinCrash, dismissRecovery } = useThemeHost(settingsOpen, !!snapshot);
  const canCollapseSidebar = !!(resolvedSkin.module.options?.collapsibleSidebar ?? themePayload.skin.collapsible);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  useEffect(() => {
    if (!canCollapseSidebar) setSidebarCollapsed(false);
  }, [canCollapseSidebar]);
  // Opened from elsewhere (e.g. an agent's memory chip) at a given section.
  const [settingsSection, setSettingsSection] = useState<string | undefined>();
  const openSettingsAt = useCallback((section?: string) => {
    setSettingsTab(resolveSettingsTab(section));
    setSettingsSection(section);
    setSettingsOpen(true);
  }, []);
  useEffect(() => {
    const open = (e: Event) => {
      openSettingsAt((e as CustomEvent<{ section?: string }>).detail?.section);
    };
    // The setup guide, reopened from Settings: it shows where the Overview is.
    const guide = () => {
      setSettingsOpen(false);
      setSettingsSection(undefined);
      setFocusId(null);
    };
    const offAppAction = window.amw.onAppAction?.((evt) => {
      if (evt.action === 'open-settings') {
        openSettingsAt(evt.section);
      } else if (evt.action === 'reset-theme') {
        dismissRecovery();
      } else if (evt.action === 'focus-task') {
        setSettingsOpen(false);
        setSettingsSection(undefined);
        setSubView(null);
        setResearchOf(null);
        setFocusId(evt.taskId);
      } else if (evt.action === 'focus-research') {
        setSettingsOpen(false);
        setSettingsSection(undefined);
        setSubView(null);
        setFocusId(null);
        setResearchOf(evt.researchId);
        if (evt.approvals) setResearchTabReq((cur) => ({ tab: 'approvals', nonce: (cur?.nonce ?? 0) + 1 }));
      } else if (evt.action === 'focus-overview') {
        setSettingsOpen(false);
        setSettingsSection(undefined);
        setSubView(null);
        setResearchOf(null);
        setFocusId(null);
      }
    });
    const onOnline = () => {
      void call('net:online', {}).catch(() => {});
    };
    window.addEventListener('amw:open-settings', open);
    window.addEventListener('amw:open-guide', guide);
    window.addEventListener('online', onOnline);
    return () => {
      offAppAction?.();
      window.removeEventListener('amw:open-settings', open);
      window.removeEventListener('amw:open-guide', guide);
      window.removeEventListener('online', onOnline);
    };
  }, [openSettingsAt]);
  // Overview: a clicked card is who you are talking to (voice/typed default target) without opening it.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // A sub-agent's read-only view, opened from its row.
  const [subView, setSubView] = useState<{ taskId: string; subtaskId: string } | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [flash, setFlash] = useState<string | null>(null);
  const [error, setError] = useState('');
  // Every second while a sub-agent runs (its timer on the card), else every half minute.
  // Every 30 s (what is idle, what the Overview shows); running times tick by themselves (Elapsed).
  const now = useTick(30_000);

  const { expanded, toggle } = useTeamExpansion();
  // The sidebar's width: the user's own, kept on this machine.
  const [sidebarW, setSidebarW] = useState(() => clampSidebar(Number(localStorage.getItem(SIDEBAR_KEY)) || SIDEBAR_WIDTH));
  // The sidebar's least width: what its header needs to show the app's name whole (beside the window
  // buttons), measured as shown; a narrower saved width widens.
  const [sidebarMin, setSidebarMin] = useState(224);
  useLayoutEffect(() => {
    const top = document.querySelector<HTMLElement>('.sidebar-top');
    const brand = top?.querySelector<HTMLElement>('.brand');
    const bar = top?.closest<HTMLElement>('.sidebar');
    if (!top || !brand || !bar) return;
    const px = (el: HTMLElement, k: 'paddingLeft' | 'paddingRight') => parseFloat(getComputedStyle(el)[k]) || 0;
    // The name itself (a Demo badge after it may be cut short; the name may not).
    const badge = brand.querySelector<HTMLElement>('.demo-badge');
    const toggleW = top.querySelector('.sidebar-top-toggle') ? 32 : 0;
    const name = brand.scrollWidth - (badge ? badge.scrollWidth + (parseFloat(getComputedStyle(brand).columnGap) || 0) : 0);
    const need = Math.ceil(px(top, 'paddingLeft') + name + toggleW + px(bar, 'paddingLeft') + px(bar, 'paddingRight') + 16);
    if (need !== sidebarMin) setSidebarMin(need);
    if (sidebarW < need) setSidebarW(need);
    // Re-measure only when skin/locale/demo/collapse-toggle chrome changes, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skinKey, snapshot?.demo, snapshot?.settings.language, canCollapseSidebar, sidebarCollapsed]);
  // The Overview holds still while the pointer is over it; tiles settle when it leaves.
  const [hovering, setHovering] = useState(false);
  const [dragTileId, setDragTileId] = useState<string | null>(null);
  const [dragOrder, setDragOrder] = useState<string[] | null>(null);
  const dragOrderRef = useRef<string[] | null>(null);
  const [pinDropTargetId, setPinDropTargetId] = useState<string | null>(null);
  const [galleryPinDrop, setGalleryPinDrop] = useState(false);
  const slotsRef = useRef<string[]>([]);
  // Leaving the Overview (opening an agent, settings) unmounts it under the pointer without a mouseleave:
  // not held still when you come back.
  useEffect(() => {
    setHovering(false);
    setDragTileId(null);
    dragOrderRef.current = null;
    setDragOrder(null);
    setPinDropTargetId(null);
    setGalleryPinDrop(false);
  }, [focusId, settingsOpen, researchOf]);
  // The Overview's own width: columns follow it (window size, sidebar width), re-rendering only when column count changes.
  const [galleryEl, setGalleryEl] = useState<HTMLDivElement | null>(null);
  const fitCols = useGalleryColumns(galleryEl);
  const openAll = useMemo(() => snapshot?.attention.filter((a) => a.state === 'open') ?? EMPTY_ATTENTION, [snapshot?.attention]);
  const openByTask = useMemo(() => {
    const map = new Map<string, AttentionItem[]>();
    for (const item of openAll) {
      let bucket = map.get(item.taskId);
      if (!bucket) {
        bucket = [];
        map.set(item.taskId, bucket);
      }
      bucket.push(item);
    }
    return map;
  }, [openAll]);
  const projectById = useMemo(() => {
    const map = new Map<string, Project>();
    for (const p of snapshot?.projects ?? []) map.set(p.projectId, p);
    return map;
  }, [snapshot?.projects]);
  const connectedSet = useMemo(() => new Set(snapshot?.connectedTaskIds ?? []), [snapshot?.connectedTaskIds]);
  // A research's agents live on its page (its one row in the sidebar), not one by one in their project's team.
  const idleDays = snapshot?.settings.idleAfterDays;
  const teamList = useMemo(
    () =>
      snapshot
        ? teams(
            projectAgents(snapshot.tasks, snapshot.research),
            snapshot.projects,
            openAll,
            now,
            idleDays === undefined ? IDLE_AFTER_MS : idleDays === 0 ? Infinity : idleDays * 86_400_000,
          )
        : [],
    [snapshot, openAll, now, idleDays],
  );
  const order = visibleOrder(teamList, expanded);
  // Overview: pinned agents plus busy/recently busy standalone agents & research leads (unpinned team members stay in their team page).
  const layout = snapshot?.settings.overviewSlots ?? 0;
  const pinnedList = snapshot?.settings.overviewPinned ?? [];
  const pinnedIds = new Set(pinnedList);
  const hiddenList = snapshot?.settings.overviewHidden ?? [];
  const hiddenIds = new Set(hiddenList);
  const customOrder = snapshot?.settings.overviewOrder ?? [];
  const hiddenMemberIds = researchMemberIds(snapshot?.research ?? [], snapshot?.tasks);
  const archivedProjects = archivedProjectIds(snapshot?.projects ?? []);
  const candidates = snapshot ? overviewCandidates(snapshot.tasks, openAll, now, archivedProjects, { pinnedIds, hiddenMemberIds, hiddenIds }) : [];
  const pinnedCandidateCount = candidates.filter((t) => pinnedIds.has(t.taskId)).length;
  const exists = new Set(snapshot?.tasks.map((t) => t.taskId) ?? []);
  // (Held still under the pointer, an agent still leaves at once when removed, archived, unpinned, hidden, or reordered.)
  const asideIds = new Set(snapshot?.tasks.filter((t) => t.setAside || archivedProjects.has(t.projectId)).map((t) => t.taskId) ?? []);
  const liveHiddenCount = hiddenList.filter((id) => exists.has(id) && !asideIds.has(id)).length;
  const pinOrderSig = `${pinnedList.join(',')}|${hiddenList.join(',')}|${customOrder.join(',')}`;
  const prevPinOrderSig = useRef(pinOrderSig);
  const pinOrderChanged = prevPinOrderSig.current !== pinOrderSig;
  prevPinOrderSig.current = pinOrderSig;
  const holdSteady = hovering && !pinOrderChanged && !dragTileId;
  const computedIds = holdSteady
    ? slotsRef.current.filter((id) => exists.has(id) && !asideIds.has(id))
    : fillSlots(slotsRef.current, candidates, openAll, slotsFor(layout, candidates.length, pinnedCandidateCount), selectedId, { pinnedIds, customOrder });
  slotsRef.current = computedIds;
  const shownIds = dragOrder ?? computedIds;
  const shown = shownIds.map((id) => snapshot!.tasks.find((t) => t.taskId === id)!).filter(Boolean);
  const offscreen = candidates.filter((t) => !shownIds.includes(t.taskId));

  // The main agent opens in the same Focus view as any agent.
  const focusTask = snapshot?.tasks.find((t) => t.taskId === focusId) ?? (snapshot?.main?.taskId === focusId ? snapshot.main : undefined);
  useEffect(() => {
    if (focusId && snapshot && !focusTask) setFocusId(null);
  }, [focusId, focusTask, snapshot]);
  // A fresh workspace starts the guide; marking it started keeps it up while work is brought in.
  useEffect(() => {
    const o = snapshot?.settings.onboarding;
    if (snapshot && !snapshot.demo && snapshot.tasks.length === 0 && !o?.started && !o?.dismissed)
      void call('settings:update', { onboarding: { ...o, started: true } }).catch(() => {});
  }, [snapshot]);
  // Opening an agent, or picking its tile to talk to, counts as using it (it moves up in its team).
  useEffect(() => {
    const id = focusId ?? selectedId;
    if (id && snapshot?.tasks.some((t) => t.taskId === id)) void call('task:viewed', { taskId: id }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, selectedId]);
  // Finishing while you are looking at it: already seen.
  const focusedUnread = snapshot?.tasks.find((t) => t.taskId === focusId)?.unread;
  useEffect(() => {
    if (focusId && focusedUnread) void call('task:viewed', { taskId: focusId }).catch(() => {});
  }, [focusId, focusedUnread]);
  useEffect(() => {
    if (selectedId && snapshot && !snapshot.tasks.some((x) => x.taskId === selectedId)) setSelectedId(null);
  }, [selectedId, snapshot]);
  // Unsent messages to agents that were removed go with them. Not from the demo's made-up agents
  // (the real ones come back after it), nor from an empty list, which may be one still loading.
  const liveIds = snapshot?.tasks.length ? [...snapshot.tasks.map((x) => x.taskId), ...(snapshot.main ? [snapshot.main.taskId] : [])].join(' ') : '';
  useEffect(() => {
    if (liveIds && !snapshot?.demo) pruneDrafts(liveIds.split(' '));
  }, [liveIds, snapshot?.demo]);
  useEffect(() => {
    if (pendingFocus && snapshot?.tasks.some((x) => x.taskId === pendingFocus)) {
      setFocusId(pendingFocus);
      setPendingFocus(null);
    }
  }, [pendingFocus, snapshot]);

  const toast = useCallback((text: string, taskId?: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, text, taskId }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
    if (taskId) {
      setFlash(taskId);
      setTimeout(() => setFlash((f) => (f === taskId ? null : f)), 1600);
    }
  }, []);

  // Dock sends are confirmed in the captions; the receiving tile lights up briefly.
  const flashTile = useCallback((taskId?: string) => {
    if (!taskId) return;
    setFlash(taskId);
    setTimeout(() => setFlash((f) => (f === taskId ? null : f)), 1600);
  }, []);

  const orderRef = useRef(order);
  orderRef.current = order;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName);
      if (e.key === 'Escape' && !typing && !dialog) {
        // Esc steps back one level: settings / focus first, then the Overview selection.
        // From an agent opened on a research page, back to that page.
        if (subView) setSubView(null);
        else if (settingsOpen) {
          setSettingsOpen(false);
          setSettingsSection(undefined);
        } else if (focusId) {
          setFocusId(null);
        } else if (researchOf) setResearchOf(null);
        else setSelectedId(null);
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === ',') {
        e.preventDefault();
        openSettingsAt();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b' && canCollapseSidebar) {
        e.preventDefault();
        setSidebarCollapsed((c) => !c);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && /^[0-9]$/.test(e.key) && snapshot) {
        e.preventDefault();
        if (e.key === '0') setFocusId(null);
        // The numbers shown in the sidebar: expanded teams, in order.
        else setFocusId(orderRef.current[Number(e.key) - 1]?.taskId ?? null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialog, snapshot, settingsOpen, focusId, subView, researchOf, canCollapseSidebar]);

  const onSelectTask = useCallback((id: string) => {
    setSettingsOpen(false);
    setSubView(null);
    setResearchOf(null);
    setFocusId(id);
  }, []);
  const onOverviewNav = useCallback(() => {
    setSettingsOpen(false);
    setSubView(null);
    setResearchOf(null);
    setFocusId(null);
  }, []);
  const onOpenResearchNav = useCallback((id: string, opts?: { approvals?: boolean }) => {
    setSettingsOpen(false);
    setSubView(null);
    setFocusId(null);
    setResearchOf(id);
    if (opts?.approvals) setResearchTabReq((cur) => ({ tab: 'approvals', nonce: (cur?.nonce ?? 0) + 1 }));
  }, []);
  const onOpenSettingsNav = useCallback((section?: string) => {
    openSettingsAt(section);
  }, [openSettingsAt]);
  const onOpenSubtaskNav = useCallback((taskId: string, subtaskId: string) => {
    setSettingsOpen(false);
    setSubView({ taskId, subtaskId });
  }, []);
  const onNewTaskNav = useCallback(() => setDialog('new'), []);
  const onResumeNav = useCallback(() => setDialog('import'), []);
  const onSidebarSettings = useCallback(() => openSettingsAt(), [openSettingsAt]);
  const onVoiceSettings = useCallback(() => openSettingsAt('voice'), [openSettingsAt]);

  // Stable refs + callbacks so React.memo(AgentCard) skips re-renders for unaffected Overview tiles.
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const computedIdsRef = useRef(computedIds);
  computedIdsRef.current = computedIds;
  const dragTileIdRef = useRef(dragTileId);
  dragTileIdRef.current = dragTileId;
  const commitOverviewOrderRef = useRef<(nextVisible: string[]) => void>(() => {});
  const pinAgentAtRef = useRef<(agentId: string, targetId?: string) => void>(() => {});

  const onToggleTilePin = useCallback((taskId: string) => {
    const s = snapshotRef.current;
    if (s) void toggleOverviewPin(s, taskId).catch((e) => setError(errorText(e)));
  }, []);
  const onRemoveTileFromOverview = useCallback((taskId: string) => {
    const s = snapshotRef.current;
    if (s) void removeFromOverview(s, taskId).catch((e) => setError(errorText(e)));
  }, []);
  const onDragStartTile = useCallback((taskId: string) => {
    const initial = [...computedIdsRef.current];
    dragOrderRef.current = initial;
    setDragTileId(taskId);
    setDragOrder(initial);
  }, []);
  const onDragOverTile = useCallback((taskId: string) => {
    const activeDrag = dragTileIdRef.current;
    if (!activeDrag || activeDrag === taskId) return;
    const base = dragOrderRef.current ?? computedIdsRef.current;
    const next = reorderIds(base, activeDrag, taskId);
    if (next.some((id, i) => id !== base[i])) {
      dragOrderRef.current = next;
      setDragOrder(next);
    }
  }, []);
  const onDropTile = useCallback(() => {
    const next = dragOrderRef.current;
    if (next) commitOverviewOrderRef.current(next);
    else {
      dragOrderRef.current = null;
      setDragTileId(null);
      setDragOrder(null);
    }
  }, []);
  const onDragEndTile = useCallback(() => {
    dragOrderRef.current = null;
    setDragTileId(null);
    setDragOrder(null);
    setPinDropTargetId(null);
    setGalleryPinDrop(false);
  }, []);
  const onDragOverPinTarget = useCallback((taskId: string) => {
    setGalleryPinDrop(false);
    setPinDropTargetId((cur) => (cur === taskId ? cur : taskId));
  }, []);
  const onDropSidebarAgent = useCallback((agentId: string, targetId: string) => {
    pinAgentAtRef.current(agentId, targetId);
  }, []);
  const onSelectTile = useCallback((taskId: string) => {
    setSelectedId((cur) => (cur === taskId ? null : taskId));
  }, []);
  const onOpenTile = useCallback((taskId: string) => {
    setFocusId(taskId);
  }, []);
  const onPreviewTile = useCallback((taskId: string, path: string, line?: number) => {
    savePreview(taskId, { path, line });
    setFocusId(taskId);
  }, []);

  if (!snapshot) return <div className="loading">{t('Loading workspace…')}</div>;
  // First run: the guide takes the Overview's place on a fresh workspace until finished or skipped
  // (it stays while the user brings work in). Not in the demo, which seeds its own agents.
  const ob = snapshot.settings.onboarding ?? {};
  const onboarding = !snapshot.demo && !ob.dismissed && (!!ob.started || snapshot.tasks.length === 0);
  setLanguage(snapshot.settings.language ?? 'en');
  const openItems = snapshot.attention.filter((a) => a.state === 'open');
  const needYou = new Set(openItems.filter((a) => a.kind !== 'completion' && !asideIds.has(a.taskId)).map((a) => a.taskId)).size;
  const working = snapshot.tasks.filter((t) => t.status === 'running' || t.status === 'starting').length;
  // A layout keeps its number of tiles; when the Overview is too narrow for its columns, the same
  // tiles go into fewer columns (3×2 becomes 2×3) rather than squeezing below a readable width.
  const baseCols = layout ? LAYOUT_COLUMNS[layout] : columnsFor(shown.length);
  const cols = fitCols ? Math.min(baseCols, fitCols) : baseCols;

  const loadDemo = () =>
    call('demo:seed', {})
      .then(() => toast(t('Demo loaded: three mock agents in a throwaway repo.')))
      .catch((e) => setError(errorText(e)));

  const commitOverviewOrder = (nextVisible: string[]) => {
    const live = new Set(snapshot.tasks.map((x) => x.taskId));
    const tail = customOrder.filter((id) => live.has(id) && !nextVisible.includes(id));
    const merged = [...nextVisible, ...tail];
    slotsRef.current = nextVisible;
    dragOrderRef.current = null;
    setDragTileId(null);
    setDragOrder(null);
    setPinDropTargetId(null);
    setGalleryPinDrop(false);
    void call('settings:update', { overviewOrder: merged }).catch((e) => setError(errorText(e)));
  };

  const pinAgentAt = (agentId: string, targetId?: string) => {
    setPinDropTargetId(null);
    setGalleryPinDrop(false);
    const task = snapshot.tasks.find((x) => x.taskId === agentId);
    if (!task) return;
    const live = new Set(snapshot.tasks.map((x) => x.taskId));
    const nextPinned = pinnedList.filter((id) => live.has(id));
    if (!nextPinned.includes(agentId)) nextPinned.push(agentId);
    const nextHidden = hiddenList.filter((id) => live.has(id) && id !== agentId);
    const base = computedIds.filter((id) => id !== agentId);
    const idx = targetId ? base.indexOf(targetId) : -1;
    const nextVisible = idx >= 0 ? [...base.slice(0, idx), agentId, ...base.slice(idx)] : [...base, agentId];
    const tail = customOrder.filter((id) => live.has(id) && !nextVisible.includes(id));
    slotsRef.current = nextVisible;
    void (async () => {
      if (task.setAside) await call('task:setAside', { taskId: agentId, on: false }).catch(() => {});
      await call('settings:update', {
        overviewPinned: nextPinned,
        overviewOrder: [...nextVisible, ...tail],
        ...(nextHidden.length !== hiddenList.length ? { overviewHidden: nextHidden } : {}),
      });
    })().catch((e) => setError(errorText(e)));
  };
  commitOverviewOrderRef.current = commitOverviewOrder;
  pinAgentAtRef.current = pinAgentAt;

  const collapsed = sidebarCollapsed && canCollapseSidebar;

  const renderSidebar = (opts?: { hideHeader?: boolean; hideSettings?: boolean; onCollapse?: () => void }) => (
    <Sidebar
      snapshot={snapshot}
      focusId={focusTask ? focusId : null}
      onSelect={onSelectTask}
      onOverview={onOverviewNav}
      researchOpen={!focusTask && !settingsOpen ? researchOf : null}
      onOpenResearch={onOpenResearchNav}
      onNewResearch={setNewResearchIn}
      onOpenSubtask={onOpenSubtaskNav}
      onNewTask={onNewTaskNav}
      onResume={onResumeNav}
      onSettings={onSidebarSettings}
      settingsOpen={settingsOpen}
      teamList={teamList}
      expanded={expanded}
      toggle={toggle}
      hideHeader={opts?.hideHeader}
      hideSettings={opts?.hideSettings}
      onCollapse={opts?.onCollapse}
    />
  );

  const renderResizer = (side: 'left' | 'right' = 'left') => (
    <SidebarResizer width={sidebarW} min={sidebarMin} onChange={setSidebarW} side={side} />
  );

  const renderMainStage = (showExpandToggle = false) => (
      <div className="stage">
        <SideSlot.Provider value={sideEl}>
        <div className="stage-main">
        {recoveryNotice ? (
          <div className="theme-recovery-banner" role="alert" data-testid="theme-recovery-banner" data-amw-protected="">
            <span>{t('Custom CSS hid core workspace controls and was paused automatically.')}</span>
            <div className="row">
              <button type="button" className="btn btn-sm" onClick={() => (openSettingsAt('appearance'), dismissRecovery())}>
                {t('Open Appearance')}
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={dismissRecovery}>
                {t('Dismiss')}
              </button>
            </div>
          </div>
        ) : null}
        {subView && !settingsOpen && snapshot.tasks.some((x) => x.taskId === subView.taskId) ? (
          <SubtaskView
            task={snapshot.tasks.find((x) => x.taskId === subView.taskId)!}
            subtask={snapshot.tasks.find((x) => x.taskId === subView.taskId)!.subtasks?.find((s) => s.id === subView.subtaskId)}
            now={now}
            onBack={() => {
              setFocusId(subView.taskId);
              setSubView(null);
            }}
          />
        ) : settingsOpen ? (
          <SettingsPage
            snapshot={snapshot}
            theme={themePayload}
            activeTab={settingsTab}
            onSelectTab={(tab) => {
              setSettingsTab(tab);
              setSettingsSection(undefined);
            }}
            section={settingsSection}
            onClose={() => (setSettingsOpen(false), setSettingsSection(undefined))}
            onOpenTask={(id) => {
              setSettingsOpen(false);
              setSettingsSection(undefined);
              if (snapshot.tasks.some((x) => x.taskId === id) || snapshot.main?.taskId === id) setFocusId(id);
              else setPendingFocus(id);
            }}
          />
        ) : focusTask ? (
          <FocusView
            snapshot={snapshot}
            task={focusTask}
            now={now}
            // An agent just made (a fork) may not be in the snapshot yet: opened once it is, not dropped.
            onOpen={(id) => (snapshot.tasks.some((x) => x.taskId === id) || snapshot.main?.taskId === id ? setFocusId(id) : setPendingFocus(id))}
            onOpenResearch={onOpenResearchNav}
            onOpenResearchApprovals={(rid) => {
              setFocusId(null);
              setResearchOf(rid);
              setResearchTabReq((cur) => ({ tab: 'approvals', nonce: (cur?.nonce ?? 0) + 1 }));
            }}
          />
        ) : researchOf && snapshot.research.some((r) => r.id === researchOf) ? (
          <ResearchView snapshot={snapshot} researchId={researchOf} onOpenAgent={setFocusId} openTabRequest={researchTabReq} />
        ) : onboarding ? (
          <Onboarding snapshot={snapshot} now={now} onSettings={() => setSettingsOpen(true)} />
        ) : (
          <>
            <header className="stage-head drag">
              {showExpandToggle ? (
                <button type="button" className="btn btn-icon sidebar-toggle" onClick={() => setSidebarCollapsed(false)} title={t('Toggle sidebar')} aria-label={t('Toggle sidebar')} data-testid="toggle-sidebar">
                  <Icon name="sidebar" size={14} />
                </button>
              ) : null}
              <h1>{t('Overview')}</h1>
              <div className="stage-summary" data-testid="topbar-summary">
                {t('{n} agents', { n: snapshot.tasks.length })}
                {working ? ` · ${t('{n} working', { n: working })}` : ''} ·{' '}
                {needYou ? <strong className="needs-text">{t('{n} need you', { n: needYou })}</strong> : <span>{t('none waiting on you')}</span>}
              </div>
              <div className="stage-actions">
                {liveHiddenCount ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => void call('settings:update', { overviewHidden: [] }).catch((e) => setError(errorText(e)))}
                    title={t('Restore agents removed from Overview')}
                    data-testid="restore-overview-hidden"
                  >
                    {t('Restore {n} hidden', { n: liveHiddenCount })}
                  </button>
                ) : null}
                {customOrder.length ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => void call('settings:update', { overviewOrder: [] }).catch((e) => setError(errorText(e)))}
                    title={t('Restore automatic Overview order')}
                    data-testid="reset-overview-order"
                  >
                    {t('Reset order')}
                  </button>
                ) : null}
                <div className="layout-pick" role="radiogroup" aria-label={t('Overview layout')} data-testid="layout-pick">
                  {OVERVIEW_SLOTS.map((n) => (
                    <button
                      key={n}
                      role="radio"
                      aria-checked={layout === n}
                      className={`layout-opt${layout === n ? ' on' : ''}`}
                      title={n ? t('{n} tiles ({grid})', { n, grid: GRID_LABEL[n] }) : t('Every agent that is busy or recently was')}
                      aria-label={n ? t('{n} tiles ({grid})', { n, grid: GRID_LABEL[n] }) : t('Auto')}
                      onClick={() => void call('settings:update', { overviewSlots: n }).catch((e) => setError(errorText(e)))}
                      data-testid={`layout-${n}`}
                    >
                      {n ? <LayoutGlyph slots={n} /> : t('Auto')}
                    </button>
                  ))}
                </div>
                <button className="btn btn-primary" onClick={() => setDialog('new')} data-testid="new-task">
                  <Icon name="plus" /> {t('New agent')}
                </button>
              </div>
            </header>
            {error ? <div className="error-text pad">{error}</div> : null}
            {snapshot.awayBriefing ? (
              <AwayBriefingBanner
                briefing={snapshot.awayBriefing}
                onOpenTask={(id) => setFocusId(id)}
                onOpenResearch={(id) => (setFocusId(null), setResearchOf(id))}
                onDismiss={() => void call('briefing:dismiss', {}).catch(() => {})}
              />
            ) : null}
            {snapshot.tasks.length === 0 ? (
              <div className="empty">
                <div className="empty-card">
                  <div className="empty-icon" aria-hidden>
                    <Icon name="grid" size={22} />
                  </div>
                  <h2>{t('Your agents meet here')}</h2>
                  <div className="setup-check" data-testid="setup-check">
                    {visibleCodingProviders(snapshot.settings, snapshot.capabilities).map((p) => {
                      const c = snapshot.capabilities.find((x) => x.provider === p);
                      return (
                        <div key={p} className="setup-row">
                          <span className="truncate">{PROVIDER_LABEL[p]}</span>
                          <ReadinessBadge state={readiness(c)} method={c?.auth?.method} compact installedOnly={isAcpProvider(p) && !c?.auth} />
                        </div>
                      );
                    })}
                    <div className="setup-row">
                      <span>{t('Voice')}</span>
                      <ReadinessBadge state={snapshot.voice.sttAvailable ? 'ready' : 'missing'} missing="Not configured" compact />
                    </div>
                    <button className="link small" onClick={() => setSettingsOpen(true)}>
                      {t('Settings')}
                    </button>
                  </div>
                  <div className="row center">
                    <button className="btn btn-primary" onClick={() => setDialog('new')}>
                      <Icon name="plus" /> {t('New agent')}
                    </button>
                    {snapshot.demo ? (
                      <button className="btn" data-testid="load-demo" onClick={() => void loadDemo()}>
                        {t('Load demo (mock agents)')}
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : (
              <>
              {shown.length === 0 ? (
                <div
                  className={`empty overview-quiet${galleryPinDrop ? ' drag-pin-over' : ''}`}
                  data-testid="overview-quiet"
                  onDragOver={(e) => {
                    if (!e.dataTransfer.types.includes(AGENT_DRAG)) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                    if (!galleryPinDrop) setGalleryPinDrop(true);
                  }}
                  onDragLeave={(e) => {
                    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                    setGalleryPinDrop(false);
                  }}
                  onDrop={(e) => {
                    const agentId = e.dataTransfer.getData(AGENT_DRAG);
                    setGalleryPinDrop(false);
                    if (agentId) {
                      e.preventDefault();
                      pinAgentAt(agentId);
                    }
                  }}
                >
                  <p className="muted">{t('Nothing needs you right now.')}</p>
                  <p className="muted small">{t('Right-click any agent or team on the left to pin it here.')}</p>
                </div>
              ) : (
              <div
                ref={setGalleryEl}
                className={`gallery${galleryPinDrop ? ' drag-pin-over' : ''}`}
                data-testid="overview"
                data-cols={cols}
                style={{ ['--cols' as string]: cols }}
                onClick={(e) => e.target === e.currentTarget && setSelectedId(null)}
                onMouseEnter={() => setHovering(true)}
                onMouseLeave={() => setHovering(false)}
                onDragOver={(e) => {
                  if (dragTileId && e.dataTransfer.types.includes(OVERVIEW_TILE_DRAG)) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                  } else if (e.dataTransfer.types.includes(AGENT_DRAG) && !(e.target instanceof Element && e.target.closest('.tile-composer'))) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                    if (e.target === e.currentTarget) {
                      setPinDropTargetId(null);
                      if (!galleryPinDrop) setGalleryPinDrop(true);
                    }
                  }
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                  setPinDropTargetId(null);
                  setGalleryPinDrop(false);
                }}
                onDrop={(e) => {
                  if (dragTileId && e.dataTransfer.types.includes(OVERVIEW_TILE_DRAG)) {
                    e.preventDefault();
                    const next = dragOrderRef.current ?? dragOrder;
                    if (next) commitOverviewOrder(next);
                    else {
                      dragOrderRef.current = null;
                      setDragTileId(null);
                      setDragOrder(null);
                    }
                  } else if (e.dataTransfer.types.includes(AGENT_DRAG) && !(e.target instanceof Element && e.target.closest('.tile-composer'))) {
                    const agentId = e.dataTransfer.getData(AGENT_DRAG);
                    if (agentId) {
                      e.preventDefault();
                      pinAgentAt(agentId);
                    }
                  }
                }}
              >
                {shown.map((t) => (
                  <AgentCard
                    key={t.taskId}
                    task={t}
                    project={projectById.get(t.projectId)}
                    items={openByTask.get(t.taskId) ?? EMPTY_ATTENTION}
                    connected={connectedSet.has(t.taskId)}
                    tasks={snapshot.tasks}
                    flash={flash === t.taskId}
                    selected={selectedId === t.taskId}
                    pinned={pinnedIds.has(t.taskId)}
                    onTogglePin={onToggleTilePin}
                    onRemoveFromOverview={onRemoveTileFromOverview}
                    dragging={dragTileId === t.taskId}
                    pinDropTarget={pinDropTargetId === t.taskId}
                    onDragStartTile={onDragStartTile}
                    onDragOverTile={onDragOverTile}
                    onDropTile={onDropTile}
                    onDragEndTile={onDragEndTile}
                    onDragOverPinTarget={onDragOverPinTarget}
                    onDropSidebarAgent={onDropSidebarAgent}
                    onSelect={onSelectTile}
                    onOpen={onOpenTile}
                    onPreview={onPreviewTile}
                    onOpenSubtask={onOpenSubtaskNav}
                    now={now}
                    snapshot={snapshot}
                  />
                ))}
              </div>
              )}
              {offscreen.length ? (
                <div className="overview-more muted small" data-testid="overview-more">
                  {t('+{n} more on the left', { n: offscreen.length })}
                </div>
              ) : null}
              </>
            )}
          </>
        )}

        <VoiceDock snapshot={snapshot} focusedTaskId={settingsOpen ? null : focusTask ? focusId : selectedId} composeTo={!settingsOpen && !subView && focusTask ? focusTask.taskId : !settingsOpen && !subView && researchOf ? researchVoiceKey(researchOf) : null} onDispatched={flashTile} onView={setFocusId} onSettings={onVoiceSettings} />
        </div>
        </SideSlot.Provider>
        {/* The agent view's preview and memory panels, full height on the right. */}
        <div className="stage-side" ref={setSideEl} data-testid="stage-side" data-skin="side-panel" />
      </div>
  );

  const skinState: SkinWorkspaceState = {
    snapshot,
    focusTask,
    focusId: focusTask ? focusId : null,
    researchOpen: !focusTask && !settingsOpen ? researchOf : null,
    settingsOpen,
    subView,
    needYou,
    working,
    sidebarWidth: sidebarW,
    sidebarMin,
    sidebarCollapsed: collapsed,
  };
  const skinActions: SkinWorkspaceActions = {
    selectTask: onSelectTask,
    openOverview: onOverviewNav,
    openResearch: onOpenResearchNav,
    openSettings: onOpenSettingsNav,
    newTask: () => setDialog('new'),
    resumeSession: () => setDialog('import'),
    setSidebarWidth: setSidebarW,
    setSidebarCollapsed,
    call,
  };
  const ActiveShell = resolvedSkin.Shell;
  const hostBlocksValue: HostBlocksRuntime = {
    renderSidebar,
    renderResizer,
    renderMainStage,
    setStatusLeftEl,
    setStatusRightEl,
  };

  return (
    <ToolsOpenContext.Provider value={snapshot?.settings.toolsOpen ?? 'folded'}>
    <StatusBarSlot.Provider value={{ left: statusLeftEl, right: statusRightEl }}>
    <HostBlocksContext.Provider value={hostBlocksValue}>
    <ActiveSkinContext.Provider
      value={{
        module: resolvedSkin.module,
        sidebarCollapsed: collapsed,
        toggleSidebar: () => setSidebarCollapsed((c) => !c),
        showHeaderExpandBtn: false,
      }}
    >
      <SkinErrorBoundary
        resetKey={skinKey}
        onCrash={onSkinCrash}
        fallback={<StandardShell state={skinState} actions={skinActions} blocks={HOST_BLOCKS} />}
      >
        <ActiveShell state={skinState} actions={skinActions} blocks={HOST_BLOCKS} />
      </SkinErrorBoundary>

      <div className="toasts" aria-live="polite">
        {toasts.map((x) => (
          <div key={x.id} className="toast" data-testid="toast">
            <Icon name="check" /> {x.text}
            {x.taskId && x.taskId !== focusId ? (
              <button className="link" onClick={() => setFocusId(x.taskId!)}>
                {t('View')}
              </button>
            ) : null}
          </div>
        ))}
      </div>

      {dialog === 'new' ? <NewTaskDialog snapshot={snapshot} onClose={() => setDialog(null)} onCreated={(id) => { toast(t('Agent created'), id); setPendingFocus(id); }} onContinue={() => setDialog('import')} /> : null}
      {newResearchIn !== null ? (
        <NewResearchDialog
          snapshot={snapshot}
          projectId={newResearchIn}
          onClose={() => setNewResearchIn(null)}
          onCreated={(id) => {
            setResearchOf(id);
            setFocusId(null);
            setSettingsOpen(false);
            setNewResearchIn(null);
          }}
          onContinue={() => {
            setNewResearchIn(null);
            setDialog('import-research');
          }}
        />
      ) : null}
      {dialog === 'import' || dialog === 'import-research' ? (
        <ImportDialog
          snapshot={snapshot}
          start={dialog === 'import-research' ? 'research' : 'session'}
          onClose={() => setDialog(null)}
          onImported={(id) => {
            toast(t('Session imported'), id);
            setPendingFocus(id);
          }}
          onImportedResearch={(id) => {
            setResearchOf(id);
            setFocusId(null);
            setSettingsOpen(false);
            setDialog(null);
          }}
        />
      ) : null}
    </ActiveSkinContext.Provider>
    </HostBlocksContext.Provider>
    </StatusBarSlot.Provider>
    </ToolsOpenContext.Provider>
  );
}
