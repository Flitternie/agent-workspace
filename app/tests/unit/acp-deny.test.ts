import { describe, expect, it } from 'vitest';
import { deniedPath } from '../../src/main/providers/acp';

describe('files a research agent on an ACP CLI may not write', () => {
  const globs = ['**/.research/**', '~/.claude/projects/**/memory/**', '~/.claude/**/CLAUDE.md', '~/.codex/**', '~/.gemini/**'];
  it('the research’s own files, wherever its folder is, and the CLIs’ memory in any home folder', () => {
    expect(deniedPath('/srv/p/trace/.research/research.json', globs, '/srv/p/trace')).toBe(true);
    expect(deniedPath('.research/notes/a.md', globs, '/srv/p/trace')).toBe(true);
    expect(deniedPath('/home/lynie/.gemini/GEMINI.md', globs, '/srv/p')).toBe(true);
    expect(deniedPath('/Users/me/.claude/projects/-x/memory/MEMORY.md', globs, '/srv/p')).toBe(true);
    expect(deniedPath('~/.codex/AGENTS.md', globs, '/srv/p')).toBe(true);
    expect(deniedPath('/home/lynie/.claude/CLAUDE.md', globs, '/srv/p')).toBe(true);
  });
  it('the work itself is not', () => {
    expect(deniedPath('src/main.ts', globs, '/srv/p/trace')).toBe(false);
    expect(deniedPath('/mnt/sdd2/lynie/trace-tmp/out.json', globs, '/srv/p/trace')).toBe(false);
    expect(deniedPath('/srv/p/trace/research/notes.md', globs, '/srv/p/trace')).toBe(false);
    expect(deniedPath('/home/lynie/.claude/settings.json', globs, '/srv/p')).toBe(false);
  });
});
