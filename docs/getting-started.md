# Getting started

TeXPane 0.2.0 runs as an Orca plugin, a VS Code extension and a standalone browser workspace. Choose the host where you edit. Each route below installs TeXPane and builds the [showcase example](../examples/texpane), an English two-page multi-file document built with pdfLaTeX.

All hosts compile with `latexmk` and need SyncTeX and at least one of `pdflatex`, `xelatex` or `lualatex` on the machine that runs TeX. For a local project that is your computer. For an Orca remote project, a VS Code Remote SSH window or a remote browser workspace, it is the project host. The showcase builds with pdfLaTeX and needs the TeX Live collections `latex`, `latexrecommended`, `latexextra` and `fontsrecommended` (TeX Gyre Pagella, TeX Gyre Heros and Latin Modern Mono). Include any fonts, classes and bibliography tools your project uses.

## Orca Desktop

### Install

Install Orca Desktop 1.4.313 or later. For local projects, install TeX on the computer running Orca. For a paired Orca Linux worktree, TeX and Node.js 24 or newer run on the project host, and the computer running Orca needs OpenSSH configured for that host; see [remote workspaces](remote-development.md#prerequisites).

For the 0.2.0 preview, [build the plugin from source](#build-from-source). If you have a candidate ZIP and its `SHA256SUMS`, verify the archive before extracting it.

```sh
# Linux
line="$(grep '  texpane-0\.2\.0-orca\.zip$' SHA256SUMS)" && test -n "$line" && printf '%s\n' "$line" | sha256sum -c -
# macOS
line="$(grep '  texpane-0\.2\.0-orca\.zip$' SHA256SUMS)" && test -n "$line" && printf '%s\n' "$line" | shasum -a 256 -c -
```

For a ZIP, extract it only if the checksum matches. In Orca's plugin manager select **Add plugin → From a folder** and choose the extracted folder or `dist/orca-plugin` for a source build. Keep the folder in place while Orca uses it.

Review the [worker permissions](../SECURITY.md) before approving. Enable compilation only for projects you trust. Disable any development copy before installing the release.

### First document

1. Open a local project. For a first build, copy the [showcase example](../examples/texpane) to a temporary folder and include its `sections` and `figures` directories.
2. Open `main.tex` with TeXPane. If the workspace contains several projects, choose one under **Project**; see [Choose a project](user-guide.md#choose-a-project). Confirm the main file and choose **pdfLaTeX** as the engine.
3. Turn on **Enable compilation** for this trusted example. Save and click **Compile** above the preview.
4. Place the cursor in a paragraph and click **→**. Double-click the corresponding PDF text to return.

For a Simplified Chinese document, choose **XeLaTeX** and install the `langchinese` TeX Live collection (`ctex` and the Fandol fonts). The interface is available in English and Simplified Chinese.

### Remote project

For a paired Orca Linux worktree, open the remote workspace and open the TeXPane panel. TeXPane reads Orca metadata without starting OpenSSH. If Orca cannot identify the workspace host, choose an **Environment**; otherwise the panel shows the verified environment directly. Click **Connect**. TeXPane starts a temporary matching service on the project host and removes it on disconnect. After connecting, choose a project inside the workspace. Compilation stays disabled until you enable it separately for a trusted project. See [remote workspaces](remote-development.md) for prerequisites, connection steps, recovery and security.

Orca remote workspaces use only this managed SSH flow. The [browser workspace](browser-workspace.md) is a separate route that does not use the plugin.

## VS Code

Install VS Code 1.150 or later. Follow the [VS Code installation guide](vscode.md#install) to build or verify the VSIX and install it in VS Code. In a Remote SSH window, install the VSIX in that remote window so it runs in the workspace extension host on the project host. TeX tools must be on the workspace host.

1. Open a trusted project folder and open a `.tex` file.
2. Run **TeXPane: Select Main File**, **TeXPane: Select Compile Engine** and **TeXPane: Toggle Compilation**. Confirm compilation only for a trusted project.
3. Run **TeXPane: Compile** and **TeXPane: Open Preview**. Use **TeXPane: Forward Sync to PDF** and double-click PDF text to return.

See [VS Code](vscode.md) for checksum commands, Remote SSH installation, all commands, limits and troubleshooting.

## Browser workspace

The standalone server and browser workspace need no Orca or VS Code installation. On the project host, install Node.js 24 or newer and TeX. Follow the [server setup instructions](browser-workspace.md#install-the-server) to build from source or verify a candidate archive. Start the bundled server with the absolute project path and an explicit loopback port, then open the printed launch URL in a browser on the host. From another computer, forward the same loopback port over SSH first.

In **Build settings**, choose the main document and engine, then turn on **Enable compilation** only for a trusted project. Use **Compile**, **Save** and **Go to PDF →**, and double-click PDF text to return to the source. See [browser workspace](browser-workspace.md) for install commands, SSH tunnel setup, recovery and security.

## Interface language

TeXPane follows Orca's UI language. It supports English and Simplified Chinese and falls back to English. The browser workspace uses the browser language. The VS Code extension follows the VS Code display language.

## If the preview is empty

| Symptom | What to check |
| --- | --- |
| Compile is disabled in Orca | Open the correct local or connected remote workspace, choose a project and main file, and turn on **Enable compilation** for a trusted project. |
| Compile is disabled in the browser workspace | Open **Build settings**, choose a main document and turn on **Enable compilation** for a trusted project. |
| **TeXPane requires a trusted workspace** in VS Code | Trust the workspace. TeXPane is disabled in Restricted Mode. |
| A tool works in the shell but fails in Orca | Check the PATH inherited by the desktop process. A GUI app may not load your shell profile. |
| A TeX tool is missing in VS Code or a remote workspace | Install TeX tools on the workspace host. In a VS Code Remote SSH window or Orca remote workspace, that is the project host. |
| A remote connection fails | See [managed SSH recovery](remote-development.md#recover-from-connection-problems) for Orca or [browser workspace troubleshooting](browser-workspace.md#troubleshooting) for the standalone server. |
| The PDF looks outdated | Save, check the selected engine and main file, then open Diagnostics. Refresh reloads the existing PDF. |
| The arrows do nothing | Build again to create matching SyncTeX data. Identical source files can prevent unique document identification. |
| A character is missing | Check that the selected engine supports the document fonts. For Chinese text, choose XeLaTeX and install `ctex` and the Fandol fonts. |

## Build from source

Source builds need Node.js 24 and npm. Run the following commands to stage a development copy in `dist/orca-plugin`, then select it with **Add plugin → From a folder**. Keep the folder in place while Orca uses it.

```sh
npm ci
npm run plugin:stage
```

Managed SSH does not require the standalone server archive. See [development](development.md) for all builds, tests and packaging.

[User guide](user-guide.md) · [Configuration](configuration.md) · [VS Code](vscode.md) · [Remote workspaces](remote-development.md) · [Browser workspace](browser-workspace.md) · [Report a problem](../CONTRIBUTING.md)
