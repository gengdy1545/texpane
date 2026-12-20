import path from 'node:path';
import * as vscode from 'vscode';
import { isNestedRepositoryPath } from '@texpane/core';
import { discoverWorkspace } from '../../packages/core/src/workspace-discovery.js';
import { canonicalRootForFolder, projectKeyFor, relativeFromBase, sameWorkspaceUri } from './workspace.js';

export interface DesiredProject {
  key: string;
  hostKey: string;
  rootReal: string;
  folders: vscode.Uri[];
  nestedProjects: string[];
  name: string;
}

export interface ProjectChoice extends DesiredProject {
  workspace: string;
}

/** One live session per VS Code folder. Discovered sibling projects cost no watchers. */
export class ProjectCatalog {
  choices: ProjectChoice[] = [];
  private selected = new Map<string, string>();
  private discovered = new Map<string, string[]>();

  forDocument(uri: vscode.Uri | undefined): ProjectChoice | undefined {
    if (!uri) return;
    let found: ProjectChoice | undefined;
    for (const choice of this.choices) {
      if (found && found.rootReal.length >= choice.rootReal.length) continue;
      if (
        choice.folders.some(
          folder =>
            sameWorkspaceUri(folder, uri) &&
            (relativeFromBase(folder.fsPath, uri.fsPath) || relativeFromBase(choice.rootReal, uri.fsPath))
        )
      )
        found = choice;
    }
    return found;
  }

  select(item: ProjectChoice): void {
    this.selected.set(item.workspace, item.key);
  }

  async resolve(
    roots: Map<string, DesiredProject>,
    active: vscode.Uri | undefined,
    rescan: boolean
  ): Promise<Map<string, DesiredProject>> {
    const desired = new Map<string, DesiredProject>();
    const choices: ProjectChoice[] = [];
    const selected = new Map<string, string>();
    const discovered = new Map<string, string[]>();
    for (const root of roots.values()) {
      const excluded = [...roots.values()]
        .filter(child => child.hostKey === root.hostKey && child !== root)
        .map(child => relativeFromBase(root.rootReal, child.rootReal))
        .filter((rel): rel is string => !!rel);
      // Explicit nested VS Code folders own their entire subtree.
      const cached = !rescan && this.discovered.get(root.key);
      const projects = cached || (await discoverWorkspace(root.rootReal).catch(() => null))?.projects || [];
      discovered.set(root.key, projects);
      const dirs = projects.filter(dir => !excluded.some(rel => dir === rel || dir.startsWith(rel + '/')));
      if (!dirs.length) dirs.push('.');
      const candidates: ProjectChoice[] = dirs.map(dir => {
        const sub = dir !== '.';
        const rootReal = sub ? path.join(root.rootReal, dir) : root.rootReal;
        const folders = sub ? root.folders.map(uri => vscode.Uri.joinPath(uri, ...dir.split('/'))) : root.folders;
        const nestedProjects = [...excluded, ...dirs]
          .filter(d => d !== '.' && d !== dir && (!sub || d.startsWith(dir + '/')))
          .map(d => (sub ? d.slice(dir.length + 1) : d));
        return {
          workspace: root.key,
          hostKey: root.hostKey,
          key: projectKeyFor(root.hostKey, rootReal),
          rootReal,
          folders,
          nestedProjects,
          name: sub ? dir : root.name
        };
      });
      const previous = this.selected.get(root.key);
      const matching =
        active &&
        candidates
          .filter(c =>
            c.folders.some(
              folder => sameWorkspaceUri(folder, active) && relativeFromBase(folder.fsPath, active.fsPath)
            )
          )
          .sort((a, b) => b.rootReal.length - a.rootReal.length)[0];
      const current = candidates.find(c => c.key === previous) ?? matching ?? candidates[0]!;
      choices.push(...candidates);
      // Recheck after discovery, before the child gets its own root and consent.
      if (current.rootReal !== root.rootReal) {
        const relative = relativeFromBase(root.rootReal, current.rootReal);
        if (
          !relative ||
          isNestedRepositoryPath(root.rootReal, relative + '/main.tex') ||
          (await canonicalRootForFolder(current.folders[0]!).catch(() => null)) !== current.rootReal
        )
          continue;
      }
      desired.set(current.key, current);
      selected.set(root.key, current.key);
    }
    this.discovered = discovered;
    this.selected = selected;
    this.choices = choices;
    return desired;
  }
}
