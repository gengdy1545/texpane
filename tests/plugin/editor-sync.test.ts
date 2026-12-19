import { describe, expect, it } from 'vitest';
import { decodeDocument, encodeDocument, mergeLatexText } from '../../plugin/src/editor/sync.js';

describe('custom editor document sync', () => {
  it('decodes and encodes text documents', () => {
    expect(decodeDocument({ kind: 'text', text: 'abc' })).toBe('abc');
    expect(decodeDocument({ kind: 'bytes' })).toBe('');
    expect(encodeDocument('x')).toEqual({ kind: 'text', text: 'x' });
  });

  it('takes the changed side when only one side changed', () => {
    const base = 'a\nb\nc\n';
    expect(mergeLatexText(base, 'a\nB\nc\n', base)).toBe('a\nB\nc\n');
    expect(mergeLatexText(base, base, 'a\nb\nC\n')).toBe('a\nb\nC\n');
    expect(mergeLatexText(base, 'a\nb\nc\nd\n', 'a\nb\nc\nd\n')).toBe('a\nb\nc\nd\n');
  });

  it('combines non-overlapping external and local edits', () => {
    const base = '\\section{One}\nline2\nline3\nline4\nline5\n';
    const outside = '\\section{One}\nline2\nline3\nline4\nline5-external\n';
    const mine = '\\section{Uno}\nline2\nline3\nline4\nline5\n';
    expect(mergeLatexText(base, outside, mine)).toBe('\\section{Uno}\nline2\nline3\nline4\nline5-external\n');
  });

  it('combines an insertion with a distant replacement', () => {
    const base = 'a\nb\nc\nd\n';
    const outside = 'a\nnew\nb\nc\nd\n';
    const mine = 'a\nb\nc\nD\n';
    expect(mergeLatexText(base, outside, mine)).toBe('a\nnew\nb\nc\nD\n');
  });

  it('keeps explicit conflict markers for overlapping edits', () => {
    const base = '\\section{Old}\nbody\n';
    const outside = '\\section{External}\nbody\n';
    const mine = '\\section{Local}\nbody\n';
    const merged = mergeLatexText(base, outside, mine);
    expect(merged).toContain('<<<<<<< LOCAL');
    expect(merged).toContain('=======');
    expect(merged).toContain('>>>>>>> DISK');
    expect(merged).toContain('\\section{Local}');
    expect(merged).toContain('\\section{External}');
    expect(merged).toContain('body');
  });

  it('handles edits at EOF without trailing newline', () => {
    const base = 'a\nb';
    expect(mergeLatexText(base, 'a\nb\nc', base)).toBe('a\nb\nc');
    expect(mergeLatexText(base, base, 'a\nB')).toBe('a\nB');
  });
});
