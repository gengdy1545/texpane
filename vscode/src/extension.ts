import * as vscode from 'vscode';
import { HostController } from './host.js';
import { TexPanePreview } from './preview.js';

let controller: HostController | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  if (controller) return;
  const instance = new HostController(context, {
    createPreview: (extensionUri, session, onSource) => new TexPanePreview(extensionUri, session, onSource)
  });
  controller = instance;
  context.subscriptions.push({
    dispose: () => {
      void instance.dispose();
    }
  });
  await instance.start();
}

export async function deactivate(): Promise<void> {
  const instance = controller;
  controller = undefined;
  if (instance) await instance.dispose();
}
