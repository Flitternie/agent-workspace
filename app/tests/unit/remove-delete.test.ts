// Removing an agent keeps its worktree and saved conversation (it can be continued); deleting it
// (remove with `purge`) takes both, here and in the CLI's own records. Temporary folders only.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ACP_AGENTS } from '../../src/shared/acp-agents';
import { AcpAdapter } from '../../src/main/providers/acp';
import { ClaudeAdapter } from '../../src/main/providers/claude';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';

const DELAY = 5;
const opened: Workspace[] = [];
const envBefore = { ...process.env };
afterEach(async () => {
  for (const ws of opened.splice(0)) await ws.shutdown();
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'AMW_SESSION_HOME']) if (envBefore[k] === undefined) delete process.env[k];
  else process.env[k] = envBefore[k];
});

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'amw-del-repo-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), '# test\n');
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: dir });
  return dir;
}
function open(): { ws: Workspace; sessions: string } {
  const dataDir = mkdtempSync(join(tmpdir(), 'amw-del-data-'));
  const sessions = join(dataDir, 'mock-sessions');
  const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(sessions, DELAY) } });
  opened.push(ws);
  return { ws, sessions };
}
async function until(pred: () => boolean, ms = 4000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, DELAY));
  }
}
const branches = (dir: string) => execFileSync('git', ['branch', '--list', 'amw/*'], { cwd: dir, encoding: 'utf8' }).trim();

describe('remove or delete an agent', () => {
  it('remove keeps the worktree and the saved conversation; delete takes both, changes and all', async () => {
    const { ws, sessions } = open();
    const p = await ws.addProject(repo());
    const snap = () => ws.snapshot();
    const native = (taskId: string) => snap().sessions.find((s) => s.taskId === taskId && s.nativeSessionId)?.nativeSessionId;
    const make = async (title: string) => {
      const t = await ws.createTask({ projectId: p.projectId, provider: 'mock', title, isolate: true, instruction: 'Do it.' });
      await until(() => snap().tasks.find((x) => x.taskId === t.taskId)?.status === 'done' && !!native(t.taskId));
      return snap().tasks.find((x) => x.taskId === t.taskId)!;
    };

    // Removed: the folder and the conversation stay, to be continued.
    const kept = await make('Kept');
    const keptId = native(kept.taskId)!;
    expect(await ws.remove(kept.taskId)).toMatch(/worktree is kept/);
    expect(existsSync(kept.cwd)).toBe(true);
    expect(existsSync(join(sessions, `${keptId}.json`))).toBe(true);

    // Deleted: first what it would lose (shown in the confirmation), then all of it.
    const gone = await make('Gone');
    const goneId = native(gone.taskId)!;
    writeFileSync(join(gone.cwd, 'draft.txt'), 'unsaved work');
    writeFileSync(join(gone.cwd, 'README.md'), '# changed\n');
    expect(await ws.removeInfo(gone.taskId)).toEqual({ canDelete: true, changes: 2, commits: 0 });
    expect(await ws.remove(gone.taskId, { purge: true })).toBe('Task deleted with its saved conversation and its worktree.');
    expect(existsSync(gone.cwd)).toBe(false);
    expect(branches(p.rootPath)).not.toContain(gone.worktree!.branch);
    expect(existsSync(join(sessions, `${goneId}.json`))).toBe(false);
    expect(snap().tasks.some((t) => t.taskId === gone.taskId)).toBe(false);
    expect(snap().sessions.some((s) => s.taskId === gone.taskId)).toBe(false);
    expect(ws.transcript(gone.taskId)).toEqual([]);
    // The other agent's are untouched.
    expect(existsSync(join(sessions, `${keptId}.json`))).toBe(true);
    expect(branches(p.rootPath)).toContain(kept.worktree!.branch);
  });

  it('never deletes what another agent still uses, and says so when nothing is its own', async () => {
    const { ws, sessions } = open();
    const p = await ws.addProject(repo());
    const snap = () => ws.snapshot();
    const a = await ws.createTask({ projectId: p.projectId, provider: 'mock', title: 'A', isolate: false, instruction: 'Do it.' });
    await until(() => snap().tasks.find((x) => x.taskId === a.taskId)?.status === 'done' && !!snap().sessions.find((s) => s.taskId === a.taskId && s.nativeSessionId));
    const id = snap().sessions.find((s) => s.taskId === a.taskId && s.nativeSessionId)!.nativeSessionId;
    // The same conversation continued by a second agent (imported twice).
    const b = await ws.importSession({ projectId: p.projectId, provider: 'mock' as never, nativeSessionId: id, cwd: p.rootPath, title: 'B' });
    // Nothing of A's own to delete: no worktree, and its only conversation is B's too.
    expect((await ws.removeInfo(a.taskId)).canDelete).toBe(false);
    await expect(ws.remove(a.taskId, { purge: true })).rejects.toThrow(/cannot be deleted/);
    expect(existsSync(join(sessions, `${id}.json`))).toBe(true);
    // Once A is removed, the conversation is B's alone.
    await ws.remove(a.taskId);
    expect((await ws.removeInfo(b.taskId)).canDelete).toBe(true);
    await ws.remove(b.taskId, { purge: true });
    expect(existsSync(join(sessions, `${id}.json`))).toBe(false);
  });
});

describe("deleting a CLI's saved conversation", () => {
  const ID = '0b5f3c1e-1111-4222-8333-944445555666';

  it('Claude Code: the session file and its folder of sub-agent transcripts', async () => {
    const root = mkdtempSync(join(tmpdir(), 'amw-del-claude-'));
    process.env.CLAUDE_CONFIG_DIR = root;
    const dir = join(root, 'projects', '-tmp-some-project');
    mkdirSync(join(dir, ID, 'subagents'), { recursive: true });
    writeFileSync(join(dir, `${ID}.jsonl`), '{}\n');
    writeFileSync(join(dir, 'other-0000-0000.jsonl'), '{}\n');
    for (const d of [`file-history/${ID}`, `session-env/${ID}`, 'file-history/other-0000-0000']) mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(root, 'file-history', ID, 'abc@v1'), 'checkpoint');
    await new ClaudeAdapter().deleteSession(ID, '/tmp/some-project');
    expect(existsSync(join(root, 'file-history', ID))).toBe(false);
    expect(existsSync(join(root, 'session-env', ID))).toBe(false);
    expect(existsSync(join(root, 'file-history', 'other-0000-0000'))).toBe(true);
    expect(existsSync(join(dir, `${ID}.jsonl`))).toBe(false);
    expect(existsSync(join(dir, ID))).toBe(false);
    expect(existsSync(join(dir, 'other-0000-0000.jsonl'))).toBe(true);
    // Its folder still holds another session: kept. Once that one goes too, the folder (only an empty memory/ left) goes.
    expect(existsSync(dir)).toBe(true);
    const last = '1c6a4d2e-2222-4333-8444-955556666777';
    writeFileSync(join(dir, `${last}.jsonl`), '{}\n');
    (await import('node:fs')).rmSync(join(dir, 'other-0000-0000.jsonl'));
    mkdirSync(join(dir, 'memory'));
    await new ClaudeAdapter().deleteSession(last, '/tmp/some-project');
    expect(existsSync(dir)).toBe(false);
  });

  it('Antigravity: the conversation, its folder and its index entries', async () => {
    const home = mkdtempSync(join(tmpdir(), 'amw-del-agy-'));
    process.env.AMW_SESSION_HOME = home;
    const base = join(home, '.gemini', 'antigravity-cli');
    for (const d of ['conversations', 'presence', 'annotations', 'cache', `brain/${ID}/.system_generated/logs`, `brain/${ID}/scratch`]) mkdirSync(join(base, d), { recursive: true });
    const gone = [`conversations/${ID}.db`, `conversations/${ID}.db-wal`, `presence/${ID}.lock`, `annotations/${ID}.pbtxt`, `brain/${ID}/.system_generated/logs/transcript.jsonl`, `brain/${ID}/implementation_plan.md`, `brain/${ID}/scratch/probe.py`];
    const kept = ['conversations/other.db'];
    for (const f of [...gone, ...kept]) writeFileSync(join(base, f), 'x');
    const db = join(base, 'conversation_summaries.db');
    // Antigravity's full-text index is an FTS5 table; where this machine's sqlite3 has no FTS5 (CI runners), a plain one.
    const fts5 = (() => {
      try {
        execFileSync('sqlite3', [':memory:', 'CREATE VIRTUAL TABLE t USING fts5(x);'], { stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    })();
    const ftsTable = fts5 ? 'CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED, body)' : 'CREATE TABLE conversations_fts (conversation_id TEXT, body TEXT)';
    execFileSync('sqlite3', [db, `CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text); CREATE TABLE conversation_parents (conversation_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL); ${ftsTable}; INSERT INTO conversation_summaries VALUES ('${ID}', 'gone'), ('other', 'kept'); INSERT INTO conversation_parents VALUES ('${ID}', 'p'); INSERT INTO conversations_fts VALUES ('${ID}', 'hello'), ('other', 'hi');`]);
    // The summaries' backup: a map of id to summary (field 1 entries of {1: id, 2: summary}).
    const entry = (id: string, body: string) => {
      const inner = Buffer.concat([Buffer.from([0x0a, id.length]), Buffer.from(id), Buffer.from([0x12, body.length]), Buffer.from(body)]);
      return Buffer.concat([Buffer.from([0x0a, inner.length]), inner]);
    };
    writeFileSync(join(base, 'jetbox_summaries_proto.pb'), Buffer.concat([entry('other', 'kept'), entry(ID, 'gone'), entry('third', 'kept too')]));
    writeFileSync(join(base, 'cache', 'last_conversations.json'), JSON.stringify({ '/a': ID, '/b': 'other' }));
    writeFileSync(join(base, 'cache', 'conversation_metadata.json'), JSON.stringify({ conversations: { [ID]: { summary: {} }, other: { summary: {} } } }));
    await new AcpAdapter(ACP_AGENTS.find((a) => a.id === 'antigravity')!).deleteSession(ID, '/tmp');
    expect(gone.filter((f) => existsSync(join(base, f)))).toEqual([]);
    expect(kept.filter((f) => existsSync(join(base, f)))).toEqual(kept);
    expect(existsSync(join(base, 'brain', ID))).toBe(false);
    expect(readFileSync(join(base, 'jetbox_summaries_proto.pb'))).toEqual(Buffer.concat([entry('other', 'kept'), entry('third', 'kept too')]));
    const q = (sql: string) => execFileSync('sqlite3', [db, sql], { encoding: 'utf8' }).trim();
    expect(q('SELECT conversation_id FROM conversation_summaries')).toBe('other');
    expect(q('SELECT count(*) FROM conversation_parents')).toBe('0');
    expect(q('SELECT conversation_id FROM conversations_fts')).toBe('other');
    expect(JSON.parse(readFileSync(join(base, 'cache', 'last_conversations.json'), 'utf8'))).toEqual({ '/b': 'other' });
    expect(Object.keys(JSON.parse(readFileSync(join(base, 'cache', 'conversation_metadata.json'), 'utf8')).conversations)).toEqual(['other']);
  });

  it('OpenCode: its own delete command, by its session id (ses_…)', async () => {
    const bin = mkdtempSync(join(tmpdir(), 'amw-del-oc-'));
    const log = join(bin, 'calls');
    writeFileSync(join(bin, 'opencode'), `#!/bin/sh\necho "$@" >> ${log}\n`, { mode: 0o755 });
    const spec = ACP_AGENTS.find((a) => a.id === 'opencode')!;
    const adapter = new AcpAdapter({ ...spec, dirs: [] }, {});
    (adapter as unknown as { executable: () => string }).executable = () => join(bin, 'opencode');
    await adapter.deleteSession('ses_dcf2ef479ffeKE0Tg6uMmsqz4w', bin);
    expect(readFileSync(log, 'utf8').trim()).toBe('session delete ses_dcf2ef479ffeKE0Tg6uMmsqz4w');
  });

  it('refuses an id that is not a session id', async () => {
    await expect(new AcpAdapter(ACP_AGENTS.find((a) => a.id === 'antigravity')!).deleteSession('../../x', '/tmp')).rejects.toThrow(/cannot be deleted/);
  });
});
