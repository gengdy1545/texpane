<img src="plugin/icon.png" width="64" alt="">

# TeXPane

[![CI](https://github.com/gengdy1545/texpane/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/gengdy1545/texpane/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/gengdy1545/texpane)](https://github.com/gengdy1545/texpane/releases/latest)
[![Commit activity](https://img.shields.io/github/commit-activity/m/gengdy1545/texpane)](https://github.com/gengdy1545/texpane/commits/master)
[![License](https://img.shields.io/github/license/gengdy1545/texpane)](LICENSE)

Write LaTeX beside its PDF in **Orca**, **VS Code** or a **browser**. Build on the machine that holds your project, jump between source and output with SyncTeX, and keep reading the last successful PDF while you fix a build.

[Get started](docs/getting-started.md) · [Project settings](docs/configuration.md) · [Remote workspaces](docs/remote-development.md) · [Changes](CHANGELOG.md) · [Security](SECURITY.md)

![TeXPane in Orca with the example source and its compiled workflow diagram](plugin/screenshots/cover.png)

## Choose where to edit

| Host | Package | Where the tools run |
| --- | --- | --- |
| [Orca Desktop 1.4.313+](docs/getting-started.md#orca-desktop) | Orca ZIP or plugin folder | Local computer or [paired Linux workspace](docs/remote-development.md) with Node.js 22+ |
| [VS Code 1.150+](docs/vscode.md) | VSIX | Local or Remote SSH extension host. VS Code supplies the runtime. |
| [Browser](docs/browser-workspace.md) | Server ZIP | Project host with Node.js 22+. Use an SSH tunnel for remote access. |

Find packages and checksums under [Releases](https://github.com/gengdy1545/texpane/releases). For a version still marked **Unreleased** in the [change log](CHANGELOG.md), [build from source](docs/getting-started.md#build-from-source) or use a verified candidate. The version tag contains the installable Orca plugin. Use the source link in the release notes for the full checkout.

## Build your first PDF

1. Install a TeX distribution with `latexmk`, SyncTeX and pdfLaTeX on the project host. XeLaTeX and LuaLaTeX are also supported.
2. Copy the whole [example project](examples/texpane), including its style file, sections and figures. Open the copy and select `main.tex`.
3. Review the project, enable compilation and choose **Compile**. The example produces two pages. Double-click **Quick start** in the PDF to open the included section in the editor.

TeX can read files available to your account. **Enable compilation only for projects you trust.** Each host keeps [settings and build output](docs/configuration.md) outside the source tree by default.

## Explore the project

- [Orca user guide](docs/user-guide.md) covers project selection, the outline, bilingual counts and navigation.
- [VS Code commands](docs/vscode.md#open-a-project-and-build) include project switching, preview and diagnostics.
- [Browser setup](docs/browser-workspace.md#start-the-server) covers local launch, port forwarding and shutdown.
- [Architecture](docs/architecture.md), [development and tests](docs/development.md) and [contributing](CONTRIBUTING.md) describe the shared engine and host adapters.

[MIT license](LICENSE) · [Report a bug](https://github.com/gengdy1545/texpane/issues/new/choose) · [Report a vulnerability privately](SECURITY.md#reporting-a-vulnerability)
