import * as vscode from 'vscode';
import { relativeOutlineLevels, type OutlineItem } from '@texpane/core';
import { safeRelativeSourcePath } from './workspace.js';

export const OUTLINE_OPEN_COMMAND = 'texpane.openSource';

export interface OutlineTreeNode {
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
  for (const item of relativeOutlineLevels([...items])) {
    const node: OutlineTreeNode = {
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

/** Tree node argument passed to commands (project node carries a projectKey, section nodes a Uri). */
export interface OutlineProjectData {
  kind: 'project';
  projectKey: string;
  name: string;
  rootReal: string;
  folderUri: vscode.Uri;
  items: readonly OutlineItem[];
}

export interface OutlineSectionData {
  kind: 'section';
  projectKey: string;
  folderUri: vscode.Uri;
  node: OutlineTreeNode;
}

export type OutlineNodeData = OutlineProjectData | OutlineSectionData;

export class OutlineTreeProvider implements vscode.TreeDataProvider<OutlineNodeData>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<OutlineNodeData | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  private readonly projects = new Map<string, { name: string; items: readonly OutlineItem[] }>();
  private readonly trees = new Map<string, OutlineTreeNode[]>();
  private readonly folderUris = new Map<string, vscode.Uri>();

  setProject(projectKey: string, name: string, folderUri: vscode.Uri, items: readonly OutlineItem[]): void {
    this.projects.set(projectKey, { name, items });
    this.trees.set(projectKey, buildOutlineTree(items));
    this.folderUris.set(projectKey, folderUri);
    this.emitter.fire(undefined);
  }

  removeProject(projectKey: string): void {
    if (!this.projects.has(projectKey)) return;
    this.projects.delete(projectKey);
    this.trees.delete(projectKey);
    this.folderUris.delete(projectKey);
    this.emitter.fire(undefined);
  }

  refresh(): void {
    this.emitter.fire(undefined);
  }

  getChildren(element?: OutlineNodeData): OutlineNodeData[] {
    if (!element) {
      const keys = [...this.projects.keys()];
      if (keys.length === 1) {
        const key = keys[0]!;
        const folderUri = this.folderUris.get(key)!;
        return (this.trees.get(key) ?? []).map(node => ({
          kind: 'section',
          projectKey: key,
          folderUri,
          node
        }));
      }
      return keys
        .sort((a, b) => (this.projects.get(a)?.name ?? '').localeCompare(this.projects.get(b)?.name ?? ''))
        .map(key => ({
          kind: 'project',
          projectKey: key,
          name: this.projects.get(key)?.name ?? key,
          rootReal: key,
          folderUri: this.folderUris.get(key)!,
          items: this.projects.get(key)?.items ?? []
        }));
    }
    if (element.kind === 'project') {
      const tree = this.trees.get(element.projectKey) ?? [];
      return tree.map(node => ({
        kind: 'section',
        projectKey: element.projectKey,
        folderUri: element.folderUri,
        node
      }));
    }
    return element.node.children.map(node => ({
      kind: 'section',
      projectKey: element.projectKey,
      folderUri: element.folderUri,
      node
    }));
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
    const uri = outlineTargetUri(element.folderUri, element.node.file);
    const line = Number.isFinite(element.node.line) ? Math.max(1, Math.trunc(element.node.line)) : 1;
    item.tooltip = `${element.node.file}:${line}`;
    if (uri) {
      item.resourceUri = uri;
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
    this.trees.clear();
    this.folderUris.clear();
  }
}
