// What the app answers for an ACP agent (Antigravity) without asking: what only looks in "auto", and commands of a
// program allowed for this session; the "allow this program" option in a run left on a host, answered as the
// agent's allow.
import { describe, expect, it } from 'vitest';
import { ALLOW_PROGRAM, allowedProgram, autoAllow, programOf, programOption, toolCommand } from '../../src/main/providers/acp-approvals';
import { readLine } from '../../src/main/away-run';

describe('approvals the app answers for an ACP agent', () => {
  it('allows what only looks in "auto", and a program allowed for the session in any mode', () => {
    expect(autoAllow({ kind: 'read' }, 'auto', [])).toBe(true);
    expect(autoAllow({ kind: 'read' }, 'ask', [])).toBe(false);
    expect(autoAllow({ kind: 'execute', command: 'git log -5' }, 'auto', [])).toBe(true);
    expect(autoAllow({ kind: 'execute', command: 'git log -5' }, 'edits', [])).toBe(false);
    expect(autoAllow({ kind: 'execute', command: 'make build' }, 'auto', [])).toBe(false);
    expect(autoAllow({ kind: 'execute', command: 'make build' }, 'ask', ['make'])).toBe(true);
    // Chained, piped or substituted commands are never a program's alone.
    expect(autoAllow({ kind: 'execute', command: 'make build && rm -rf /' }, 'auto', ['make'])).toBe(false);
    expect(autoAllow({ kind: 'edit' }, 'auto', ['make'])).toBe(false);
  });

  it('offers a program for the session only for a plain command of one, never a shell or a remover', () => {
    expect(programOf('FOO=1 /usr/bin/git push origin main')).toBe('git');
    expect(programOf('python3 - <<EOF')).toBeUndefined();
    expect(programOf('bash -c "x"')).toBeUndefined();
    expect(programOf('rm -rf build')).toBeUndefined();
    expect(programOption({ kind: 'execute', command: 'gh pr create --base main' }, false)).toEqual({ id: `${ALLOW_PROGRAM}gh`, label: 'Allow gh commands for this session', kind: 'allow_always' });
    expect(programOption({ kind: 'execute', command: 'gh pr list' }, true)).toBeUndefined();
    expect(toolCommand({ title: 'Run command: npm test' })).toBe('npm test');
    expect(toolCommand({ title: 'x', rawInput: { CommandLine: 'ls -la' } })).toBe('ls -la');
    expect(allowedProgram(`${ALLOW_PROGRAM}npm`)).toBe('npm');
  });

  it('in a run left on a host: the request carries its command, and "allow this program" answers with the agent\'s allow', () => {
    const line = JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'session/request_permission', params: { sessionId: 's', toolCall: { toolCallId: 'c', title: 'Run command: npm test', kind: 'execute' }, options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }] } });
    const ev = readLine('acp', line);
    if (ev?.kind !== 'request') throw new Error('not a request');
    expect(ev.request.tool).toEqual({ kind: 'execute', command: 'npm test' });
    expect(ev.request.options.map((o) => o.id)).toEqual(['ok', 'no', `${ALLOW_PROGRAM}npm`]);
    expect(JSON.parse(ev.request.answer(`${ALLOW_PROGRAM}npm`)).result.outcome).toEqual({ outcome: 'selected', optionId: 'ok' });
    expect(JSON.parse(ev.request.answer('no')).result.outcome).toEqual({ outcome: 'selected', optionId: 'no' });
  });
});
