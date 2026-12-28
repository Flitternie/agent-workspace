import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { MockAdapter } from '../../src/main/providers/mock';
import type { ProviderSession } from '../../src/main/providers/types';
import { Workspace } from '../../src/main/workspace';

const opened: Workspace[] = [];
afterEach(async () => {
  for (const workspace of opened.splice(0)) await workspace.shutdown();
});

async function until(predicate: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the session.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'amw-session-health-'));
  const repo = mkdtempSync(join(tmpdir(), 'amw-session-health-repo-'));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), 'Fixture');
  const adapter = new MockAdapter(join(dataDir, 'mock'), 5);
  const workspace = new Workspace({ dataDir, adapters: { mock: adapter }, noMonitors: true });
  opened.push(workspace);
  const project = await workspace.addProject(repo);
  return { workspace, adapter, project };
}

it('waits for a connection already starting before sending either message', async () => {
  const { workspace, adapter, project } = await setup();
  let releaseStart!: () => void;
  const startup = new Promise<void>((resolve) => { releaseStart = resolve; });
  let connected = false;
  let starts = 0;
  const messages: string[] = [];
  const createSession = adapter.createSession.bind(adapter);
  adapter.createSession = (args, listener) => {
    const session: ProviderSession = createSession(args, listener);
    const start = session.start.bind(session);
    const send = session.send.bind(session);
    session.start = async () => {
      starts++;
      await startup;
      await start();
      connected = true;
    };
    session.isConnected = () => connected;
    session.send = async (text, options) => {
      if (!connected) throw new Error('Codex session is not connected.');
      messages.push(text);
      return send(text, options);
    };
    return session;
  };
  const task = await workspace.createTask({ projectId: project.projectId, provider: 'mock', isolate: false });
  const first = workspace.send(task.taskId, 'First message', 'text');
  await until(() => starts === 1);
  const second = workspace.send(task.taskId, 'Second message', 'text');
  expect(messages).toEqual([]);
  expect(workspace.snapshot().connectedTaskIds).not.toContain(task.taskId);
  expect(workspace.snapshot().connectingTaskIds).toContain(task.taskId);
  releaseStart();
  const results = await Promise.all([first, second]);
  expect(results.every((result) => result.ok)).toBe(true);
  expect(workspace.snapshot().connectedTaskIds).toContain(task.taskId);
  expect(workspace.snapshot().connectingTaskIds).not.toContain(task.taskId);
  expect(starts).toBe(1);
  expect(messages).toEqual(['First message', 'Second message']);
  expect(workspace.transcript(task.taskId).some((item) => item.text.includes('Message not delivered'))).toBe(false);
});

it('replaces a disconnected cached session and resumes the same native conversation on the next message', async () => {
  const { workspace, adapter, project } = await setup();
  const connections: Array<{ connected: boolean; resumeId?: string }> = [];
  const createSession = adapter.createSession.bind(adapter);
  adapter.createSession = (args, listener) => {
    const session: ProviderSession = createSession(args, listener);
    const state = { connected: true, resumeId: args.resumeNativeSessionId };
    connections.push(state);
    const send = session.send.bind(session);
    session.isConnected = () => state.connected;
    session.send = async (text, options) => {
      if (!state.connected) throw new Error('Codex session is not connected.');
      return send(text, options);
    };
    return session;
  };
  const task = await workspace.createTask({ projectId: project.projectId, provider: 'mock', isolate: false, instruction: 'First message' });
  const currentTask = () => workspace.snapshot().tasks.find((entry) => entry.taskId === task.taskId)!;
  await until(() => currentTask().status === 'done');
  const originalNativeId = workspace.snapshot().sessions.find((session) => session.localId === currentTask().sessionLocalId)!.nativeSessionId;
  connections[0].connected = false;
  expect((await workspace.send(task.taskId, 'Next message', 'text')).ok).toBe(true);
  await until(() => workspace.transcript(task.taskId).some((item) => item.role === 'assistant' && item.text.includes('Next message')));
  expect(connections).toHaveLength(2);
  expect(connections[1].resumeId).toBe(originalNativeId);
  expect(workspace.transcript(task.taskId).filter((item) => item.role === 'user' && item.text === 'Next message')).toHaveLength(1);
  expect(workspace.transcript(task.taskId).some((item) => item.text.includes('Message not delivered'))).toBe(false);
});

it('does not start a second timeout for a send waiting on a background resume', async () => {
  const { workspace, adapter, project } = await setup();
  const { taskId } = await workspace.createTask({ projectId: project.projectId, provider: 'mock', isolate: false, instruction: 'Original' });
  await until(() => workspace.snapshot().tasks.find((t) => t.taskId === taskId)?.status === 'done');
  await workspace.stop(taskId);
  const create = adapter.createSession.bind(adapter);
  let attempts = 0;
  let expire!: () => void;
  const waiting = new Promise<void>((resolve) => { expire = resolve; });
  adapter.createSession = (args, listen) => {
    const session = create(args, listen);
    session.start = async () => {
      attempts++;
      await waiting;
      throw new Error('Codex timed out during thread/resume.');
    };
    return session;
  };
  workspace.warm(taskId);
  await until(() => attempts === 1);
  const sending = workspace.send(taskId, 'Still unsent', 'text');
  expire();
  expect(await sending).toMatchObject({ ok: false, error: 'Codex timed out during thread/resume.' });
  expect(attempts).toBe(1);
  expect(workspace.snapshot().connectedTaskIds).not.toContain(taskId);
  expect(workspace.snapshot().connectingTaskIds).not.toContain(taskId);
});

it('never hands a pending send to a session retired by an account switch', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'amw-account-switch-'));
  const adapter = new MockAdapter(join(dataDir, 'mock'), 5);
  Object.defineProperty(adapter, 'provider', { value: 'codex' });
  const workspace = new Workspace({ dataDir, adapters: { codex: adapter }, noMonitors: true });
  opened.push(workspace);
  const project = await workspace.addProject(dataDir);
  const { taskId } = await workspace.createTask({ projectId: project.projectId, provider: 'codex', isolate: false });
  const create = adapter.createSession.bind(adapter);
  let started = false;
  let sends = 0;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  adapter.createSession = (args, listen) => {
    const session = create(args, listen);
    session.start = async () => { started = true; await pending; };
    session.send = async () => { sends++; return 'turn'; };
    return session;
  };
  const sending = workspace.send(taskId, 'Pending message', 'text');
  await until(() => started);
  await workspace.onAccountChanged('codex', undefined, { resumeRecentFailed: false });
  finish();
  expect((await sending).ok).toBe(false);
  expect(sends).toBe(0);
  expect(workspace.snapshot().connectedTaskIds).not.toContain(taskId);
});
