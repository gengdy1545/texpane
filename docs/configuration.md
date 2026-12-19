# Project settings

Each project has its own configuration. Open the TeXPane sidebar to change it. In Orca, choose the project inside the workspace first; see [Choose a project](user-guide.md#choose-a-project). For an Orca remote project, the same controls apply after you connect. For the standalone browser workspace, the controls are under **Build settings**.

| Setting | Default | Behavior |
| --- | --- | --- |
| Enable compilation | Off | Allows TeX to run for this project. Turning it off clears pending builds. Use **Stop compilation** for an active build. Managed SSH sessions start with this off again. |
| Main file | Auto-detect | In Orca, select a detected root or browse the [project’s .tex files](user-guide.md#choose-a-main-file). Clear a manual choice with **Restore automatic selection**. In the browser workspace and VS Code, choose **Auto-detect**. |
| Engine | pdfLaTeX | Choose pdfLaTeX, XeLaTeX or LuaLaTeX. |
| When to compile | On save | Auto waits for a pause in disk changes. Manual builds only on request. The browser workspace can also save idle edits. |

TeXPane runs `latexmk` with SyncTeX enabled, shell escape disabled and startup files ignored. Multiple requests during a build queue at most one follow-up build. A failed build leaves the last successful PDF and matching SyncTeX data available.

Local Orca projects use `~/.texpane` by default. The standalone server used by the [browser workspace](browser-workspace.md) stores its own settings, consent and build output under `~/.texpane/browser` by default and accepts `--state-dir`, `--port`, `--no-watch` and `--json`. Keep the state directory outside the project and the JSON startup output private. Existing browser users of the previous shared default must enable compilation again for trusted projects. Explicitly choosing the same state directory for both hosts shares project settings and consent. Settings persist across restarts until you remove them.

Managed SSH starts a temporary server in workspace mode with an ephemeral state directory inside a private runtime directory. Its settings and build output do not persist after the managed session ends, compilation is disabled again for each new managed session, and reconnecting rediscovers projects inside the workspace. See [remote workspaces](remote-development.md).
