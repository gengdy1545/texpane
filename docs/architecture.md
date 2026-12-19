# Architecture

| Component | Responsibilities |
| --- | --- |
| `packages/core` | Project paths, configuration, main-file discovery, outline, word counts, compilation, watching and SyncTeX. |
| `packages/editor` | CodeMirror source editor, PDF.js preview, zoom math and visible text geometry. |
| `plugin` | Native project panel, document-session adapter and a trusted local worker. |
| `packages/server` | Loopback HTTP and event stream, authentication, static files and project API. |
| `packages/web` | Standalone browser shell, network client and file conflict handling. |

## Project lifecycle

The worker resolves the requested workspace, rejects remote records and shares initialization for a canonical project root. The panel and editor issue the same compile and stop requests. The origin field distinguishes which surface initiated an action. Project state stays outside the source tree.

A project session serializes saves and settings changes. Opening or refreshing a project indexes its allowed source files. Each entry holds hashes, root detection data, outline commands and references to figures. A file change replaces its entry. The outline stops at 64 nested files, 4,096 headings or 32,768 commands to bound repeated includes. Switching build mode needs no source reads. While latexmk runs it coalesces requests into one pending rerun. Watchers ignore hidden paths, build artifacts and nested checkouts. The initial scan records metadata for referenced images so delayed filesystem notifications do not trigger a redundant build.

The revision store keeps the PDF, SyncTeX file and metadata together. A new successful build advances the pointer. The viewer reads bounded chunks and checks the revision before navigation. Main-file changes and new builds invalidate stale lookups.

## Host boundaries

Orca owns document replacement and save. TeXPane looks up a normalized buffer fingerprint in the index, then verifies each candidate against disk. Ambiguity disables source-specific navigation. The worker sends the sidebar and editor a summary without the source tree, compiler log or tool paths. The browser asks for resolved tools through `GET /api/config` when the settings dialog opens.

Cross-file navigation opens the target through the host and queues a short-lived jump for its editor.

The isolated editor bundles a local PDF.js interpreter, CMaps and standard fonts. The build rejects unexpected dynamic compilation sites. The viewer measures the first page and the restored reading position before it renders. It measures the remaining pages in small batches, giving visible pages priority. Only nearby pages retain canvas backing stores. File bytes, page elements and PDF.js caches still grow with the document.

A future editor adapter can share the core and rendering code. It must implement the host’s document lifecycle and place file access, compilation and SyncTeX on the project machine.
