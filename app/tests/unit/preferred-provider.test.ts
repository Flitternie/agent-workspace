import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';
import type { ProviderAdapter } from '../../src/main/providers/types';
import type { ProviderCapabilities, Task } from '../../src/shared/types';

// The CLI new agents start on when none is chosen: the main agent's (Settings), else the one last used, else
// Claude Code or Codex; a team's agents follow it unless the team or its node chose one.

const spaces: Workspace[] = [];
afterEach(async () => {
  for (const ws of spaces.splice(0)) await ws.shutdown();
});

const cap = (provider: 'claude' | 'codex' | 'pi' | 'dsh', loggedIn = true): ProviderCapabilities => ({ provider, available: true, auth: { loggedIn } }) as ProviderCapabilities;

function workspace(caps: ProviderCapabilities[]) {
  const dataDir = mkdtempSync(join(tmpdir(), 'amw-pref-'));
  const stub = (provider: string) => ({ provider }) as ProviderAdapter;
  const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(dataDir), claude: stub('claude'), codex: stub('codex'), pi: stub('pi'), dsh: stub('dsh') }, noMonitors: true });
  spaces.push(ws);
  const internals = ws as unknown as { capabilities: ProviderCapabilities[]; store: { data: { tasks: Task[]; settings: { mainAgent?: string; defaultProvider?: string } } }; researchProvider(): Promise<string> };
  internals.capabilities = caps;
  return { ws, internals };
}

describe('the preferred CLI', () => {
  it.each(['pi', 'dsh'] as const)('starts a team when %s is the only ready CLI', async (provider) => {
    const { ws, internals } = workspace([cap('claude', false), cap(provider)]);
    expect(ws.preferredProvider()).toBe(provider);
    expect(await internals.researchProvider()).toBe(provider);
  });
  it('is the one set for new agents, else the last one used, else Claude Code; not the coordinator’s', async () => {
    const { ws, internals } = workspace([cap('claude'), cap('codex')]);
    expect(ws.preferredProvider()).toBe('claude');
    internals.store.data.tasks.push({ taskId: 'a', provider: 'codex', createdAt: new Date().toISOString() } as Task);
    expect(ws.preferredProvider()).toBe('codex');
    // The coordinator's own CLI is a setting of its own.
    internals.store.data.settings.mainAgent = 'claude';
    expect(ws.preferredProvider()).toBe('codex');
    // First among the ready ones (the main agent's create_agent default).
    expect(ws.availableProviders()[0]).toBe('codex');
    // Set for new agents in Settings: that one, whatever the coordinator runs on; 'auto' as before.
    internals.store.data.settings.defaultProvider = 'claude';
    expect(ws.preferredProvider()).toBe('claude');
    internals.store.data.settings.defaultProvider = 'auto';
    expect(ws.preferredProvider()).toBe('codex');
  });

  it('is only a ready one, and a team’s agents start on it', async () => {
    const { ws, internals } = workspace([cap('claude'), cap('codex', false)]);
    internals.store.data.settings.defaultProvider = 'codex';
    expect(ws.preferredProvider()).toBe('claude'); // Codex is signed out
    internals.capabilities = [cap('claude'), cap('codex')];
    expect(await internals.researchProvider()).toBe('codex');
  });
});
