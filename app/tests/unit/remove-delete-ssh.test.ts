// Deleting saved conversations on an SSH host (AMW_E2E_SSH_HOST): each CLI's files, made here for a
// made-up session id and deleted through the adapters. Nothing real is touched; leftovers are removed.
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { ACP_AGENTS } from '../../src/shared/acp-agents';
import { AcpAdapter } from '../../src/main/providers/acp';
import { ClaudeAdapter } from '../../src/main/providers/claude';
import { CodexAdapter } from '../../src/main/providers/codex';
import { removePaths } from '../../src/main/providers/session-file';
import { sshRun } from '../../src/main/util/ssh';

const host = process.env.AMW_E2E_SSH_HOST ?? '';
const ID = randomUUID();
const tag = `amw-deltest-${ID.slice(0, 8)}`;
const sh = (cmd: string) => sshRun(host, cmd, 30_000);
const exists = async (path: string) => (await sh(`test -e ${path} && echo yes || echo no`)).stdout.trim() === 'yes';

describe.skipIf(!host)('deleting saved conversations on an SSH host', () => {
  afterAll(async () => {
    await sh(`rm -rf "$HOME/.claude/projects/-tmp-${tag}" "$HOME/.codex/sessions/2099" "/tmp/${tag}" "$HOME/${tag}"; cd "$HOME/.gemini/antigravity-cli" 2>/dev/null && rm -rf conversations/${ID}.db brain/${ID} annotations/${ID}.pbtxt`);
  });

  it('removes absolute and home-relative paths, files and folders', async () => {
    await sh(`mkdir -p /tmp/${tag}/dir "$HOME/${tag}/dir" && touch /tmp/${tag}/f /tmp/${tag}/dir/x "$HOME/${tag}/dir/x" /tmp/${tag}/keep`);
    await removePaths([`/tmp/${tag}/f`, `/tmp/${tag}/dir`, `~/${tag}/dir`, `/tmp/${tag}/missing`], host);
    expect(await exists(`/tmp/${tag}/f`)).toBe(false);
    expect(await exists(`/tmp/${tag}/dir`)).toBe(false);
    expect(await exists(`"$HOME/${tag}/dir"`)).toBe(false);
    expect(await exists(`/tmp/${tag}/keep`)).toBe(true);
  });

  it('Claude Code: the session file and its folder', async () => {
    const dir = `"$HOME/.claude/projects/-tmp-${tag}"`;
    await sh(`mkdir -p ${dir}/${ID}/subagents && echo '{}' > ${dir}/${ID}.jsonl`);
    await new ClaudeAdapter().deleteSession(ID, `/tmp/${tag}`, host);
    expect(await exists(`${dir}/${ID}.jsonl`)).toBe(false);
    expect(await exists(`${dir}/${ID}`)).toBe(false);
  });

  it('Codex: the rollout file', async () => {
    const day = `"$HOME/.codex/sessions/2099/01/01"`;
    await sh(`mkdir -p ${day} && echo '{}' > ${day}/rollout-2099-01-01T00-00-00-${ID}.jsonl`);
    await new CodexAdapter().deleteSession(ID, '/tmp', host);
    expect(await exists(`${day}/rollout-2099-01-01T00-00-00-${ID}.jsonl`)).toBe(false);
  });

  it('Antigravity: its files there', async () => {
    const base = `"$HOME/.gemini/antigravity-cli"`;
    await sh(`mkdir -p ${base}/conversations ${base}/brain/${ID} ${base}/annotations && touch ${base}/conversations/${ID}.db ${base}/brain/${ID}/plan.md ${base}/annotations/${ID}.pbtxt`);
    await new AcpAdapter(ACP_AGENTS.find((a) => a.id === 'antigravity')!).deleteSession(ID, '/tmp', host);
    for (const f of [`conversations/${ID}.db`, `brain/${ID}`, `annotations/${ID}.pbtxt`]) expect(await exists(`${base}/${f}`)).toBe(false);
  });
}, 120_000);
