import { parseWordEvents } from './word-parser.js';
import { addStats, emptyStats, type WordStats } from './word-count-types.js';

export const MAX_SELECTION_LENGTH = 128 * 1024;

// A selection may contain unsaved text. Read it only for a bounded range and return aggregate statistics.
export function selectionInfo(editor: {
  getSelectionRange(): { from: number; to: number };
  getSelectedText(): string;
}): {
  selection: WordStats | null;
  selectionTooLarge: boolean;
} {
  const { from, to } = editor.getSelectionRange();
  const selectionTooLarge = to - from > MAX_SELECTION_LENGTH;
  if (from === to || selectionTooLarge) return { selection: null, selectionTooLarge };
  const selection = emptyStats();
  for (const event of parseWordEvents(editor.getSelectedText(), { fragment: true })) {
    if (event.kind === 'stats') addStats(selection, event.stats);
  }
  return { selection, selectionTooLarge: false };
}
