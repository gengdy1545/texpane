import type { OutlineItem, ProjectSelection } from '@texpane/core';
import type { PanelMessages } from './panel-messages.js';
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

export const ROOT_DIRECTORY = '.';

/** Worker error codes meaning the selected project changed or is missing since the panel last read it. */
export function isSelectionChangeError(error: unknown): boolean {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : null;
  return code === 'stale_selection' || code === 'stale_generation' || code === 'no_project';
}

/** Returns the basename of a POSIX-style relative path. */
function basename(file: string): string {
  const index = file.lastIndexOf('/');
  return index === -1 ? file : file.slice(index + 1);
}

/**
 * Real main-file paths for the selected project, in detection order. The effective main file is
 * kept reachable when it is not a ranked candidate; a stale configured path is never offered.
 * Labels are basenames, or the relative path when two files share a basename.
 */
export function mainOptions(state: Pick<PluginState, 'mainFile' | 'mainFiles'>): SidebarOption[] {
  const paths = new Set(state.mainFiles.map(candidate => candidate.file));
  if (state.mainFile) paths.add(state.mainFile);
  const counts = new Map<string, number>();
  for (const file of paths) counts.set(basename(file), (counts.get(basename(file)) ?? 0) + 1);
  return Array.from(paths, file => ({
    value: file,
    label: (counts.get(basename(file)) ?? 0) > 1 ? file : basename(file)
  }));
}

// Neither command is a valid .tex filename. Never pass a command through as a config value.
export const BROWSE_MAIN = 'browse';
export const RESTORE_MAIN = 'automatic';

export function mainMenu(
  state: Pick<PluginState, 'mainFile' | 'mainFiles' | 'config'>,
  messages: Pick<PanelMessages, 'mainBrowse' | 'mainRestore'>
): SidebarOption[] {
  const options = mainOptions(state);
  options.push({ value: BROWSE_MAIN, label: messages.mainBrowse });
  if (state.config.main) options.push({ value: RESTORE_MAIN, label: messages.mainRestore });
  return options;
}

interface MainFileNode {
  key: string;
  label: string;
  icon: 'file-text' | 'folder';
  children?: MainFileNode[];
}

/** A single worker page. Keep deep paths legible by folding excess levels into the folder label. */
export function mainFileTree(files: readonly string[]): MainFileNode[] {
  const items: MainFileNode[] = [];
  const folders = new Map<string, MainFileNode[]>();
  for (const file of new Set(files)) {
    const parts = file.split('/');
    const name = parts.pop()!;
    const labels = parts.length > 3 ? [...parts.slice(0, 2), parts.slice(2).join('/')] : parts;
    let parent = items;
    let key = '';
    for (const label of labels) {
      key += label + '/';
      let children = folders.get(key);
      if (!children) {
        children = [];
        folders.set(key, children);
        parent.push({ key, label, icon: 'folder', children });
      }
      parent = children;
    }
    parent.push({ key: file, label: name, icon: 'file-text' });
  }
  return items;
}

function compareDirectory(a: string, b: string): number {
  if (a === b) return 0;
  if (a === ROOT_DIRECTORY) return -1;
  if (b === ROOT_DIRECTORY) return 1;
  return a.localeCompare(b);
}

/**
 * Display label of a workspace-relative directory. The root is localized; a real folder that would
 * read exactly like the localized root keeps a leading `./` so every label stays unique.
 */
export function directoryLabel(directory: string, messages: Pick<PanelMessages, 'workspaceRoot'>): string {
  if (directory === ROOT_DIRECTORY) return messages.workspaceRoot;
  return directory === messages.workspaceRoot ? `./${directory}` : directory;
}

/** Every directory the user can currently pick as the project: detected ones plus the selection. */
function projectDirectories(selection: ProjectSelection): string[] {
  const all = new Set(selection.projects);
  if (selection.directory !== null) all.add(selection.directory);
  return [...all].sort(compareDirectory);
}

/**
 * An editor cursor event belongs to the panel only for the exact workspace and the project
 * generation currently selected; anything else is a leftover from another project.
 */
export function acceptsEditorLocation(
  event: { workspaceId: string; generation?: unknown },
  workspaceId: string | null,
  selectedGeneration: number | null
): boolean {
  return (
    workspaceId !== null &&
    selectedGeneration !== null &&
    event.workspaceId === workspaceId &&
    event.generation === selectedGeneration
  );
}

export type ProjectView =
  /** No switcher is needed for one selected project, even when nested. */
  | { kind: 'hidden' }
  /** Several projects. `value` is empty while none is selected. */
  | { kind: 'select'; options: SidebarOption[]; value: string }
  /** Nothing detected and nothing selected. */
  | { kind: 'empty' };

/** Pure model for the project row shown above the project controls. */
export function projectView(
  selection: ProjectSelection,
  messages: Pick<PanelMessages, 'workspaceRoot'>
): ProjectView {
  const directories = projectDirectories(selection);
  if (directories.length === 0) return { kind: 'empty' };
  const { directory } = selection;
  if (directories.length === 1 && directory !== null) return { kind: 'hidden' };
  return {
    kind: 'select',
    options: directories.map(value => ({ value, label: directoryLabel(value, messages) })),
    value: directory ?? ''
  };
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
