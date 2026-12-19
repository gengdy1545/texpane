import * as vscode from 'vscode';
import {
  ALLOWED_SOURCE_EXTENSIONS,
  resolveAllowedProjectPath,
  type Diagnostic as CoreDiagnostic
} from '@texpane/core';

interface ProjectDiagnosticsEntry {
  generation: number;
  uris: Set<string>;
}

/**
 * Mirrors the active project's compile diagnostics into VS Code's Problems view.
 * Every update is generation-guarded so a slow path resolution can never overwrite newer
 * results, and every reported path is resolved by core's symlink-aware allowlist check.
 */
export class ProjectDiagnostics implements vscode.Disposable {
  private readonly entries = new Map<string, ProjectDiagnosticsEntry>();
  private disposed = false;

  constructor(private readonly collection: vscode.DiagnosticCollection) {}

  clear(projectKey: string): void {
    if (this.disposed) return;
    const previous = this.entries.get(projectKey);
    if (!previous) return;
    this.entries.set(projectKey, { generation: previous.generation + 1, uris: new Set() });
    for (const key of previous.uris) {
      try {
        this.collection.delete(vscode.Uri.parse(key));
      } catch {
        /* ignore invalid stale URI */
      }
    }
  }

  removeProject(projectKey: string): void {
    this.clear(projectKey);
    this.entries.delete(projectKey);
  }

  async update(
    projectKey: string,
    rootReal: string,
    folderUri: vscode.Uri,
    diagnostics: readonly CoreDiagnostic[],
    mainFile: string | null
  ): Promise<void> {
    if (this.disposed) return;
    const previous = this.entries.get(projectKey);
    const generation = (previous?.generation ?? 0) + 1;
    const nextEntry: ProjectDiagnosticsEntry = { generation, uris: previous?.uris ?? new Set() };
    this.entries.set(projectKey, nextEntry);

    const grouped = new Map<string, vscode.Diagnostic[]>();
    const resolvedUris = new Map<string, vscode.Uri>();

    for (const diag of diagnostics.slice(0, 300)) {
      if (!diag || typeof diag.message !== 'string') continue;
      const target = typeof diag.file === 'string' && diag.file.length > 0 ? diag.file : mainFile;
      if (!target) continue;
      let resolved;
      try {
        resolved = await resolveAllowedProjectPath(rootReal, target, {
          mustExist: true,
          extensions: ALLOWED_SOURCE_EXTENSIONS
        });
      } catch {
        continue;
      }
      if (this.disposed || this.entries.get(projectKey)?.generation !== generation) return;
      let uri: vscode.Uri;
      try {
        uri = vscode.Uri.joinPath(folderUri, ...resolved.rel.split('/'));
      } catch {
        continue;
      }
      const key = uri.toString();
      const lineIndex =
        typeof diag.line === 'number' && Number.isFinite(diag.line) && diag.line > 0
          ? Math.trunc(diag.line) - 1
          : 0;
      const rawColumn =
        typeof diag.column === 'number' && Number.isFinite(diag.column) && diag.column >= 0
          ? Math.trunc(diag.column)
          : 0;
      const severity =
        diag.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error;
      const range = new vscode.Range(lineIndex, rawColumn, lineIndex, rawColumn + 1);
      const item = new vscode.Diagnostic(range, diag.message, severity);
      item.source = 'TeXPane';
      const list = grouped.get(key);
      if (list) list.push(item);
      else {
        grouped.set(key, [item]);
        resolvedUris.set(key, uri);
      }
    }

    if (this.disposed || this.entries.get(projectKey)?.generation !== generation) return;

    // Apply atomically after all awaits: remove stale URIs, then replace current ones.
    for (const oldKey of nextEntry.uris) {
      if (!grouped.has(oldKey)) {
        try {
          this.collection.delete(vscode.Uri.parse(oldKey));
        } catch {
          /* ignore */
        }
      }
    }
    const nextUris = new Set<string>();
    for (const [key, list] of grouped) {
      const uri = resolvedUris.get(key);
      if (!uri) continue;
      this.collection.set(uri, list);
      nextUris.add(key);
    }
    nextEntry.uris = nextUris;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.entries.clear();
    this.collection.clear();
    this.collection.dispose();
  }
}

/** Converts a core diagnostic range to zero-based editor bounds (exported for tests). */
export function diagnosticRange(
  line: number | null,
  column: number | null
): { startLine: number; startColumn: number; endLine: number; endColumn: number } {
  const startLine = typeof line === 'number' && Number.isFinite(line) && line > 0 ? Math.trunc(line) - 1 : 0;
  const startColumn =
    typeof column === 'number' && Number.isFinite(column) && column >= 0 ? Math.trunc(column) : 0;
  return { startLine, startColumn, endLine: startLine, endColumn: startColumn + 1 };
}
