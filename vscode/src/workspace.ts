import fs from 'node:fs/promises';
import path from 'node:path';
import type * as vscode from 'vscode';
import {
  ALLOWED_SOURCE_EXTENSIONS,
  hasAllowedExtension,
  isForbiddenRelativePath,
  normalizeRelativePath,
  resolveAllowedProjectPath,
  type ResolvedProjectPath
} from '@texpane/core';
import { sha256Short, type VscodeApi } from './types.js';

type UriShape = Pick<vscode.Uri, 'scheme' | 'authority' | 'fsPath' | 'path'>;

function normalizedAuthority(uri: Pick<vscode.Uri, 'authority'>): string {
  return typeof uri.authority === 'string' ? uri.authority : '';
}

/**
 * Only real extension-host file systems are supported: local `file` folders and
 * `vscode-remote` folders (including Remote SSH). Virtual file systems cannot be scanned or
 * compiled with host tools.
 */
export function isSupportedWorkspaceUri(uri: UriShape): boolean {
  if (!uri || typeof uri !== 'object') return false;
  if (typeof uri.fsPath !== 'string' || uri.fsPath.length === 0) return false;
  if (uri.fsPath.includes('\0')) return false;
  if (!path.isAbsolute(uri.fsPath)) return false;
  if (uri.scheme === 'file') return normalizedAuthority(uri).length === 0;
  if (uri.scheme === 'vscode-remote') return normalizedAuthority(uri).length > 0;
  return false;
}

/** Local and remote hosts never share project configuration or consent. */
export function workspaceHostKey(uri: Pick<vscode.Uri, 'scheme' | 'authority'>): string {
  if (uri.scheme === 'file') return 'local';
  return `${uri.scheme}://${normalizedAuthority(uri)}`;
}

export function projectKeyFor(hostKey: string, rootReal: string): string {
  return `${hostKey}\0${rootReal}`;
}

export function folderUriKey(uri: Pick<vscode.Uri, 'scheme' | 'authority' | 'path'>): string {
  const uriPath = typeof uri.path === 'string' ? uri.path : '';
  return `${uri.scheme}://${normalizedAuthority(uri)}${uriPath}`;
}

/** Canonical project root for a workspace folder on the workspace extension host. */
export async function canonicalRootForFolder(uri: UriShape): Promise<string> {
  if (!isSupportedWorkspaceUri(uri)) {
    throw new Error('Unsupported workspace folder');
  }
  const real = await fs.realpath(uri.fsPath);
  const stat = await fs.stat(real);
  if (!stat.isDirectory()) throw new Error('Workspace folder is not a directory');
  return real;
}

/** Build dirs and revisions live under extension storage, partitioned by host and outside the project. */
export function hostStateDir(globalStorageFsPath: string, hostKey: string): string {
  if (typeof globalStorageFsPath !== 'string' || !path.isAbsolute(globalStorageFsPath)) {
    throw new Error('Extension storage is unavailable');
  }
  return path.join(globalStorageFsPath, 'state', sha256Short(hostKey));
}

export function relativeFromBase(base: string, target: string): string | null {
  if (typeof base !== 'string' || typeof target !== 'string') return null;
  if (base.length === 0 || target.length === 0 || base.includes('\0') || target.includes('\0')) return null;
  const rel = path.relative(base, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

export function sameWorkspaceUri(a: UriShape, b: UriShape): boolean {
  return a.scheme === b.scheme && normalizedAuthority(a) === normalizedAuthority(b);
}

/** Pure grammar check for a project-relative source path. Never touches the file system. */
export function safeRelativeSourcePath(
  raw: unknown,
  extensions: readonly string[] = ALLOWED_SOURCE_EXTENSIONS
): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 1024) return null;
  let rel: string;
  try {
    rel = normalizeRelativePath(raw);
  } catch {
    return null;
  }
  if (isForbiddenRelativePath(rel)) return null;
  if (!hasAllowedExtension(rel, extensions)) return null;
  return rel;
}

/** Resolves a document URI to a validated canonical project-relative path inside `rootReal`. */
export async function projectRelativePathForDocument(
  rootReal: string,
  folderUri: UriShape,
  documentUri: UriShape,
  extensions: readonly string[] = ALLOWED_SOURCE_EXTENSIONS
): Promise<ResolvedProjectPath | null> {
  if (!isSupportedWorkspaceUri(folderUri)) return null;
  if (!sameWorkspaceUri(folderUri, documentUri)) return null;
  if (typeof documentUri.fsPath !== 'string' || !path.isAbsolute(documentUri.fsPath)) return null;
  if (documentUri.fsPath.includes('\0')) return null;
  const candidates = [
    relativeFromBase(folderUri.fsPath, documentUri.fsPath),
    relativeFromBase(rootReal, documentUri.fsPath)
  ].filter((value): value is string => value !== null);
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    try {
      return await resolveAllowedProjectPath(rootReal, candidate, { mustExist: true, extensions });
    } catch {
      /* try the next alias */
    }
  }
  return null;
}

/** Builds a workspace-scoped URI for a validated project-relative path. */
export function uriForRelative(folderUri: vscode.Uri, raw: string, UriClass: VscodeApi['Uri']): vscode.Uri | null {
  const rel = safeRelativeSourcePath(raw, ALLOWED_SOURCE_EXTENSIONS) ?? safeRelativePathAny(raw);
  if (!rel) return null;
  const segments = rel.split('/');
  try {
    return UriClass.joinPath(folderUri, ...segments);
  } catch {
    return null;
  }
}

function safeRelativePathAny(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 1024) return null;
  let rel: string;
  try {
    rel = normalizeRelativePath(raw);
  } catch {
    return null;
  }
  if (isForbiddenRelativePath(rel)) return null;
  return rel;
}
