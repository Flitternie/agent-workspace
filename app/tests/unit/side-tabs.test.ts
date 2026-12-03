import { describe, expect, it } from 'vitest';
import { fileKey, MAX_FILE_TABS, toolKey, withTab } from '../../src/renderer/preview-store';

describe('tabs in the side column', () => {
  it('adds a tab at the end, leaves an open one where it is, and drops the oldest file past the limit', () => {
    const a = fileKey('/r/a.ts');
    const changes = toolKey('changes');
    expect(withTab([changes], a)).toEqual([changes, a]);
    expect(withTab([changes, a], changes)).toEqual([changes, a]);
    const files = Array.from({ length: MAX_FILE_TABS }, (_, i) => fileKey(`/r/f${i}`));
    // Tools are never dropped for room; the oldest file is.
    expect(withTab([changes, ...files], fileKey('/r/new'))).toEqual([changes, ...files.slice(1), fileKey('/r/new')]);
  });
});
