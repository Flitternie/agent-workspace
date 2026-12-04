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
  const d = tmp('amw-steer-repo-');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'README.md'), '# steer test\n');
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

describe('withdrawable mid-turn steer', () => {
  it('withdraws a pending steer before consumption and keeps it out of the agent reply', async () => {
    const dataDir = tmp('amw-steer-data-');
    // Longer mock delay so the first turn stays running while we steer and withdraw.
    const ws = new Workspace({ dataDir, demo: true, adapters: { mock: new MockAdapter(dataDir, 120) } });
    workspaces.push(ws);

    const p = await ws.addProject(repo(), 'shop');
    const t = await ws.createTask({ projectId: p.projectId, provider: 'mock', title: 'work', isolate: false, mockScript: 'work', instruction: 'Run long task' });
    const status = () => ws.snapshot().tasks.find((x) => x.taskId === t.taskId)!.status;
    await until(() => status() === 'running');

    // Send a mid-turn steer -> appears as steerPending: true.
    const sent = await ws.send(t.taskId, 'Oops wrong instruction', 'text');
    expect(sent.delivery).toBe('steer');
    const pendingItem = ws.transcript(t.taskId).find((i) => i.role === 'user' && i.text === 'Oops wrong instruction');
    expect(pendingItem?.steerPending).toBe(true);

    // Withdraw before the turn finishes -> removed from transcript and returns recalled text.
    const res = await ws.cancelSteer(t.taskId, pendingItem!.id);
    expect(res).toEqual({ cancelled: true, text: 'Oops wrong instruction' });
    expect(ws.transcript(t.taskId).some((i) => i.id === pendingItem!.id)).toBe(false);

    // Wait for turn to finish -> agent reply must NOT mention the withdrawn steer.
    await until(() => status() !== 'running');
    const reply = ws.transcript(t.taskId).filter((i) => i.role === 'assistant').at(-1)?.text ?? '';
    expect(reply).not.toContain('Oops wrong instruction');
  });

  it('clears steerPending once consumed and refuses fake withdrawal afterwards', async () => {
    const dataDir = tmp('amw-steer-done-');
    const ws = new Workspace({ dataDir, demo: true, adapters: { mock: new MockAdapter(dataDir, 60) } });
    workspaces.push(ws);

    const p = await ws.addProject(repo(), 'shop');
    const t = await ws.createTask({ projectId: p.projectId, provider: 'mock', title: 'work', isolate: false, mockScript: 'work', instruction: 'Run task' });
    const status = () => ws.snapshot().tasks.find((x) => x.taskId === t.taskId)!.status;
    await until(() => status() === 'running');

    await ws.send(t.taskId, 'Keep this steer', 'text');
    const item = ws.transcript(t.taskId).find((i) => i.role === 'user' && i.text === 'Keep this steer')!;
    expect(item.steerPending).toBe(true);

    // Let the turn finish -> steer is consumed -> steerPending cleared -> cancelSteer returns false.
    await until(() => status() !== 'running');
    const settled = ws.transcript(t.taskId).find((i) => i.id === item.id)!;
    expect(settled.steerPending).toBeUndefined();
    const res = await ws.cancelSteer(t.taskId, item.id);
    expect(res.cancelled).toBe(false);
    const reply = ws.transcript(t.taskId).filter((i) => i.role === 'assistant').at(-1)?.text ?? '';
    expect(reply).toContain('Keep this steer');
  });
});
