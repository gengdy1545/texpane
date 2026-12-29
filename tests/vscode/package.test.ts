import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error - the packaging helpers are plain ESM scripts without declaration files.
const layout = await import('../../scripts/vscode-layout.mjs');
const {
  commandIds,
  extensionId,
  files,
  referencedNlsKeys,
  stageVscode,
  verifyVscodeLayout,
  verifyVscodeManifest,
  verifyVscodeNls,
  verifyVscodeNlsFiles,
  verifyVsixArchive,
  verifyVsixLayout,
  vsixExtensionFiles,
  vsixName,
  vsixRootEntries
} = layout as Record<string, any>;
import { createVscodeFixture, repoRoot, runFixtureScript, type VscodeFixture } from './package-fixture.ts';

const readJson = async (file: string) => JSON.parse(await readFile(file, 'utf8'));
const { version } = await readJson(path.join(repoRoot, 'package.json'));
const digest = async (file: string) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex');

describe('VS Code extension manifest and localization', () => {
  it('declares the approved extension identity, host placement and capabilities', async () => {
    const manifest = await readJson(path.join(repoRoot, 'vscode', 'package.json'));
    await verifyVscodeManifest(manifest);
    expect(`${manifest.publisher}.${manifest.name}`).toBe('gengdy1545.texpane');
    expect(`${manifest.publisher}.${manifest.name}`).toBe(extensionId);
    expect(manifest.version).toBe(version);
    expect(manifest.main).toBe('./dist/extension.cjs');
    expect(manifest.icon).toBe('icon.png');
    expect(manifest.extensionKind).toEqual(['workspace']);
    expect(manifest.activationEvents).toContain('workspaceContains:**/*.tex');
    expect(manifest.browser).toBeUndefined();
    expect(manifest.capabilities.untrustedWorkspaces.supported).toBe(false);
    expect(manifest.capabilities.virtualWorkspaces.supported).toBe(false);
    expect(manifest.contributes.commands.map((item: { command: string }) => item.command)).toEqual(commandIds);
    expect(manifest.contributes.viewsContainers.activitybar).toEqual([
      { id: 'texpane', title: 'TeXPane', icon: 'activity.svg' }
    ]);
    expect(manifest.contributes.views.texpane.map((view: { id: string }) => view.id)).toEqual([
      'texpane.project',
      'texpane.outline',
      'texpane.wordCountView',
      'texpane.diagnostics'
    ]);
    expect(manifest.contributes.views.explorer).toBeUndefined();
    const [project, outline] = manifest.contributes.views.texpane;
    expect(project.initialSize).toBeLessThan(outline.initialSize);
    const commands = manifest.contributes.commands;
    for (const [command, name] of [
      ['texpane.openPreview', 'preview'],
      ['texpane.forwardSync', 'locate-pdf']
    ]) {
      const icon = commands.find((item: { command: string }) => item.command === command).icon;
      expect(icon).toEqual({ light: `icons/${name}-light.svg`, dark: `icons/${name}-dark.svg` });
      expect(files).toContain(icon.light);
      expect(files).toContain(icon.dark);
    }
    expect(manifest.contributes.menus['editor/title'][1].when).toContain('resourcePath in texpane.synctexSources');
    expect(manifest.contributes.menus['editor/title']).toMatchObject([
      { command: 'texpane.openPreview', group: 'navigation@1' },
      { command: 'texpane.forwardSync', group: 'navigation@2' }
    ]);
    for (const forbidden of ['keybindings', 'languages', 'grammars', 'customEditors', 'configurationDefaults']) {
      expect(manifest.contributes[forbidden]).toBeUndefined();
    }
    expect(manifest.dependencies).toBeUndefined();
  });

  it('keeps complete English and Simplified Chinese manifest catalogs', async () => {
    const result = await verifyVscodeNls(repoRoot);
    const manifest = await readJson(path.join(repoRoot, 'vscode', 'package.json'));
    const referenced = [...referencedNlsKeys(manifest)].sort();
    expect(referenced).toEqual(Object.keys(result.english).sort());
    expect(Object.keys(result.chinese).sort()).toEqual(Object.keys(result.english).sort());
    expect(result.english['command.openPreview.title']).not.toBe(result.chinese['command.openPreview.title']);
    expect(result.english['view.outline.name']).not.toBe(result.chinese['view.outline.name']);
    expect(result.chinese['command.openPreview.title']).toBe('打开预览');
    expect(result.english['capabilities.untrustedWorkspaces.description']).toContain('Restricted Mode');
    expect(result.chinese['capabilities.untrustedWorkspaces.description']).toContain('受限模式');
  });

  it('rejects trust, takeover, keybinding and identity regressions', async () => {
    const base = await readJson(path.join(repoRoot, 'vscode', 'package.json'));
    const mutate = async (change: (manifest: any) => void) => {
      const manifest = structuredClone(base);
      change(manifest);
      await expect(verifyVscodeManifest(manifest)).rejects.toThrow();
    };
    await mutate(manifest => (manifest.capabilities.untrustedWorkspaces.supported = 'limited'));
    await mutate(manifest => (manifest.capabilities.virtualWorkspaces.supported = 'limited'));
    await mutate(manifest => (manifest.contributes.keybindings = [{ command: 'texpane.compile', key: 'ctrl+b' }]));
    await mutate(manifest => (manifest.contributes.languages = [{ id: 'tex', extensions: ['.tex'] }]));
    await mutate(
      manifest => (manifest.contributes.customEditors = [{ viewType: 'texpane.editor', selector: [] }])
    );
    await mutate(manifest => (manifest.contributes.configurationDefaults = { 'latex-workshop.latex.tools': [] }));
    await mutate(manifest => (manifest.extensionKind = ['ui']));
    await mutate(manifest => (manifest.publisher = 'someone-else'));
    await mutate(manifest => (manifest.version = '9.9.9'));
    await mutate(manifest => manifest.contributes.commands.pop());
    await mutate(manifest => manifest.contributes.views.texpane.pop());
    await mutate(manifest => (manifest.contributes.menus['editor/title'][0].when = 'true'));
    await mutate(manifest => (manifest.contributes.viewsContainers.activitybar[0].icon = 'other.svg'));
    await mutate(manifest => (manifest.contributes.commands[0].icon.dark = 'missing.svg'));
    await mutate(manifest => manifest.contributes.menus['view/item/context'].pop());
    await mutate(manifest => (manifest.main = './dist/extension.js'));
    await mutate(manifest => (manifest.dependencies = { 'left-pad': '1.0.0' }));
  });

  it('rejects incomplete or misleading localization catalogs', async () => {
    const manifest = await readJson(path.join(repoRoot, 'vscode', 'package.json'));
    const english = await readJson(path.join(repoRoot, 'vscode', 'package.nls.json'));
    const chinese = await readJson(path.join(repoRoot, 'vscode', 'package.nls.zh-cn.json'));
    const mutate = (change: (en: Record<string, string>, zh: Record<string, string>) => void) => {
      const en = structuredClone(english);
      const zh = structuredClone(chinese);
      change(en, zh);
      return () => verifyVscodeNlsFiles(manifest, en, zh);
    };
    expect(mutate((_en, zh) => delete zh['command.compile.title'])).toThrow();
    expect(mutate(en => (en['command.compile.title'] = ''))).toThrow();
    expect(
      mutate((en, zh) => {
        en['command.forwardSync.title'] = 'Sync {0} to {1}';
        zh['command.forwardSync.title'] = '同步到 PDF';
      })
    ).toThrow();
    expect(mutate(en => (en['command.compile.title'] = 'Official compile'))).toThrow();
    expect(
      mutate((en, zh) => {
        en.extra = 'Extra';
        zh.extra = '额外';
      })
    ).toThrow();
  });

  it('uses the .vscodeignore file as an explicit allowlist', async () => {
    const ignore = await readFile(path.join(repoRoot, 'vscode', '.vscodeignore'), 'utf8');
    const patterns = ignore
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line && !line.startsWith('#'));
    expect(patterns[0]).toBe('**');
    expect(patterns.slice(1).map(line => line.replace(/^!/, ''))).toEqual(files);
    expect(files).not.toContain('package-lock.json');
    expect(files.some((file: string) => file.startsWith('src/') || file.includes('node_modules'))).toBe(false);
  });
});

describe('VS Code build and official vsce packaging', () => {
  let fixture: VscodeFixture;
  let firstDigest = '';

  beforeAll(async () => {
    fixture = await createVscodeFixture();
    const result = runFixtureScript(fixture, 'package-vscode.mjs');
    expect(result.status, result.output).toBe(0);
    firstDigest = await digest(path.join(fixture.root, 'dist', 'release', vsixName(version)));
  });

  afterAll(async () => {
    await fixture.cleanup();
  });

  it('ignores Finder metadata while requiring valid, matching package versions', async () => {
    const manifest = await readJson(path.join(fixture.root, 'vscode', 'package.json'));
    const options = { baseRoot: fixture.root };
    await verifyVscodeManifest(manifest, options);
    const extra = path.join(fixture.root, 'packages', 'extra');
    await mkdir(extra);
    try {
      await expect(verifyVscodeManifest(manifest, options)).rejects.toThrow(/package.json/);
      await writeFile(path.join(extra, 'package.json'), JSON.stringify({ version: '0.0.0' }));
      await expect(verifyVscodeManifest(manifest, options)).rejects.toThrow(/Version mismatch in extra/);
    } finally {
      await rm(extra, { recursive: true, force: true });
    }
  });

  it('builds the CJS host and browser IIFE without duplicating PDF.js assets', async () => {
    const dist = path.join(fixture.root, 'vscode', 'dist');
    const host = await readFile(path.join(dist, 'extension.cjs'), 'utf8');
    expect(host).toContain('require("vscode")');
    expect(host).toContain('registerCommand');
    expect(host).toContain('activate: () => activate');
    expect(host).toContain('deactivate: () => deactivate');

    const preview = await readFile(path.join(dist, 'preview.js'), 'utf8');
    const cmap = Buffer.from('FIXTURE-CMAP-BYTES').toString('base64');
    const font = Buffer.from('FIXTURE-FONT-BYTES').toString('base64');
    expect(preview).not.toContain(cmap);
    expect(preview).not.toContain(font);
    expect(preview).not.toContain('new Function(');
    expect(preview).toContain('WorkerMessageHandler');
    expect(await readFile(path.join(dist, 'preview.css'), 'utf8')).toBe(
      'body { color: #222; }\n\n.pdf-text { color: transparent; }\n'
    );

    const notices = await readFile(path.join(dist, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
    expect(notices).toContain('TeXPane third-party notices');
    expect(notices).toContain('pdfjs-dist 4.10.38');
    expect(notices).toContain('Synthetic PDF.js license');
    expect(notices).toContain('Synthetic Foxit font license');
    expect(notices).toContain('disabled dynamic compilation');
  });

  it('loads CMaps and fonts offline from the two packaged scripts without dynamic code', async () => {
    const archive = path.join(fixture.root, 'dist', 'release', vsixName(version));
    const context = createContext({ atob }, { codeGeneration: { strings: false, wasm: false } });
    for (const file of ['pdf-assets.js', 'preview.js']) {
      const script = execFileSync('unzip', ['-p', archive, 'extension/dist/' + file], { encoding: 'utf8' });
      runInContext(script, context, { filename: file });
    }
    const cmap = new context.assets.CMapReaderFactory();
    const font = new context.assets.StandardFontDataFactory();
    const result = await cmap.fetch({ name: 'Identity-H' });
    expect(result.isCompressed).toBe(true);
    expect(Buffer.from(result.cMapData).toString()).toBe('FIXTURE-CMAP-BYTES');
    expect(Buffer.from(await font.fetch({ filename: 'LiberationSans-Regular.ttf' })).toString()).toBe(
      'FIXTURE-FONT-BYTES'
    );
    await expect(cmap.fetch({ name: '../unknown' })).rejects.toThrow('Unknown PDF.js resource');
    await expect(font.fetch({ filename: 'constructor' })).rejects.toThrow('Unknown PDF.js resource');
  });

  it('rejects a PDF.js build with an unreviewed dynamic-code site', async () => {
    const blocked = await createVscodeFixture({ pdfCsp: 'changed' });
    try {
      const result = runFixtureScript(blocked, 'build-vscode.mjs');
      expect(result.status).not.toBe(0);
      expect(result.output).toContain('Review PDF.js CSP support');
    } finally {
      await blocked.cleanup();
    }
  });

  it('validates the staged allowlist and rejects stray files or symlinks', async () => {
    await stageVscode({ baseRoot: fixture.root });
    const stage = path.join(fixture.root, 'dist', 'vscode-stage');
    await verifyVscodeLayout(stage, { baseRoot: fixture.root });
    await writeFile(path.join(stage, 'secret.txt'), 'do not ship');
    await expect(verifyVscodeLayout(stage, { baseRoot: fixture.root })).rejects.toThrow(/allowlist/);
    await unlink(path.join(stage, 'secret.txt'));
    await symlink(path.join(fixture.root, 'LICENSE'), path.join(stage, 'extra-link'));
    await expect(verifyVscodeLayout(stage, { baseRoot: fixture.root })).rejects.toThrow(/symlink/);
    await unlink(path.join(stage, 'extra-link'));
    await verifyVscodeLayout(stage, { baseRoot: fixture.root });
  });

  it('rejects symlinked packaging inputs', async () => {
    const linked = await createVscodeFixture();
    try {
      const result = runFixtureScript(linked, 'build-vscode.mjs');
      expect(result.status).toBe(0);
      const readme = path.join(linked.root, 'vscode', 'README.md');
      await unlink(readme);
      await symlink(path.join(linked.root, 'LICENSE'), readme);
      await expect(stageVscode({ baseRoot: linked.root })).rejects.toThrow(/Missing or invalid VSIX input/);
    } finally {
      await linked.cleanup();
    }
  });

  it('packages the allowlisted VSIX with official vsce and verifies the archive', async () => {
    const archive = path.join(fixture.root, 'dist', 'release', vsixName(version));
    expect((await stat(archive)).isFile()).toBe(true);

    const info = await verifyVsixArchive(archive, { baseRoot: fixture.root, expectedVersion: version });
    expect(info.version).toBe(version);
    const entries = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' })
      .split(/\r?\n/)
      .filter(Boolean)
      .sort();
    expect(entries).toEqual([...vsixRootEntries, ...vsixExtensionFiles()].sort());
    for (const entry of entries) {
      expect(entry.startsWith('/')).toBe(false);
      expect(entry.split('/')).not.toContain('..');
      expect(entry).not.toContain('node_modules');
      expect(entry).not.toMatch(/\.(?:ts|map|env)$/);
    }

    const check = runFixtureScript(fixture, 'check-vscode-package.mjs');
    expect(check.status).toBe(0);
    expect(check.output).toContain(`VS Code extension package check passed: gengdy1545.texpane ${version}`);
  });

  it('writes no machine paths into the archive', async () => {
    const archive = path.join(fixture.root, 'dist', 'release', vsixName(version));
    const unpacked = await mkdtemp(path.join(tmpdir(), 'texpane-vsix-test-'));
    try {
      execFileSync('unzip', ['-q', archive, '-d', unpacked]);
      for (const entry of [...vsixRootEntries, ...vsixExtensionFiles()]) {
        if (entry.endsWith('icon.png')) continue;
        const data = await readFile(path.join(unpacked, entry), 'utf8');
        expect(data).not.toContain(fixture.root);
        expect(data).not.toContain('\u0000');
      }
      expect((await lstat(path.join(unpacked, 'extension', 'icon.png'))).isSymbolicLink()).toBe(false);
    } finally {
      await rm(unpacked, { recursive: true, force: true });
    }
  });

  it('produces reproducible VSIX bytes across rebuilds and timestamp changes', async () => {
    const archive = path.join(fixture.root, 'dist', 'release', vsixName(version));
    const css = path.join(fixture.root, 'vscode', 'src', 'webview', 'preview.css');
    const later = new Date(Date.now() + 3_600_000);
    const { utimes } = await import('node:fs/promises');
    await utimes(css, later, later);
    const rebuilt = runFixtureScript(fixture, 'package-vscode.mjs');
    expect(rebuilt.status).toBe(0);
    expect(await digest(archive)).toBe(firstDigest);
  });

  it('produces identical VSIX bytes from a different checkout path', async () => {
    const second = await createVscodeFixture();
    try {
      const result = runFixtureScript(second, 'package-vscode.mjs');
      expect(result.status, result.output).toBe(0);
      const secondArchive = path.join(second.root, 'dist', 'release', vsixName(version));
      expect(await digest(secondArchive)).toBe(firstDigest);
    } finally {
      await second.cleanup();
    }
  });

  it('produces identical VSIX bytes across time zones and umasks', async () => {
    const archive = path.join(fixture.root, 'dist', 'release', vsixName(version));
    for (const [tz, umask] of [
      ['Asia/Shanghai', '077'],
      ['America/New_York', '022']
    ]) {
      const result = runFixtureScript(fixture, 'package-vscode.mjs', ['--built'], { env: { TZ: tz }, umask });
      expect(result.status, result.output).toBe(0);
      expect(await digest(archive), `${tz} umask ${umask}`).toBe(firstDigest);
    }
    // Staged entries keep the pinned 0644 mode regardless of the umask; vsce's own
    // in-memory entries use yazl's fixed 0664 default.
    const modes = [
      ...execFileSync('unzip', ['-Z', '-v', archive], { encoding: 'utf8' }).matchAll(/\((\d+) octal\)/g)
    ].map(match => match[1]);
    expect(modes.length).toBeGreaterThan(0);
    expect(new Set(modes)).toEqual(new Set(['100644', '100664']));
    // Markdown files are rewritten by vsce in memory; every other staged entry keeps its pinned 0644 mode.
    expect(modes.filter(mode => mode === '100644').length).toBeGreaterThanOrEqual(files.length - 2);
  });

  it('rejects missing or modified offline resources without relying on the stage', async ({ onTestFinished }) => {
    const archive = path.join(fixture.root, 'dist', 'release', vsixName(version));
    const dir = await mkdtemp(path.join(tmpdir(), 'texpane-vsix-assets-'));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    execFileSync('unzip', ['-q', archive, '-d', dir]);
    const assets = path.join(dir, 'extension', 'dist', 'pdf-assets.js');
    await writeFile(assets, 'const TEXPANE_PDF_DATA = {};');
    await expect(verifyVsixLayout(dir, { baseRoot: fixture.root })).rejects.toThrow(/offline assets/);
    await unlink(assets);
    await expect(verifyVsixLayout(dir, { baseRoot: fixture.root })).rejects.toThrow(/allowlist/);
  });

  it('rejects an archive with an extra file', async () => {
    const source = path.join(fixture.root, 'dist', 'release', vsixName(version));
    const dir = await mkdtemp(path.join(tmpdir(), 'texpane-vsix-extra-'));
    try {
      execFileSync('unzip', ['-q', source, '-d', dir]);
      await writeFile(path.join(dir, 'extension', 'src.ts'), 'export {};\n');
      await expect(verifyVsixLayout(dir, { baseRoot: fixture.root })).rejects.toThrow(/allowlist/);
      await unlink(path.join(dir, 'extension', 'src.ts'));
      await mkdir(path.join(dir, 'unused'));
      await expect(verifyVsixLayout(dir, { baseRoot: fixture.root })).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
