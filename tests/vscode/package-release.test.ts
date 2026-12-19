import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from './package-fixture.ts';

const read = (file: string) => readFile(path.join(repoRoot, file), 'utf8');

describe('joint v0.2.0 release configuration', () => {
  it('exposes VS Code build, package, check and test scripts', async () => {
    const pkg = JSON.parse(await read('package.json'));
    expect(pkg.scripts['build:vscode']).toBe('node scripts/build-vscode.mjs');
    expect(pkg.scripts['package:vscode']).toBe('node scripts/package-vscode.mjs');
    expect(pkg.scripts['check:vscode']).toBe('node scripts/check-vscode-package.mjs');
    expect(pkg.scripts['test:vscode']).toBe('vitest run tests/vscode');
    expect(pkg.scripts['test:unit']).toContain('tests/vscode');
    expect(pkg.scripts['release:check']).toContain('npm run package:vscode');
    expect(pkg.scripts['release:check']).toContain('npm run check:vscode');
    expect(pkg.devDependencies['@types/vscode']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.devDependencies['@vscode/vsce']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.overrides?.['@vscode/vsce']?.minimatch).toBe('11.0.18');
    const lock = JSON.parse(await read('package-lock.json'));
    expect(lock.packages['node_modules/@vscode/vsce/node_modules/minimatch']).toBeUndefined();
    expect(lock.packages['node_modules/minimatch'].version).toBe('11.0.18');
  });

  it('type-checks and runs VS Code tests with the shared toolchain', async () => {
    const tsconfig = JSON.parse(await read('tsconfig.json'));
    expect(tsconfig.include).toContain('vscode/src/**/*.ts');
    expect(tsconfig.include).toContain('tests/vscode/**/*.ts');
    expect(tsconfig.compilerOptions.types).toContain('vscode');
    expect(tsconfig.exclude).toContain('vscode/dist');
    const knip = JSON.parse(await read('knip.json'));
    expect(knip.workspaces['.'].entry).toContain('vscode/src/extension.ts');
    expect(knip.workspaces['.'].entry).toContain('vscode/src/webview/main.ts');
    expect(knip.workspaces['.'].entry).toContain('tests/vscode/*.test.ts');
    expect(knip.workspaces['.'].project).toContain('vscode/**/*.ts');
    const vitest = await read('vitest.config.ts');
    expect(vitest).toContain("'tests/**/*.test.ts'");
    const gitignore = await read('.gitignore');
    expect(gitignore).toContain('*.vsix');
    expect(gitignore).toContain('vscode/dist/');
  });

  it('builds, inspects and tests the VSIX package in CI', async () => {
    const ci = await read('.github/workflows/ci.yml');
    expect(ci).toContain('name: VS Code extension package');
    expect(ci).toContain('npm run typecheck');
    expect(ci).toContain('npm run package:vscode');
    expect(ci).toContain('npm run check:vscode');
    expect(ci).toContain('npm run test:vscode');
    expect(ci).not.toContain('vsce publish');
    expect(ci).not.toContain('vsce login');
  });

  it('adds the VSIX as the third deterministic release asset and checksum', async () => {
    const release = await read('.github/workflows/release.yml');
    expect(release).toContain('vsix_checksum');
    expect(release).toContain('node scripts/check-vscode-package.mjs --release');
    expect(release).toContain('test "$(wc -l < SHA256SUMS)" -eq 3');
    expect(release).toContain('vsix_checksum="$(awk \'$2 ~ /\\.vsix$/ { print $1 }\' SHA256SUMS)"');
    expect(release).toContain('gh release create "$TAG" "$zip" "$server_zip" "$vsix" SHA256SUMS');
    expect(release).toContain('printf \'%s  %s\\n\' "$VSIX_CHECKSUM" "$vsix" | sha256sum -c -');
    expect(release).toContain('unzip -q "$vsix" -d vsix-package');
    expect(release).toContain('test "$(find vsix-package -type f | wc -l)" -eq 12');
    expect(release).toContain('test "$(find vsix-package -type l | wc -l)" -eq 0');
    // Keep the manual, master, repository and Orca-only tag safeguards.
    expect(release).toContain('workflow_dispatch:');
    expect(release).toContain(
      "if: inputs.tag != '' && github.ref == 'refs/heads/master' && github.repository == 'gengdy1545/texpane'"
    );
    expect(release).toContain('git -C plugin -c core.excludesFile=/dev/null add --all');
    expect(release).toContain('refs/tags/$TAG');
    expect(release).not.toContain('vsce publish');
    expect(release).not.toContain('vsce login');
    expect(release).not.toContain('VSCE_PAT');
  });

  it('wires the VSIX into deterministic release preparation', async () => {
    const prepare = await read('scripts/prepare-release.mjs');
    expect(prepare).toContain("import { packageVscode } from './package-vscode.mjs'");
    expect(prepare).toContain('sourceDateEpoch: timestamp');
    expect(prepare).toContain('${vsixDigest}  ${vsix}');
    expect(prepare).toContain('## VS Code extension');
    expect(prepare).toContain('This release does not publish to a marketplace.');
    expect(prepare).toContain('console.log(tag, source, digest, serverDigest, vsixDigest)');
  });

  it('checks reproducible VSIX output in the weekly quality workflow', async () => {
    const quality = await read('.github/workflows/quality.yml');
    expect(quality).toContain('TZ=UTC npm run package:vscode');
    expect(quality).toContain('TZ=Asia/Shanghai npm run package:vscode');
    expect(quality).toContain('npm run package:vscode');
    expect(quality).toContain('first-vsix');
    expect(quality).toContain('second-vsix');
    expect(quality).toContain('cmp');
  });
});
