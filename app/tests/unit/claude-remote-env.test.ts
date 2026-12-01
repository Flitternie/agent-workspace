import { describe, expect, it } from 'vitest';
import { remoteExports } from '../../src/main/providers/claude-remote';

describe('remoteExports', () => {
  it('sends the CLAUDE_ variables the SDK and the app add, not this machine’s own', () => {
    const base = { PATH: '/usr/bin', HOME: '/Users/me', CLAUDE_CONFIG_DIR: '/Users/me/.claude' };
    const env = { ...base, CLAUDE_CODE_ARTIFACT: '1', CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', OTHER: 'x' };
    expect(remoteExports(env, base)).toBe("export CLAUDE_CODE_ARTIFACT='1'; export CLAUDE_CODE_ENTRYPOINT='sdk-ts'; ");
  });

  it('always sends the app’s own variables, even when this machine has them too', () => {
    // The app started from a Claude Code session inherits CLAUDE_CODE_ARTIFACT; the host does not have it.
    const base = { PATH: '/usr/bin', CLAUDE_CODE_ARTIFACT: '1', CLAUDE_CODE_SESSION_ID: 'mine' };
    const env = { ...base, CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' };
    expect(remoteExports(env, base, { CLAUDE_CODE_ARTIFACT: '1' })).toBe("export CLAUDE_CODE_ENTRYPOINT='sdk-ts'; export CLAUDE_CODE_ARTIFACT='1'; ");
  });
});
