# Project settings

Each project has its own configuration. Open the TeXPane sidebar to change it.

| Setting | Default | Behavior |
| --- | --- | --- |
| Enable compilation | Off | Allows TeX to run for this project. Turning it off clears pending builds. Use Stop for an active build. |
| Main file | Auto-detect | TeXPane looks for a document root. Choose a file to pin it, or select Auto-detect to clear the override. |
| Engine | pdfLaTeX | Choose pdfLaTeX, XeLaTeX or LuaLaTeX. |
| When to compile | On save | Auto waits for a pause in disk changes. Manual builds only on request. The browser workspace can also save idle edits. |

TeXPane runs `latexmk` with SyncTeX enabled, shell escape disabled and startup files ignored. Multiple requests during a build queue at most one follow-up build. A failed build leaves the last successful PDF and matching SyncTeX data available.

Settings and build output live under `~/.texpane` by default. The standalone launcher accepts `--state-dir`, `--port`, `--no-watch` and `--json`. Keep the state directory outside the project and the JSON startup output private.
