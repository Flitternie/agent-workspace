import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ForkDialog } from '../../src/renderer/components/Dialogs';
import type { Task, WorkspaceSnapshot } from '../../src/shared/types';

vi.mock('../../src/renderer/components/Research', () => ({ ImportResearchPanel: () => null }));

// Before effects run, the list of earlier fork points is still pending.
it('allows an immediate full fork but never defaults a message fork to the entire thread', () => {
  function confirm(fromPrompt?: string) {
    const html = renderToStaticMarkup(createElement(ForkDialog, {
      task: { taskId: 'a', alias: 'A', provider: 'codex' } as Task,
      snapshot: { projects: [], capabilities: [] } as unknown as WorkspaceSnapshot,
      onClose() {}, onForked() {}, fromPrompt,
    }));
    const button = html.match(/<button[^>]+data-testid="fork-confirm"[^>]*>/)?.[0];
    expect(button).toBeDefined();
    return button!;
  }
  expect(confirm()).not.toContain('disabled');
  expect(confirm('Earlier request')).toContain('disabled');
});
