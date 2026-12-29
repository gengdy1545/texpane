<img src="plugin/icon.png" width="64" alt="">

# TeXPane

[![Latest release](https://img.shields.io/github/v/release/gengdy1545/texpane)](https://github.com/gengdy1545/texpane/releases/latest)
[![License](https://img.shields.io/github/license/gengdy1545/texpane)](LICENSE)
[![Install TeXPane in Orca](https://img.shields.io/badge/Orca-Install-0F766E)](https://orca.dev/plugins/gengdy1545/texpane)
[![Install TeXPane in VS Code](https://img.shields.io/badge/VS%20Code-Install-007ACC)](https://marketplace.visualstudio.com/items?itemName=gengdy1545.texpane)

A lightweight LaTeX extension for **Orca** and **VS Code** with live PDF preview, two-way SyncTeX and remote development support.

[Getting Started](docs/getting-started.md) · [Documentation](docs/user-guide.md) · [Releases](https://github.com/gengdy1545/texpane/releases)

![TeXPane in Orca with the example source and its compiled workflow diagram](plugin/screenshots/cover.png)

## Features

- **Live PDF preview** updates on save and keeps the last successful build visible if compilation fails.
- **PDF reading tools** let you copy text, search the document, browse bookmarks and preview linked citations and equations before jumping.
- **Two-way SyncTeX** finds the PDF position for a source line. Double-click the PDF to jump back, even across included files.
- **Remote development** runs TeX where your files live through Orca managed SSH or VS Code Remote SSH.
- **Project management** lets you switch projects, choose a main file and engine, and navigate the document outline.
- **Word count** tracks English words and Chinese characters by file and section.
- **Diagnostics** take you from a compiler message to the source line.

## Installation

| Editor | Install | Guide |
| --- | --- | --- |
| Orca Desktop 1.4.313+ | [Orca Plugin Directory](https://orca.dev/plugins/gengdy1545/texpane) | [Orca guide](docs/user-guide.md) |
| VS Code 1.150+ | [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=gengdy1545.texpane) | [VS Code guide](docs/vscode.md) |

For offline installation, download the Orca ZIP or VSIX from [GitHub Releases](https://github.com/gengdy1545/texpane/releases/latest) and [verify the checksum](docs/getting-started.md#verify-a-download).

Install a TeX distribution with `latexmk`, SyncTeX and a LaTeX engine on the machine that holds your project. Enable compilation only for projects you trust.

[Example Project](examples/texpane) · [Configuration](docs/configuration.md) · [Remote Development](docs/remote-development.md)

## Development

[Architecture](docs/architecture.md) · [Development & Testing](docs/development.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)

---

[Report a bug](https://github.com/gengdy1545/texpane/issues/new/choose) · [Security](SECURITY.md)
