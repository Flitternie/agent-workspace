// Built-in Editorial Skin Module: single warm editorial sidebar collapsing into a flush
// edge-to-edge 52px slim rail below macOS traffic lights (showing Overview, Main, Research,
// and all active Agents with status dots), beside-rail hover-peek drawer, floating right
// side panel, composer controls, and serif welcome hero.
import { useCallback, useEffect, useRef, useState } from 'react';
import { IconRail } from '../components/ShellChrome';
import type { SkinModule, SkinShellProps } from './sdk';
import { StudioComposerControls, StudioComposerFooter, StudioEmptyStage } from './studio';

function EditorialShell({ state, actions, blocks }: SkinShellProps) {
  const { snapshot, focusId, focusTask, researchOpen, settingsOpen, subView, needYou, sidebarWidth, sidebarCollapsed } = state;
  const [hoverPeek, setHoverPeek] = useState(false);
  const peekTimer = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (peekTimer.current !== null) {
      window.clearTimeout(peekTimer.current);
      peekTimer.current = null;
    }
  }, []);
  const openPeek = useCallback(
    (ms = 220) => {
      clearTimer();
      peekTimer.current = window.setTimeout(() => {
        peekTimer.current = null;
        setHoverPeek(true);
      }, ms);
    },
    [clearTimer],
  );
  const closePeek = useCallback(
    (ms = 190) => {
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
  }, [focusId, researchOpen, settingsOpen, clearTimer]);

  return (
    <div
      className={`app shell-rail${researchOpen && !focusTask && !settingsOpen && !subView ? ' research-open' : ''}${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}
      style={{ ['--sidebar-w' as string]: `${sidebarWidth}px` }}
    >
      {sidebarCollapsed ? (
        <IconRail
          snapshot={snapshot}
          focusId={focusTask ? focusId : null}
          researchOpen={!focusTask && !settingsOpen ? researchOpen : null}
          settingsOpen={settingsOpen}
          needYou={needYou}
          onExpand={() => (clearTimer(), setHoverPeek(false), actions.setSidebarCollapsed(false))}
          onPeekEnter={() => openPeek(220)}
          onPeekLeave={() => closePeek(190)}
          onSelect={(id) => (clearTimer(), setHoverPeek(false), actions.selectTask(id))}
          onOverview={() => (clearTimer(), setHoverPeek(false), actions.openOverview())}
          onOpenResearch={(id) => (clearTimer(), setHoverPeek(false), actions.openResearch(id))}
          onNewTask={() => (clearTimer(), setHoverPeek(false), actions.newTask())}
          onSettings={() => (clearTimer(), setHoverPeek(false), actions.openSettings())}
        />
      ) : (
        <>
          <blocks.SidebarResizer />
          <blocks.Sidebar onCollapse={() => actions.setSidebarCollapsed(true)} />
        </>
      )}

      {sidebarCollapsed && hoverPeek ? (
        <div
          className="sidebar-peek-overlay beside-rail"
          data-testid="sidebar-peek-overlay"
          onMouseEnter={clearTimer}
          onMouseLeave={() => closePeek(190)}
        >
          <blocks.Sidebar hideHeader hideSettings onCollapse={() => actions.setSidebarCollapsed(false)} />
        </div>
      ) : null}

      <blocks.MainStage />
    </div>
  );
}

const EDITORIAL_BASE: Omit<SkinModule, 'scheme'> = {
  vibrancy: 'none',
  options: {
    hideHeaderControls: true,
    centeredEmpty: true,
    floatingSidePanel: true,
    collapsibleSidebar: true,
    shellClass: 'rail',
  },
  Shell: EditorialShell,
  slots: {
    ComposerControls: StudioComposerControls,
    ComposerFooter: StudioComposerFooter,
    EmptyStage: StudioEmptyStage,
  },
};

export const editorialSkin: SkinModule = { ...EDITORIAL_BASE, scheme: 'light' };
export const editorialDarkSkin: SkinModule = { ...EDITORIAL_BASE, scheme: 'dark' };
