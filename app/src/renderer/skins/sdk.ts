// Public Skin Module & Blocks SDK shared identically by built-in skins (Standard, Studio, Editorial)
// and external hot-reloaded programmable Skin Packs (`<dataDir>/themes/<pack>/index.tsx`).
import { createContext, useContext, type ComponentType, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import type { FloatingModel, FloatingRow } from '../../shared/floating';
import type { Project, Task, TranscriptItem, WorkspaceSnapshot } from '../../shared/types';
import { researchColor } from '../../shared/research';
import { call } from '../api';
import { t } from '../i18n';
import { Alias, displayName, Icon, isMainAgent, StatusDot, STATUS_LABEL } from '../components/bits';
import { ModelPicker } from '../components/ModelPicker';
import { UsageChips } from '../components/SessionUsage';

export interface SkinWorkspaceState {
  snapshot: WorkspaceSnapshot;
  focusTask?: Task;
  focusId: string | null;
  researchOpen: string | null;
  settingsOpen: boolean;
  subView: { taskId: string; subtaskId: string } | null;
  needYou: number;
  working: number;
  sidebarWidth: number;
  sidebarMin: number;
  sidebarCollapsed: boolean;
}

export interface SkinWorkspaceActions {
  selectTask: (taskId: string) => void;
  openOverview: () => void;
  openResearch: (id: string) => void;
  openSettings: (section?: string) => void;
  newTask: () => void;
  resumeSession: () => void;
  setSidebarWidth: (w: number) => void;
  setSidebarCollapsed: (v: boolean | ((prev: boolean) => boolean)) => void;
  call: typeof call;
}

export interface SkinBlocks {
  /** Standard full-featured Workspace Sidebar (teams, projects, research, archive, account limits). */
  Sidebar: ComponentType<{ hideHeader?: boolean; hideSettings?: boolean; onCollapse?: () => void }>;
  /** Draggable width resizer for left or right sidebars (preserves persistent width clamping). */
  SidebarResizer: ComponentType<{ side?: 'left' | 'right' }>;
  /** Main stage surface hosting Overview, FocusView, ResearchView, SubtaskView, Settings, VoiceDock & SidePanel. */
  MainStage: ComponentType<{ showExpandToggle?: boolean }>;
  /** Global bottom status bar portal targets (mounted by skins that provide a bottom IDE status bar). */
  StatusBarPortalLeft: ComponentType<{ className?: string }>;
  StatusBarPortalRight: ComponentType<{ className?: string }>;
}

export interface SkinShellProps {
  state: SkinWorkspaceState;
  actions: SkinWorkspaceActions;
  blocks: SkinBlocks;
}

export interface SkinFocusSlotProps {
  snapshot: WorkspaceSnapshot;
  task: Task;
  project?: Project;
  transcript: TranscriptItem[];
  now: number;
  connected: boolean;
  isMain: boolean;
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  modelControl: ReactNode;
  permControl: ReactNode;
  contextUsage: ReactNode;
  limitsUsage: ReactNode;
}

export interface SkinFloatingSlotProps {
  snapshot: WorkspaceSnapshot;
  model: FloatingModel;
  now: number;
  compact: boolean;
  activeOnly: boolean;
  opacityPct: number;
  showPrefs: boolean;
  onTogglePrefs: () => void;
  onSetCompact: (compact: boolean) => void;
  onSetActiveOnly: (activeOnly: boolean) => void;
  onSetOpacity: (opacity: number) => void;
  onFocusRow: (row: FloatingRow) => void;
  onOpenMain: () => void;
  onHide: () => void;
  onApprove: (attentionId: string, decision: string) => void;
  onDragStart: (e: ReactPointerEvent<HTMLElement>) => void;
  onHeaderDoubleClick: (e: ReactMouseEvent<HTMLElement>) => void;
}

export interface SkinModuleOptions {
  /** Hide default Model & Permission controls from FocusHeader (e.g. when mounted in Composer or StatusBar). */
  hideHeaderControls?: boolean;
  /** Center the composer vertically when the conversation is empty. */
  centeredEmpty?: boolean;
  /** Present right side panels (Preview / Memory / Workmap / Btw / Research) as floating inset cards. */
  floatingSidePanel?: boolean;
  /** Enable `⌘B` keyboard toggle for `sidebarCollapsed`. */
  collapsibleSidebar?: boolean;
  /** Enable default bottom status bar portal routing from FocusView. */
  bottomStatusBar?: boolean;
  /** Outer shell CSS class modifier (`sidebar` | `rail` | `tabs` | `right` or custom). */
  shellClass?: string;
}

export interface SkinModuleSlots {
  /** Optional custom navigation bar inside the standard shell. */
  Nav?: ComponentType<SkinShellProps>;
  /** Optional full-width top bar above the workspace. */
  TopBar?: ComponentType<SkinShellProps>;
  /** Optional full-width bottom status bar. */
  StatusBar?: ComponentType<SkinShellProps>;
  /** Optional controls docked inside the Composer footer (e.g. Model + Permission pickers). */
  ComposerControls?: ComponentType<SkinFocusSlotProps>;
  /** Optional micro-bar directly below the Composer (e.g. `Local · repo · branch`): the agent's folder and branch then leave the header. */
  ComposerFooter?: ComponentType<SkinFocusSlotProps>;
  /** Optional centered welcome hero shown when a conversation has no messages yet. */
  EmptyStage?: ComponentType<SkinFocusSlotProps>;
  /** Optional custom Floating Status Window renderer (replaces default card/capsule body while keeping host resize/hover-clarity). */
  Floating?: ComponentType<SkinFloatingSlotProps>;
}

/**
 * First-class Skin Module definition implemented identically by built-in skins (`Standard`,
 * `Studio`, `Editorial`) and external hot-reloaded `.tsx` / `.mjs` Skin Packs.
 */
export interface SkinModule {
  scheme?: 'light' | 'dark';
  vibrancy?: 'none' | 'sidebar';
  options?: SkinModuleOptions;
  /** Complete outer window Shell override (highest freedom). */
  Shell?: ComponentType<SkinShellProps>;
  /** Fine-grained slot overrides (composable on top of the host Shell & FocusView). */
  slots?: SkinModuleSlots;
}

export interface ActiveSkinContextValue {
  module: SkinModule;
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  showHeaderExpandBtn: boolean;
}

export const ActiveSkinContext = createContext<ActiveSkinContextValue>({
  module: {},
  sidebarCollapsed: false,
  toggleSidebar: () => {},
  showHeaderExpandBtn: false,
});

export function useActiveSkin(): ActiveSkinContextValue {
  return useContext(ActiveSkinContext);
}

/** Runtime exports exposed to external Skin Packs via `import { ... } from '@amw/skin'`. */
export const AMW_SKIN_EXPORTS = {
  Icon,
  Alias,
  StatusDot,
  ModelPicker,
  UsageChips,
  displayName,
  isMainAgent,
  researchColor,
  STATUS_LABEL,
  t,
  useActiveSkin,
};
