import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ForceMountDetailsContext, LazyDetails } from '../../src/renderer/components/Content';
import { Workspace } from '../../src/main/workspace';
import { MockAdapter } from '../../src/main/providers/mock';

function makeRepo(name: string): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'amw-perf-')), name);
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), `# ${name}\n`);
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=test', 'commit', '-qm', 'init'], { cwd: dir });
  return dir;
}

describe('window-switch & transcript DOM performance guards', () => {
  it('LazyDetails does not construct or mount body while closed unless open, eager, or forced (⌘F)', () => {
    let calls = 0;
    const renderBody = () => {
      calls++;
      return createElement('div', { className: 'heavy-body' }, 'diff-content');
    };

    const closed = renderToStaticMarkup(
      createElement(LazyDetails, {
        summary: createElement('summary', null, 'header'),
        children: renderBody,
      }),
    );
    expect(calls).toBe(0);
    expect(closed).toContain('header');
    expect(closed).not.toContain('diff-content');

    const opened = renderToStaticMarkup(
      createElement(LazyDetails, {
        defaultOpen: true,
        summary: createElement('summary', null, 'header'),
        children: renderBody,
      }),
    );
    expect(calls).toBe(1);
    expect(opened).toContain('diff-content');

    const eager = renderToStaticMarkup(
      createElement(LazyDetails, {
        eager: true,
        summary: createElement('summary', null, 'header'),
        children: renderBody,
      }),
    );
    expect(calls).toBe(2);
    expect(eager).toContain('diff-content');

    const forced = renderToStaticMarkup(
      createElement(
        ForceMountDetailsContext.Provider,
        { value: true },
        createElement(LazyDetails, {
          summary: createElement('summary', null, 'header'),
          children: renderBody,
        }),
      ),
    );
    expect(calls).toBe(3);
    expect(forced).toContain('diff-content');
  });

  it('workspace.settings() and workspace.snapshot() avoid synchronous researchGet disk reads', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-perf-data-'));
    const ws = new Workspace({
      dataDir,
      adapters: { mock: new MockAdapter(dataDir, 10) },
      demo: false,
    });
    try {
      const root = makeRepo('perf-proj');
      const p = await ws.addProject(root, 'perf-proj');
      await ws.researchCreate(p.projectId, 'Fast Team', 'Keep UI smooth', false);
      ws.updateSettings({ floatingWindow: { autoShow: true, hideWhenMainFocused: true } });

      // Prime index once, then spy on researchGet to prove subsequent settings() & snapshot() do zero disk reads.
      ws.snapshot();
      const readSpy = vi.spyOn(ws, 'researchGet');

      expect(ws.settings().floatingWindow?.autoShow).toBe(true);
      expect(ws.settings().floatingWindow?.hideWhenMainFocused).toBe(true);
      expect(readSpy).not.toHaveBeenCalled();

      const snap = ws.snapshot();
      expect(snap.research).toHaveLength(1);
      expect(readSpy).not.toHaveBeenCalled();
    } finally {
      await ws.shutdown();
    }
  });
});
