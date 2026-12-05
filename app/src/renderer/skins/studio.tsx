// Built-in Studio Skin Module: frosted macOS vibrancy frame, floating rounded canvas,
// collapsible sidebar with left-edge hover-to-reveal overlay below traffic lights,
// composer-docked model & permission pickers, subtle environment footer, and centered hero.
import { useCallback, useEffect, useRef, useState } from "react";
import { Alias, displayName, Icon } from "../components/bits";
import type { SkinFocusSlotProps, SkinModule, SkinShellProps } from "./sdk";

export function StudioComposerControls({
  modelControl,
  permControl,
}: SkinFocusSlotProps) {
  return (
    <>
      {modelControl}
      {permControl}
    </>
  );
}

export function StudioComposerFooter({
  task,
  project,
  limitsUsage,
  isMain,
}: SkinFocusSlotProps) {
  return (
    <div className="composer-meta-row" data-testid="composer-meta">
      {/* The coordinator belongs to no project: its working folder is the app's own, not one to show. */}
      {isMain ? null : (
        <span
          className="composer-meta-env mono truncate"
          title={task.host ? `${task.host}:${task.cwd}` : task.cwd}
        >
          <Icon name="folder" size={11} /> {task.host ? `${task.host} · ` : ""}
          {project?.name ?? task.cwd}
          {task.worktree ? (
            <span className="composer-meta-branch">
              <Icon name="branch" size={11} /> {task.worktree.branch}
            </span>
          ) : null}
        </span>
      )}
      {limitsUsage}
    </div>
  );
}

export function StudioEmptyStage({
  task,
  project,
  isMain,
}: SkinFocusSlotProps) {
  return (
    <div className="centered-hero" data-testid="centered-hero">
      <div className="centered-hero-mark" aria-hidden>
        {isMain ? (
          <Icon name="hub" size={20} />
        ) : (
          <Alias alias={task.alias} size="md" />
        )}
      </div>
      <h2>{displayName(task)}</h2>
      {project?.name ? (
        <p className="muted small mono">
          {project.name}
          {task.worktree ? ` · ${task.worktree.branch}` : ""}
        </p>
      ) : null}
    </div>
  );
}

function StudioShell({ state, actions, blocks }: SkinShellProps) {
  const {
    researchOpen,
    focusTask,
    settingsOpen,
    subView,
    sidebarWidth,
    sidebarCollapsed,
  } = state;
  const [hoverPeek, setHoverPeek] = useState(false);
  const peekTimer = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (peekTimer.current !== null) {
      window.clearTimeout(peekTimer.current);
      peekTimer.current = null;
    }
  }, []);
  const openPeek = useCallback(
    (ms = 130) => {
      clearTimer();
      peekTimer.current = window.setTimeout(() => {
        peekTimer.current = null;
        setHoverPeek(true);
      }, ms);
    },
    [clearTimer],
  );
  const closePeek = useCallback(
    (ms = 180) => {
      clearTimer();
      peekTimer.current = window.setTimeout(() => {
        peekTimer.current = null;
        setHoverPeek(false);
      }, ms);
    },
    [clearTimer],
  );

  useEffect(() => () => clearTimer(), [clearTimer]);
  useEffect(() => {
    if (!sidebarCollapsed) {
      clearTimer();
      setHoverPeek(false);
    }
  }, [sidebarCollapsed, clearTimer]);
  useEffect(() => {
    clearTimer();
    setHoverPeek(false);
  }, [state.focusId, researchOpen, settingsOpen, clearTimer]);

  return (
    <div
      className={`app shell-sidebar${researchOpen && !focusTask && !settingsOpen && !subView ? " research-open" : ""}${sidebarCollapsed ? " sidebar-collapsed" : ""}`}
      style={{ ["--sidebar-w" as string]: `${sidebarWidth}px` }}
    >
      {sidebarCollapsed ? (
        <div
          className="sidebar-edge-trigger"
          data-testid="sidebar-edge-trigger"
          onMouseEnter={() => openPeek(130)}
          onMouseLeave={() => closePeek(180)}
          aria-hidden
        />
      ) : null}

      {sidebarCollapsed && hoverPeek ? (
        <div
          className="sidebar-peek-overlay"
          data-testid="sidebar-peek-overlay"
          onMouseEnter={clearTimer}
          onMouseLeave={() => closePeek(180)}
        >
          <blocks.Sidebar
            hideHeader
            onCollapse={() => actions.setSidebarCollapsed(false)}
          />
        </div>
      ) : null}

      {!sidebarCollapsed ? (
        <>
          <blocks.SidebarResizer />
          <blocks.Sidebar
            onCollapse={() => actions.setSidebarCollapsed(true)}
          />
        </>
      ) : null}

      <blocks.MainStage showExpandToggle={sidebarCollapsed} />
    </div>
  );
}

const STUDIO_BASE: Omit<SkinModule, "scheme"> = {
  vibrancy: "sidebar",
  options: {
    hideHeaderControls: true,
    centeredEmpty: true,
    collapsibleSidebar: true,
    shellClass: "sidebar",
  },
  Shell: StudioShell,
  slots: {
    ComposerControls: StudioComposerControls,
    ComposerFooter: StudioComposerFooter,
    EmptyStage: StudioEmptyStage,
  },
};

export const studioSkin: SkinModule = { ...STUDIO_BASE, scheme: "light" };
export const studioDarkSkin: SkinModule = { ...STUDIO_BASE, scheme: "dark" };
