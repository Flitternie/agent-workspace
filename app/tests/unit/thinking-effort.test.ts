import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';

const dirs: string[] = [];
const tmp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
const repo = () => {
  const d = tmp('amw-effort-repo-');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'README.md'), '# effort test\n');
  execFileSync('git', ['init', '-q'], { cwd: d });
  return d;
};
const until = async (fn: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  expect(fn()).toBe(true);
};

const workspaces: Workspace[] = [];
afterEach(async () => {
  while (workspaces.length) await workspaces.pop()!.shutdown().catch(() => {});
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('thinking effort selection', () => {
  it('lists per-model efforts, forwards setEffort to live sessions, and persists effort across reconnects', async () => {
    const dataDir = tmp('amw-effort-data-');
    const seenStartEfforts: Array<string | undefined> = [];
    const seenLiveEfforts: Array<string | undefined> = [];
    const baseMock = new MockAdapter(dataDir, 10);
    const spyAdapter: import('../../src/main/providers/types').ProviderAdapter = {
      provider: 'mock',
      capabilities: () => baseMock.capabilities(),
      listModels: () => baseMock.listModels(),
      discoverSessions: () => baseMock.discoverSessions(),
      createSession(args, emit) {
        seenStartEfforts.push(args.effort);
        const inner = baseMock.createSession(args, emit);
        return {
          provider: 'mock',
          nativeSessionId: () => inner.nativeSessionId(),
          start: () => inner.start(),
          send: (text, opts) => inner.send(text, opts),
          respond: (id, r) => inner.respond(id, r),
          interrupt: () => inner.interrupt(),
          setModel: (m) => inner.setModel?.(m) ?? Promise.resolve(),
          setEffort: async (e) => {
            seenLiveEfforts.push(e);
            await inner.setEffort?.(e);
          },
          close: () => inner.close(),
        };
      },
    };

    const ws = new Workspace({ dataDir, demo: true, adapters: { mock: spyAdapter } });
    workspaces.push(ws);

    const p = await ws.addProject(repo(), 'shop');
    const t = await ws.createTask({ projectId: p.projectId, provider: 'mock', title: 'plan', isolate: false, instruction: 'hi' });
    const idle = () => ws.snapshot().tasks.find((x) => x.taskId === t.taskId)!.status !== 'running';
    await until(() => idle() && ws.transcript(t.taskId).some((i) => i.role === 'assistant'));

    const models = await ws.listModels(t.taskId);
    const byId = (id: string) => models.find((m) => m.id === id);
    expect(byId('mock-large')?.efforts).toEqual(['low', 'medium', 'high', 'max']);
    expect(byId('mock-large')?.defaultEffort).toBe('high');
    expect(byId('mock-pro')?.efforts).toEqual(['minimal', 'low', 'medium', 'high', 'xhigh']);
    expect(byId('mock-research')?.efforts).toEqual(['quick', 'balanced', 'deep']);
    expect(byId('mock-research')?.effortLabels).toEqual({ quick: 'Quick (2k)', balanced: 'Balanced', deep: 'Deep Think' });
    expect(byId('mock-fast')?.efforts).toEqual(['low', 'medium', 'high']);
    expect(byId('mock-mini')?.efforts).toBeUndefined();

    // Live switch to 'max' -> persisted on task and forwarded to session.setEffort.
    await ws.setEffort(t.taskId, 'max');
    expect(ws.snapshot().tasks.find((x) => x.taskId === t.taskId)?.effort).toBe('max');
    expect(seenLiveEfforts).toEqual(['max']);

    // Reconnect after restart -> start args receive persisted effort 'max'.
    await ws.shutdown();
    workspaces.pop();
    const ws2 = new Workspace({ dataDir, demo: true, adapters: { mock: spyAdapter } });
    workspaces.push(ws2);
    await ws2.send(t.taskId, 'after restart', 'text');
    expect(seenStartEfforts).toEqual([undefined, 'max']);

    // Resetting back to default clears task.effort.
    await ws2.setEffort(t.taskId, undefined);
    expect(ws2.snapshot().tasks.find((x) => x.taskId === t.taskId)?.effort).toBeUndefined();
    expect(seenLiveEfforts).toEqual(['max', undefined]);
  });
});
