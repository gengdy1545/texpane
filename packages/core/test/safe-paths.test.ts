import { describe, expect, it } from 'vitest';
import {
  MAX_RELATIVE_PATH_LENGTH,
  MAX_SEGMENT_BYTES,
  isSafePathSegment,
  isSafeRelativePath
} from '../src/safe-paths.js';

describe('safe workspace path filters', () => {
  it('accepts canonical bounded segments and rejects unsafe names', () => {
    expect(isSafePathSegment('paper')).toBe(true);
    expect(isSafePathSegment('a'.repeat(MAX_SEGMENT_BYTES))).toBe(true);
    expect(isSafePathSegment('é'.repeat(127))).toBe(true);
    expect(isSafePathSegment('é'.repeat(128))).toBe(false);
    expect(isSafePathSegment('a'.repeat(MAX_SEGMENT_BYTES + 1))).toBe(false);
    const unsafe = [
      '',
      '.',
      '..',
      'a/b',
      'a\\b',
      'bad\nname',
      'bad\rname',
      'bad\tname',
      'bad\u0000name',
      'bad\u0001name',
      'bad\u007fname'
    ];
    for (const bad of unsafe) {
      expect(isSafePathSegment(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('accepts bounded relative paths and rejects deeply nested or oversized ones', () => {
    expect(isSafeRelativePath('a/b/c.tex')).toBe(true);
    const exact = ['a'.repeat(255), 'a'.repeat(255), 'a'.repeat(255), 'a'.repeat(254), 'a'].join('/');
    expect(exact.length).toBe(MAX_RELATIVE_PATH_LENGTH);
    expect(isSafeRelativePath(exact)).toBe(true);
    expect(isSafeRelativePath(exact + 'a')).toBe(false);
    const deep = Array.from({ length: 65 }, (_, index) => `d${index}`).join('/');
    expect(isSafeRelativePath(deep)).toBe(false);
    expect(isSafeRelativePath(Array.from({ length: 64 }, (_, index) => `d${index}`).join('/'))).toBe(true);
    const unsafe = ['', 'a//b', 'a/./b', 'a/../b', 'a/b\nc', 'a\\b/c', `${'a'.repeat(255)}/${'b'.repeat(800)}`];
    for (const bad of unsafe) {
      expect(isSafeRelativePath(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});
