import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  antigravityEntryEvents,
  AntigravitySubagentWatcher,
  decodeAntigravityArg,
  parseAntigravitySubagent,
  type AntigravitySubagentEvent,
} from '../../src/main/providers/antigravity-subagent';
import { AcpSubtasks } from '../../src/main/providers/subtasks';
import type { RemoteRunner } from '../../src/main/util/detached';

describe('Antigravity subagent log parsing', () => {
  it('extracts conversationId and logPath from invoke_subagent text and object outputs', () => {
    const text = `Created the following subagent:\n{\n  "conversationId": "4e986599-7658-4910-9cfa-5154bb24e5cf",\n  "logAbsoluteUri": "file:///Users/alice/My%20Data/.gemini/antigravity-cli/brain/4e986599-7658-4910-9cfa-5154bb24e5cf/.system_generated/logs/transcript.jsonl"\n}\nThe subagent will send you a message when it has completed its task.`;
    expect(parseAntigravitySubagent(undefined, text, false)).toEqual({
      conversationId: '4e986599-7658-4910-9cfa-5154bb24e5cf',
      logPath: '/Users/alice/My Data/.gemini/antigravity-cli/brain/4e986599-7658-4910-9cfa-5154bb24e5cf/.system_generated/logs/transcript.jsonl',
    });

    expect(
      parseAntigravitySubagent(
        {
          conversationId: 'abc-1234',
          logAbsoluteUri: 'file:///home/dev/.gemini/antigravity-cli/brain/abc-1234/.system_generated/logs/transcript.jsonl',
        },
        '',
        true,
      ),
    ).toEqual({
      conversationId: 'abc-1234',
      logPath: '/home/dev/.gemini/antigravity-cli/brain/abc-1234/.system_generated/logs/transcript.jsonl',
    });

    // Fallback path derived from conversationId when logAbsoluteUri is omitted.
    expect(parseAntigravitySubagent({ conversationId: 'sub-9999' }, '', true)).toEqual({
      conversationId: 'sub-9999',
      logPath: '$HOME/.gemini/antigravity-cli/brain/sub-9999/.system_generated/logs/transcript.jsonl',
    });

    // Rejects non-jsonl URIs.
    expect(parseAntigravitySubagent({ logAbsoluteUri: 'file:///etc/passwd' }, '', false)).toBeUndefined();
  });

  it('decodes JSON-quoted and truncated Antigravity tool args', () => {
    expect(decodeAntigravityArg('"List files in app"')).toBe('List files in app');
    expect(decodeAntigravityArg('"# 报告\\n\\n第一段\\n<truncated 41915 bytes>')).toBe('# 报告\n\n第一段…');
    expect(decodeAntigravityArg('plain text')).toBe('plain text');
  });

  it('turns PLANNER_RESPONSE tool calls, send_message, and final reply into subtask events', () => {
    const cwd = '/work/repo';
    expect(
      antigravityEntryEvents(
        {
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          tool_calls: [
            { name: 'run_command', args: { CommandLine: '"ls -la"', toolSummary: '"List repo files"' } },
            { name: 'read_file', args: { Path: '"/work/repo/app/src/App.tsx"' } },
            { name: 'edit_file', args: { Path: '"/work/repo/app/src/App.tsx"' } },
            { name: 'search_web', args: { query: '"vitest watch"' } },
            { name: 'update_steps', args: { steps: '"[{\\"title\\":\\"Run checks\\",\\"status\\":\\"in_progress\\"}]"' } },
          ],
        },
        cwd,
        'parent-1',
      ),
    ).toEqual([
      { kind: 'step', text: 'List repo files' },
      { kind: 'step', text: 'Read app/src/App.tsx' },
      { kind: 'step', text: 'Edit app/src/App.tsx' },
      { kind: 'step', text: 'Search: vitest watch' },
      { kind: 'step', text: 'Run checks' },
    ]);

    // send_message to parent becomes report (not a step); messages to other recipients are skipped.
    expect(
      antigravityEntryEvents(
        {
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          tool_calls: [
            { name: 'send_message', args: { Message: '"Peer note"', Recipient: '"other-agent"' } },
            { name: 'send_message', args: { Message: '"Found 3 issues in App.tsx"', Recipient: '"parent-1"' } },
          ],
        },
        cwd,
        'parent-1',
      ),
    ).toEqual([{ kind: 'report', text: 'Found 3 issues in App.tsx' }]);

    // Completed PLANNER_RESPONSE without tool_calls marks done with content fallback.
    expect(
      antigravityEntryEvents({ type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Audit complete.' }, cwd, 'parent-1'),
    ).toEqual([{ kind: 'done', text: 'Audit complete.' }]);

    // Error entry marks failed.
    expect(antigravityEntryEvents({ type: 'ERROR', status: 'ERROR', content: 'Quota exceeded' }, cwd, 'parent-1')).toEqual([
      { kind: 'failed', text: 'Quota exceeded' },
    ]);
  });
});

describe('AntigravitySubagentWatcher', () => {
  it('tails a local transcript incrementally, handles partial lines, and integrates with AcpSubtasks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amw-agy-sub-'));
    const logPath = join(dir, 'transcript.jsonl');
    const subtasks = new AcpSubtasks();
    const emitted: unknown[] = [];
    const startEvents = subtasks.tool(
      { id: 'call-1', name: 'invoke_subagent', status: 'completed', rawInput: { Role: 'Frontend Auditor' } },
      '',
    );
    emitted.push(...startEvents);

    const watcher = new AntigravitySubagentWatcher({
      cwd: () => '/work/repo',
      parentSessionId: () => 'parent-1',
      pollMs: 60_000,
      onEvent: (id, ev) => {
        const out =
          ev.kind === 'step'
            ? subtasks.step(id, ev.text)
            : ev.kind === 'report'
              ? subtasks.report(id, ev.text)
              : subtasks.finish(id, ev.kind === 'done' ? 'done' : 'failed', ev.text);
        emitted.push(...out);
      },
    });
    watcher.watch('call-1', logPath);

    // File does not exist yet: polling should not throw.
    await watcher.poll();
    expect(emitted).toHaveLength(1);

    // Write one complete line plus a partial line without trailing newline.
    const line1 = JSON.stringify({
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'read_file', args: { Path: '"/work/repo/src/main.ts"' } }],
    });
    const line2 = JSON.stringify({
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'send_message', args: { Message: '"审计完成：发现 2 处问题"', Recipient: '"parent-1"' } }],
    });
    writeFileSync(logPath, `${line1}\n${line2.slice(0, 20)}`);
    await watcher.poll();
    expect(emitted).toEqual([
      { type: 'subtask', id: 'call-1', description: 'Frontend Auditor', status: 'running' },
      { type: 'subtask', id: 'call-1', step: 'Read src/main.ts' },
    ]);

    // Finish writing line2 and append the final DONE line; flushLocal captures synchronously.
    const line3 = JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Sent summary.' });
    appendFileSync(logPath, `${line2.slice(20)}\n${line3}\n`);
    watcher.flushLocal();
    watcher.stopAll();

    // Parent turnEnding afterwards should not overwrite or re-emit the completed subtask.
    emitted.push(...subtasks.turnEnded('completed'));
    expect(emitted).toEqual([
      { type: 'subtask', id: 'call-1', description: 'Frontend Auditor', status: 'running' },
      { type: 'subtask', id: 'call-1', step: 'Read src/main.ts' },
      { type: 'subtask', id: 'call-1', result: '审计完成：发现 2 处问题' },
      { type: 'subtask', id: 'call-1', status: 'done', step: '' },
    ]);
  });

  it('tails remote transcripts in a single SSH batch and advances UTF-8 byte offsets accurately', async () => {
    const received: Array<{ id: string; ev: AntigravitySubagentEvent }> = [];
    const remoteLine1 = `${JSON.stringify({
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'run_command', args: { toolSummary: '"检查远端环境"' } }],
    })}\n`;
    const remoteLine2 = `${JSON.stringify({
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: '远端检查完毕',
    })}\n`;
    const fullBuf = Buffer.from(remoteLine1 + remoteLine2, 'utf8');
    const scripts: string[] = [];
    let call = 0;
    const runner: RemoteRunner = {
      async run(script: string) {
        scripts.push(script);
        call++;
        const m = /__AMW_AGY_SUB_\d+__/.exec(script)!;
        if (call === 1) {
          // Only first line available on first poll; second subagent file does not exist yet.
          return { code: 0, stdout: `${m[0]}0\n${remoteLine1}${m[0]}1\n`, stderr: '' };
        }
        // Second poll must request tail -c +<byteLength(remoteLine1) + 1>.
        const byteStart = Buffer.byteLength(remoteLine1, 'utf8') + 1;
        expect(script).toContain(`tail -c +${byteStart}`);
        return { code: 0, stdout: `${m[0]}0\n${fullBuf.subarray(byteStart - 1).toString('utf8')}${m[0]}1\n`, stderr: '' };
      },
      spawn() {
        throw new Error('unused');
      },
    };

    const watcher = new AntigravitySubagentWatcher({
      host: 'gpu-box',
      runner: () => runner,
      cwd: () => '/home/dev/proj',
      parentSessionId: () => 'parent-1',
      pollMs: 60_000,
      onEvent: (id, ev) => received.push({ id, ev }),
    });
    watcher.watch('sub-a', '/home/dev/.gemini/antigravity-cli/brain/a/.system_generated/logs/transcript.jsonl');
    watcher.watch('sub-b', '$HOME/.gemini/antigravity-cli/brain/b/.system_generated/logs/transcript.jsonl');

    await watcher.poll();
    await watcher.poll();
    watcher.close();

    expect(scripts[0]).toContain('"$HOME"/');
    expect(received).toEqual([
      { id: 'sub-a', ev: { kind: 'step', text: '检查远端环境' } },
      { id: 'sub-a', ev: { kind: 'done', text: '远端检查完毕' } },
    ]);
  });
});
