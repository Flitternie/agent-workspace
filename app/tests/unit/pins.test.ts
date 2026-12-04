import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  detectContextDrop,
  estimatePinTokens,
  pinsDelta,
  pinsInstructionsFor,
  pinsReanchorText,
  pinsSeenOf,
  pinsUpdateText,
  pinTitleFromBody,
} from '../../src/main/pins';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';
import { appendPinBody, formatPinnedMessages, formatTranscriptItemsForPin } from '../../src/renderer/pin-selection';

const dirs: string[] = [];
const tmp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
const repo = () => {
  const d = tmp('amw-pin-repo-');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'README.md'), '# pin test\n');
  execFileSync('git', ['init', '-q'], { cwd: d });
  execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', 'add', '.'], { cwd: d });
  execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: d });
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

describe('pins pure helpers', () => {
  it('derives clean titles, estimates tokens, and detects sudden context drops', () => {
    expect(pinTitleFromBody('## Step 1: Migrate auth table\n- Keep backwards compat')).toBe('Step 1: Migrate auth table');
    expect(pinTitleFromBody('**User:** 保留 v1 `/charge` 兼容：\n\n**Assistant:** 好的')).toBe('保留 v1 /charge 兼容');
    expect(pinTitleFromBody('收到，下面是方案：\n### Checkout v2 迁移计划\n1. 先加字段')).toBe('Checkout v2 迁移计划');
    expect(estimatePinTokens('hello world')).toBeGreaterThan(0);
    expect(estimatePinTokens('保留原计划的接口兼容性')).toBeGreaterThan(8);
    expect(detectContextDrop(80_000, 18_000)).toBe(true);
    expect(detectContextDrop(80_000, 65_000)).toBe(false);
    expect(detectContextDrop(10_000, 3_000)).toBe(false);
  });

  it('formats developer instructions, incremental deltas, and compaction re-anchors', () => {
    const p1 = { id: 'pin-1', title: 'Migration Plan', body: '1. Keep v1 endpoints\n2. Add tests', createdAt: 't1', updatedAt: 't1' };
    const p2 = { id: 'pin-2', title: 'Constraints', body: 'No breaking schema changes', createdAt: 't2', updatedAt: 't2' };
    expect(pinsInstructionsFor([p1])).toContain('### Migration Plan');
    const seen = pinsSeenOf([p1]);
    const d = pinsDelta([{ ...p1, body: '1. Keep v1\n2. Add e2e', updatedAt: 't3' }, p2], seen);
    expect(d.added.map((x) => x.id)).toEqual(['pin-2']);
    expect(d.changed.map((x) => x.id)).toEqual(['pin-1']);
    expect(d.removed).toEqual([]);
    expect(pinsUpdateText(d)).toContain('### [Pinned] Constraints');
    expect(pinsUpdateText(d)).toContain('### [Updated] Migration Plan');
    expect(pinsReanchorText([p1, p2])).toContain('re-anchored after context compaction');
  });

  it('formats single/multi-message excerpts and appends cleanly to existing pins', () => {
    expect(formatPinnedMessages([{ role: 'assistant', text: 'Keep v1 API' }])).toBe('Keep v1 API');
    expect(
      formatPinnedMessages([
        { role: 'user', text: 'Do not touch v1 schema' },
        { role: 'assistant', text: '1. Keep v1\n2. Add migration test' },
      ]),
    ).toBe('**User:** Do not touch v1 schema\n\n**Assistant:**\n1. Keep v1\n2. Add migration test');

    const items = [
      { id: 'u1', taskId: 't1', role: 'user' as const, text: 'Constraint A', createdAt: '1' },
      { id: 's1', taskId: 't1', role: 'system' as const, text: 'noise', createdAt: '2' },
      { id: 'a1', taskId: 't1', role: 'assistant' as const, text: 'Plan step 1', createdAt: '3' },
      { id: 'p1', taskId: 't1', role: 'plan' as const, text: 'Full rollout checklist', createdAt: '4' },
    ];
    expect(formatTranscriptItemsForPin(items, new Set(['p1', 'u1']))).toBe(
      '**User:** Constraint A\n\n**Plan:** Full rollout checklist',
    );
    expect(appendPinBody('Step 1', 'Extra constraint')).toBe('Step 1\n\n---\n\nExtra constraint');
  });
});

describe('pinned context workspace lifecycle', () => {
  it('syncs pins once on change, skips redundant repeats, re-anchors after compaction, and copies on fork', async () => {
    const dataDir = tmp('amw-pin-data-');
    const ws = new Workspace({
      dataDir,
      demo: true,
      adapters: { mock: new MockAdapter(dataDir, 10) },
    });
    workspaces.push(ws);

    const p = await ws.addProject(repo(), 'shop');
    const t = await ws.createTask({ projectId: p.projectId, provider: 'mock', title: 'refactor', isolate: false, instruction: 'draft a plan' });
    const replies = () => ws.transcript(t.taskId).filter((i) => i.role === 'assistant').map((i) => i.text);
    const task = () => ws.snapshot().tasks.find((x) => x.taskId === t.taskId)!;
    const idle = () => task().status !== 'running';
    await until(() => replies().length === 1 && idle());

    // 1. Pin a plan mid-session: synced ONCE on the next message, not repeated on the following message.
    const pin = ws.addPin(t.taskId, '1. Keep v1 API intact\n2. Add rollback script', 'Rollout Plan');
    expect(task().pins).toHaveLength(1);

    await ws.send(t.taskId, 'fix this lint issue first', 'text');
    await until(() => replies().length === 2 && idle());
    expect(replies()[1]).toContain('Pinned context synced: ### [Pinned] Rollout Plan');
    expect(ws.transcript(t.taskId).some((i) => i.pinUpdate?.reason === 'sync')).toBe(true);

    await ws.send(t.taskId, 'another quick debugging step', 'text');
    await until(() => replies().length === 3 && idle());
    expect(replies()[2]).not.toContain('Pinned context');

    // 2. Context compaction happens -> marks pinsNeedReinject -> next message re-anchors full pinned context once.
    // (/compact shows a compaction divider, no reply.)
    await ws.send(t.taskId, '/compact', 'text');
    await until(() => ws.transcript(t.taskId).some((i) => i.commandOutput?.command === '/compact') && idle());
    expect(task().pinsNeedReinject).toBe(true);

    await ws.send(t.taskId, 'back to step 2 now', 'text');
    await until(() => replies().length === 4 && idle());
    expect(replies()[3]).toContain('Pinned context re-anchored: ### Rollout Plan');
    expect(task().pinsNeedReinject).toBe(false);
    expect(ws.transcript(t.taskId).some((i) => i.pinUpdate?.reason === 'compaction')).toBe(true);

    // 3. Updating & forking preserves pins independently.
    ws.updatePin(t.taskId, pin.id, { body: '1. Keep v1 API intact\n2. Add rollback script\n3. Verify metrics' });
    const forked = await ws.forkTask(t.taskId, { isolate: false });
    expect(forked.pins).toHaveLength(1);
    expect(forked.pins![0].title).toBe('Rollout Plan');
    expect(forked.pins![0].id).not.toBe(pin.id);

    // 4. Unpin removes it cleanly and notifies once on the next turn.
    ws.removePin(t.taskId, pin.id);
    expect(task().pins).toBeUndefined();
    await ws.send(t.taskId, 'wrap up', 'text');
    await until(() => replies().length === 5 && idle());
    expect(replies()[4]).toContain('Unpinned — no longer active');
  });

  it('preserves KV cache prefix across pin edits, resumes, and native forks, and steers mid-turn compaction', async () => {
    const dataDir = tmp('amw-pin-kv-');
    const seenInstructions: Array<string | undefined> = [];
    const steered: string[] = [];
    let emitActive: ((e: import('../../src/main/providers/types').ProviderEvent) => void) | undefined;
    let activeTurn = false;

    const baseMock = new MockAdapter(dataDir, 10);
    const spyAdapter: import('../../src/main/providers/types').ProviderAdapter = {
      provider: 'mock',
      capabilities: () => baseMock.capabilities(),
      listModels: () => baseMock.listModels(),
      discoverSessions: () => baseMock.discoverSessions(),
      createSession(args, emit) {
        seenInstructions.push(args.developerInstructions);
        const inner = baseMock.createSession(args, (ev) => {
          if (ev.type === 'turnStarted') activeTurn = true;
          if (ev.type === 'turnCompleted') activeTurn = false;
          emit(ev);
        });
        emitActive = emit;
        return {
          provider: 'mock',
          nativeSessionId: () => inner.nativeSessionId(),
          start: () => inner.start(),
          send: (text, opts) => inner.send(text, opts),
          steer: async (text) => {
            if (!activeTurn) return false;
            steered.push(text);
            return true;
          },
          respond: (id, r) => inner.respond(id, r),
          interrupt: () => inner.interrupt(),
          close: () => inner.close(),
        };
      },
    };

    const ws1 = new Workspace({ dataDir, demo: true, adapters: { mock: spyAdapter } });
    workspaces.push(ws1);

    const p = await ws1.addProject(repo(), 'shop');
    const t = await ws1.createTask({ projectId: p.projectId, provider: 'mock', title: 'kv-test', isolate: false, instruction: 'draft plan' });
    const replies1 = () => ws1.transcript(t.taskId).filter((i) => i.role === 'assistant').map((i) => i.text);
    const idle1 = () => ws1.snapshot().tasks.find((x) => x.taskId === t.taskId)!.status !== 'running';
    await until(() => replies1().length === 1 && idle1());

    // Pin mid-session and sync once on turn 2.
    ws1.addPin(t.taskId, 'Keep v1 API intact', 'Core Plan');
    await ws1.send(t.taskId, 'start step 1', 'text');
    await until(() => replies1().length === 2 && idle1());
    expect(replies1()[1]).toContain('Pinned context synced');

    // Simulate app restart / reconnect resuming the same native session.
    await ws1.shutdown();
    workspaces.pop();

    const ws2 = new Workspace({ dataDir, demo: true, adapters: { mock: spyAdapter } });
    workspaces.push(ws2);
    const replies2 = () => ws2.transcript(t.taskId).filter((i) => i.role === 'assistant').map((i) => i.text);
    const idle2 = () => ws2.snapshot().tasks.find((x) => x.taskId === t.taskId)!.status !== 'running';

    // Next message after resume must NOT mutate developerInstructions (token-0 KV cache prefix)
    // and must NOT redundantly re-send the already-synced pin.
    await ws2.send(t.taskId, 'continue after resume', 'text');
    await until(() => replies2().length >= 3 && idle2());
    expect(seenInstructions).toHaveLength(2);
    expect(seenInstructions[1]).toBe(seenInstructions[0]);
    expect(replies2().at(-1)).not.toContain('Pinned context');

    // Simulate mid-turn auto-compaction followed immediately by a trailing dropped usage tick (as Claude/Codex emit).
    // Must re-anchor ONCE via steer, NEVER twice.
    activeTurn = true;
    emitActive!({ type: 'turnStarted' });
    emitActive!({ type: 'usage', context: 90_000 });
    emitActive!({ type: 'compacted', preTokens: 90_000, postTokens: 15_000 });
    emitActive!({ type: 'usage', context: 15_000 });
    emitActive!({ type: 'compacted', preTokens: 90_000, postTokens: 15_000 });
    await until(() => steered.length === 1);
    await new Promise((r) => setTimeout(r, 40));
    expect(steered).toHaveLength(1);
    expect(steered[0]).toContain('<pinned-context>');
    expect(steered[0]).toContain('Core Plan');
    expect(ws2.snapshot().tasks.find((x) => x.taskId === t.taskId)!.pinsNeedReinject).toBe(false);
    activeTurn = false;
    emitActive!({ type: 'turnCompleted', status: 'completed' });
  });

  it('never double-injects on concurrent sends, slash commands, or add-then-unpin', async () => {
    const dataDir = tmp('amw-pin-dedupe-');
    const sentPayloads: string[] = [];
    const baseMock = new MockAdapter(dataDir, 10);
    const spyAdapter: import('../../src/main/providers/types').ProviderAdapter = {
      provider: 'mock',
      capabilities: () => baseMock.capabilities(),
      listModels: () => baseMock.listModels(),
      discoverSessions: () => baseMock.discoverSessions(),
      createSession(args, emit) {
        const inner = baseMock.createSession(args, emit);
        return {
          provider: 'mock',
          nativeSessionId: () => inner.nativeSessionId(),
          start: () => inner.start(),
          send: async (text, opts) => {
            sentPayloads.push(text);
            return inner.send(text, opts);
          },
          respond: (id, r) => inner.respond(id, r),
          interrupt: () => inner.interrupt(),
          close: () => inner.close(),
        };
      },
    };

    const ws = new Workspace({ dataDir, demo: true, adapters: { mock: spyAdapter } });
    workspaces.push(ws);

    const p = await ws.addProject(repo(), 'shop');
    const t = await ws.createTask({ projectId: p.projectId, provider: 'mock', title: 'dedupe', isolate: false, instruction: 'hi' });
    const idle = () => ws.snapshot().tasks.find((x) => x.taskId === t.taskId)!.status !== 'running';
    await until(() => sentPayloads.length === 1 && idle());

    // 1. Add then unpin before sending -> zero injections.
    const transient = ws.addPin(t.taskId, 'Temp note', 'Temp');
    ws.removePin(t.taskId, transient.id);
    await ws.send(t.taskId, 'normal message', 'text');
    await until(() => sentPayloads.length === 2 && idle());
    expect(sentPayloads[1]).not.toContain('<pinned-context>');

    // 2. Slash command (/compact) right after pinning -> slash command stays intact, pin delivered once after.
    ws.addPin(t.taskId, 'Keep backward compat', 'Compat');
    await ws.send(t.taskId, '/compact', 'text');
    await until(() => sentPayloads.length === 3 && idle());
    expect(sentPayloads[2]).toBe('/compact');

    // 3. Two rapid back-to-back sends -> pinned context injected ONCE, never twice.
    await Promise.all([ws.send(t.taskId, 'first after compact', 'text'), ws.send(t.taskId, 'quick follow-up', 'text')]);
    await until(() => sentPayloads.length === 5 && idle());
    const injectedCount = sentPayloads.slice(3).filter((s) => s.includes('<pinned-context>')).length;
    expect(injectedCount).toBe(1);
  });

  it('auto-generates a concise pin title in the background without triggering duplicate re-injection', async () => {
    const dataDir = tmp('amw-pin-title-');
    const sentPayloads: string[] = [];
    let resolveTitle!: (v: string) => void;
    const titlePromise = new Promise<string>((r) => {
      resolveTitle = r;
    });
    const baseMock = new MockAdapter(dataDir, 10);
    const spyAdapter: import('../../src/main/providers/types').ProviderAdapter = {
      provider: 'mock',
      capabilities: () => baseMock.capabilities(),
      listModels: () => baseMock.listModels(),
      discoverSessions: () => baseMock.discoverSessions(),
      createSession(args, emit) {
        const inner = baseMock.createSession(args, emit);
        return {
          provider: 'mock',
          nativeSessionId: () => inner.nativeSessionId(),
          start: () => inner.start(),
          send: async (text, opts) => {
            sentPayloads.push(text);
            return inner.send(text, opts);
          },
          respond: (id, r) => inner.respond(id, r),
          interrupt: () => inner.interrupt(),
          close: () => inner.close(),
        };
      },
    };

    const ws = new Workspace({
      dataDir,
      demo: false,
      adapters: { mock: spyAdapter },
      backgroundModel: () => titlePromise,
    });
    workspaces.push(ws);

    const p = await ws.addProject(repo(), 'shop');
    const t = await ws.createTask({ projectId: p.projectId, provider: 'mock', title: 'migration', name: 'migration', isolate: false, instruction: 'hi' });
    const idle = () => ws.snapshot().tasks.find((x) => x.taskId === t.taskId)!.status !== 'running';
    await until(() => sentPayloads.length === 1 && idle());

    // Add pin without explicit title -> instant clean fallback, then send BEFORE background model resolves.
    const pin = ws.addPin(t.taskId, '**User:** 保留 v1 支付接口向后兼容，禁止锁表 DDL');
    expect(pin.title).toBe('保留 v1 支付接口向后兼容，禁止锁表 DDL');
    await ws.send(t.taskId, 'proceed with step 1', 'text');
    await until(() => sentPayloads.length === 2 && idle());
    expect(sentPayloads[1]).toContain('<pinned-context>');

    // Background model finishes with a concise title after the pin was already synced.
    resolveTitle('支付接口兼容约束');
    await until(() => ws.snapshot().tasks.find((x) => x.taskId === t.taskId)?.pins?.[0]?.title === '支付接口兼容约束');

    // Next message must NOT re-inject the pin just because its UI title refined in the background.
    await ws.send(t.taskId, 'next step', 'text');
    await until(() => sentPayloads.length === 3 && idle());
    expect(sentPayloads[2]).not.toContain('<pinned-context>');
  });
});
