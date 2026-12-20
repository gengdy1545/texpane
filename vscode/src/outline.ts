import * as vscode from 'vscode';
import { relativeOutlineLevels, type OutlineItem } from '@texpane/core';
import { safeRelativeSourcePath } from './workspace.js';

export const OUTLINE_OPEN_COMMAND = 'texpane.openSource';

export interface OutlineTreeNode {
  index: number;
  title: string;
  file: string;
  /** One-based line reported by core's outline parser. */
  line: number;
  indent: number;
  children: OutlineTreeNode[];
}

/** Builds a nested section tree from core's flat outline using relative heading levels. */
export function buildOutlineTree(items: readonly OutlineItem[]): OutlineTreeNode[] {
  const roots: OutlineTreeNode[] = [];
  const stack: OutlineTreeNode[] = [];
  for (const [index, item] of relativeOutlineLevels([...items]).entries()) {
    const node: OutlineTreeNode = {
      index,
      title: item.title,
      file: item.file,
      line: item.line,
      indent: item.indent,
      children: []
    };
    while (stack.length > 0 && stack[stack.length - 1]!.indent >= node.indent) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack.push(node);
  }
  return roots;
}

/** Validates an outline target before handing it to VS Code's opener. */
export function outlineTargetUri(folderUri: vscode.Uri, rawFile: unknown): vscode.Uri | null {
  const rel = safeRelativeSourcePath(rawFile, ['.tex']);
  if (!rel) return null;
  try {
    return vscode.Uri.joinPath(folderUri, ...rel.split('/'));
  } catch {
    return null;
  }
}

interface OutlineProjectData {
  kind: 'project';
  projectKey: string;
  name: string;
  folderUri: vscode.Uri;
  items: readonly OutlineItem[];
  roots: OutlineTreeNode[];
  rows: OutlineSectionData[];
}

interface OutlineSectionData {
  kind: 'section';
  projectKey: string;
  folderUri: vscode.Uri;
  node: OutlineTreeNode;
  parent?: OutlineSectionData;
  selectionVersion?: number;
}

type OutlineNodeData = OutlineProjectData | OutlineSectionData;

export class OutlineTreeProvider implements vscode.TreeDataProvider<OutlineNodeData>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<OutlineNodeData | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly projects = new Map<string, OutlineProjectData>();
  private readonly view: vscode.TreeView<OutlineNodeData>;
  private readonly visibility: vscode.Disposable;
  private activeKey?: string;
  private cursor?: { file: string; line: number };
  private highlighted?: OutlineSectionData;

  constructor(id: string) {
    this.view = vscode.window.createTreeView(id, { treeDataProvider: this });
    this.visibility = this.view.onDidChangeVisibility(({ visible }) => {
      if (visible) this.revealHeading();
    });
  }

  setActiveProject(key: string | undefined): void {
    if (this.activeKey === key) return;
    this.activeKey = key;
    this.cursor = undefined;
    this.highlighted = undefined;
    this.emitter.fire(undefined);
  }

  setCursor(key: string, file: string, line: number): void {
    if (key !== this.activeKey || (this.cursor?.file === file && this.cursor.line === line)) return;
    this.cursor = { file, line };
    this.updateHeading();
  }

  private updateHeading(): void {
    if (!this.cursor || !this.activeKey) return;
    const { file, line } = this.cursor;
    let next: OutlineSectionData | undefined;
    for (const row of this.projects.get(this.activeKey)?.rows ?? []) {
      if (row.node.file === file && row.node.line <= line && (!next || next.node.line <= row.node.line))
        next = row;
    }
    if (next === this.highlighted) return;
    if (!next && this.highlighted) {
      // The tree selection is read-only. Retire only the previous selection's
      // id when entering a preamble or a source file without headings.
      const previous = this.highlighted;
      previous.selectionVersion = (previous.selectionVersion ?? 0) + 1;
      this.emitter.fire(previous.parent);
    }
    this.highlighted = next;
    this.revealHeading();
  }

  private revealHeading(): void {
    const row = this.highlighted;
    // reveal() opens hidden views, so only follow the cursor in a visible outline.
    if (!row || !this.view.visible || this.view.selection[0] === row) return;
    void this.view.reveal(row, { select: true, focus: false, expand: false }).then(undefined, () => {
      // A project switch can dispose a row before VS Code resolves its parents.
    });
  }

  setProject(projectKey: string, name: string, folderUri: vscode.Uri, items: readonly OutlineItem[]): void {
    const prev = this.projects.get(projectKey);
    if (
      prev &&
      prev.name === name &&
      prev.folderUri === folderUri &&
      prev.items.length === items.length &&
      prev.items.every((o, i) => {
        const b = items[i]!;
        return o.file === b.file && o.line === b.line && o.level === b.level && o.title === b.title;
      })
    )
      return;

    // Keep each row stable, including descendants never expanded by the user.
    const roots = buildOutlineTree(items);
    const rows: OutlineSectionData[] = [];
    const index = (nodes: OutlineTreeNode[], parent?: OutlineSectionData) => {
      for (const node of nodes) {
        const row: OutlineSectionData = { kind: 'section', projectKey, folderUri, node, parent };
        rows[node.index] = row;
        if (node.children.length) index(node.children, row);
      }
    };
    index(roots);
    this.projects.set(projectKey, { kind: 'project', projectKey, name, folderUri, items, roots, rows });
    if (!this.activeKey || projectKey === this.activeKey) {
      this.emitter.fire(undefined);
      this.updateHeading();
    }
  }

  removeProject(projectKey: string): void {
    if (!this.projects.delete(projectKey)) return;
    if (this.activeKey === projectKey) this.highlighted = undefined;
    if (!this.activeKey || this.activeKey === projectKey) this.emitter.fire(undefined);
  }

  getParent(element: OutlineNodeData): OutlineNodeData | undefined {
    if (element.kind === 'project') return undefined;
    return (
      element.parent ??
      (!this.activeKey && this.projects.size > 1 ? this.projects.get(element.projectKey) : undefined)
    );
  }

  getChildren(element?: OutlineNodeData): OutlineNodeData[] {
    if (!element && !this.activeKey && this.projects.size > 1)
      return [...this.projects.values()].sort((a, b) => a.name.localeCompare(b.name));
    const key = element?.projectKey ?? this.activeKey;
    const project = key ? this.projects.get(key) : this.projects.values().next().value;
    if (!project) return [];
    const nodes = element?.kind === 'section' ? element.node.children : project.roots;
    return nodes.map(node => project.rows[node.index]!);
  }

  getTreeItem(element: OutlineNodeData): vscode.TreeItem {
    if (element.kind === 'project') {
      const item = new vscode.TreeItem(element.name, vscode.TreeItemCollapsibleState.Expanded);
      item.contextValue = 'texpaneProject';
      return item;
    }
    const hasChildren = element.node.children.length > 0;
    const item = new vscode.TreeItem(
      element.node.title,
      hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None
    );
    item.id = JSON.stringify([element.projectKey, element.node.index, element.selectionVersion ?? 0]);
    const uri = outlineTargetUri(element.folderUri, element.node.file);
    const line = Number.isFinite(element.node.line) ? Math.max(1, Math.trunc(element.node.line)) : 1;
    item.tooltip = `${element.node.file}:${line}`;
    if (uri) {
      item.command = {
        command: OUTLINE_OPEN_COMMAND,
        title: element.node.title,
        arguments: [
          {
            projectKey: element.projectKey,
            file: element.node.file,
            line
          }
        ]
      };
    }
    return item;
  }

  dispose(): void {
    this.emitter.dispose();
    this.projects.clear();
    this.visibility.dispose();
    this.view.dispose();
  }
}
