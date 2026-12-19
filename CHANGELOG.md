# Change log

## 0.2.0 (Unreleased)

- Keep external edits recoverable during browser saves and keep drafts open when changing the build target. Browser settings now default to `~/.texpane/browser`. Users of the old shared default must enable compilation again for trusted projects.
- Keep browser sessions separate across ports, preserve Orca document bindings across project switches and isolate nested workspace folders in VS Code.
- Ignore navigation from an outdated PDF or closed preview, and use the same include resolution order for the outline and word counts.

- Connect a paired Linux workspace from the Orca sidebar. TeXPane verifies the SSH destination and starts a temporary service only after you click **Connect**. Compilation requires separate consent.
- Keep your project, preview and settings when switching sidebars or returning to a connected workspace. Idle background sessions close after 30 minutes.
- Choose a LaTeX project inside the active workspace. Open **Main file** to select a detected root or browse for another `.tex` file, even when only one root was detected.
- Run the browser workspace locally or through an SSH tunnel with the standalone server archive. The server keeps its own settings and compilation permissions.
- VS Code extension for local folders and Remote SSH workspaces, running in the normal workspace extension host with no separate server or tunnel. It provides side-by-side PDF preview, two-way SyncTeX, diagnostics, the LaTeX Outline view in Explorer and bilingual word counts.
- VS Code Workspace Trust and separate per-project compilation consent. TeXPane is disabled in Restricted Mode, compilation stays off until explicitly confirmed, and settings and consent are stored per workspace host and project root.
- Build a reproducible `texpane-X.Y.Z.vsix` and verify it against the same checksum file as the Orca and server archives. Release tags contain only the Orca plugin. Publishing to the VS Code Marketplace is a separate step.
- A single English showcase project in `examples/texpane` walks through a first build, source navigation and remote setup with pdfLaTeX. The plugin cover and theme screenshots show the showcase example. Simplified Chinese interface and word count support remain, with Chinese XeLaTeX coverage in the isolated tests.

## 0.1.0

- Optional Orca source editor with a native project panel, PDF preview, diagnostics, outline and bilingual counts.
- Cross-file SyncTeX navigation and pointer-anchored zoom with bounded canvas allocation.
- Local compilation through latexmk with three engines, dependency watching and retention of the last successful PDF.
- Standalone loopback workspace for a local browser or a forwarded connection to the project host.
- Workspace-scoped actions, conflict detection and project trust controls.
- English and Simplified Chinese interfaces, incremental source indexing and on-demand tool discovery.
