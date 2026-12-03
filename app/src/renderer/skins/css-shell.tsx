// Adapts declarative standalone `.css` skins (with `@shell`, `@controls`, `@statusbar`,
// `@hover-reveal`, `@side-panel`, `@empty` headers) into the exact same `SkinModule` contract!
import type { ComponentType } from 'react';
import type { SkinConfig } from '../../shared/themes';
import { Icon } from '../components/bits';
import { TopTabBar } from '../components/ShellChrome';
import { t } from '../i18n';
import { editorialSkin } from './editorial';
import type { SkinModule, SkinShellProps } from './sdk';
import { StandardShell } from './standard';
import { StudioComposerControls, StudioComposerFooter, StudioEmptyStage, studioSkin } from './studio';

function createRightSidebarShell(collapsible: boolean) {
  return function RightSidebarShell({ state, actions, blocks }: SkinShellProps) {
    const { researchOpen, focusTask, settingsOpen, subView, sidebarWidth, sidebarCollapsed } = state;
    const collapsed = collapsible && sidebarCollapsed;
    return (
      <div
        className={`app shell-right${researchOpen && !focusTask && !settingsOpen && !subView ? ' research-open' : ''}${collapsed ? ' sidebar-collapsed' : ''}`}
        style={{ ['--sidebar-w' as string]: `${sidebarWidth}px` }}
      >
        <blocks.MainStage showExpandToggle={collapsed} />
        {!collapsed ? (
          <>
            <blocks.SidebarResizer side="right" />
            <blocks.Sidebar onCollapse={collapsible ? () => actions.setSidebarCollapsed(true) : undefined} />
          </>
        ) : null}
      </div>
    );
  };
}

function createTabsShell(withStatusBar: boolean) {
  return function TabsShell({ state, actions, blocks }: SkinShellProps) {
    const { snapshot, focusId, focusTask, researchOpen, settingsOpen, subView, needYou, working, sidebarWidth, sidebarCollapsed } = state;
    return (
      <div
        className={`app shell-tabs${withStatusBar ? ' has-statusbar' : ''}${researchOpen && !focusTask && !settingsOpen && !subView ? ' research-open' : ''}${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}
        style={{ ['--sidebar-w' as string]: `${sidebarWidth}px` }}
      >
        <TopTabBar
          snapshot={snapshot}
          focusId={focusTask ? focusId : null}
          researchOpen={!focusTask && !settingsOpen ? researchOpen : null}
          settingsOpen={settingsOpen}
          needYou={needYou}
          explorerOpen={!sidebarCollapsed}
          onToggleExplorer={() => actions.setSidebarCollapsed((c) => !c)}
          onResume={actions.resumeSession}
          onSelect={actions.selectTask}
          onOverview={actions.openOverview}
          onOpenResearch={actions.openResearch}
          onNewTask={actions.newTask}
          onSettings={() => actions.openSettings()}
        />
        {!sidebarCollapsed ? (
          <>
            <blocks.SidebarResizer />
            <blocks.Sidebar hideHeader hideSettings />
          </>
        ) : null}
        <blocks.MainStage />
        {withStatusBar ? (
          <footer className="workbench-global-bar" data-skin="statusbar" data-testid="workbench-bar">
            <span className="workbench-bar-group">
              <button type="button" className="workbench-status-btn" onClick={actions.openOverview} title={t('Overview (⌘0 / Esc)')}>
                <Icon name="grid" size={11} />
                <span>{t('{n} agents', { n: snapshot.tasks.length })}</span>
                {working ? <span className="workbench-pill run">· {t('{n} working', { n: working })}</span> : null}
                {needYou ? <span className="workbench-pill needs">· {t('{n} need you', { n: needYou })}</span> : null}
              </button>
              <blocks.StatusBarPortalLeft className="workbench-bar-slot" />
            </span>
            <span className="workbench-bar-group workbench-bar-right">
              <blocks.StatusBarPortalRight className="workbench-bar-slot" />
            </span>
          </footer>
        ) : null}
      </div>
    );
  };
}

/** Builds a `SkinModule` from declarative `.css` header directives (`SkinConfig`). */
export function skinFromCssConfig(cfg: SkinConfig): SkinModule {
  let Shell: ComponentType<SkinShellProps> = StandardShell;
  if (cfg.shell === 'rail') Shell = editorialSkin.Shell!;
  else if (cfg.shell === 'tabs') Shell = createTabsShell(cfg.statusbar === 'bottom');
  else if (cfg.shell === 'right') Shell = createRightSidebarShell(cfg.collapsible);
  else if (cfg.collapsible && cfg.hoverReveal) Shell = studioSkin.Shell!;
  else if (cfg.collapsible) {
    Shell = function CollapsibleSidebarShell({ state, actions, blocks }: SkinShellProps) {
      const { researchOpen, focusTask, settingsOpen, subView, sidebarWidth, sidebarCollapsed } = state;
      return (
        <div
          className={`app shell-sidebar${researchOpen && !focusTask && !settingsOpen && !subView ? ' research-open' : ''}${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}
          style={{ ['--sidebar-w' as string]: `${sidebarWidth}px` }}
        >
          {!sidebarCollapsed ? (
            <>
              <blocks.SidebarResizer />
              <blocks.Sidebar onCollapse={() => actions.setSidebarCollapsed(true)} />
            </>
          ) : null}
          <blocks.MainStage showExpandToggle={sidebarCollapsed} />
        </div>
      );
    };
  }

  return {
    scheme: cfg.scheme,
    vibrancy: cfg.vibrancy,
    Shell,
    options: {
      hideHeaderControls: cfg.controls !== 'header',
      centeredEmpty: cfg.empty === 'centered',
      floatingSidePanel: cfg.sidePanel === 'floating',
      collapsibleSidebar: cfg.collapsible,
      bottomStatusBar: cfg.statusbar === 'bottom' || cfg.controls === 'statusbar',
      shellClass: cfg.shell,
    },
    slots: {
      ...(cfg.controls === 'composer' ? { ComposerControls: StudioComposerControls } : {}),
      ...(cfg.statusbar === 'composer-meta' ? { ComposerFooter: StudioComposerFooter } : {}),
      ...(cfg.empty === 'centered' ? { EmptyStage: StudioEmptyStage } : {}),
    },
  };
}
