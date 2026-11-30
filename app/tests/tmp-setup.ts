// Every temporary folder a test run makes (its repos, data folders, homes, and the apps the e2e tests
// launch) goes under one folder of the run's own, removed when the run ends: tests need not clean up
// after themselves, and nothing piles up in the system's temp folder.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default function setup(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'amw-run-'));
  // os.tmpdir() reads these on each call; the test workers and the apps they launch inherit them.
  for (const k of ['TMPDIR', 'TMP', 'TEMP']) process.env[k] = dir;
  return () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
