import type { TexEditor } from '@texpane/editor';
import { parseWordEvents } from '../../../packages/core/src/word-parser.js';
import { addStats, emptyStats, type WordStats } from '../../../packages/core/src/word-count-types.js';

// A selection may contain unsaved text. Keep it inside the isolated document frame.
export function selectionInfo(editor: Pick<TexEditor, 'getSelectionRange' | 'getSelectedText'>): {
  selection: WordStats | null;
  selectionTooLarge: boolean;
} {
  const { from, to } = editor.getSelectionRange();
  const selectionTooLarge = to - from > 128 * 1024;
  if (from === to || selectionTooLarge) return { selection: null, selectionTooLarge };
  const selection = emptyStats();
  for (const event of parseWordEvents(editor.getSelectedText(), { fragment: true })) {
    if (event.kind === 'stats') addStats(selection, event.stats);
  }
  return { selection, selectionTooLarge: false };
}
