import * as vscode from 'vscode';
import type { Engine, ProjectState } from '@texpane/core';
import type { HostMessages } from './localization.js';
import type { ProjectEntry } from './project.js';
import { safeRelativeSourcePath } from './workspace.js';

export const SIDEBAR_ACTION = 'texpane.sidebarAction';
type ProjectAction = 'main' | 'engine' | 'mode';

export type Row = vscode.TreeItem & { children?: () => Row[] };

export function row(
  id: string,
  label: string,
  description?: string,
  icon?: string,
  command?: string,
  args?: unknown[]
): Row {
  const item: Row = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
  item.id = id;
  item.description = description;
  if (icon) item.iconPath = new vscode.ThemeIcon(icon);
  if (command) item.command = { command, title: label, arguments: args };
  return item;
}

export function group(id: string, label: string, children: () => Row[]): Row {
  const item = row(id, label);
  item.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
  item.children = children;
  return item;
}

/** A native tree keeps its expansion state across updates through stable item ids. */
export class SidebarTree implements vscode.TreeDataProvider<Row>, vscode.Disposable {
  private readonly changes = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changes.event;
  readonly view: vscode.TreeView<Row>;
  private rows: Row[] = [];
  constructor(id: string) {
    this.view = vscode.window.createTreeView(id, {
      treeDataProvider: this,
      showCollapseAll: false,
      manageCheckboxStateManually: true
    });
  }
  replace(rows: Row[]): void {
    this.rows = rows;
    this.changes.fire();
  }
  getTreeItem(item: Row): vscode.TreeItem {
    return item;
  }
  getChildren(item?: Row): Row[] {
    return item ? (item.children?.() ?? []) : this.rows;
  }
  dispose(): void {
    this.view.dispose();
    this.changes.dispose();
  }
}

export const ENGINE_LABELS: Record<Engine, string> = {
  pdflatex: 'pdfLaTeX',
  xelatex: 'XeLaTeX',
  lualatex: 'LuaLaTeX'
};

export function modeLabel(mode: ProjectState['config']['compileMode'], m: HostMessages): string {
  return mode === 'on-save' ? m.compileModeOnSave : mode === 'auto' ? m.compileModeAuto : m.compileModeManual;
}

export function projectRows(entry: ProjectEntry, state: ProjectState, m: HostMessages): Row[] {
  const t = m.sidebar;
  const action = (id: ProjectAction, setting: string, value: string, icon: string) => {
    const item = row(id, value, setting, icon, SIDEBAR_ACTION, [entry.key, id]);
    item.contextValue = 'texpane.' + id;
    return item;
  };
  const toggle = row('toggle', m.enableCompilationButton);
  toggle.checkboxState = state.trusted
    ? vscode.TreeItemCheckboxState.Checked
    : vscode.TreeItemCheckboxState.Unchecked;
  toggle.tooltip = entry.rootReal;
  return [
    toggle,
    action('main', t.mainFile, state.mainFile ?? m.autoDetectMain, 'file-code'),
    action('engine', t.engine, ENGINE_LABELS[state.config.engine], 'package'),
    action('mode', t.compileMode, modeLabel(state.config.compileMode, m), 'clock')
  ];
}

export function diagnosticRows(entry: ProjectEntry, state: ProjectState, m: HostMessages): Row[] {
  if (!state.trusted) return [];
  const c = state.compile;
  const rows = c.diagnostics.slice(0, 300).map((diagnostic, index) => {
    const file = safeRelativeSourcePath(diagnostic.file || c.mainFile || state.mainFile);
    const item = row(
      'issue-' + index,
      diagnostic.message.replace(/[\r\n]+/g, ' '),
      file ? file + (diagnostic.line ? ':' + diagnostic.line : '') : undefined,
      diagnostic.severity,
      file ? SIDEBAR_ACTION : undefined,
      [entry.key, 'diagnostic', index, c.runCount]
    );
    item.tooltip = diagnostic.message;
    return item;
  });
  if (c.status === 'error' && !c.diagnostics.some(d => d.severity === 'error')) {
    rows.unshift(row('error', c.errorSummary || m.compileFailed, undefined, 'error', 'texpane.showLog'));
  }
  return rows;
}
