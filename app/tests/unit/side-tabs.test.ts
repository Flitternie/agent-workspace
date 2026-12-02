import { describe, expect, it } from 'vitest';
import { RECENT_MAX, withTab } from '../../src/renderer/preview-store';

describe('file tabs in the side column', () => {
  it('adds a file at the end (one already there moves to the end) and drops the oldest past the limit', () => {
    expect(withTab(['a', 'b'], 'c')).toEqual(['a', 'b', 'c']);
    expect(withTab(['a', 'b', 'c'], 'b')).toEqual(['a', 'c', 'b']);
    const full = Array.from({ length: RECENT_MAX }, (_, i) => `f${i}`);
    expect(withTab(full, 'new')).toEqual([...full.slice(1), 'new']);
  });
});
