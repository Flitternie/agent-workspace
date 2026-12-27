// Coding agents reached through the Agent Client Protocol (ACP, agentclientprotocol.com): any CLI
// that ships an ACP server (`<cli> acp`, JSON-RPC over stdio) runs on the one shared adapter
// (main/providers/acp.ts). Adding a CLI is one entry here; its id becomes a provider everywhere.

export interface AcpAgentSpec {
  /** Provider id (stored on tasks): lowercase, stable. */
  id: string;
  /** Product name, as shown (not translated). */
  label: string;
  /** Executable and the arguments that start its ACP server. */
  command: string;
  args: readonly string[];
  /** Required CLI behind a separate ACP executable. Probe this for the product version. */
  backend?: string;
  /** The bridge cannot provide workspace tools or intercept the CLI's own operations. */
  standalone?: boolean;
  /** Can resume a known conversation but not replay messages for import. */
  resumeOnly?: boolean;
  /** Where its installer puts the executable besides PATH (relative to the home folder). */
  dirs: readonly string[];
  /** Official install command (copied by the user; never run by the app). */
  install: string;
  /** Signing in, in a terminal (on the agent's machine). */
  login: string;
  docs: string;
  /** One or two letters for its badge, shown when the app has no mark of its own for it (renderer/components/agent-marks.tsx). */
  mark: string;
  /**
   * Environment for its ACP server. OpenCode: every edit, command and fetch asks (its own default is
   * to allow them), so the app's permission mode decides, as for Claude Code and Codex. A JSON value
   * merges over the user's own (same variable), ours winning.
   */
  env?: Readonly<Record<string, string>>;
  /**
   * Arguments of a command that forks a saved session just before one of its messages (ACP's
   * session/fork copies it whole), printing JSON with the new session's id at `data.id`.
   */
  forkBefore?: (sessionId: string, messageId: string) => string[];
  /** Session titles the CLI gives sessions nothing was said in yet (left out of "Continue a session"). */
  emptyTitle?: RegExp;
  /**
   * Deleting a saved session: the CLI's own command (its arguments, run in the session's folder), or a Python
   * script (given the session id as argv[1]) that removes what the CLI keeps of it.
   */
  deleteSession?: { command: (sessionId: string) => string[] } | { script: string };
  /**
   * Its global rules file, where the app keeps a marked section of the user memory when memory is
   * shared with the CLIs (main/memory-writeback.ts `kind`; `file` as written in import keys).
   */
  memory?: { kind: 'opencode-md' | 'gemini-md'; file: string };
  /**
   * How it loads the workspace skill library (main/providers/acp-native.ts): `config` adds the skills
   * folder to OpenCode's config (`skills.paths`, OpenCode 2 and later); `workspace` adds the library's
   * folder to the session (ACP additionalDirectories), whose `.agents/skills` holds real copies
   * (Antigravity follows no symbolic links there).
   */
  skills?: 'config' | 'workspace';
  /**
   * Arguments that print its account's usage limits as JSON without a model call
   * (Antigravity: `agy -p /usage --output-format json`); read by main/providers/acp-limits.ts.
   */
  limits?: readonly string[];
  /**
   * Its sign-in, natively (ACP has no status call): how the state is read without a model call
   * (`status`, parsed by main/providers/acp-auth.ts) and how the app signs it in. `terminal`: its
   * login is an interactive menu, run in a Terminal window (OpenCode). `acpMethod`: the ACP
   * `authenticate` method that opens the browser on this computer; `codeLogin`: arguments that
   * print a sign-in link and read the code its page shows on stdin (Antigravity, and on SSH hosts).
   */
  signIn?: { status: 'opencode' | 'antigravity'; terminal?: boolean; acpMethod?: string; codeLogin?: readonly string[] };
}

/**
 * Removes an Antigravity conversation: its database (with journal), lock, annotations, its folder (brain/<id>:
 * transcript logs, plans, scratch files, uploads), its row in the summaries index (and search index) and in the
 * summaries' backup the CLI refills that index from, and its entries in the CLI's caches.
 */
const ANTIGRAVITY_DELETE = String.raw`
import json, os, shutil, sqlite3, sys
cid = sys.argv[1]
base = os.path.join(os.environ.get('AMW_SESSION_HOME') or os.path.expanduser('~'), '.gemini', 'antigravity-cli')
for rel in ['conversations/%s.db' % cid, 'conversations/%s.db-wal' % cid, 'conversations/%s.db-shm' % cid, 'presence/%s.lock' % cid, 'annotations/%s.pbtxt' % cid]:
    try: os.remove(os.path.join(base, rel))
    except FileNotFoundError: pass
shutil.rmtree(os.path.join(base, 'brain', cid), ignore_errors=True)
# The summaries' backup (a map of id to summary), from which the CLI refills the index when it starts: the entry
# whose key is this id, kept byte for byte otherwise; left as it is unless all of it reads as expected.
def varint(b, i):
    r = s = 0
    while True:
        c = b[i]; i += 1; r |= (c & 0x7f) << s; s += 7
        if c < 0x80: return r, i
def drop_entry(path):
    try:
        with open(path, 'rb') as f: b = f.read()
    except FileNotFoundError: return
    want = cid.encode()
    keep, i, gone = [], 0, False
    try:
        while i < len(b):
            start = i
            tag, i = varint(b, i)
            if tag != 0x0a: return
            n, i = varint(b, i)
            entry, i = b[i:i + n], i + n
            if len(entry) < n: return
            if entry[:1] == b'\x0a':
                k, j = varint(entry, 1)
                if entry[j:j + k] == want and j + k <= len(entry): gone = True; continue
            keep.append(b[start:i])
    except IndexError: return
    if gone:
        tmp = path + '.amw-tmp'
        with open(tmp, 'wb') as f: f.write(b''.join(keep))
        os.replace(tmp, path)
drop_entry(os.path.join(base, 'jetbox_summaries_proto.pb'))
db = os.path.join(base, 'conversation_summaries.db')
if os.path.exists(db):
    con = sqlite3.connect(db, timeout=15)
    for table in ['conversation_summaries', 'conversation_parents', 'conversations_fts']:
        try: con.execute('DELETE FROM %s WHERE conversation_id = ?' % table, (cid,))
        except sqlite3.OperationalError as e:
            # A table missing, or the full-text index where this sqlite has no FTS5: the rest still goes.
            if 'no such table' not in str(e) and 'no such module' not in str(e): raise
    con.commit()
    con.close()
def rewrite(path, change):
    try:
        with open(path) as f: data = json.load(f)
    except (FileNotFoundError, ValueError): return
    if change(data):
        tmp = path + '.amw-tmp'
        with open(tmp, 'w') as f: json.dump(data, f)
        os.replace(tmp, path)
def last(d):
    gone = [k for k, v in d.items() if v == cid] if isinstance(d, dict) else []
    for k in gone: del d[k]
    return bool(gone)
def meta(d):
    c = d.get('conversations') if isinstance(d, dict) else None
    return isinstance(c, dict) and c.pop(cid, None) is not None
rewrite(os.path.join(base, 'cache', 'last_conversations.json'), last)
rewrite(os.path.join(base, 'cache', 'conversation_metadata.json'), meta)
`;

export const ACP_AGENTS = [
  {
    id: 'opencode',
    label: 'OpenCode',
    command: 'opencode',
    args: ['acp'],
    dirs: ['.opencode/bin'],
    install: 'curl -fsSL https://opencode.ai/install | bash',
    login: 'opencode auth login',
    docs: 'https://opencode.ai/docs/acp',
    mark: 'O',
    env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: { edit: 'ask', bash: 'ask', webfetch: 'ask' } }) },
    // OpenCode 2.x's server API (`opencode api`); 1.x has none, and forks whole conversations only.
    forkBefore: (sessionId: string, messageId: string) => ['api', 'session.fork', '--param', `sessionID=${sessionId}`, '-d', JSON.stringify({ before: messageId })],
    emptyTitle: /^New session - \d{4}-\d\d-\d\dT/,
    deleteSession: { command: (sessionId: string) => ['session', 'delete', sessionId] },
    memory: { kind: 'opencode-md', file: '~/.config/opencode/AGENTS.md' },
    skills: 'config',
    // `opencode auth list`; without stored credentials its built-in free models still work.
    signIn: { status: 'opencode', terminal: true },
  },
  {
    id: 'antigravity',
    label: 'Antigravity',
    command: 'agy',
    args: ['acp'],
    dirs: ['.local/bin'],
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    login: 'agy acp --login',
    docs: 'https://antigravity.google/docs/cli/acp/',
    mark: 'A',
    memory: { kind: 'gemini-md', file: '~/.gemini/GEMINI.md' },
    skills: 'workspace',
    deleteSession: { script: ANTIGRAVITY_DELETE },
    limits: ['-p', '/usage', '--output-format', 'json'],
    // `agy models` fails at once when signed out ("Please sign in…"); `-p /usage` would wait a minute for a login.
    signIn: { status: 'antigravity', acpMethod: 'oauth-personal', codeLogin: ['acp', '--login'] },
  },
  {
    id: 'dsh',
    label: 'DeepSeek Harness',
    command: 'dsh',
    args: ['acp'],
    dirs: ['.local/bin'],
    install: 'npm install -g @deepseek-ai/dsh',
    login: 'dsh tui',
    docs: 'https://github.com/deepseek-ai/deepseek-harness',
    mark: 'DS',
    resumeOnly: true,
  },
  {
    id: 'pi',
    label: 'Pi',
    command: 'pi-acp',
    args: [],
    backend: 'pi',
    dirs: ['.local/bin'],
    install: 'npm install -g @earendil-works/pi-coding-agent pi-acp',
    login: 'pi',
    docs: 'https://github.com/svkozak/pi-acp',
    mark: 'π',
    standalone: true,
    env: { PI_SKIP_VERSION_CHECK: '1' },
  },
] as const satisfies readonly AcpAgentSpec[];

export type AcpProvider = (typeof ACP_AGENTS)[number]['id'];

export const ACP_IDS: AcpProvider[] = ACP_AGENTS.map((a) => a.id);

export function acpAgent(id: string): AcpAgentSpec | undefined {
  return (ACP_AGENTS as readonly AcpAgentSpec[]).find((a) => a.id === id);
}

export function supportsWorkspaceTools(id: string): boolean {
  return !acpAgent(id)?.standalone;
}

export function isAcpProvider(id: string | undefined): id is AcpProvider {
  return !!id && ACP_IDS.includes(id as AcpProvider);
}

/** Environment variable that replaces an agent's command line (a JSON array: executable, then arguments). Tests point it at a fake agent. */
export const acpCommandEnv = (id: string) => `AMW_ACP_COMMAND_${id.toUpperCase()}`;
