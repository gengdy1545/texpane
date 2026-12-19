import type { ProjectSelection } from '@texpane/core';

/** Stable identity of the selected project generation; null when unavailable. */
export function selectionIdentity(selection: ProjectSelection | null | undefined): string | null {
  if (!selection || typeof selection !== 'object') return null;
  if (!Number.isSafeInteger(selection.generation) || selection.generation <= 0) return null;
  const directory = selection.directory;
  if (directory !== null && typeof directory !== 'string') return null;
  return `${selection.generation}\u0000${directory ?? ''}`;
}

/** True when a project is selected and project actions are allowed. */
export function selectionHasProject(selection: ProjectSelection | null | undefined): boolean {
  return Boolean(selection && typeof selection === 'object' && selection.directory !== null);
}

/** True when a known binding identity was replaced by a different selection. */
export function selectionChanged(
  previousKey: string | null,
  selection: ProjectSelection | null | undefined
): boolean {
  const nextKey = selectionIdentity(selection);
  return previousKey !== null && nextKey !== null && nextKey !== previousKey;
}
