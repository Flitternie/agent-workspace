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
  releaseStart();
  const results = await Promise.all([first, second]);
  expect(results.every((result) => result.ok)).toBe(true);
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
