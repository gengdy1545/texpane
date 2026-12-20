# Getting started

Pick one host and build the [example project](../examples/texpane). The example uses pdfLaTeX and produces two pages. Copy the entire folder so `main.tex` can find `texpane-note.sty`, `sections/` and `figures/`.

## Before you start

Install a TeX distribution on the computer that holds your files. For the example, include the TeX Live collections `latex`, `latexrecommended`, `latexextra` and `fontsrecommended`, including TeX Gyre Pagella, TeX Gyre Heros and Latin Modern Mono. Check the tools in a terminal on that computer.

```sh
latexmk -v
pdflatex --version
synctex help
```

TeXPane supports pdfLaTeX, XeLaTeX and LuaLaTeX. For Chinese documents, try XeLaTeX with `ctex` and the Fandol fonts. The interface follows your host's language and supports English and Simplified Chinese.

## Verify a download

Get the package and `SHA256SUMS` from the same [release](https://github.com/gengdy1545/texpane/releases) or candidate build. For unreleased changes without a candidate, [build from source](#build-from-source).

| Host | Package for 0.2.0 |
| --- | --- |
| [Orca Desktop](#orca-desktop) | `texpane-0.2.0-orca.zip` |
| [VS Code](#vs-code) | `texpane-0.2.0.vsix` |
| [Browser](#browser-workspace) | `texpane-0.2.0-server.zip` |

In the download folder, set `file` to your package name. Continue only if the result says **OK**.

```sh
file=texpane-0.2.0-orca.zip
awk -v file="$file" '$2 == file {print}' SHA256SUMS | shasum -a 256 -c -
```

On Linux, you can replace `shasum -a 256 -c -` with `sha256sum -c -`.

## Orca Desktop

1. In Orca Desktop 1.4.313 or later, install [TeXPane from the Orca directory](https://orca.dev/plugins/gengdy1545/texpane) or run `orca plugin install gengdy1545/texpane` for the latest published version. Both install as `gengdy1545.texpane`. Review the [worker permissions](../SECURITY.md#trust-boundaries) before enabling it.
2. Open the example workspace and `main.tex`. In the TeXPane sidebar, check the [selected project](user-guide.md#choose-a-project), main file and pdfLaTeX engine.
3. For a project you trust, turn on **Enable compilation**, save and click **Compile** above the PDF.
4. Put the cursor in a paragraph and click **→** between the panes. Double-click the highlighted PDF text to return.

**Testing a ZIP or a local build.** Choose **Add plugin → From a folder** and select the extracted folder containing `orca-plugin.json` or your built `dist/orca-plugin`. Keep it in place. Orca identifies a fresh folder install as `local.texpane` and requests approval separately. If both copies are installed, enable only the one you want to use.

For a [paired Linux worktree](remote-development.md), configure OpenSSH on the desktop and install Node.js 22+ and TeX on the project host. Review the environment in the sidebar and click **Connect** before choosing a project. Switching workspaces preserves the session. Disconnecting removes its temporary settings and build output.

## VS Code

1. In VS Code 1.150 or later, [install the VSIX](vscode.md#install) in the local or Remote SSH window where you will work.
2. Open the trusted example folder and `main.tex`. Choose **TeXPane** in the Activity Bar, check the root and select **Enable Compilation**.
3. Save and click **Open Preview** above the source, then **Compile** above the PDF. Use **Locate in PDF** above the source and double-click PDF text to return.

## Browser workspace

On the project host, install Node.js 22+ and [start the standalone server](browser-workspace.md#start-the-server) with the absolute project path. Open the printed launch URL privately. For remote access, [forward the loopback port](browser-workspace.md#use-from-another-computer-over-ssh) first.

In **Build settings**, choose the main document and engine. Turn on **Enable compilation** for the trusted example. Save and click **Compile**.

## If the preview is empty

| Symptom | Next step |
| --- | --- |
| Compile is disabled | Check the project and main file. Enable compilation only if you trust that directory. |
| VS Code commands are missing | Check Workspace Trust and confirm the extension is installed on the workspace host. |
| A tool works in the shell only | Check the PATH inherited by the desktop application or remote process. |
| A build failed | Read the first diagnostic and install required classes or fonts. Check [project settings](configuration.md) if the engine is wrong. |
| A remote connection fails | Follow [connection recovery](remote-development.md#recover-from-connection-problems). |

## Build from source

Use the full source checkout, Node.js 24+, npm, `zip` and `unzip`. Run `npm ci --ignore-scripts` once at the repository root. Choose the command for your host.

| Command | Output |
| --- | --- |
| `npm run plugin:stage` | Install `dist/orca-plugin` as a folder in Orca. |
| `npm run package:vscode` | Install the VSIX under `dist/release/`. |
| `npm run build` | Run `npm start -- --project /absolute/path/to/project --port 43127`. |

For the complete local test and packaging sequence see [Development](development.md).
