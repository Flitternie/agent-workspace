// The OpenAI key entered in Settings, encrypted with Electron safeStorage (macOS:
// a key held in the login Keychain) and kept in the app's data folder. The plain
// key lives only in the main process; the renderer only ever sees its last four characters.
// Reads and writes use the asynchronous safeStorage API so a slow keychain or an
// unanswered OS prompt never blocks the main thread.
import { existsSync, readFileSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { safeStorage } from 'electron';

type Storage = Pick<typeof safeStorage, 'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync' | 'decryptString'>;
export const KEYCHAIN_ERROR = process.platform === 'darwin'
  ? 'The macOS Keychain did not respond or could not unlock the saved API key. Your saved key is unchanged. Retry access in Settings > OpenAI.'
  : 'The system keyring or credential store did not respond or could not unlock the saved API key. Your saved key is unchanged. Retry access in Settings > OpenAI.';
export const SUPERSEDED_ERROR = 'The key was replaced or removed while it was being saved.';

/** Long enough for a person to read and answer the OS keychain prompt. */
const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * A hung OS credential provider must never hold up startup or an IPC indefinitely. The returned
 * promise rejects after the timeout, but the operation keeps running: when it succeeds late,
 * onLate receives its result (e.g. the person answered the keychain prompt after the deadline).
 */
export async function credentialRequest<T>(operation: () => Promise<T>, timeoutMs = DEFAULT_TIMEOUT_MS, onLate?: (value: T) => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const work = Promise.resolve().then(operation);
  if (onLate) work.then((value) => { if (timedOut) onLate(value); }, () => {});
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => { timer = setTimeout(() => { timedOut = true; reject(new Error(KEYCHAIN_ERROR)); }, timeoutMs); }),
    ]);
  } catch {
    // OS diagnostics may include sensitive details. Never send them to the renderer.
    throw new Error(KEYCHAIN_ERROR);
  } finally { clearTimeout(timer); }
}

export class KeyStore {
  private file: string;
  private revision = 0;
  constructor(dataDir: string, private storage: Storage = safeStorage, private timeoutMs = DEFAULT_TIMEOUT_MS) {
    this.file = join(dataDir, 'openai-key.enc');
  }
  hasSaved(): boolean { return existsSync(this.file); }

  /**
   * Only after app 'ready'; undefined when nothing is saved. Rejects with KEYCHAIN_ERROR when the
   * key cannot be read in time; a read that succeeds after that is handed to onLate, unless the key
   * was saved again or cleared meanwhile.
   */
  async load(onLate?: (key: string | undefined) => void): Promise<string | undefined> {
    if (!this.hasSaved()) return undefined;
    const revision = this.revision;
    return credentialRequest(async () => {
      if (!await this.storage.isAsyncEncryptionAvailable()) throw new Error(KEYCHAIN_ERROR);
      const bytes = readFileSync(this.file);
      let key: string;
      let reEncrypt: boolean;
      try {
        ({ result: key, shouldReEncrypt: reEncrypt } = await this.storage.decryptStringAsync(bytes));
      } catch (error) {
        // Keys saved before this used the synchronous API, which read them until now; if the
        // asynchronous one cannot, read it that way once and save it again the new way.
        try { key = this.storage.decryptString(bytes); } catch { throw error; }
        reEncrypt = true;
      }
      key = key.trim();
      if (reEncrypt && key) void this.reEncrypt(key, revision);
      return key || undefined;
    }, this.timeoutMs, onLate && ((key) => { if (revision === this.revision) onLate(key); }));
  }

  async save(key: string): Promise<void> {
    const revision = ++this.revision;
    const encrypted = await credentialRequest(async () => {
      if (!await this.storage.isAsyncEncryptionAvailable()) throw new Error(KEYCHAIN_ERROR);
      return this.storage.encryptStringAsync(key);
    }, this.timeoutMs);
    // A newer save or a clear wins; a timed-out save never writes late.
    if (revision !== this.revision) throw new Error(SUPERSEDED_ERROR);
    this.write(encrypted);
  }

  clear(): void { ++this.revision; rmSync(this.file, { force: true }); }

  /** Best effort: a failure leaves the readable old ciphertext in place. */
  private async reEncrypt(key: string, revision: number): Promise<void> {
    try {
      const encrypted = await credentialRequest(() => this.storage.encryptStringAsync(key), this.timeoutMs);
      if (revision === this.revision && this.hasSaved()) this.write(encrypted);
    } catch { /* keep the old ciphertext */ }
  }

  private write(encrypted: Buffer): void {
    writeFileSync(this.file + '.tmp', encrypted, { mode: 0o600 });
    renameSync(this.file + '.tmp', this.file);
  }
}
