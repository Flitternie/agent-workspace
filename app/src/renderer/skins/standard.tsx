// Built-in Standard Skin Module (Agent Workspace native layout).
// Also serves as the composable default Shell when a custom Skin Pack overrides only `slots`.
import type { SkinModule, SkinShellProps } from './sdk';

export function StandardShell({ state, actions, blocks }: SkinShellProps) {
  const { researchOpen, focusTask, settingsOpen, subView, sidebarWidth, sidebarCollapsed } = state;
  return (
    <div
      className={`app shell-sidebar${researchOpen && !focusTask && !settingsOpen && !subView ? ' research-open' : ''}${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}
      style={{ ['--sidebar-w' as string]: `${sidebarWidth}px` }}
    >
      <blocks.SidebarResizer />
      <blocks.Sidebar />
      <blocks.MainStage />
    </div>
  );
}

/** Composable shell honoring surgical `slots` (`TopBar`, `Nav`, `StatusBar`) when a skin doesn't replace `Shell`. */
export function createSlottedShell(mod: SkinModule) {
  return function SlottedShell(props: SkinShellProps) {
    const { state, actions, blocks } = props;
    const { researchOpen, focusTask, settingsOpen, subView, sidebarWidth, sidebarCollapsed } = state;
    const TopBar = mod.slots?.TopBar;
    const Nav = mod.slots?.Nav;
    const StatusBar = mod.slots?.StatusBar;
    const shellCls = mod.options?.shellClass ?? 'sidebar';
    const collapsible = !!mod.options?.collapsibleSidebar;
    const collapsed = collapsible && sidebarCollapsed;
    return (
      <div
        className={`app shell-${shellCls}${StatusBar ? ' has-statusbar' : ''}${researchOpen && !focusTask && !settingsOpen && !subView ? ' research-open' : ''}${collapsed ? ' sidebar-collapsed' : ''}`}
        style={{ ['--sidebar-w' as string]: `${sidebarWidth}px` }}
      >
        {TopBar ? <TopBar {...props} /> : null}
        {Nav ? (
          <Nav {...props} />
        ) : !collapsed ? (
          <>
            <blocks.SidebarResizer side={shellCls === 'right' ? 'right' : 'left'} />
            <blocks.Sidebar onCollapse={collapsible ? () => actions.setSidebarCollapsed(true) : undefined} />
          </>
        ) : null}
        <blocks.MainStage showExpandToggle={collapsible && collapsed && !Nav && !TopBar} />
        {StatusBar ? <StatusBar {...props} /> : null}
      </div>
    );
  };
}

export const standardSkin: SkinModule = {
  scheme: 'light',
  vibrancy: 'none',
  Shell: StandardShell,
};

export const standardDarkSkin: SkinModule = {
  scheme: 'dark',
  vibrancy: 'none',
  Shell: StandardShell,
};
