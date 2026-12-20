# Development

Use Node.js 24 and npm. CI exercises macOS and Linux. Install TeX Live with latexmk, SyncTeX, BibTeX, all three engines, ctex, Fandol and the LaTeX extra packages. Install Orca 1.4.313 or point `ORCA_BIN` at its CLI. Linux CI extracts the CLI and panel test kit from the checksum-pinned Orca desktop package. It runs the CLI under Node.js without installing or starting the desktop application.

The [showcase project](../examples/texpane) also needs TeX Gyre Pagella, TeX Gyre Heros, Pagella Math and Latin Modern. On Ubuntu 24.04, install `tex-gyre`, `fonts-texgyre`, `fonts-texgyre-math`, `lmodern` and `fonts-lmodern` alongside TeX Live. The isolated Chinese XeLaTeX tests need `ctex` and the Fandol fonts from `texlive-lang-chinese`. The [integration job](../.github/workflows/ci.yml) checks the font files with `kpsewhich` before compiling.

```sh
npm ci --ignore-scripts
npm run check
npm run build
npm run plugin:stage
npm run test:unit
```

The browser tests need Python 3.12 or newer, Chromium and either Poppler (`pdfinfo` and `pdftotext`) or PyMuPDF.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r tests/browser/requirements.txt
PLAYWRIGHT_BROWSERS_PATH="$PWD/.venv/ms-playwright" python -m playwright install --only-shell chromium
npm run release:check
```

If Poppler is unavailable, install PyMuPDF in the virtual environment. The browser and benchmark commands use `.venv/bin/python` when present. Set `TEXPANE_PYTHON` to override it.

The runner checks that Chromium can deliver animation frames before opening a project. If that check fails, set `TEXPANE_CHROMIUM` to a working browser executable. Use `PLAYWRIGHT_BROWSERS_PATH` to select a Playwright cache. With neither variable set, the runner checks for an optional local executable or symlink at `.venv/bin/chromium`, then the project cache at `.venv/ms-playwright`, then Playwright's default cache. CI uses the pinned Playwright download.

## Test commands

| Command | Scope |
| --- | --- |
| `npm run check` | ESLint, Prettier, unused files, exports and dependencies, TypeScript, documentation links and listing assets |
| `npm run test:unit` | Core, editor, worker, server, VS Code and release tests with simulated TeX tools |
| `npm run test:integration` | Real TeX builds, bibliography, fonts, SyncTeX and Chinese XeLaTeX fixtures |
| `npm run test:orca` | Validate, inspect, test and check the development plugin after `npm run plugin:package` |
| `npm run test:vscode` | Extension host behavior, workspace isolation, the preview and VSIX packaging |
| `npm run test:e2e` | Chromium and PDF checks after `npm run build` and `npm run plugin:package` |
| `npm run verify` | Static checks, local builds, Vitest and Orca test kit |
| `npm run release:package` | Build the Orca ZIP, standalone server ZIP and VSIX plus notes and checksums under `dist/release/` |
| `npm run release:verify` | Verify the three checksums, staged Orca plugin, extracted server and packaged VSIX |
| `npm run release:check` | Full local rehearsal including real TeX, packaging, Orca, Chromium and performance checks |

Set `TEXPANE_TEST_SERVER_NODE` to an absolute Node.js 22 executable to exercise the minimum supported server runtime while building with Node.js 24. To run one test file, use `npx vitest run tests/release/package.test.ts`. Use `npm run format` for Prettier and [benchmarks](../benchmarks/README.md) for repeatable measurements.

For the browser development loop, run `npm run build` once and `npm run dev` to watch the frontend. Run `npm start -- --project /path/to/project` in a second terminal.

## Timing Orca workspace switches

Build a diagnostic copy with `TEXPANE_TRACE_FOCUS=1 npm run plugin:stage`. After loading that build, switch between two known local workspaces and an already connected remote workspace. Filter the plugin logs for `[texpane.focus]`. The worker records the focus event, delay until a panel request, inventory lookup, remaining validation time and state retrieval in milliseconds. The component test runner also prints the panel request start, reply and state application times. These timings exclude the time before Orca sends the event and the final screen paint. Use the UI to measure those separately.

The trace omits workspace identifiers, paths, host names and project content. A normal `npm run plugin:stage` rebuilds with tracing disabled.

## Project isolation checks

- **Core and host tests** use temporary project trees, delayed saves and simulated TeX tools. The Windows executable test simulates the Windows PATH and suffix rules on the test runner.
- **Browser tests** start two loopback servers in one Chromium profile. They alternate saves, sign out of one project and reload the other. Real TeX builds exercise both SyncTeX directions and a late response after a rebuild. The conflict test supplies a fixed reverse lookup to isolate the file switch.
- **Orca tests** run the built worker and editor with a simulated host. Switch to another project with an identical `main.tex` and back. Check that the original tab loses its build controls and PDF while the other project is selected. Verify native SSH cancellation and background workspace recovery separately on desktop.
- **VS Code desktop** checks need an isolated profile. Open two trusted sample folders, enable compilation in both, set one to **On save** and the other to **Manual**, hide the sidebar and reload the window. Save one edit per folder before invoking any TeXPane command. Only the first folder should build, exactly once.

## CI and release checks

[CI](../.github/workflows/ci.yml) runs on pushes, pull requests and manual dispatch. The source job includes actionlint. macOS and Linux run the unit suite. Linux also builds the actual packages, starts the extracted server on Node.js 22 and runs TeX, the Orca test kit, Chromium and benchmark checks. [Weekly quality checks](../.github/workflows/quality.yml) add coverage, a dependency audit and a second build from an offline install in another time zone.

Before tagging a release, use a clean checkout and a disposable copy of the [example](../examples/texpane).

1. Align package versions, lockfile and manifests. Update both change logs, download names and notices. Keep the root heading marked `(Unreleased)` until the candidate passes review.
2. Run `npm ci --ignore-scripts`, `npm audit --audit-level=high` and `npm run release:check`. Review bundled font licenses and PDF.js changes.
3. Load `dist/orca-plugin` in Orca. Check permission prompts, light and dark themes, narrow panes, trackpad zoom, conflict recovery, cancellation and reopening files.
4. Check one project, multiple projects, a nested project and a workspace without a main file. Verify that changing the selection updates the outline, counts and diagnostics while preserving each project's compilation consent.
5. Switch sidebars and workspaces repeatedly. Check project selection, PDF revision, SSH process reuse and isolation of errors between workspaces. Follow the remote and VS Code checks below.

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

Run `npm run package:vscode` and `npm run check:vscode` for a standalone VSIX. The build bundles a CommonJS host and a PDF.js webview. The webview loads `pdf-assets.js` before `preview.js` using the same per-page nonce. The packaging script compares the allowlist, `.vscodeignore`, official `vsce ls` output and extracted archive. It checks identity, localization, documentation, licenses, command icons and the packaged character maps and fonts against the installed PDF.js version. The full release check also verifies SHA-256.

Install the VSIX in an isolated local profile and in a Remote SSH window. Check Restricted Mode, per-project compilation consent, native source editing, **Open Preview**, compile and stop, diagnostics, **Outline**, word counts and both directions of SyncTeX. Check a second project and confirm its settings stay separate. Test Simplified Chinese text and a temporary XeLaTeX project with Fandol fonts. Check coexistence with LaTeX Workshop. Record desktop results separately from simulated host tests.

## Publish a GitHub release

1. Run **Actions → Publish Release** on `master` with the tag blank. Download the candidate artifact and review the three packages, `SHA256SUMS` and `NOTES.md`. This rehearsal has read-only repository permissions.
2. After sign-off, change the root heading to `## X.Y.Z` and merge it. Run the same workflow with the matching `vX.Y.Z` tag. CI rebuilds and checks the final source revision. A missing, duplicate, empty or unreleased section blocks publication.
3. The write-enabled job downloads that run's verified candidate, checks the notes and checksum manifest, validates all three hashes and confirms the current head of `master`. It creates an annotated tag containing the runnable Orca tree and attaches the two ZIPs, VSIX and checksums to a GitHub release. The release notes link to the source commit.
4. Verify a fresh installation from the tag and from the VSIX. If publication stopped after the tag push, compare the remote tag to the candidate before completing the release with `gh release create --verify-tag`. Never move a published tag.

### VS Code Marketplace

Publish the exact verified VSIX separately under the [Marketplace publisher account](https://marketplace.visualstudio.com/manage/publishers). Confirm access to `gengdy1545`, the extension ID `gengdy1545.texpane`, version, icon, description and listing links before submitting. Follow the [publishing guide](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) and [manifest reference](https://code.visualstudio.com/api/references/extension-manifest).

### Orca plugin directory

Confirm the public repository has the `orca-plugin` topic and the tagged commit has the v2 manifest at its root with the correct ID, repository, version, license, icon, cover and screenshots. Omit `publisher` from the Orca manifest. Orca derives `gengdy1545.texpane` from the GitHub owner for directory and Git installations. A fresh folder install uses `local.texpane` and requires separate approval. Review the [directory requirements](https://orca.dev/plugins/add) and [listing policy](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-listing-policy.md).
