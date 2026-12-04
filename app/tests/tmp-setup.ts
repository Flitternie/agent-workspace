// Every temporary folder a test run makes (its repos, data folders, homes, and the apps the e2e tests
// launch) goes under one folder of the run's own, removed when the run ends: tests need not clean up
// after themselves, and nothing piles up in the system's temp folder.
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Runs stopped before their teardown (killed, timed out) leave their folder: those over a day old go. */
function sweepStale(root: string): void {
  const dayAgo = Date.now() - 24 * 3600_000;
  for (const name of readdirSync(root)) {
    if (!name.startsWith('amw-run-')) continue;
    const path = join(root, name);
    try {
      if (statSync(path).mtimeMs < dayAgo) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Gone already, or not ours to remove.
    }
  }
}

export default function setup(): () => void {
  sweepStale(tmpdir());
  const dir = mkdtempSync(join(tmpdir(), 'amw-run-'));
  // os.tmpdir() reads these on each call; the test workers and the apps they launch inherit them.
  for (const k of ['TMPDIR', 'TMP', 'TEMP']) process.env[k] = dir;
  return () => {
    // An app may still be writing as the run ends: tried a few times, and never failing the run over it (left
    // behind, it goes with a later run's sweep).
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // swept later
    }
  };
}
