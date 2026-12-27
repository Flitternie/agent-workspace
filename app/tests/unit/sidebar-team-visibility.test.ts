import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { Sidebar } from '../../src/renderer/components/Sidebar';
import { setLanguage } from '../../src/renderer/i18n';
import { projectAgents, teams } from '../../src/shared/agent-order';
import type { Task, WorkspaceSnapshot } from '../../src/shared/types';

// The import dialog loads a browser-only transcript viewer, unused by the sidebar.
vi.mock('../../src/renderer/components/Research', () => ({ ImportResearchPanel: () => null }));
afterEach(() => {
  vi.unstubAllGlobals();
  setLanguage('en');
});

function render(cached: boolean): string {
  vi.stubGlobal('localStorage', { getItem: () => null });
  setLanguage('en');
  const snapshot = {
    projects: [{ projectId: 'project', name: 'Remote project', rootPath: '/srv/projects', host: 'gpu-01', isGitRepo: false }],
    tasks: [{ taskId: 'worker', projectId: 'project', alias: 'Hidden worker', researchAgent: true, status: 'done' } as Task],
    research: cached ? [{ id: 'project::team', projectId: 'project', title: 'Saved research team', taskIds: ['worker'], cached: true }] : [],
    researchPending: [{ projectId: 'project', error: 'Connection unavailable' }],
    attention: [], capabilities: [], settings: {}, remoteHosts: [], limits: {}, monitors: [], coordinator: [],
  } as unknown as WorkspaceSnapshot;
  return renderToStaticMarkup(createElement(Sidebar, {
    snapshot, focusId: null,
    onSelect: () => {}, onOverview: () => {}, onNewTask: () => {}, onResume: () => {}, onSettings: () => {},
    teamList: teams(projectAgents(snapshot.tasks, snapshot.research), snapshot.projects, [], Date.now()),
    expanded: () => true, toggle: () => {}, onOpenSubtask: () => {}, onOpenResearch: () => {}, onNewResearch: () => {},
  }));
}

it('keeps the project and retry entry visible when no remote team metadata has been cached', () => {
  const html = render(false);
  expect(html).toContain('Remote project');
  expect(html).toContain('Team information is unavailable');
  expect(html).toContain('research-retry');
  expect(html).not.toContain('Hidden worker');
});

it('renders the saved team entry beside the connection error without exposing internal workers', () => {
  const html = render(true);
  expect(html).toContain('Saved research team');
  expect(html).toContain('data-testid="team-icon"');
  expect(html).not.toContain('data-skin-slot="sidebar-avatar"');
  expect(html).toContain('Saved team information');
  const teamRow = html.split('data-testid="research-row"')[1].split('</button>')[0];
  expect(teamRow).not.toContain('agent-row-sub');
  expect(html).toContain('research-retry');
  expect(html).not.toContain('Hidden worker');
});
