import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MemoryCandidate, MemoryRecord, Project } from '../../src/shared/types';

// "Remote" hosts run the scan script in a local /bin/sh against their own temp HOME
// (after a login banner), so the one-round-trip script is exercised without SSH.
const remoteHomes: Record<string, string> = {};
vi.mock('../../src/main/util/ssh', async (orig) => ({
  ...(await orig<typeof import('../../src/main/util/ssh')>()),
  sshHosts: () => Object.keys(remoteHomes),
  sshProbe: async () => ({ state: 'ok' }),
  loadKeychainKeys: async () => {},
  sshRun: (host: string, command: string) =>
    new Promise((resolve) =>
      execFile('/bin/sh', ['-c', `echo 'Welcome to ${host}!'; ${command}`], { env: { ...process.env, HOME: remoteHomes[host] } }, (e, stdout, stderr) =>
        resolve({ code: e ? 1 : 0, stdout, stderr }),
      ),
    ),
  sshRunInput: async (host: string, command: string, input: Buffer) => {
    const r = spawnSync('/bin/sh', ['-c', command], { env: { ...process.env, HOME: remoteHomes[host] }, input });
    return { code: r.status ?? 1, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
  },
}));

const { MEMORY_SCAN_SCRIPT, SHARED_DIR, bodyHash, candidatesFrom, encodeClaudeCwd, importCandidates, markCandidates, memoryKey, parseFrontmatter, parseScanOutput, scopeForType, splitInstructions, syncUserMemory, tombstone, MAX_BODY } = await import('../../src/main/memory-import');
const { instructionsFor, memoryForTask } = await import('../../src/main/memory');
const { Workspace } = await import('../../src/main/workspace');

const temps: string[] = [];
const temp = (p: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), p)));
  temps.push(d);
  return d;
};
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function put(home: string, rel: string, text: string) {
  mkdirSync(dirname(join(home, rel)), { recursive: true });
  writeFileSync(join(home, rel), text);
}

const fm = (name: string, type: string, body: string, nested = true) =>
  `---\nname: ${name}\ndescription: "About ${name}"\n${nested ? `metadata:\n  node_type: memory\n  type: ${type}\n  originSessionId: abc` : `type: ${type}`}\n---\n\n${body}\n`;

const cand = (key: string, body: string, scope: 'global' | 'project' = 'global'): MemoryCandidate => ({ key, source: 'instructions', file: key.split('|')[2], title: body.slice(0, 10), body, truncated: false, suggestedScope: scope, alreadyImported: false, dismissed: false });

describe('parsing', () => {
  it('reads frontmatter with the type at the top or under metadata', () => {
    expect(parseFrontmatter(fm('a', 'feedback', 'Body.')).meta).toMatchObject({ name: 'a', description: 'About a', 'metadata.type': 'feedback', 'metadata.node_type': 'memory' });
    expect(parseFrontmatter(fm('b', 'project', 'x', false)).meta.type).toBe('project');
    expect(parseFrontmatter(fm('a', 'user', 'Body text.')).body.trim()).toBe('Body text.');
    expect(parseFrontmatter("---\nname: 'it''s'\ndescription: >\n  folded\n  text\n---\nhi").meta).toMatchObject({ name: "it's", description: 'folded text' });
    expect(parseFrontmatter('no frontmatter').meta).toEqual({});
  });

  it('Claude Code memory is project memory, whatever its type (Claude Code loads it only in its folder)', () => {
    expect(['user', 'feedback', 'project', 'reference', undefined].map(scopeForType)).toEqual(['project', 'project', 'project', 'project', 'project']);
  });

  it('encodes a folder the way Claude Code names its project dir', () => {
    expect(encodeClaudeCwd('/Users/lynie/projects/agent_workspace')).toBe('-Users-lynie-projects-agent-workspace');
    expect(encodeClaudeCwd('/Users/lynie/projects/agent_workspace/app/.cache/x')).toBe('-Users-lynie-projects-agent-workspace-app--cache-x');
    expect(encodeClaudeCwd('/srv/repo/')).toBe('-srv-repo');
  });

  it('splits instruction files by section and drops empty ones', () => {
    const doc = '# Shared config\n\n## OpenRouter\n\nUse the key file.\n\n```\n# not a heading\n```\n\n## Empty\n\n## Style\n- short\n';
    expect(splitInstructions(doc)).toEqual([
      { section: 'openrouter', title: 'OpenRouter', body: '## OpenRouter\n\nUse the key file.\n\n```\n# not a heading\n```' },
      { section: 'style', title: 'Style', body: '## Style\n- short' },
    ]);
    expect(splitInstructions('Intro line\n# A\none\n# B\ntwo').map((s) => s.section)).toEqual(['preamble', 'a', 'b']);
    expect(splitInstructions('- Reply in Chinese\n- Run tests\n  before committing\n').map((s) => [s.section, s.body])).toEqual([
      ['item-reply-in-chinese', '- Reply in Chinese'],
      ['item-run-tests', '- Run tests\n  before committing'],
    ]);
    expect(splitInstructions('Just one paragraph.')).toEqual([{ section: 'all', title: '', body: 'Just one paragraph.' }]);
    expect(splitInstructions('  \n\n')).toEqual([]);
  });

  it('builds candidates, matches projects by folder and host, and caps long bodies', () => {
    const projects: Project[] = [
      { projectId: 'p1', name: 'aw', rootPath: '/Users/me/projects/agent_workspace', isGitRepo: true, createdAt: '' },
      { projectId: 'p2', name: 'aw-remote', rootPath: '/home/me/aw', host: 'devbox', isGitRepo: true, createdAt: '' },
    ];
    const files = [
      { path: '/Users/me/.claude/projects/-Users-me-projects-agent-workspace/memory/style.md', content: fm('style', 'project', 'Use tabs.') },
      { path: '/Users/me/.claude/projects/-home-me-aw/memory/remote.md', content: fm('remote', 'reference', 'Docs at x.') },
      { path: '/Users/me/.claude/projects/-Users-me-other/memory/chinese.md', content: fm('chinese', 'feedback', 'Reply in Chinese.') },
      { path: '/Users/me/AGENTS.md', content: `## Long\n${'x'.repeat(MAX_BODY + 50)}` },
    ];
    const c = candidatesFrom(undefined, '/Users/me', files, projects);
    expect(c.map((x) => [x.file, x.suggestedScope, x.projectId, x.folderHint])).toEqual([
      ['~/.claude/projects/-Users-me-projects-agent-workspace/memory/style.md', 'project', 'p1', undefined],
      ['~/.claude/projects/-home-me-aw/memory/remote.md', 'project', undefined, '-home-me-aw'], // p2 is on devbox, not this computer
      ['~/.claude/projects/-Users-me-other/memory/chinese.md', 'project', undefined, '-Users-me-other'], // feedback too: it belongs to that folder
      ['~/AGENTS.md', 'global', undefined, undefined],
    ]);
    expect(c[2]).toMatchObject({ key: 'claude-memory|local|~/.claude/projects/-Users-me-other/memory/chinese.md|', title: 'chinese', body: 'About chinese\n\nReply in Chinese.', memoryType: 'feedback' });
    expect(c[3]).toMatchObject({ key: 'instructions|local|~/AGENTS.md|long', truncated: true });
    expect(c[3].body.length).toBe(MAX_BODY);
    expect(candidatesFrom('devbox', '/home/me', [{ path: '/home/me/.claude/projects/-home-me-aw/memory/remote.md', content: fm('remote', 'reference', 'x') }], projects)[0].projectId).toBe('p2');
  });

  it('ignores banner lines and needs the end marker', () => {
    const out = `Welcome!\n__AMW_MEM_HOME__\t/h\n__AMW_MEM_FILE__\t/h/AGENTS.md\t${Buffer.from('hi\n').toString('base64')}\nnoise\n`;
    expect(parseScanOutput(out)).toEqual({ home: '/h', files: [{ path: '/h/AGENTS.md', content: 'hi\n' }], complete: false, shared: [] });
    expect(parseScanOutput(`${out}__AMW_MEM_DONE__\n`).complete).toBe(true);
  });
});

describe('import and sync', () => {
  const state = () => ({ memory: [] as MemoryRecord[], memoryTombstones: [] as string[] });
  const A = memoryKey('instructions', undefined, '~/AGENTS.md', 'style');
  const B = memoryKey('instructions', 'devbox', '~/AGENTS.md', 'style');

  it('imports explicitly and updates instead of duplicating on re-import', () => {
    const s = state();
    importCandidates(s, [{ candidate: cand(A, 'Use tabs.'), scope: 'global', scopeId: 'global' }]);
    importCandidates(s, [{ candidate: cand(A, 'Use spaces.'), scope: 'global', scopeId: 'global' }]);
    expect(s.memory).toHaveLength(1);
    expect(s.memory[0]).toMatchObject({ body: 'Use spaces.', approvedForReuse: true, importKeys: [A], source: A });
    expect(markCandidates([cand(A, 'Use spaces.'), cand(B, 'other')], s).map((c) => c.alreadyImported)).toEqual([true, false]);
  });

  const M = memoryKey('claude-memory', 'devbox', '~/.claude/projects/p/memory/lang.md');
  const M2 = memoryKey('claude-memory', undefined, '~/.claude/projects/q/memory/style.md');
  // Project auto memory (the usual kind): suggestedScope 'project', whatever its type.
  const mem = (key: string, body: string, type = 'feedback') => ({ ...cand(key, body), source: 'claude-memory' as const, memoryType: type, suggestedScope: 'project' as const });

  const imported = (key = M, body = 'Reply in Chinese.', scope: 'global' | 'project' = 'project') => {
    const s = state();
    importCandidates(s, [{ candidate: mem(key, body), scope, scopeId: scope === 'global' ? 'global' : 'p1' }]);
    return s;
  };

  it('never brings in Claude Code memory by itself (it belongs to its project), nor instruction files', () => {
    const s = state();
    expect(syncUserMemory(s, [mem(M, 'Reply in Chinese.'), cand(A, 'Use tabs.'), mem(M2, 'Run make.')], ['devbox', 'local'])).toEqual({ added: 0, updated: 0, removed: 0 });
    expect(s.memory).toEqual([]);
  });

  it('follows an edit at the source, for project and user notes alike', () => {
    for (const scope of ['project', 'global'] as const) {
      const s = imported(M, 'Reply in Chinese.', scope);
      expect(syncUserMemory(s, [mem(M, 'Reply in Chinese; code in English.')], ['devbox'])).toEqual({ added: 0, updated: 1, removed: 0 });
      expect(s.memory).toHaveLength(1);
      expect(s.memory[0]).toMatchObject({ body: 'Reply in Chinese; code in English.', scope });
    }
  });

  it('never overwrites a note edited in the app: the source’s new text waits beside it', () => {
    const s = imported();
    s.memory[0].body = 'Reply in Chinese, briefly.';
    syncUserMemory(s, [mem(M, 'Reply in Chinese; code in English.')], ['devbox']);
    expect(s.memory[0]).toMatchObject({ body: 'Reply in Chinese, briefly.', sourceBody: 'Reply in Chinese; code in English.' });
  });

  it('retires a note whose file is gone (never deletes it), only for machines that were read; it returns with the file', () => {
    const s = imported();
    expect(syncUserMemory(s, [], ['local'])).toEqual({ added: 0, updated: 0, removed: 0 }); // devbox not read this time
    expect(s.memory[0].sourceRemoved).toBeFalsy();
    expect(syncUserMemory(s, [], ['devbox'])).toEqual({ added: 0, updated: 0, removed: 1 });
    expect(s.memory).toHaveLength(1);
    expect(s.memory[0].sourceRemoved).toBe(true);
    syncUserMemory(s, [mem(M, 'Reply in Chinese.')], ['devbox']);
    expect(s.memory[0].sourceRemoved).toBe(false);
  });

});

const isPosix = process.platform !== 'win32';
describe.runIf(isPosix)('workspace scan over SSH (local sh, temp HOME)', () => {
  it('scans this computer and a host in one round trip, syncs user notes, keeps project notes manual, and injects them', async () => {
    const local = temp('amw-home-local-');
    const remote = temp('amw-home-remote-');
    const repo = temp('amw-repo-');
    put(local, `.claude/projects/${encodeClaudeCwd(repo)}/memory/MEMORY.md`, '- [index](x.md)');
    put(local, `.claude/projects/${encodeClaudeCwd(repo)}/memory/build.md`, fm('build', 'project', 'Run make before pushing.'));
    put(local, `.claude/projects/${encodeClaudeCwd(repo)}/memory/lang.md`, fm('lang', 'feedback', 'Reply in Chinese.'));
    put(local, '.codex/AGENTS.md', '# Me\n\n## Tests\nAlways run the tests.\n');
    put(remote, 'AGENTS.md', '## Tests\nAlways run the tests.\n\n## Remote\nUse tmux.\n');
    remoteHomes.devbox = remote;

    const dataDir = temp('amw-data-');
    const ws = new Workspace({ dataDir, adapters: {}, home: local });
    try {
      const project = await ws.addProject(repo, 'repo');
      ws.setHostEnabled('devbox', true);
      await ws.checkHost('devbox');
      const scan = await ws.scanMemoryImports();
      expect(scan.errors).toEqual([]);
      expect(scan.scanned.sort()).toEqual(['devbox', 'local']);
      expect(scan.candidates.map((c) => [c.host ?? 'local', c.file, c.title, c.suggestedScope, c.projectId]).sort()).toEqual(
        [
          ['devbox', '~/AGENTS.md', 'Remote', 'global', undefined],
          ['devbox', '~/AGENTS.md', 'Tests', 'global', undefined],
          ['local', `~/.claude/projects/${encodeClaudeCwd(repo)}/memory/build.md`, 'build', 'project', project.projectId],
          ['local', `~/.claude/projects/${encodeClaudeCwd(repo)}/memory/lang.md`, 'lang', 'project', project.projectId],
          ['local', '~/.codex/AGENTS.md', 'Tests', 'global', undefined],
        ].sort(),
      );

      // Sync brings nothing in by itself: Claude Code memory is the project's, imported by the user.
      ws.updateSettings({ memoryLinks: { local: { linkedAt: 'earlier' }, devbox: { linkedAt: 'earlier' } } });
      const status = await ws.syncMemory(true);
      expect(status).toMatchObject({ added: 0, updated: 0, removed: 0, errors: [] });
      expect(ws.snapshot().memory).toEqual([]);

      const found = (await ws.scanMemoryImports()).candidates;
      const build = found.find((c) => c.title === 'build')!;
      const langC = found.find((c) => c.title === 'lang')!;
      // The user may still keep one as user memory, on purpose.
      expect(ws.importMemory([{ key: build.key, scope: 'project', projectId: project.projectId }, { key: langC.key, scope: 'global' }])).toBe(2);

      const task = { taskId: 't1', projectId: project.projectId } as Parameters<typeof memoryForTask>[0];
      const text = instructionsFor(task, memoryForTask(task, ws.snapshot().memory))!;
      expect(text).toContain('[user preference] About lang Reply in Chinese.');
      expect(text).toContain('[project convention] About build Run make before pushing.');

      // Deleted on its machine: retired (not given to agents), not deleted.
      rmSync(join(local, `.claude/projects/${encodeClaudeCwd(repo)}/memory/lang.md`));
      expect((await ws.syncMemory(true))?.removed).toBe(1);
      const lang = ws.snapshot().memory.find((m) => m.title === 'lang')!;
      expect(lang.sourceRemoved).toBe(true);
      expect(memoryForTask(task, ws.snapshot().memory).some((m) => m.id === lang.id)).toBe(false);
      ws.restoreNote(lang.id);
      expect(memoryForTask(task, ws.snapshot().memory).some((m) => m.id === lang.id)).toBe(true);
    } finally {
      await ws.shutdown();
      delete remoteHomes.devbox;
    }
  });
});

describe.runIf(isPosix)('Claude Code’s user level: rules and a shared auto-memory folder', () => {
  const scan = (home: string, env: Record<string, string> = {}) => {
    const r = spawnSync('/bin/sh', ['-c', MEMORY_SCAN_SCRIPT], { env: { PATH: process.env.PATH ?? '', HOME: home, ...env }, encoding: 'utf8' });
    const out = parseScanOutput(r.stdout);
    return { out, c: candidatesFrom(undefined, out.home, out.files, [], out.shared) };
  };

  it('reads ~/.claude/rules (one note per file, user memory); a paths: rule keeps its condition', () => {
    const h = temp('amw-rules-');
    put(h, '.claude/rules/style.md', '# Code style\nUse tabs.\n');
    put(h, '.claude/rules/web/react.md', '---\npaths:\n  - "src/**/*.tsx"\n  - src/ui/**\n---\nFunction components only.\n');
    const { c } = scan(h);
    const rules = c.filter((x) => x.file.includes('/rules/'));
    expect(rules.map((x) => [x.file, x.title, x.suggestedScope, x.source])).toEqual([
      ['~/.claude/rules/style.md', 'Code style', 'global', 'instructions'],
      ['~/.claude/rules/web/react.md', 'react', 'global', 'instructions'],
    ]);
    expect(rules[1].body).toBe('Applies only when working with files matching: `src/**/*.tsx`, `src/ui/**`.\n\nFunction components only.');
  });

  it('treats the auto-memory folder every project shares as user memory (settings or environment)', () => {
    const h = temp('amw-shared-');
    put(h, '.claude/settings.json', JSON.stringify({ autoMemoryDirectory: '~/notes/claude-memory', model: 'x' }, null, 2));
    put(h, 'notes/claude-memory/MEMORY.md', '- [tabs](tabs.md)');
    put(h, 'notes/claude-memory/tabs.md', '---\nname: tabs\ntype: feedback\n---\nUse tabs.\n');
    put(h, '.claude/projects/-w-p/memory/build.md', '---\nname: build\ntype: user\n---\nRun make.\n');
    const a = scan(h);
    expect(a.out.shared).toEqual([`${h}/notes/claude-memory`]);
    expect(a.c.map((x) => [x.title, x.suggestedScope, x.key.split('|')[3]])).toEqual([
      ['build', 'project', ''], // a project's own auto memory stays the project's, even of type user
      ['tabs', 'global', SHARED_DIR],
    ]);
    // CLAUDE_CODE_PROJECT_DIR_NAME: every project's auto memory in one folder under projects/.
    const g = temp('amw-shared-env-');
    put(g, '.claude/projects/everything/memory/lang.md', '---\nname: lang\ntype: feedback\n---\nReply in Chinese.\n');
    put(g, '.claude/projects/-w-p/memory/build.md', '---\nname: build\ntype: user\n---\nRun make.\n');
    expect(scan(g, { CLAUDE_CODE_PROJECT_DIR_NAME: 'everything' }).c.map((x) => [x.title, x.suggestedScope]).sort()).toEqual([['build', 'project'], ['lang', 'global']]);
    put(g, '.claude/settings.json', '{ "env": { "CLAUDE_CODE_PROJECT_DIR_NAME": "everything" } }');
    expect(scan(g).c.find((x) => x.title === 'lang')?.suggestedScope).toBe('global');
    expect(scan(g, { CLAUDE_CODE_PROJECT_DIR_NAME: '../etc' }).out.shared).toEqual([`${g}/.claude/projects/everything/memory`]); // a bad name in the environment is ignored; settings still count
  });

  it('brings new notes from the shared folder in by itself, never a project’s', () => {
    const s = { memory: [] as MemoryRecord[], memoryTombstones: [] as string[] };
    const shared = { ...cand(memoryKey('claude-memory', undefined, '~/notes/claude-memory/tabs.md', SHARED_DIR), 'Use tabs.'), source: 'claude-memory' as const };
    const project = { ...cand(memoryKey('claude-memory', undefined, '~/.claude/projects/-w-p/memory/build.md'), 'Run make.', 'project'), source: 'claude-memory' as const };
    expect(syncUserMemory(s, [shared, project], ['local'])).toEqual({ added: 1, updated: 0, removed: 0 });
    expect(s.memory.map((m) => [m.body, m.scope])).toEqual([['Use tabs.', 'global']]);
  });
});

