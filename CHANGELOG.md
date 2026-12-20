# Change log

## 0.2.0 (Unreleased)

### Orca

- Open TeX files in a split editor by default. Jump across included files while keeping the PDF position, zoom and pane widths.
- Switch workspaces without dropping the selected project, compilation settings or live SSH session. The sidebar reuses project summaries and hidden previews release page bitmaps.
- Connect to a paired Linux workspace on demand. TeXPane checks the SSH target and Node.js runtime, then starts a temporary service. Compilation requires separate consent.

### VS Code

- Use the native editor and TeXPane sidebar in local folders and Remote SSH windows. Select a main file and engine, browse the outline, check English and Chinese counts and follow diagnostics.
- Build and stop from the PDF toolbar. Use SyncTeX in either direction. Workspace Trust and per-project compilation consent apply separately.

### Browser and builds

- Run the prebuilt browser and managed SSH services on Node.js 22 or newer. Browser workspaces use their own settings and keep drafts across build target changes.
- Keep the last good PDF after a build error, ignore jumps from stale previews and resolve included files consistently across the outline and word counts.
- Verify the Orca ZIP, server ZIP and VSIX against one SHA-256 manifest.

## 0.1.0

- Initial Orca and browser release with local builds, PDF preview, SyncTeX and bilingual counts.
