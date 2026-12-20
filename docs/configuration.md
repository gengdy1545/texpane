# Project settings

Each project has its own configuration. Open the TeXPane sidebar to change it. In Orca, choose the project inside the workspace first. See [Choose a project](user-guide.md#choose-a-project). For an Orca remote project, the same controls apply after you connect.

| Setting | Default | Behavior |
| --- | --- | --- |
| Enable compilation | Off | Allows TeX to run for this project. Turning it off clears pending builds. Use **Stop compilation** for an active build. Managed SSH sessions start with this off again. |
| Main file | Auto-detect | In Orca, select a detected root or browse the [project’s .tex files](user-guide.md#choose-a-main-file). Clear a manual choice with **Restore automatic selection**. In VS Code, choose **Auto-detect**. |
| Engine | pdfLaTeX | Choose pdfLaTeX, XeLaTeX or LuaLaTeX. |
| When to compile | On save | Auto waits for a pause in disk changes. Manual builds only on request. |

TeXPane runs `latexmk` with SyncTeX enabled, shell escape disabled and startup files ignored. Multiple requests during a build queue at most one follow-up build. A failed build leaves the last successful PDF and matching SyncTeX data available.

## Where settings and builds live

- **Orca Desktop** keeps local project settings and build output under `~/.texpane` by default.
- **Orca managed SSH** keeps settings and builds in a private temporary directory on the project host. Switching workspaces preserves the connection. Disconnecting removes that directory. After reconnecting, [choose a project and enable compilation](remote-development.md) again.
- **VS Code** uses [extension storage](vscode.md#workspace-trust-and-compilation-consent) on the workspace host. Local and Remote SSH projects have separate settings and compilation consent, even at the same path.
