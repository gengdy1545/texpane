# Using TeXPane

This guide covers the TeXPane panel and editor in Orca. For VS Code commands see [VS Code](vscode.md).

## Choose a project

TeXPane discovers LaTeX projects only inside the current Orca workspace. It does not scan outside the workspace or follow symbolic links. Automatic selection applies only when the scan is complete and exactly one project is found.

- **One project** opens automatically, including a project in a subdirectory. The panel hides the project selector.
- **Several projects** appear in the **Project** menu. Select one to load its settings and preview.
- **No project detected** shows **Choose main file** when the workspace contains readable `.tex` files. Pick a file and click **Use this file**. Its parent directory becomes the project. After adding files, click **Scan again**.
- **Incomplete scan** leaves the selection to you. Hover over **Scan again** to check whether some folders may be missing.

An open editor stays associated with its first identified workspace path. After switching projects, open the target file in the new project to use preview and navigation there.

Selecting a project switches the project controls, main file, outline, word count, diagnostics and compilation settings to that project. Each project keeps its own settings and compilation consent. Choosing or changing a project does not trust it or enable compilation. For a remote workspace, connect first; TeXPane then discovers projects inside the connected workspace. See [remote workspaces](remote-development.md).

### Choose a main file

Open **Main file** to see the detected document roots. The menu stays available even if TeXPane finds only one root or none at all. For files with the same name, check the project-relative path.

To use a file that is missing from the list, choose **Choose another .tex file…**, select it in the tree and click **Use this file**. The tree excludes nested projects. Switch projects first if the document belongs to another project.

After a manual choice, **Restore automatic selection** lets TeXPane pick the document root again.

## Edit and build

Orca owns the document and disk saves. Choose TeXPane when opening a `.tex` file, or keep using Orca's text editor. TeXPane leaves ordinary PDF files alone. Save before compiling manually. Choose the project, main file, engine and **When to compile** in the project sidebar; see [Choose a project](#choose-a-project) and [configuration](configuration.md).

Orca opens `.tex` files in TeXPane by default. An explicit editor choice for a file takes precedence. Click an outline entry or a diagnostic to open its source line. If the file opens in Orca's text editor, switch to TeXPane to follow the pending jump. If edits overlap with changes on disk, review both versions between the conflict markers before saving.

### Find and replace in Orca

Press **Cmd+F** on macOS or **Ctrl+F** on Windows and Linux. Use **Enter** and **Shift+Enter** to move between matches. Toggle **Aa** for case, **ab** for whole words or `.*` for regular expressions. **Select all** selects every match.

Expand the arrow beside the search field to replace one match or all matches. Read-only documents hide the replacement controls. Press **Esc** to return to the source.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/search-dark.png">
  <img alt="TeXPane search and replacement controls above the source" src="images/search-light.png">
</picture>

## Read and navigate

### PDF reading tools

Click inside the preview to use these shortcuts. In a narrow pane, open **PDF tools** (the three dots) for the same toolbar controls.

- Drag over text and press **Cmd+C** or **Ctrl+C** to copy it. Hold the pointer at the edge of the preview to scroll while you select, or **Shift**-click to extend the selection, including across pages. Text selection and search depend on the text encoded in the PDF. Scanned images do not have selectable text unless they include a text layer.
- Choose **Find in PDF** or press **Cmd+F** or **Ctrl+F**. The preview highlights matches as it scans the document. Press **Enter** for the next result, **Shift+Enter** for the previous result and **Esc** to close search.
- Hover over a linked citation, equation, figure or section number to preview its destination. Click to jump. Use **Back to previous view** or **Alt+Left** to restore the previous position and zoom. The PDF needs internal links, typically supplied by `hyperref`. External URLs stay inactive.
- Choose **Bookmarks and outline** to navigate the embedded PDF outline. Expand a heading to see its children. **Bookmark this page** adds a temporary shortcut for this PDF revision. Reloading or rebuilding the PDF clears temporary bookmarks and navigation history.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/pdf-reader-dark.png">
  <img alt="Hovering over citation 7 in the Orca PDF preview shows the reference on page 2" src="images/pdf-reader-light.png">
</picture>

### SyncTeX and zoom

- Click **→** to highlight the current line in the PDF. Selecting text leaves the preview in place.
- Double-click a point in the PDF to jump to its source. Equations, figures and tables may map several lines to one box.
- Click **←** to follow your last visible PDF click. Without one, TeXPane estimates the reading position from visible text.
- When a PDF jump opens a different source file, TeXPane restores the reading position, zoom and pane widths for that PDF revision. A new tab loads its own preview.
- Drag the divider to resize the panes. In a narrow window or PDF-only view, look for the arrows in the toolbar.
- Scroll to read. Hold Ctrl or ⌘ while scrolling to zoom around the pointer. Pinch works when the host forwards the gesture. Click the percentage to restore 100% or use **Fit to width**.

Try **→** on line 21 of the [example](../examples/texpane/main.tex). The PDF highlights the matching line below the title. See the split editor in [light](images/orca-editor-light.png) or [dark](images/orca-editor-dark.png) mode.

## Count words

Expand **Word count** to see English words and Chinese characters in the body and abstract. Open **Category breakdown** for individual totals, including equations and citations, or **Section counts** to jump to a section. Use **Count settings** to change the scope or include headings, captions, references and appendices. The panel shows the active scope for a file or selection. When an information icon appears beside the refresh button, click it to review any limits or skipped content.

See how the same example breaks down [by category](images/orca-panel-light.png) and [by section](images/orca-panel-dark.png) in the Orca sidebar.

Project and file counts use saved content for the selected project. With **Selection** active, the editor counts the current selection on demand and returns only totals to the panel. The built-in counter works without compilation. A current BibTeX build supplies external references. Macros and dynamic includes can make counts approximate.

## Remote projects

For a paired Orca Linux worktree, open the remote workspace and open the TeXPane panel. TeXPane reads Orca metadata without starting OpenSSH. If Orca identifies the workspace host, the panel shows the verified environment and **Connect**. If Orca cannot identify it, choose an **Environment**; TeXPane queries only that environment. Click **Connect** to start a temporary matching service on the project host with a same-port loopback tunnel. After connecting, choose a project inside the workspace as described in [Choose a project](#choose-a-project). Use **Disconnect** to end the session.

Compilation is disabled for each remote project until you enable it separately for a trusted project. Disconnecting or losing the SSH session stops the temporary service and removes its ephemeral state. Reconnecting starts fresh state and rediscovers projects. See [remote workspaces](remote-development.md) for prerequisites, connection steps, recovery, limits and security.

Review [security](../SECURITY.md) for the trust model.
