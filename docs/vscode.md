# VS Code

TeXPane (`gengdy1545.texpane`) runs inside the local or Remote SSH workspace extension host. Files, TeX tools and output stay on the machine that holds the project. VS Code handles the SSH connection.

## Requirements

- VS Code 1.150 or later (`engines.vscode` is `^1.150.0`).
- A TeX distribution with `latexmk`, `synctex` and at least one of `pdflatex`, `xelatex` or `lualatex` on the machine that runs the workspace extension host. That is your computer for a local folder or the SSH host for a Remote SSH window. Install any classes, fonts and bibliography tools your project needs.
- A local folder or a VS Code Remote SSH workspace. Virtual workspaces are not supported because compilation and SyncTeX need project files and TeX tools on the workspace host.

Node.js is not needed on the project host for the extension. VS Code supplies the extension host runtime. Node.js 24 or newer is needed only to build TeXPane from source.

## Install

Install [TeXPane from Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=gengdy1545.texpane) or search for `@id:gengdy1545.texpane` in the **Extensions** view and select **Install**. For Remote SSH, connect first and install TeXPane in the remote window.

To install offline, [download and verify the VSIX](getting-started.md#verify-a-download) or [build it locally](getting-started.md#build-from-source). In the **Extensions** view, choose **… → Install from VSIX…** and select the file.

## Workspace Trust and compilation consent

TeXPane requires two separate opt-ins.

- **Workspace Trust.** The extension declares `untrustedWorkspaces.supported: false` and is disabled in Restricted Mode. Trust the workspace before using TeXPane. In Restricted Mode VS Code does not activate the extension, so its commands and views are unavailable until the workspace is trusted.
- **Compilation consent.** Trusting the workspace does not enable compilation. Compilation is off by default for each project. Run **TeXPane: Toggle Compilation** and confirm the prompt for the project root. The confirmation names the root and explains that TeX tools run on the workspace host. Run the command again to disable compilation.

Settings and consent are stored in extension host storage outside the project tree. They are keyed by both the workspace host and the canonical project root, so a local project and a Remote SSH project with the same path do not share settings or consent. Builds and revisions are stored under VS Code's extension global storage on the workspace host, outside the project.

TeX runs through `latexmk` with SyncTeX enabled, shell escape disabled, startup files ignored and a build directory outside the project. These flags do not sandbox untrusted TeX, which can still read files available to the user on the workspace host. Trust only projects you control. See [Security](../SECURITY.md).

## Open a project and build

TeXPane discovers LaTeX projects inside each workspace folder, including subdirectories such as `examples/texpane`. The sidebar follows the active TeX editor. Use the folder icon in the **Project** header to switch projects or the refresh icon to discover new ones. One project per workspace folder stays open at a time. Separate workspace folders can remain open together. Each project has its own main file, settings and compilation consent. For a first build, copy the [showcase example](../examples/texpane), an English two-page multi-file document built with pdfLaTeX. With more than one project, commands that need a project use the active file's project or prompt you to choose one.

1. Click **TeXPane** in the Activity Bar. The **Project** header shows the current directory. If several projects are available, use the folder icon to switch.
2. Check **Enable Compilation** and confirm the directory only if you trust the project. The main file, engine and compile mode appear below the checkbox. Click a value or its pencil icon to change it.
3. Save your work. Click the split T icon (**Open Preview**) in the `.tex` editor title bar, then **Compile** in the PDF toolbar. The button changes to **Stop** during a build.
4. Expand **Outline**, **Word Count** or **Diagnostics** as needed. Use **View: Open View** to restore a hidden view.

Main-file detection, `pdflatex` and **On save** are the defaults. Use **TeXPane: Select Main File**, **TeXPane: Select Compile Engine** and **TeXPane: Select Compile Mode** to change them.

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
| TeXPane: Locate in PDF | `texpane.forwardSync` | Jump from the saved cursor line to the PDF. |
| TeXPane: Count Words | `texpane.wordCount` | Count the current file or the whole project. |
| TeXPane: Select Project | `texpane.selectProject` | Switch the sidebar to another detected project. |
| TeXPane: Rescan Projects | `texpane.refreshProjects` | Detect projects again and refresh the selected project. |
| TeXPane: Select Count Scope | `texpane.selectWordScope` | Count the project, current file or selection in Word Count. |
| TeXPane: Count Settings | `texpane.selectWordCategories` | Choose categories for the sidebar totals. |
| TeXPane: Refresh Word Count | `texpane.refreshWordCount` | Recount the selected scope in the open Word Count view. |
| TeXPane: Show Build Log | `texpane.showLog` | Show the TeXPane output channel. |

Defaults are an auto-detected main file, `pdflatex` and **On save**. **Auto** waits for a pause in disk changes before building. In **Manual** mode, click **Compile** in the PDF toolbar or run **TeXPane: Compile** from the Command Palette. The command builds without opening a preview. A failed build keeps the last successful PDF and its matching SyncTeX data available. Multiple requests during a build queue at most one follow-up build.

## Preview and navigation

**TeXPane: Open Preview** opens and reveals the PDF preview beside the source (`ViewColumn.Beside`). **TeXPane: Locate in PDF** reveals it without taking focus. The preview toolbar has the following controls.

- **Compile** builds the project associated with this preview. **Stop** cancels a queued or running build.
- **Go to source** (T with a crosshair) finds the source at your reading position. In narrow panels only the icon is shown. Both location buttons appear once the project has SyncTeX data and compilation is enabled.
- Page indicator, zoom out, zoom level, zoom in and fit to width. Click the zoom level to reset to 100%.
- **Refresh PDF** reloads the existing PDF at the current position.
- **Find in PDF** searches the compiled text. Focus the preview and press **Ctrl+F** or **Cmd+F**. Press **Enter** or **Shift+Enter** to move through matches. Drag over PDF text to select and copy it. **Shift**-click extends the selection, including across pages.
- **Bookmarks and outline** opens the embedded outline and temporary page bookmarks. Reloading the PDF clears temporary bookmarks. In narrow panels, open **PDF tools** (the three dots).
- **Back to previous view** or **Alt+Left** restores the position and zoom after a jump. Hover over a linked citation or cross-reference to preview the destination, then click to follow it. Only links within the PDF are active.

Hold Ctrl or ⌘ while scrolling to zoom around the pointer. Click the zoom percentage to restore 100%.

The preview works offline. The webview loads `preview.css` and two bundled scripts. `pdf-assets.js` supplies character maps and standard fonts before `preview.js` starts PDF.js with its in-process worker. A strict Content Security Policy blocks network connections, inline scripts, external workers and frames. PDF bytes stream from the extension host in 256 KiB chunks pinned to a revision. Previews are limited to 256 MiB. The webview releases its context when hidden and reloads when shown again.

### Two-way SyncTeX

- **Forward SyncTeX.** Save the `.tex` file, place the cursor on a line and click the page and crosshair icon in the editor title bar or run **TeXPane: Locate in PDF**. The preview opens or is revealed without taking focus, and the matching location is highlighted. The file must be a `.tex` file inside the project and saved to disk.
- **Reverse SyncTeX.** Double-click text in the PDF to jump to the source line and column in VS Code. **Go to source** uses the current reading position. If no position is available, TeXPane asks you to double-click text in the PDF.

Both directions need a successful build with SyncTeX data and the `synctex` tool on the workspace host. If the PDF has changed since the last build, compile again and retry. Cross-file jumps open the target `.tex` file in VS Code at the matching line.

![VS Code with the TeXPane sidebar, main.tex and the corresponding line highlighted in the compiled PDF](images/vscode-synctex.png)

To try a jump across files, click **SyncTeX and project settings** in the outline, place the cursor in the equation and choose **Locate in PDF**. The [dark theme example](images/vscode-synctex-dark.png) shows the equation on page 2 with `02-sync.tex` open.

### Diagnostics

Compilation errors and warnings are mirrored into VS Code's Problems view as diagnostics with source **TeXPane**. Each diagnostic resolves to an allowed source file inside the project, with its line and column where the log provides them. Diagnostics are replaced on each project update, and diagnostics for files that no longer have messages are removed. The compile log is written to the **TeXPane** Output channel.

### Outline

The TeXPane sidebar contains **Outline** (`texpane.outline`). The visible outline selects the current section as you move the cursor. It shows a nested section tree from the project's main file across included files. Click a section to open its `.tex` file at the matching line. Click a diagnostic in **Diagnostics** to open the reported location. The header action opens the build log.

### Word count

Expand **Word Count** to count saved project content. Click **Scope** to choose the current file or the active selection. Selection counts include unsaved edits and are limited to 131,072 UTF-16 code units. The settings icon lets you change the categories used for totals. Open **Category breakdown** for details, or click a heading in **Section counts** to jump to its source. Closing the view pauses recounts.

**TeXPane: Count Words** asks whether to count the **Whole project** or the **Current file** when a `.tex` file is active. It reports English words and Chinese characters from saved file content for body and abstract prose, plus counts for inline math, display math, figures and tables. **Show Details** opens the **TeXPane** Output channel with the breakdown, including per-section counts and any notices. Counts use saved content, and macros or dynamic includes can make them approximate. A current BibTeX build supplies external references.

## Remote SSH

In a VS Code Remote SSH window, TeXPane runs in the normal workspace extension host on the SSH host. VS Code's own remote connection carries the extension. TeXPane does not start a separate server or tunnel.

- Install the VSIX in the Remote SSH window so it runs on the project host.
- TeX tools (`latexmk`, `synctex` and at least one engine) must be installed on the project host.
- Project files, build output, settings and consent are accessed on the project host through the extension host. Settings and consent stay separate per workspace host and canonical project root.
- Workspace Trust applies to the remote window. Compilation remains off until you enable it for that project.

## Coexistence with LaTeX Workshop

TeXPane provides its own Activity Bar icon, native sidebar views and commands. It does not contribute a language, grammar, custom editor, keybinding or configuration default, and it does not change LaTeX Workshop settings. Commands are namespaced `texpane.*`, and the two extensions can stay installed together.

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
| **Save the file before running forward SyncTeX.** | Save the active `.tex` file, then run **TeXPane: Locate in PDF** again. |
| **The PDF is too large to preview (limit 256 MB).** | The preview limit is 256 MiB. Reduce the PDF size. |
| **The PDF changed. Run the command again.** | A new build or revision replaced the PDF. Retry the command. |
| A tool works in a terminal but not in VS Code | Check the PATH of the workspace host and, for Remote SSH, of the remote extension host. |
| Builds run twice on save | Both TeXPane and LaTeX Workshop may be compiling on save. Disable automatic builds in one extension. |

[Getting started](getting-started.md) · [User guide](user-guide.md) · [Configuration](configuration.md) · [Remote workspaces](remote-development.md) · [Architecture](architecture.md) · [Development](development.md) · [Security](../SECURITY.md)
