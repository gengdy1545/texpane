import type { OutlineItem } from '@texpane/core';
import { panelMessages } from './panel-messages.js';
import type { PluginState } from './protocol.js';

export interface SidebarOption {
  value: string;
  label: string;
}

export interface OutlineNode {
  key: string;
  label: string;
  children?: OutlineNode[];
}

export const AUTO_MAIN_VALUE = '@auto';

/** Returns the basename of a POSIX-style relative path. */
function basename(file: string): string {
  const index = file.lastIndexOf('/');
  return index === -1 ? file : file.slice(index + 1);
}

/**
 * Pure model for the main-file selector. The first option selects automatic detection; the
 * remaining options are the actual candidate paths. Labels use basenames, falling back to
 * relative paths when multiple options share a basename, and the pinned path stays reachable.
 */
export function mainOptions(
  state: Pick<PluginState, 'mainFile' | 'mainFiles' | 'config'>,
  locale?: string
): SidebarOption[] {
  const messages = panelMessages(locale);
  const paths = new Set(state.mainFiles.map(candidate => candidate.file));
  // The worker limits the number of candidates sent to the sidebar.
  if (state.config.main) paths.add(state.config.main);
  if (state.mainFile) paths.add(state.mainFile);

  const counts = new Map<string, number>();
  for (const file of paths) {
    const base = basename(file);
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  const nameOf = (file: string) => {
    const base = basename(file);
    return (counts.get(base) ?? 0) > 1 ? file : base;
  };
  // Orca uses the selected option's label on the closed control. Keep it short
  // while still letting a user explicitly pin the currently detected file.
  const detected = state.config.main === null ? state.mainFile : null;
  return [
    { value: AUTO_MAIN_VALUE, label: detected ? nameOf(detected) : messages.autoDetect },
    ...Array.from(paths, file => ({
      value: file,
      label: detected === file ? messages.pinFile(nameOf(file)) : nameOf(file)
    }))
  ];
}

/**
 * Builds a nested outline tree from the flat document-order outline. Keys are the zero-based
 * indices into `items`, so callers can map nodes back to the source entries.
 */
export function outlineTree(items: readonly OutlineItem[]): OutlineNode[] {
  const roots: OutlineNode[] = [];
  const stack: Array<{ level: number; node: OutlineNode }> = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!;
    while (stack.length > 0 && stack[stack.length - 1]!.level >= item.level) stack.pop();
    const node: OutlineNode = { key: String(index), label: item.title };
    const parent = stack[stack.length - 1];
    if (parent) {
      if (!parent.node.children) parent.node.children = [];
      parent.node.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push({ level: item.level, node });
  }
  return roots;
}

/**
 * Finds the nearest heading at or before `line` in `file`, returning its outline key (the same
 * zero-based index used by `outlineTree`), or undefined when the file has no such heading.
 */
export function currentSection(items: readonly OutlineItem[], file: string, line: number): string | undefined {
  let bestIndex = -1;
  let bestLine = -Infinity;
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!;
    if (item.file !== file) continue;
    if (item.line > line) continue;
    if (bestIndex === -1 || item.line >= bestLine) {
      bestIndex = index;
      bestLine = item.line;
    }
  }
  return bestIndex === -1 ? undefined : String(bestIndex);
}
