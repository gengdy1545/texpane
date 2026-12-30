# Change log

## 0.2.5 (Unreleased)

### Orca

- Copied PDF text now matches the words you drag across. Selection follows the visible letters in justified text and in every embedded font.
- Dragging past the end of a line or into a margin keeps the current line and column instead of selecting distant paragraphs.
- A PDF selection survives scrolling. Copying across many pages includes every selected page, and **Shift**-click extends the selection.
- Overlapping highlights keep an even color.

### VS Code

- The shared PDF preview includes the same selection and copy fixes.

## 0.2.4

### Orca

- Select, copy and search text in the PDF preview. Use the embedded outline and temporary page bookmarks to navigate long documents.
- Hover over a citation, equation, figure or section link to preview its destination. Click to follow it, then use **Back** or **Alt+Left** to restore the previous position and zoom.
- Read numbered references at a larger size in two-column papers. The preview uses the display's pixel density and releases its canvas when dismissed.

### VS Code

- The shared PDF preview adds text selection, search, internal links, reference previews, navigation history and bookmarks. In narrow panes, open **PDF tools** to access the controls.

## 0.2.3

### Orca

- Fix false SSH connection failures when OpenSSH changes its diagnostic output. TeXPane now verifies the temporary service through the tunnel before sending credentials.
- Stop workspace requests and event streams as soon as either SSH process exits.

### VS Code

- The VSIX shares the release version. VS Code features and settings are unchanged.

## 0.2.2

### Orca

- Use Cmd+F or Ctrl+F to search read-only TeX documents. Press Esc to return focus to the source. Editing stays disabled and replacement controls remain hidden.

### VS Code

- The VSIX shares the release version. VS Code features and settings are unchanged.

### Builds and distribution

- Publish the same packages verified by CI on the release commit. The release workflow checks the source revision, package versions, release notes and checksums before publishing.

## 0.2.1

### Orca

- Connect to a paired Linux workspace even when no local worktree is open. Returning to the workspace also restores the PDF preview if a focus change interrupted the project read.
- Find and replace text in a compact toolbar that follows the editor theme and language. Expand replacement controls when needed and select multiple matches at once.

### VS Code

- The VSIX shares the release version. VS Code editing and Remote SSH behavior are unchanged.

## 0.2.0

### Orca

- Open TeX files in a split editor by default. Jump across included files while keeping the PDF position, zoom and pane widths.
- Switch workspaces without dropping the selected project, compilation settings or live SSH session. The sidebar reuses project summaries and hidden previews release page bitmaps.
- Connect to a paired Linux workspace on demand. TeXPane checks the SSH target and Node.js runtime, then starts a temporary service. Compilation requires separate consent.

### VS Code

- Use the native editor and TeXPane sidebar in local folders and Remote SSH windows. Select a main file and engine, browse the outline, check English and Chinese counts and follow diagnostics.
- Build and stop from the PDF toolbar. Use SyncTeX in either direction. Workspace Trust and per-project compilation consent apply separately.

### Builds and distribution

- Orca includes the remote workspace service. It runs on Node.js 22 or newer on the paired Linux host.
- Keep the last good PDF after a build error, ignore jumps from stale previews and resolve included files consistently across the outline and word counts.
- Verify the Orca ZIP and VSIX against one SHA-256 manifest.

## 0.1.0

- Initial Orca release with local builds, PDF preview, SyncTeX and bilingual counts.
