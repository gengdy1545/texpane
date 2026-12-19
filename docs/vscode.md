# VS Code

TeXPane 0.2.0 is also a VS Code extension (`gengdy1545.texpane`) for local folders and VS Code Remote SSH workspaces. It runs in the workspace extension host, so project files and TeX tools stay on the machine that holds the project. VS Code Remote SSH uses VS Code's own remote connection. For Orca remote workspaces see [remote workspaces](remote-development.md). For browser editing see [browser workspace](browser-workspace.md).

## First use

After [installing the preview VSIX](#install), open a trusted folder containing your LaTeX project and open a `.tex` file. Press **F1** to open the Command Palette (命令面板) for each command.

1. Run **TeXPane: Toggle Compilation** (切换编译开关) once and confirm for this trusted project.
2. Run **TeXPane: Compile** (编译).
3. Run **TeXPane: Open Preview** (打开预览). Compilation alone does not open the preview.
4. Open the **LaTeX Outline** view in Explorer. It has no separate activity bar icon; if it is hidden, run **View: Open View** and choose **LaTeX Outline**.

Main-file detection, `pdflatex` and **On save** are the defaults. Use **TeXPane: Select Main File**, **TeXPane: Select Compile Engine** and **TeXPane: Select Compile Mode** to change them.

## Requirements

- VS Code 1.150 or later (`engines.vscode` is `^1.150.0`).
- A TeX distribution with `latexmk`, `synctex` and at least one of `pdflatex`, `xelatex` or `lualatex` on the machine that runs the workspace extension host. That is your computer for a local folder or the SSH host for a Remote SSH window. Install any classes, fonts and bibliography tools your project needs.
- A local folder or a VS Code Remote SSH workspace. Virtual workspaces are not supported because compilation and SyncTeX need project files and TeX tools on the workspace host.

Node.js is not needed on the project host for the extension. VS Code supplies the extension host runtime. Node.js 24 or newer is needed only to build TeXPane from source.

## Install

To try the 0.2.0 preview, build a VSIX from the [source checkout](https://github.com/gengdy1545/texpane) with Node.js 24 and npm.

```sh
npm ci
npm run package:vscode
npm run check:vscode
```

The package is in `dist/release/texpane-0.2.0.vsix`. If you received a candidate archive with `SHA256SUMS`, verify its checksum before installing. The command fails if the entry is missing or the digest does not match.

```sh
# Linux
line="$(grep '  texpane-0\.2\.0\.vsix$' SHA256SUMS)" && test -n "$line" && printf '%s\n' "$line" | sha256sum -c -
# macOS
line="$(grep '  texpane-0\.2\.0\.vsix$' SHA256SUMS)" && test -n "$line" && printf '%s\n' "$line" | shasum -a 256 -c -
```

Install the VSIX in VS Code.

1. Open the Extensions view, choose **... → Install from VSIX...** and select `texpane-0.2.0.vsix`. From a terminal, run `code --install-extension texpane-0.2.0.vsix`.
2. For Remote SSH, connect to the host and open the remote window first, then install the VSIX there. VS Code installs a workspace extension in the remote workspace extension host, where it can read the project files and run the TeX tools on the project host.

## Workspace Trust and compilation consent

TeXPane requires two separate opt-ins.

- **Workspace Trust.** The extension declares `untrustedWorkspaces.supported: false` and is disabled in Restricted Mode. Trust the workspace before using TeXPane. In Restricted Mode VS Code does not activate the extension, so its commands and views are unavailable until the workspace is trusted.
- **Compilation consent.** Trusting the workspace does not enable compilation. Compilation is off by default for each project. Run **TeXPane: Toggle Compilation** and confirm the prompt for the project root. The confirmation names the root and explains that TeX tools run on the workspace host. Run the command again to disable compilation.

Settings and consent are stored in extension host storage outside the project tree. They are keyed by both the workspace host and the canonical project root, so a local project and a Remote SSH project with the same path do not share settings or consent. Builds and revisions are stored under VS Code's extension global storage on the workspace host, outside the project.

TeX runs through `latexmk` with SyncTeX enabled, shell escape disabled, startup files ignored and a build directory outside the project. These flags do not sandbox untrusted TeX, which can still read files available to the user on the workspace host. Trust only projects you control. See [Security](../SECURITY.md).

## Open a project and build

Each workspace folder is treated as a project root. If you add a subfolder as another root on the same host, it owns its main file, compilation consent and automatic builds. Saving there does not trigger a parent build. Folders that resolve to the same canonical root share one project. Open a folder containing your LaTeX project and open a `.tex` file. For a first build, copy the [showcase example](../examples/texpane), an English two-page multi-file document built with pdfLaTeX. With more than one project, commands that need a project use the active file's project or prompt you to choose one.

All commands are in the Command Palette under the **TeXPane** category.

| Command | ID | Purpose |
| --- | --- | --- |
| TeXPane: Open Preview | `texpane.openPreview` | Open or reveal the PDF preview beside the source. |
| TeXPane: Compile | `texpane.compile` | Build the current project with the selected main file and engine. |
| TeXPane: Stop Compilation | `texpane.stop` | Stop an active build. |
| TeXPane: Select Main File | `texpane.selectMain` | Choose **Auto-detect**, the current file or a detected main document. |
| TeXPane: Select Compile Engine | `texpane.selectEngine` | Choose `pdflatex`, `xelatex` or `lualatex`. |
| TeXPane: Select Compile Mode | `texpane.selectCompileMode` | Choose **On save**, **Auto** or **Manual**. |
| TeXPane: Toggle Compilation | `texpane.toggleCompilation` | Enable or disable compilation consent for the project. |
| TeXPane: Forward Sync to PDF | `texpane.forwardSync` | Jump from the saved cursor line to the PDF. |
| TeXPane: Count Words | `texpane.wordCount` | Count the current file or the whole project. |

Defaults are an auto-detected main file, `pdflatex` and **On save**. **Auto** waits for a pause in disk changes before building. **Manual** builds only when you run **TeXPane: Compile**. Compiling alone does not open the preview; run **TeXPane: Open Preview** as well. A failed build keeps the last successful PDF and its matching SyncTeX data available. Multiple requests during a build queue at most one follow-up build.

## Preview and navigation

**TeXPane: Open Preview** opens and reveals the PDF preview beside the source (`ViewColumn.Beside`). **TeXPane: Forward Sync to PDF** reveals it without taking focus. The preview toolbar has the following controls.

- **Go to source** reverse-syncs from the current reading position.
- Page indicator, zoom out, zoom level, zoom in and fit to width. Click the zoom level to reset to 100%.
- **Refresh PDF** reloads the existing PDF at the current position.

Hold Ctrl or ⌘ while scrolling to zoom around the pointer. Click the zoom percentage to restore 100%. The preview is a VS Code webview with a strict Content Security Policy. It makes no network connections and allows no inline scripts, workers or frames. Only the bundled `preview.js` and `preview.css` are loaded. PDF.js, CMaps and standard fonts are bundled in the extension, and the PDF.js worker runs in-process. PDF bytes stream from the extension host in 256 KiB chunks pinned to a revision, and previews are limited to 256 MiB. The webview does not retain hidden context. It reloads when the panel is shown again.

### Two-way SyncTeX

- **Forward SyncTeX.** Save the `.tex` file, place the cursor on a line and run **TeXPane: Forward Sync to PDF**. The preview opens or is revealed without taking focus, and the matching location is highlighted. The file must be a `.tex` file inside the project and saved to disk.
- **Reverse SyncTeX.** Double-click text in the PDF to jump to the source line and column in VS Code. **Go to source** uses the current reading position. If no position is available, TeXPane asks you to double-click text in the PDF.

Both directions need a successful build with SyncTeX data and the `synctex` tool on the workspace host. If the PDF has changed since the last build, compile again and retry. Cross-file jumps open the target `.tex` file in VS Code at the matching line.

![VS Code showing the showcase example LaTeX source and compiled PDF preview in separate editor groups, with SyncTeX highlighting between source and PDF](images/vscode-synctex.png)

The highlight links a source line to its PDF text. The highlighted paragraph describes Orca. In VS Code, run **TeXPane: Open Preview** after compiling.

### Diagnostics

Compilation errors and warnings are mirrored into VS Code's Problems view as diagnostics with source **TeXPane**. Each diagnostic resolves to an allowed source file inside the project, with its line and column where the log provides them. Diagnostics are replaced on each project update, and diagnostics for files that no longer have messages are removed. The compile log is written to the **TeXPane** Output channel.

### Outline

The Explorer contains a **LaTeX Outline** view (`texpane.outline`). It has no separate activity bar icon; if it is hidden, run **View: Open View** and choose **LaTeX Outline**. It shows a nested section tree from the project's main file across included files. Click a section to open its `.tex` file at the matching line. With more than one project, the view lists projects first.

### Word count

**TeXPane: Count Words** asks whether to count the **Whole project** or the **Current file** when a `.tex` file is active. It reports English words and Chinese characters from saved file content for body and abstract prose, plus counts for inline math, display math, figures and tables. **Show Details** opens the **TeXPane** Output channel with the breakdown, including per-section counts and any notices. Counts use saved content, and macros or dynamic includes can make them approximate. A current BibTeX build supplies external references.

## Remote SSH

In a VS Code Remote SSH window, TeXPane runs in the normal workspace extension host on the SSH host. VS Code's own remote connection carries the extension. TeXPane does not start a separate server or tunnel.

- Install the VSIX in the Remote SSH window so it runs on the project host.
- TeX tools (`latexmk`, `synctex` and at least one engine) must be installed on the project host.
- Project files, build output, settings and consent are accessed on the project host through the extension host. Settings and consent stay separate per workspace host and canonical project root.
- Workspace Trust applies to the remote window. Compilation remains off until you enable it for that project.

VS Code Remote SSH is independent of the Orca plugin and the standalone [browser workspace](browser-workspace.md).

## Coexistence with LaTeX Workshop

TeXPane contributes only its commands and the **LaTeX Outline** Explorer view. It does not contribute a language, grammar, custom editor, keybinding or configuration default, and it does not change LaTeX Workshop settings. Commands are namespaced `texpane.*`, and the two extensions can stay installed together.

If both extensions compile on save, disable automatic compilation in one of them, for example by setting TeXPane's compile mode to **Manual** or turning off LaTeX Workshop's build-on-save. TeXPane's preview and SyncTeX navigation are independent of LaTeX Workshop's PDF viewer.

## Interface language and limits

TeXPane follows the VS Code display language. English and Simplified Chinese are supported. Other locales fall back to English.

- Preview PDF size limit is 256 MiB, streamed in 256 KiB chunks.
- Diagnostics are limited to 300 entries per project update.
- Outline uses the shared core limits of 64 nested files, 4,096 headings and 32,768 commands.
- One project is supported per workspace folder. Folders with the same canonical root share one project. Virtual workspaces are unsupported.

## Troubleshooting

| Message or symptom | What to check |
| --- | --- |
| TeXPane commands are missing or the extension does not activate | Trust the workspace. TeXPane is disabled in Restricted Mode and does not activate until the workspace is trusted. |
| **Compilation is disabled for this project. Enable it with the TeXPane: Toggle Compilation command.** | Run **TeXPane: Toggle Compilation** and confirm for this project. |
| **A required TeX tool was not found on the workspace host.** | Install `latexmk`, `synctex` and an engine on the workspace host. In a Remote SSH window this is the SSH host, not your local computer. Check the PATH seen by the VS Code workspace extension host. |
| **No compilable main file was found. Select a main file first.** | Run **TeXPane: Select Main File** and choose the main document. |
| **No successfully compiled PDF with SyncTeX data is available.** | Compile successfully after selecting the main file and engine, then retry. |
| **Save the file before running forward SyncTeX.** | Save the active `.tex` file, then run **TeXPane: Forward Sync to PDF** again. |
| **The PDF is too large to preview (limit 256 MB).** | The preview limit is 256 MiB. Reduce the PDF size. |
| **The PDF changed. Run the command again.** | A new build or revision replaced the PDF. Retry the command. |
| A tool works in a terminal but not in VS Code | Check the PATH of the workspace host and, for Remote SSH, of the remote extension host. |
| Builds run twice on save | Both TeXPane and LaTeX Workshop may be compiling on save. Disable automatic builds in one extension. |

[Getting started](getting-started.md) · [User guide](user-guide.md) · [Configuration](configuration.md) · [Remote workspaces](remote-development.md) · [Browser workspace](browser-workspace.md) · [Architecture](architecture.md) · [Development](development.md) · [Security](../SECURITY.md)
