# TeXPane

Compile LaTeX and preview the PDF beside your source in VS Code, locally or in a VS Code Remote SSH workspace. TeXPane runs in the workspace extension host, so project files and TeX tools stay on the machine that holds the project.

## First use

Open a trusted folder containing your LaTeX project and open a `.tex` file.

1. Run **TeXPane: Toggle Compilation** once and confirm for this trusted project.
2. Run **TeXPane: Compile**.
3. Run **TeXPane: Open Preview**. Compilation alone does not open the preview.
4. Open the **LaTeX Outline** view in Explorer. It has no separate activity bar icon; if it is hidden, run **View: Open View** and choose **LaTeX Outline**.

Main-file detection, `pdflatex` and **On save** are the defaults. Install the extension first if needed; see **Install** below.

## Features

- **Local and Remote SSH workspaces.** TeXPane declares the `workspace` extension kind and runs in VS Code's normal workspace extension host. In a Remote SSH window it runs on the project host. No separate TeXPane server or tunnel is needed, and TeX tools run where the files are.
- **Workspace Trust and explicit compilation consent.** TeXPane is disabled in Restricted Mode. After you trust the workspace, compilation is still off for each project until you run **TeXPane: Toggle Compilation** and confirm. TeX runs through `latexmk` with SyncTeX enabled, shell escape disabled and startup files ignored. These flags do not sandbox untrusted TeX. Trust only projects you control.
- **Side-by-side preview.** **TeXPane: Open Preview** opens the PDF preview beside the source. The webview is offline, with a strict Content Security Policy and bundled PDF.js, CMaps and standard fonts.
- **Two-way SyncTeX.** **TeXPane: Forward Sync to PDF** highlights the cursor position in the PDF. Double-click text in the PDF, or click **Go to source**, to jump back to the source. Both directions need a successful build with SyncTeX data.
- **Diagnostics, outline and word counts.** Compilation errors and warnings appear as VS Code diagnostics in the Problems view. The **LaTeX Outline** view in Explorer shows sections across included files. **TeXPane: Count Words** counts English words and Chinese characters for the current file or the whole project from saved content.
- **Coexists with LaTeX Workshop.** TeXPane contributes commands in the `texpane.*` namespace and an Explorer view. It does not contribute a language, grammar, custom editor, keybinding or configuration default, so it can stay installed beside LaTeX Workshop. If both compile on save, disable automatic builds in one of them.

## Requirements

- VS Code 1.150 or later.
- A TeX distribution with `latexmk`, `synctex` and at least one of `pdflatex`, `xelatex` or `lualatex` on the workspace host. That is your computer for a local folder or the SSH host for a Remote SSH window. Install any classes, fonts and bibliography tools the project needs.
- A local folder or a Remote SSH workspace. Virtual workspaces are not supported.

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
2. For Remote SSH, connect to the host first, then install the VSIX in that remote window so it runs in the remote workspace extension host. TeX tools must be installed on that host.

## First build

Each workspace folder is treated as a project root. With more than one project, commands that need a project use the active file's project or prompt you to choose one. For a first build, copy the [showcase example](https://github.com/gengdy1545/texpane/tree/master/examples/texpane), an English two-page multi-file document built with pdfLaTeX.

1. Open a trusted folder containing the project and open a `.tex` file.
2. Run **TeXPane: Select Main File**, **TeXPane: Select Compile Engine** and **TeXPane: Select Compile Mode** as needed. Main-file auto-detection, `pdflatex` and On save are the defaults.
3. Run **TeXPane: Toggle Compilation** once and confirm only for projects you trust.
4. Save, then run **TeXPane: Compile** or let the selected compile mode build. Run **TeXPane: Open Preview** to see the PDF beside the source; compiling alone does not open the preview.

All commands are in the Command Palette under the **TeXPane** category. If the **LaTeX Outline** view is hidden, run **View: Open View** and choose **LaTeX Outline**.

## Commands

| Command | ID |
| --- | --- |
| TeXPane: Open Preview | `texpane.openPreview` |
| TeXPane: Compile | `texpane.compile` |
| TeXPane: Stop Compilation | `texpane.stop` |
| TeXPane: Select Main File | `texpane.selectMain` |
| TeXPane: Select Compile Engine | `texpane.selectEngine` |
| TeXPane: Select Compile Mode | `texpane.selectCompileMode` |
| TeXPane: Toggle Compilation | `texpane.toggleCompilation` |
| TeXPane: Forward Sync to PDF | `texpane.forwardSync` |
| TeXPane: Count Words | `texpane.wordCount` |

## Links

- [VS Code guide](https://github.com/gengdy1545/texpane/blob/master/docs/vscode.md)
- [Getting started](https://github.com/gengdy1545/texpane/blob/master/docs/getting-started.md)
- [Security and trust model](https://github.com/gengdy1545/texpane/blob/master/SECURITY.md)
- [Remote workspaces for Orca](https://github.com/gengdy1545/texpane/blob/master/docs/remote-development.md)
- [Browser workspace](https://github.com/gengdy1545/texpane/blob/master/docs/browser-workspace.md)
- [Change log](https://github.com/gengdy1545/texpane/blob/master/CHANGELOG.md)
- [Source, issues and contributing](https://github.com/gengdy1545/texpane)
- [MIT license](https://github.com/gengdy1545/texpane/blob/master/LICENSE)

Third-party notices for bundled PDF.js, CMaps and fonts ship in the extension package as `THIRD_PARTY_NOTICES.txt`.
