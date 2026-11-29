import { describe, expect, it } from 'vitest';
import { childEnv, needsShell } from '../../src/main/util/exec';
import { HOST_RE, shq, sshError } from '../../src/main/util/ssh';
import { ipcSchemas } from '../../src/shared/ipc';

describe('SSH alias and shell quoting', () => {
  it('accepts safe host aliases and rejects options, patterns and metacharacters', () => {
    for (const ok of ['neptune', 'dev-01.internal', 'user@host_1', 'a']) expect(HOST_RE.test(ok), ok).toBe(true);
    for (const bad of ['-oProxyCommand=id', '*.example.com', '!neg', 'host;id', 'host name', '', '$(whoami)', 'a/b'])
      expect(HOST_RE.test(bad), bad).toBe(false);
  });

  it('quotes arbitrary words safely for POSIX sh', () => {
    expect(shq('simple')).toBe("'simple'");
    expect(shq("a'b")).toBe("'a'\\''b'");
    expect(shq('$(rm -rf /); `id`')).toBe("'$(rm -rf /); `id`'");
  });

  it('diagnoses common SSH stderr errors into actionable messages', () => {
    expect(sshError('box', 'Permission denied (publickey).')).toMatch(/needs a login or an unlocked key/);
    expect(sshError('box', 'Host key verification failed.')).toMatch(/host key is not trusted/);
    expect(sshError('box', 'mux_client_request_session: session request failed: Session open refused by peer')).toMatch(/MaxSessions/);
    expect(sshError('box', 'Connection reset by peer')).toMatch(/Lost the SSH connection/);
  });
});

describe('exec environment sanitization', () => {
  it('strips nested Electron and Claude Code env markers', () => {
    const prev = {
      ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE,
      CLAUDECODE: process.env.CLAUDECODE,
      CLAUDE_CODE_ENTRYPOINT: process.env.CLAUDE_CODE_ENTRYPOINT,
    };
    process.env.ELECTRON_RUN_AS_NODE = '1';
    process.env.CLAUDECODE = '1';
    process.env.CLAUDE_CODE_ENTRYPOINT = 'cli';
    try {
      const env = childEnv();
      expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
      expect(env.CLAUDECODE).toBeUndefined();
      expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('detects Windows shell wrappers only on win32', () => {
    expect(needsShell('codex.cmd')).toBe(process.platform === 'win32');
    expect(needsShell('codex.exe')).toBe(false);
    expect(needsShell('/usr/local/bin/codex')).toBe(false);
  });
});

describe('IPC schema security boundaries', () => {
  it('enforces SSH host alias rules, audio size limits and settings constraints', () => {
    expect(ipcSchemas['ssh:connect'].safeParse({ host: '-oProxyCommand=x' }).success).toBe(false);
    expect(ipcSchemas['ssh:connect'].safeParse({ host: 'dev-box' }).success).toBe(true);

    expect(ipcSchemas['voice:transcribe'].safeParse({ audio: new Uint8Array(16), mimeType: 'audio/wav' }).success).toBe(true);
    expect(ipcSchemas['voice:transcribe'].safeParse({ audio: new Uint8Array(8_000_001), mimeType: 'audio/wav' }).success).toBe(false);

    expect(ipcSchemas['settings:update'].safeParse({ sttModel: 'whisper-1', voicePauseMs: 1500, micShortcut: 'Alt+Space' }).success).toBe(true);
    expect(ipcSchemas['settings:update'].safeParse({ sttModel: '../bad/model' }).success).toBe(false);
    expect(ipcSchemas['settings:update'].safeParse({ voicePauseMs: 100 }).success).toBe(false);
    expect(ipcSchemas['settings:update'].safeParse({ micShortcut: 'Alt+rm -rf' }).success).toBe(false);

    expect(ipcSchemas['openai:setKey'].safeParse({ key: 'short' }).success).toBe(false);
    expect(ipcSchemas['openai:setKey'].safeParse({ key: 'sk-has spaces in key 123456' }).success).toBe(false);
    expect(ipcSchemas['openai:setKey'].safeParse({ key: 'sk-proj-1234567890abcdef123456' }).success).toBe(true);
  });
});
