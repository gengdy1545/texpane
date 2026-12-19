# Change log

## 0.2.0 (Unreleased)

- Connect a paired Linux workspace from the Orca sidebar. TeXPane verifies the SSH destination and starts a temporary service only after you click **Connect**. Compilation requires separate consent.
- Keep your project, preview and settings when switching sidebars or returning to a connected workspace. Idle background sessions close after 30 minutes.
- Choose a LaTeX project inside the active workspace. Open **Main file** to select a detected root or browse for another `.tex` file, even when only one root was detected.
- Run the browser workspace locally or through an SSH tunnel with the standalone server archive. The server keeps its own settings and compilation permissions.

## 0.1.0

- Optional Orca source editor with a native project panel, PDF preview, diagnostics, outline and bilingual counts.
- Cross-file SyncTeX navigation and pointer-anchored zoom with bounded canvas allocation.
- Local compilation through latexmk with three engines, dependency watching and retention of the last successful PDF.
- Standalone loopback workspace for a local browser or a forwarded connection to the project host.
- Workspace-scoped actions, conflict detection and project trust controls.
- English and Simplified Chinese interfaces, incremental source indexing and on-demand tool discovery.
