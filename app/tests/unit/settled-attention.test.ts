import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { AttentionItem } from '../../src/shared/types';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';

const opened: Workspace[] = [];
afterEach(async () => {
  for (const ws of opened.splice(0)) await ws.shutdown();
});
const open = (dataDir: string) => {
  const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) } });
  opened.push(ws);
  return ws;
};
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const item = (id: string, state: AttentionItem['state'], hours: number): AttentionItem =>
  ({ id, taskId: 't-1', kind: 'completion', state, headline: id, details: 'x'.repeat(2000), createdAt: ago(hours + 1), ...(state === 'open' ? {} : { resolvedAt: ago(hours) }) }) as AttentionItem;

it('drops requests settled more than a day ago at startup, keeping open and recent ones', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'amw-settled-'));
  const first = open(dataDir);
  first.store.data.attention.push(item('open-old', 'open', 72), item('resolved-recent', 'resolved', 2), item('resolved-old', 'resolved', 30), item('expired-old', 'expired', 48));
  await first.shutdown();

  const ids = open(dataDir).snapshot().attention.map((a) => a.id);
  expect(ids).toEqual(['open-old', 'resolved-recent']);
});
