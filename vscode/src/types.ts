import crypto from 'node:crypto';
import type * as vscode from 'vscode';
import type { ProjectSession } from '@texpane/core';

export type VscodeApi = typeof import('vscode');

/** Minimal preview surface implemented by vscode/src/preview.ts. */
export interface PreviewLike {
  show(): Promise<void>;
  forward(file: string, line: number, column: number): Promise<void>;
  dispose(): void;
}

export type PreviewFactory = (
  extensionUri: vscode.Uri,
  session: ProjectSession,
  onSource: (file: string, line: number, column: number | null) => Promise<void>
) => PreviewLike;

export function sha256Short(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 16);
}
