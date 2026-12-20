/**
 * VS Code entry point for the TeXPane PDF preview. Owns the webview panel, secure HTML and
 * webview resource URIs; all host logic lives in the vscode-free `PreviewController`.
 */
import crypto from 'node:crypto';
import * as vscode from 'vscode';
import type { ProjectSession } from '@texpane/core';
import { PreviewController, type PreviewSession, type PreviewUi } from './preview-controller.js';
import { buildPreviewHtml } from './preview-html.js';
import { resolveUiLocale } from '../../packages/editor/src/locale.js';
import { previewTranslator } from './preview-i18n.js';

const PREVIEW_VIEW_TYPE = 'texpane.preview';

export class TexPanePreview implements vscode.Disposable {
  private readonly controller: PreviewController;

  constructor(
    extensionUri: vscode.Uri,
    session: ProjectSession,
    onSource: (file: string, line: number, column: number | null) => Promise<void>
  ) {
    const distUri = vscode.Uri.joinPath(extensionUri, 'dist');
    const locale = resolveUiLocale(vscode.env.language);
    const t = previewTranslator(locale);

    const adapted: PreviewSession = {
      getPdfInfo: () => session.getPdfInfo(),
      compile: () => session.enqueueCompile('manual'),
      stop: () => session.stopCompile(),
      getState: () => {
        const state = session.getState();
        return {
          compile: {
            status: state.compile.status,
            running: state.compile.running,
            queued: state.compile.queued
          },
          mainFile: state.mainFile,
          trusted: state.trusted
        };
      },
      readRevisionRange: (rev, offset, length) => session.readRevisionRange(rev, offset, length),
      forwardSync: (file, line, column) => session.forwardSync(file, line, column),
      reverseSync: (page, x, y) => session.reverseSync(page, x, y),
      subscribeState: listener => session.on('state', () => listener())
    };

    const createUi = (): PreviewUi => {
      const title = t('TeXPane PDF preview');
      const panel = vscode.window.createWebviewPanel(
        PREVIEW_VIEW_TYPE,
        title,
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
        {
          enableScripts: true,
          enableForms: false,
          enableCommandUris: false,
          retainContextWhenHidden: false,
          localResourceRoots: [distUri]
        }
      );
      const nonce = crypto.randomBytes(16).toString('base64');
      panel.webview.html = buildPreviewHtml({
        cspSource: panel.webview.cspSource,
        nonce,
        assetsUri: panel.webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'pdf-assets.js')).toString(),
        scriptUri: panel.webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'preview.js')).toString(),
        styleUri: panel.webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'preview.css')).toString(),
        locale,
        title
      });
      const disposables: vscode.Disposable[] = [];
      const ui: PreviewUi = {
        get visible() {
          return panel.visible;
        },
        postMessage: message => Promise.resolve(panel.webview.postMessage(message)),
        reveal: preserveFocus => panel.reveal(undefined, preserveFocus === true),
        dispose: () => {
          for (const disposable of disposables.splice(0)) {
            try {
              disposable.dispose();
            } catch {
              /* ignore */
            }
          }
          panel.dispose();
        },
        onMessage: listener => {
          const disposable = panel.webview.onDidReceiveMessage(raw => listener(raw));
          disposables.push(disposable);
          return () => disposable.dispose();
        },
        onVisibilityChange: listener => {
          const disposable = panel.onDidChangeViewState(event => listener(event.webviewPanel.visible));
          disposables.push(disposable);
          return () => disposable.dispose();
        },
        onDispose: listener => {
          const disposable = panel.onDidDispose(() => listener());
          disposables.push(disposable);
          return () => disposable.dispose();
        }
      };
      return ui;
    };

    this.controller = new PreviewController(adapted, onSource, createUi, { locale });
  }

  show(): Promise<void> {
    return this.controller.show();
  }

  forward(file: string, line: number, column: number): Promise<void> {
    return this.controller.forward(file, line, column);
  }

  dispose(): void {
    this.controller.dispose();
  }
}
