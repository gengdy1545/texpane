import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface VscodeFixture {
  root: string;
  cleanup(): Promise<void>;
}

export function runFixtureScript(
  fixture: VscodeFixture,
  script: string,
  args: string[] = [],
  options: { env?: NodeJS.ProcessEnv; umask?: string } = {}
): { status: number | null; stdout: string; stderr: string; output: string } {
  const scriptPath = path.join(fixture.root, 'scripts', script);
  const result = options.umask
    ? spawnSync(
        '/bin/sh',
        ['-c', 'umask "$1"; shift 1; exec "$@"', 'sh', options.umask, process.execPath, scriptPath, ...args],
        {
          cwd: fixture.root,
          encoding: 'utf8',
          env: { ...process.env, ...options.env }
        }
      )
    : spawnSync(process.execPath, [scriptPath, ...args], {
        cwd: fixture.root,
        encoding: 'utf8',
        env: { ...process.env, ...options.env }
      });
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  return { status: result.status, stdout, stderr, output: stdout + stderr };
}

export async function createVscodeFixture(options: { pdfCsp?: 'valid' | 'changed' } = {}): Promise<VscodeFixture> {
  const local = path.join(repoRoot, '.local');
  await mkdir(local, { recursive: true });
  const root = await mkdtemp(path.join(local, 'vscode-package-'));
  try {
    await mkdir(path.join(root, 'scripts'), { recursive: true });
    for (const name of await readdir(path.join(repoRoot, 'scripts'))) {
      if (name.endsWith('.mjs')) {
        await cp(path.join(repoRoot, 'scripts', name), path.join(root, 'scripts', name));
      }
    }
    await cp(path.join(repoRoot, 'package.json'), path.join(root, 'package.json'));
    await cp(path.join(repoRoot, 'LICENSE'), path.join(root, 'LICENSE'));
    await mkdir(path.join(root, 'plugin'), { recursive: true });
    await cp(path.join(repoRoot, 'plugin', 'orca-plugin.json'), path.join(root, 'plugin', 'orca-plugin.json'));
    await cp(path.join(repoRoot, 'plugin', 'icon.png'), path.join(root, 'plugin', 'icon.png'));

    const rootPackage = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'));
    for (const name of ['core', 'editor', 'server']) {
      await mkdir(path.join(root, 'packages', name), { recursive: true });
      await writeFile(
        path.join(root, 'packages', name, 'package.json'),
        JSON.stringify({ name: `@texpane/${name}`, version: rootPackage.version }) + '\n'
      );
    }

    await writeFile(path.join(root, 'packages', '.DS_Store'), 'ignored metadata');
    await mkdir(path.join(root, 'vscode'), { recursive: true });
    await cp(path.join(repoRoot, 'vscode', 'icons'), path.join(root, 'vscode', 'icons'), { recursive: true });
    for (const file of [
      'package.json',
      'package.nls.json',
      'package.nls.zh-cn.json',
      '.vscodeignore',
      'activity.svg',
      'CHANGELOG.md'
    ]) {
      await cp(path.join(repoRoot, 'vscode', file), path.join(root, 'vscode', file));
    }
    await writeFile(path.join(root, 'vscode', 'README.md'), '# TeXPane\n\nSynthetic VSIX fixture readme.\n');

    await mkdir(path.join(root, 'vscode', 'src', 'webview'), { recursive: true });
    await cp(
      path.join(repoRoot, 'packages', 'editor', 'src', 'pdf-offline.ts'),
      path.join(root, 'vscode', 'src', 'webview', 'pdf-offline.ts')
    );
    await writeFile(
      path.join(root, 'vscode', 'src', 'extension.ts'),
      [
        "import * as vscode from 'vscode';",
        'export function activate(context: vscode.ExtensionContext) {',
        "  context.subscriptions.push(vscode.commands.registerCommand('texpane.wordCount', () => 'ok'));",
        '}',
        'export function deactivate() {}',
        ''
      ].join('\n')
    );
    await writeFile(
      path.join(root, 'vscode', 'src', 'webview', 'main.ts'),
      [
        "import { getDocument } from 'pdfjs-dist';",
        "import { pdfAssets } from './pdf-offline.js';",
        'globalThis.assets = pdfAssets;',
        'getDocument({});',
        ''
      ].join('\n')
    );
    await writeFile(path.join(root, 'vscode', 'src', 'webview', 'preview.css'), 'body { color: #222; }\n');
    await mkdir(path.join(root, 'packages/editor/src'), { recursive: true });
    await writeFile(path.join(root, 'packages/editor/src/pdf-reader.css'), '.pdf-text { color: transparent; }\n');

    const pdfRoot = path.join(root, 'node_modules', 'pdfjs-dist');
    await mkdir(path.join(pdfRoot, 'build'), { recursive: true });
    await mkdir(path.join(pdfRoot, 'cmaps'), { recursive: true });
    await mkdir(path.join(pdfRoot, 'standard_fonts'), { recursive: true });
    const probe =
      options.pdfCsp === 'changed'
        ? 'export function probe() {\n  return new Function("changed");\n}\n'
        : [
            'export function probe() {',
            '  new Function("");',
            '  return new Function("src", "srcOffset", "dest", "destOffset", compiled);',
            '}',
            ''
          ].join('\n');
    await writeFile(
      path.join(pdfRoot, 'package.json'),
      JSON.stringify({
        name: 'pdfjs-dist',
        version: '4.10.38',
        license: 'Apache-2.0',
        main: 'build/pdf.mjs'
      }) + '\n'
    );
    await writeFile(path.join(pdfRoot, 'LICENSE'), 'Synthetic PDF.js license\n');
    await writeFile(
      path.join(pdfRoot, 'build', 'pdf.mjs'),
      'export function getDocument(source) {\n  return source;\n}\n' + probe
    );
    await writeFile(
      path.join(pdfRoot, 'build', 'pdf.worker.mjs'),
      'export const WorkerMessageHandler = { name: "synthetic-worker" };\n' + probe
    );
    await writeFile(path.join(pdfRoot, 'cmaps', 'Identity-H.bcmap'), 'FIXTURE-CMAP-BYTES');
    await writeFile(path.join(pdfRoot, 'standard_fonts', 'LiberationSans-Regular.ttf'), 'FIXTURE-FONT-BYTES');
    await writeFile(path.join(pdfRoot, 'cmaps', 'LICENSE'), 'Synthetic cmap license\n');
    await writeFile(path.join(pdfRoot, 'standard_fonts', 'LICENSE_FOXIT'), 'Synthetic Foxit font license\n');
    await writeFile(
      path.join(pdfRoot, 'standard_fonts', 'LICENSE_LIBERATION'),
      'Synthetic Liberation font license\n'
    );
    return {
      root,
      cleanup: async () => {
        await rm(root, { recursive: true, force: true });
      }
    };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}
