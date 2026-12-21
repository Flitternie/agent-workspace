import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readLine } from '../../src/main/away-run';
import { matchesOwnedTool } from '../../src/main/providers/acp-mcp';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';
import { approvalSummaryForLead, type ResearchApprovalRecord } from '../../src/shared/research';

const opened: Workspace[] = [];
afterAll(async () => {
  for (const ws of opened) await ws.shutdown();
});

describe('side-channel approval fresh context & MCP tool matching', () => {
  it('recognizes Antigravity-formatted own MCP tool titles like "Run command: MCP Tool research_tell"', () => {
    const owned = new Set(['research_tell', 'research_record', 'monitor_watch']);
    expect(matchesOwnedTool(owned, 'research_tell')).toBe(true);
    expect(matchesOwnedTool(owned, 'mcp_research_research_tell')).toBe(true);
    expect(matchesOwnedTool(owned, 'Run command: MCP Tool research_tell')).toBe(true);
    expect(matchesOwnedTool(owned, 'MCP Tool research_record')).toBe(true);
    expect(matchesOwnedTool(owned, 'Run command: MCP Tool monitor_watch')).toBe(true);
    expect(matchesOwnedTool(owned, 'Run command: git status')).toBe(false);
    expect(matchesOwnedTool(owned, 'Run command: echo research_tell_fake')).toBe(false);

    // Away-run ACP parser also auto-permits Antigravity-formatted research/monitor MCP tools.
    const ev = readLine(
      'acp',
      JSON.stringify({
        jsonrpc: '2.0',
        id: 19,
        method: 'session/request_permission',
        params: {
          sessionId: 's1',
          toolCall: { toolCallId: 'c1', title: 'Run command: MCP Tool research_tell', kind: 'execute' },
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
          ],
        },
      }),
    );
    expect(ev?.kind).toBe('blocked');
    if (ev?.kind === 'blocked') expect(ev.call?.via).toBe('permit');
  });

  it('keeps chronological tail of approval history instead of cherry-picking stale denials', () => {
    const recs: ResearchApprovalRecord[] = [
      { id: '1', at: '2026-12-21T16:40:00Z', taskId: 't1', alias: 'A', decidedBy: 'Lead', kind: 'approval', headline: 'old denied doc write', decision: 'deny', reason: 'not authorized yet' },
      { id: '2', at: '2026-12-21T16:50:00Z', taskId: 't1', alias: 'A', decidedBy: 'Lead', kind: 'approval', headline: 'read slides', decision: 'allow' },
      { id: '3', at: '2026-12-21T16:52:00Z', taskId: 't1', alias: 'A', decidedBy: 'Lead', kind: 'approval', headline: 'read doc', decision: 'allow' },
      { id: '4', at: '2026-12-21T16:54:00Z', taskId: 't1', alias: 'A', decidedBy: 'Lead', kind: 'approval', headline: 'export pdf', decision: 'allow' },
      { id: '5', at: '2026-12-21T16:56:00Z', taskId: 't1', alias: 'A', decidedBy: 'Lead', kind: 'approval', headline: 'check diff', decision: 'allow' },
      { id: '6', at: '2026-12-21T16:58:00Z', taskId: 't1', alias: 'A', decidedBy: 'Lead', kind: 'approval', headline: 'sync doc', decision: 'allow' },
    ];
    const summary = approvalSummaryForLead(recs, 'zh');
    expect(summary).not.toContain('old denied doc write');
    expect(summary).toContain('sync doc');
    expect(summary).toContain('research_approvals');
    expect(summary).toContain('以用户最新指示');
  });

  it('feeds tail of memory.md, latest direct user messages, and { fresh: true } into side-channel review', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-saf-data-'));
    const repo = mkdtempSync(join(tmpdir(), 'amw-saf-repo-'));
    writeFileSync(join(repo, 'README.md'), 'test');
    execFileSync('git', ['init', '-q'], { cwd: repo });

    const seen: Array<{ prompt: string; opts?: { fresh?: boolean } }> = [];
    const adapter = new MockAdapter(join(dataDir, 'mock'), 5);
    const origCreate = adapter.createSession.bind(adapter);
    adapter.createSession = (args, listener) => {
      const sess = origCreate(args, listener);
      sess.askSide = async (question, _history, opts) => {
        seen.push({ prompt: question, opts });
        return JSON.stringify({ decision: 'allow', reason: 'Authorized by latest user instruction.' });
      };
      return sess;
    };

    const ws = new Workspace({
      dataDir,
      adapters: { mock: adapter },
      backgroundModel: async () => '',
      sideApproval: true,
      health: { everyMs: 0 },
    });
    opened.push(ws);

    const p = await ws.addProject(repo, 'harness');
    const doc = await ws.researchCreate(p.projectId, 'Harness', 'Test fresh approval context', false);
    const lead = await ws.researchStartLead(p.projectId, 'Lead');
    // Put >3500 chars of old notes at the top, and the fresh authorization at the bottom of memory.md.
    const oldBulk = Array.from({ length: 60 }, (_, i) => `- 2026-11-29 old rule #${i}: historical archive note about early experiments.`).join('\n');
    const freshRule = '- 2026-12-21 17:01 UTC 最新授权：doc 可以随便改，立即同步原 Slides 第 4 页和 Google Doc。';
    ws.researchWriteNote(p.projectId, 'memory', `${oldBulk}\n${freshRule}`);
    // Simulate recent direct user instructions in the lead's main conversation.
    await ws.send(lead.taskId, '你现在去改云端啊，doc 和 slides 都改', 'text');

    const nowIso = new Date().toISOString();
    ws.researchSave(p.projectId, {
      ...ws.researchGet(p.projectId)!,
      nodes: [{ id: 'n-e1', type: 'experiment', parent: null, title: 'Sync cloud doc', status: 'running', createdAt: nowIso }],
    });
    const worker = await ws.researchStartAgent(p.projectId, 'n-e1', { isolate: false, provider: 'mock' });
    // Trigger an approval attention item delegated to the lead via side channel.
    const item = {
      id: 'a-test-fresh',
      taskId: worker.taskId,
      sessionLocalId: worker.sessionLocalId ?? 's1',
      providerRequestId: 'req-cloud-write',
      kind: 'approval' as const,
      state: 'open' as const,
      headline: 'Run command: gdocs mutate sed 16wOjq --tab t.0',
      options: [
        { id: 'allow', label: 'Allow', kind: 'allow_once' as const },
        { id: 'deny', label: 'Deny', kind: 'reject_once' as const },
      ],
      createdAt: nowIso,
    };
    (ws as unknown as { store: { data: { attention: unknown[] } } }).store.data.attention.push(item);
    (ws as unknown as { delegateTo: (a: unknown, asker: unknown, to: unknown, forUser: boolean) => void }).delegateTo(item, worker, lead, true);

    const end = Date.now() + 8_000;
    while (!seen.length) {
      if (Date.now() > end) throw new Error('side-channel askSide was not called');
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(seen[0].opts).toEqual({ fresh: true });
    expect(seen[0].prompt).toContain('doc 可以随便改');
    expect(seen[0].prompt).toContain('你现在去改云端啊，doc 和 slides 都改');
    expect(seen[0].prompt).not.toContain('old rule #0:');
  }, 20_000);

  it('hard-converts a side-channel deny on non-destructive external/active-user requests into ask_user instead of blocking the user', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-saf-deny-data-'));
    const repo = mkdtempSync(join(tmpdir(), 'amw-saf-deny-repo-'));
    writeFileSync(join(repo, 'README.md'), 'test');
    execFileSync('git', ['init', '-q'], { cwd: repo });

    const adapter = new MockAdapter(join(dataDir, 'mock'), 5);
    const origCreate = adapter.createSession.bind(adapter);
    adapter.createSession = (args, listener) => {
      const sess = origCreate(args, listener);
      // Even if a misbehaving side-channel model insists on `deny`...
      sess.askSide = async () => JSON.stringify({ decision: 'deny', reason: 'stale old scope restriction' });
      return sess;
    };

    const ws = new Workspace({
      dataDir,
      adapters: { mock: adapter },
      backgroundModel: async () => '',
      sideApproval: true,
      health: { everyMs: 0 },
    });
    opened.push(ws);

    const p = await ws.addProject(repo, 'harness');
    await ws.researchCreate(p.projectId, 'Harness', 'Test hard guardrail', false);
    const lead = await ws.researchStartLead(p.projectId, 'Lead');
    await ws.send(lead.taskId, '你现在去改云端啊', 'text');

    const nowIso = new Date().toISOString();
    ws.researchSave(p.projectId, {
      ...ws.researchGet(p.projectId)!,
      nodes: [{ id: 'n-e2', type: 'experiment', parent: null, title: 'Sync cloud slides', status: 'running', createdAt: nowIso }],
    });
    const worker = await ws.researchStartAgent(p.projectId, 'n-e2', { isolate: false, provider: 'mock' });
    const item = {
      id: 'a-test-guard',
      taskId: worker.taskId,
      sessionLocalId: worker.sessionLocalId ?? 's1',
      providerRequestId: 'req-slides-write',
      kind: 'approval' as const,
      state: 'open' as const,
      headline: 'Run command: gslides mutate batch 15jmZKGo',
      options: [
        { id: 'allow', label: 'Allow', kind: 'allow_once' as const },
        { id: 'deny', label: 'Deny', kind: 'reject_once' as const },
      ],
      createdAt: nowIso,
    };
    (ws as unknown as { store: { data: { attention: unknown[] } } }).store.data.attention.push(item);
    (ws as unknown as { delegateTo: (a: unknown, asker: unknown, to: unknown, forUser: boolean) => void }).delegateTo(item, worker, lead, true);

    // Must NOT be denied; instead escalated to the user (`state === 'open'` and `delegatedTo === undefined`)!
    const end = Date.now() + 8_000;
    while (ws.snapshot().attention.every((a) => a.id !== 'a-test-guard')) {
      if (Date.now() > end) throw new Error('Expected approval to escalate to user instead of being hard-denied');
      await new Promise((r) => setTimeout(r, 50));
    }
    const escalated = ws.snapshot().attention.find((a) => a.id === 'a-test-guard')!;
    expect(escalated.state).toBe('open');
    expect(escalated.delegatedTo).toBeUndefined();
  }, 20_000);
});
