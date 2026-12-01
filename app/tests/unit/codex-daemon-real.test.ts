// A Codex agent on a real SSH host (AMW_E2E_SSH_HOST, AMW_REAL_CLIS=1) runs in Codex's own app-server daemon:
// its session is closed mid-turn (as the app quits), the turn goes on there, and a new session on the same
// thread picks the turn up live and sees it end. The thread is deleted afterwards.
import { afterAll, describe, expect, it } from 'vitest';
import { CodexAdapter } from '../../src/main/providers/codex';
import type { ProviderEvent } from '../../src/main/providers/types';
import { sshRun } from '../../src/main/util/ssh';

const host = process.env.AMW_E2E_SSH_HOST ?? '';
const real = !!host && process.env.AMW_REAL_CLIS === '1';
const dir = `/tmp/amw-cxdaemon-${Date.now().toString(36)}`;
let thread = '';

afterAll(async () => {
  if (!real) return;
  if (thread) await new CodexAdapter().deleteSession(thread, dir, host).catch(() => {});
  await sshRun(host, `rm -rf ${dir}`);
});

describe.skipIf(!real)('a Codex agent on a host’s app-server daemon', () => {
  it('goes on with its turn after its session closes, and a new session picks the turn up live', async () => {
    await sshRun(host, `mkdir -p ${dir} && cd ${dir} && git init -q`);
    const adapter = new CodexAdapter();
    const first: ProviderEvent[] = [];
    const a = adapter.createSession({ cwd: dir, host, title: 'Daemon probe', permissionMode: 'auto' }, (e) => first.push(e));
    await a.start();
    thread = (first.find((e) => e.type === 'sessionStarted') as { nativeSessionId: string } | undefined)?.nativeSessionId ?? '';
    expect(thread).toBeTruthy();
    await a.send('Run the shell command `sleep 25 && echo marker > done.txt`, then reply with just: finished');
    await new Promise((r) => setTimeout(r, 6000));
    expect(first.some((e) => e.type === 'turnStarted')).toBe(true);
    expect(first.some((e) => e.type === 'turnCompleted')).toBe(false);
    // The app quits.
    await a.close();
    await new Promise((r) => setTimeout(r, 3000));

    // The app is back: a new session on the thread.
    const second: ProviderEvent[] = [];
    const b = adapter.createSession({ cwd: dir, host, title: 'Daemon probe', permissionMode: 'auto', resumeNativeSessionId: thread }, (e) => second.push(e));
    await b.start();
    expect(second.find((e) => e.type === 'sessionStarted')).toMatchObject({ nativeSessionId: thread, resumed: true });
    // Still at work when it connected: its turn goes on here, and ends here.
    expect(second.some((e) => e.type === 'turnStarted')).toBe(true);
    const end = Date.now() + 120_000;
    while (!second.some((e) => e.type === 'turnCompleted')) {
      if (Date.now() > end) throw new Error('the turn did not end');
      await new Promise((r) => setTimeout(r, 1000));
    }
    expect(second.find((e) => e.type === 'turnCompleted')).toMatchObject({ status: 'completed' });
    expect((await sshRun(host, `cat ${dir}/done.txt`)).stdout.trim()).toBe('marker');
    await b.close();
  }, 240_000);
});
