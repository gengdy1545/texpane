# Development

Use Node.js 24 and npm. CI exercises macOS and Linux. Install TeX Live with latexmk, SyncTeX, BibTeX, all three engines, ctex, Fandol and the LaTeX extra packages. Install Orca 1.4.313 or point `ORCA_BIN` at its CLI. Linux CI extracts the CLI and panel test kit from the checksum-pinned Orca desktop package. It runs the CLI under Node.js without installing or starting the desktop application.

The [showcase project](../examples/texpane) also needs TeX Gyre Pagella, TeX Gyre Heros, Pagella Math and Latin Modern. On Ubuntu 24.04, install `tex-gyre`, `fonts-texgyre`, `fonts-texgyre-math`, `lmodern` and `fonts-lmodern` alongside TeX Live. The isolated Chinese XeLaTeX tests need `ctex` and the Fandol fonts from `texlive-lang-chinese`. The [integration job](../.github/workflows/ci.yml) checks the font files with `kpsewhich` before compiling.

```sh
npm ci
npm run build
npm run plugin:stage
npm run test:unit
```

The browser tests need Python 3.12 or newer, Chromium and either Poppler (`pdfinfo` and `pdftotext`) or PyMuPDF.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r tests/browser/requirements.txt
python -m playwright install --only-shell chromium
npm run release:check
```

If Poppler is unavailable, install PyMuPDF in the virtual environment. To use another browser binary set `TEXPANE_CHROMIUM`. To use another Python environment set `TEXPANE_PYTHON`.

| Command | Scope |
| --- | --- |
| `npm run dev` | Watch browser scripts and styles. Run `npm start -- --project /path/to/project` in a second terminal after a build. |
| `npm run lint`, `npm run format:check`, `npm run typecheck` | Static analysis, formatting and strict TypeScript checks. |
| `npm run check:unused` | Detect unused files and packages, missing dependencies and unresolved imports. |
| `npm run test:unit` | Core, shared editor, worker, server and VS Code tests with stand-ins for TeX. |
| `npm run build:vscode` | Build the VS Code extension host and webview bundles into `vscode/dist/`. |
| `npm run package:vscode` | Build, stage and package the VSIX into `dist/release/texpane-X.Y.Z.vsix`. |
| `npm run check:vscode` | Verify the VSIX layout, manifest, catalogs, notices and checksum entry. |
| `npm run test:vscode` | VS Code packaging and host unit tests. |
| `npm run test:integration` | Real PDF generation and SyncTeX on the showcase project and isolated generated fixtures, including Chinese XeLaTeX CJK and specialized edge cases. |
| `npm run test:orca` | Validate and inspect the built development plugin, run the host test kit and check its surfaces. |
| `npm run test:e2e` | Chromium and PDF flows using the built server and a simulated Orca bridge. |
| `npm run verify` | Static checks, application build, Vitest, plugin packaging and Orca validation. |
| `npm run release:check` | Full local verification including the staged directory, VS Code package checks and browser flows. No publishing. |

Use `npm run format` to apply Prettier. Rebuild after editing plugin code. The test kit and Chromium bridge cannot verify desktop permissions, native input or workspace switching. Prettier ignores Markdown files, so check rendered structure, headings and links directly for documentation changes. See [architecture](architecture.md) for the host boundaries and [benchmarks](../benchmarks/README.md) for repeatable measurements.

## Project isolation checks

- **Core and host tests** use temporary project trees, delayed saves and simulated TeX tools. The Windows executable test simulates the Windows PATH and suffix rules on the test runner.
- **Browser tests** start two loopback servers in one Chromium profile. They alternate saves, sign out of one project and reload the other. Real TeX builds exercise both SyncTeX directions and a late response after a rebuild. The conflict test supplies a fixed reverse lookup to isolate the file switch.
- **Orca tests** run the built worker and editor with a simulated host. Switch to another project with an identical `main.tex` and back. Check that the original tab loses its build controls and PDF while the other project is selected. Verify native SSH cancellation and idle recovery separately on desktop.
- **VS Code desktop** checks need an isolated profile. Open two trusted sample folders, enable compilation in both, set one to **On save** and the other to **Manual**, hide the sidebar and reload the window. Save one edit per folder before invoking any TeXPane command. Only the first folder should build, exactly once.

## CI and release checks

Each push and pull request runs static checks, macOS and Linux unit tests, VS Code extension packaging and tests, source read limits, TeX integration, Orca CLI checks and Chromium checks. The weekly workflow adds dependency audit, coverage, a clean offline rebuild and a reproducible VSIX comparison. Scheduled and manual workflows need to be on the default branch.

Before shipping a build, run these checks from a clean commit.

1. Run `npm ci`, `npm run check:unused`, `npm audit` and `npm run release:check`. Check versions, the change log, PDF.js changes, font licenses and bundled notices.
2. Install `dist/orca-plugin` in Orca Desktop. Review permissions. Open a copy of the [showcase example](../examples/texpane). Test both themes, narrow layouts, saves, conflicts, cancellation, error recovery, navigation and reopening files. Test project discovery in a workspace with one root project, one nested project, several nested projects and no project; check the **Project** menu, **Choose main file**, **Scan again** and the truncated-scan warning. For a workspace without a detected main, select a readable `.tex` file and confirm its parent becomes the project without enabling compilation. Confirm automatic selection happens only for exactly one project in a complete scan. Confirm changing the selected project switches the main file, outline, word counts, diagnostics and compilation settings, and that selecting a project never trusts it or enables compilation. Open **Main file** with a single detected root, use **Choose another .tex file…** and then **Restore automatic selection**. Confirm the picker excludes other projects. Switch sidebars ten times and visit another workspace before returning. Check the SSH process IDs, selected project, PDF revision and compilation consent. Confirm the other workspace never shows the first workspace’s data. Check physical trackpad input and remote workspace connection separately, including managed SSH on a paired Linux environment. Check the remote panel screenshot against the current interface. The plugin package embeds the managed launcher and server payload from the checkout. Confirm packaging rejects inputs outside the checkout and mismatched assets.
3. Install the VSIX in VS Code 1.150 or later locally and in a Remote SSH window, then run the checks in [VS Code extension checks](#vs-code-extension-checks).
4. Use `## X.Y.Z (Unreleased)` in `CHANGELOG.md` during development. For a local candidate, omit the tag when running `node scripts/prepare-release.mjs`. Tagged builds require the plain version heading. Before publishing, remove ` (Unreleased)` and align all workspace versions with the manifest. Stage the plugin with `node scripts/stage-plugin.mjs` if needed, then run `node scripts/prepare-release.mjs vX.Y.Z` with Info-ZIP's `zip` and `unzip` installed. It builds the standalone server and web workspace and the VSIX from the checkout and writes `texpane-X.Y.Z-orca.zip`, `texpane-X.Y.Z-server.zip`, `texpane-X.Y.Z.vsix`, `SHA256SUMS` and `NOTES.md` in `dist/release`. Release builds reject bundle inputs outside the checkout and generated files containing local machine paths. Check all three extracted archives, notes and checksums, and confirm `SHA256SUMS` contains all three archives. Run the command twice on the same commit and confirm `SHA256SUMS` is unchanged. Run `node scripts/check-server-package.mjs` to validate the extracted server with a synthetic project and `node scripts/check-vscode-package.mjs` to validate the VSIX.

## Remote workspace checks

Orca managed SSH remote workspaces and the independent standalone server with browser workspace are separate distributions. Check both. Use a disposable checkout, synthetic project and temporary state directories so checks do not touch real projects or existing build output. Do not point checks at another person's host or project.

### Host and worker boundaries

- The trusted worker runs as your desktop user. It uses `workspace:read` and `workspace:write` to identify the active workspace, open files and use workspace actions. It does not receive or store project credentials.
- Managed discovery runs allowlisted Orca CLI read commands (`host list`, `environment list`, `worktree list`) without a shell, with a bounded timeout and output size and with Orca routing environment variables removed. It reads Orca metadata, not project content. Opening a workspace or panel does not start OpenSSH. The panel reads metadata automatically; the **Environment** selector appears only if Orca cannot identify the workspace host, and only the chosen environment is queried.
- Panel target, candidate and choice tokens are opaque per-panel nonces scoped to the authenticated panel and exact workspace. They are not service credentials and do not reveal workspace or environment identifiers, endpoints or authentication details. The connection details show the safe environment display label.
- OpenSSH starts only after the user reviews the verified environment and clicks **Connect**. The SSH destination is the verified Orca SSH target name, which must match an explicit literal `Host` entry in the user's OpenSSH configuration; a `HostName` inside that entry may be the same or a different host name. The worker preflights the effective configuration with `ssh -G` and refuses a destination without a matching literal `Host` entry, configured forwards (`LocalForward`, `RemoteForward`, `DynamicForward`) and unsafe forwarding, agent, X11, TTY, remote-command or multiplexing options. OpenSSH runs with `BatchMode=yes`, `StrictHostKeyChecking=yes`, `ForwardAgent=no`, `ForwardX11=no`, `ExitOnForwardFailure=yes`, `GatewayPorts=no` and a same-port loopback forward only. Unknown or changed host keys fail instead of prompting.
- The host launcher runs as the SSH user without elevation. It receives the embedded launcher source and matching server payload over SSH stdin, verifies the payload SHA-256, writes only into a fresh private runtime directory outside the project (`0700` directory, `0400` payload, `0700` state directory), starts the server in workspace mode (`--workspace` with `--project` set to the workspace root) on a random loopback port with `--json`, and writes startup data including the token once to private stdout. The token stays in worker memory and is never placed in arguments, environment variables, logs or regular files or shown to the panel.
- The plugin does not write remote source files directly. Orca owns remote documents and saves, and the temporary server observes those saves. Compilation is a separate opt-in. TeX runs as the host user with shell escape disabled and `latexmk` startup files ignored. These flags do not sandbox TeX.
- Disconnect, SSH exit or launcher failure closes the tunnel, stops the temporary server and removes the runtime directory, including ephemeral settings and build output. No packages, services or shell configuration are installed or changed on either machine. Local Orca projects default to `~/.texpane`. The standalone browser server defaults to `~/.texpane/browser` so its settings and consent are independent.

### Managed SSH checks

On a disposable paired Orca Linux environment with a synthetic workspace containing nested projects, TeX and an explicit OpenSSH `Host` entry matching the Orca SSH target name, run the following checks.

1. Open a listed remote workspace and a desktop-unlisted focused workspace. Confirm the panel reads metadata automatically and nothing runs OpenSSH on open or when selecting an environment. Confirm the panel shows **Connect** for a host Orca identifies, and asks for an **Environment** only when it cannot attribute the workspace host, even when the list has one entry, and queries only the chosen environment, never matching by name.
2. Confirm the panel shows the verified environment label. Confirm changing focus, workspace or target discards stale details and tokens.
3. Confirm **Connect** starts OpenSSH only after the click. Confirm the SSH destination is the verified Orca SSH target name and that it fails before OpenSSH when no explicit literal `Host` entry matches it, including a wildcard pattern. Confirm host key verification uses `known_hosts` and fails for an unknown or changed key without prompting. Confirm a matching `Host` entry with `LocalForward`, `RemoteForward` or `DynamicForward` fails before the launcher starts.
4. Confirm the temporary service starts in workspace mode on a random loopback port, the same-port tunnel is used and identity, version, remote protocol and exact workspace root verify. Confirm project discovery runs inside the connected workspace only; select a nested project and confirm main file, outline, diagnostics, word counts, compilation settings and preview follow the selection. Confirm compilation stays disabled until enabled separately, then check preview, SyncTeX in both directions, diagnostics, outline, word counts and cross-file fallback.
5. Confirm disconnect and an unexpected SSH exit stop the server and remove the temporary runtime directory, including settings and build output. Confirm reconnecting starts a new temporary service with fresh state, rediscovers projects and has compilation disabled again.
6. Confirm the connection details show only the environment label and that these values stay confined to that panel state. Confirm no token, credentials or connection endpoints are written to logs, files, settings or other panel content, and that no global installation or host configuration change occurs.
7. Exercise errors. Check a local or unsupported host, no verified runtime, runtime or target changes during connection, invalid OpenSSH configuration, unsafe SSH configuration, missing or old Node.js on `PATH`, missing or tampered pinned Orca-managed Node fallback, differing workspace roots, stale project selection, startup or tunnel timeout, cancellation, connection loss and reconnect.

Unit tests cover target discovery, project discovery and selection, SSH lifecycle, launcher runtime and embedded assets without live SSH or network. The final native screenshot and end-to-end panel behavior need a real paired-host desktop check. The test kit and Chromium bridge cannot verify desktop permissions, native input, workspace switching or real OpenSSH configuration.

### Standalone server and browser workspace checks

Run `node scripts/check-server-package.mjs` against the extracted server archive. The check creates a synthetic project, starts the extracted server from an unrelated working directory and validates the health version, remote protocol, unauthenticated rejection, launch token authentication, project root and bundled web assets. The token is never logged and the subprocess is always stopped. The script removes its temporary directory when it exits.

To exercise the browser workspace on another computer, run the same-port SSH tunnel from [browser workspace](browser-workspace.md#use-from-another-computer-over-ssh), then open the complete loopback launch URL in a browser with a synthetic project. Test editing, saving, file conflicts, compilation, preview, SyncTeX in both directions, diagnostics, outline and settings. Confirm compilation stays disabled until you enable it. Check port conflicts, invalid or stale tokens after a server restart, Host and Origin rejection, missing `web/` assets and server shutdown. Stop the tunnel and server when finished and remove temporary state directories. The browser workspace is independent of the Orca plugin and does not use managed SSH.

## VS Code extension checks

The VS Code extension uses the same Node.js 24 toolchain. `npm run build:vscode` bundles the extension host into `vscode/dist/extension.cjs` (CommonJS for Node, with `vscode` external) and the preview webview into `vscode/dist/preview.js` (browser IIFE with PDF.js, embedded CMaps and standard fonts, and an interpreter-only PDF.js CSP patch), copies `preview.css`, then writes `THIRD_PARTY_NOTICES.txt`. The PDF.js CSP patch and asset embedding are shared with the Orca editor build through `scripts/pdfjs-build.mjs`. The build fails if PDF.js gains another `new Function` call site or if generated files contain machine paths.

`npm run package:vscode` stages the explicit allowlist defined in `scripts/vscode-layout.mjs` into `dist/vscode-stage`. It passes the `vscode/.vscodeignore` filter to `@vscode/vsce` with `--ignoreFile` so the listing and package steps match that allowlist, and it fails if `vsce ls` differs. Packaging uses `SOURCE_DATE_EPOCH` from `HEAD`, verifies the VSIX entries, manifest, NLS catalogs and notices, and writes `dist/release/texpane-X.Y.Z.vsix` with its SHA-256 digest. The VSIX ships only metadata, README, LICENSE, third-party notices, icon and built `dist/` files. `npm run check:vscode` validates the standalone archive and warns if an existing checksum differs. For a release, run `node scripts/check-vscode-package.mjs --release` to require a matching entry in `SHA256SUMS`. The `vscode` CI job checks types, builds and verifies the package, and runs tests. The weekly quality workflow builds the VSIX twice and compares the bytes.

Manual signoff covers installing the VSIX in VS Code 1.150 or later locally and in a Remote SSH window. Use a temporary copy of the [showcase example](../examples/texpane) for both the local and Remote SSH checks: confirm TeXPane is disabled in Restricted Mode, trusting the workspace is required, and compilation stays off until you confirm **TeXPane: Toggle Compilation**. Run **TeXPane: Compile** and **TeXPane: Open Preview**, then check preview, diagnostics, the **LaTeX Outline** view (run **View: Open View** and choose **LaTeX Outline** if it is hidden), word counts, two-way SyncTeX and coexistence with LaTeX Workshop. Confirm local and Remote SSH settings and consent stay separate. Check Simplified Chinese interface text and Chinese XeLaTeX CJK rendering separately with a generated temporary `ctex`/Fandol project, not a second showcase. Use temporary project and state directories. The browser tests cannot cover VS Code workspace trust, Remote SSH or the extension host.

## Publish a GitHub release

Run **Actions → Publish Release** on `master`. Leave the tag blank for a read-only rehearsal. The workflow runs CI, validates the distribution with Orca, builds the Orca plugin, server and VSIX archives and verifies all three extracted archives and checksums. The package job also runs the extracted server health and protocol check with a synthetic project and the VSIX package check. Download the candidate from the workflow run to test it.

To publish, enter the exact tag, such as `v0.2.0`. A separate job checks the current head of `master`, verifies all three candidate checksums from the package job and extracts all three archives. It pushes an annotated tag on an Orca plugin distribution commit and attaches the two ZIPs, the VSIX and `SHA256SUMS` to the release. The tag contains only the runnable Orca plugin at its root, and full sources and documentation stay on `master`. The server ZIP and VSIX are separate release assets. The release notes link to the source commit. The job never moves an existing tag. If publishing stops after the push, verify the remote tag against the candidate before completing the release with `gh release create --verify-tag`.

The release workflow does not publish to the VS Code Marketplace, and it does not submit the plugin to a community directory or change repository topics. Test a fresh install from the tag and from the VSIX.

### VS Code Marketplace

The release workflow has no `vsce publish` or login step. Marketplace publication requires separate approval. After approval, use the exact checksummed `texpane-X.Y.Z.vsix` from the GitHub release. Sign in to the [VS Marketplace Manage Publishers](https://marketplace.visualstudio.com/manage/publishers/gengdy1545) page for the registered `gengdy1545` publisher, upload that VSIX, and confirm the extension identity `gengdy1545.texpane`, the version and the public listing. See [Publishing extensions](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) for the Marketplace publishing process.

### Orca plugin directory

The GitHub release is the Orca distribution artifact. Keep the existing `orca-plugin` repository topic so the community directory can validate the plugin automatically. Automatic community validation is separate from official Orca-team review and publication, which require the Orca team's own review and action. See the [directory requirements](https://orca.dev/plugins/add) and [listing policy](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-listing-policy.md).
