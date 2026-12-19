<img src="plugin/icon.png" width="64" alt="">

# TeXPane

> **0.2.0 is in development.** For a published build, see [the latest release](https://github.com/gengdy1545/texpane/releases/latest). To try the features described here, [build from source](docs/getting-started.md#build-from-source).

Write LaTeX with a live PDF beside your source. Compile locally or on a remote project host and jump between files and pages with SyncTeX. TeXPane runs as an Orca plugin, a VS Code extension and a standalone browser workspace.

Start with [Orca Desktop](docs/getting-started.md#orca-desktop), [VS Code](docs/vscode.md#install) or the [browser workspace](docs/browser-workspace.md#install-the-server).

![TeXPane showing the showcase example note beside its LaTeX source](plugin/screenshots/cover.png)

TeXPane finds your main document, builds on save and keeps the last good PDF if a build fails. The outline, diagnostics and separate counts for English words and Chinese characters are available in each host.

Try the [showcase example](examples/texpane), an English two-page multi-file document built with pdfLaTeX.

## Host requirements

| Host | Requirements | Guides |
| --- | --- | --- |
| Orca Desktop | Orca Desktop 1.4.313 or later, TeXPane plugin and TeX for local projects. Remote projects also need OpenSSH on the desktop and TeX plus Node.js 24 or newer on the paired Linux host. | [Getting started](docs/getting-started.md#orca-desktop) · [Remote workspaces](docs/remote-development.md) |
| VS Code | VS Code 1.150 or later and TeX on the workspace host. | [VS Code guide](docs/vscode.md) |
| Browser workspace | Node.js 24 or newer and TeX on the project host, plus the server archive. | [Browser workspace](docs/browser-workspace.md) |

The [user guide](docs/user-guide.md) and [configuration](docs/configuration.md) cover the shared editor controls.

## Packages

A local 0.2.0 candidate build produces three archives with `SHA256SUMS`.

- `texpane-0.2.0-orca.zip` contains the Orca plugin distribution tree.
- `texpane-0.2.0-server.zip` contains the standalone loopback server and offline browser workspace for a project host.
- `texpane-0.2.0.vsix` contains the VS Code extension for local and Remote SSH workspaces.

Verify the candidate archives against `SHA256SUMS` with `sha256sum -c SHA256SUMS`, or `shasum -a 256 -c SHA256SUMS` on macOS. Each host guide includes a single-package check for its archive.

Workspace Trust and compilation consent are separate in VS Code. TeXPane is disabled in Restricted Mode, and compilation stays off per project until you confirm it. Orca and the browser workspace keep their own per-project compilation switch.

[Getting started](docs/getting-started.md) · [User guide](docs/user-guide.md) · [Configuration](docs/configuration.md) · [VS Code](docs/vscode.md) · [Remote workspaces](docs/remote-development.md) · [Browser workspace](docs/browser-workspace.md) · [Development](docs/development.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE)
