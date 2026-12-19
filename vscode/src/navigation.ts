/** Conversion between VS Code zero-based positions and TeXPane SyncTeX positions. */

export interface EditorPosition {
  /** Zero-based line index. */
  line: number;
  /** Zero-based character offset. */
  character: number;
}

export interface DocumentLines {
  lineCount: number;
  lineAt(line: number): { text: string };
}

/**
 * Source -> SyncTeX: TeXPane uses one-based lines and zero-based columns. The offset is
 * applied once here and nowhere else.
 */
export function editorSyncPosition(position: { line?: unknown; character?: unknown }): {
  line: number;
  column: number;
} {
  const rawLine = typeof position?.line === 'number' && Number.isFinite(position.line) ? position.line : 0;
  const rawColumn =
    typeof position?.character === 'number' && Number.isFinite(position.character) ? position.character : 0;
  return {
    line: Math.max(1, Math.trunc(rawLine) + 1),
    column: Math.max(0, Math.trunc(rawColumn))
  };
}

/**
 * SyncTeX/reverse-sync -> editor: `line` is one-based and `column` is zero-based or null.
 * `line - 1` and `column ?? 0` are applied once, then clamped to the document bounds.
 */
export function editorPositionInDocument(
  document: DocumentLines,
  line: number,
  column: number | null | undefined
): EditorPosition {
  const lineCount = Math.max(1, Math.trunc(Number.isFinite(document.lineCount) ? document.lineCount : 1));
  const rawLine = Number.isFinite(line) ? Math.trunc(line) : 1;
  const lineIndex = Math.min(lineCount - 1, Math.max(0, rawLine - 1));
  const text = document.lineAt(lineIndex)?.text ?? '';
  const rawColumn = column == null || !Number.isFinite(column) ? 0 : Math.trunc(column);
  const character = Math.min(text.length, Math.max(0, rawColumn));
  return { line: lineIndex, character };
}
