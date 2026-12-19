# TeXPane

Edit LaTeX and preview the compiled PDF side by side in Orca. Compile locally or connect a remote project workspace.

![TeXPane showing the showcase example source beside its compiled PDF](screenshots/editor-light.png)

## Install

TeXPane 0.2.0 needs Orca Desktop 1.4.313 or later. Local compilation also needs a TeX distribution with `latexmk`, `synctex` and at least one of `pdflatex`, `xelatex` or `lualatex` on the computer running Orca. For a paired Orca Linux worktree, TeX and Node.js 24 or newer run on the project host, and the computer running Orca needs OpenSSH configured for that host; see [remote workspaces](https://github.com/gengdy1545/texpane/blob/master/docs/remote-development.md#prerequisites).

For the 0.2.0 preview, [build the plugin from source](https://github.com/gengdy1545/texpane/blob/master/docs/getting-started.md#build-from-source). In Orca, select **Add plugin → From a folder** and choose `dist/orca-plugin`. If you have a verified candidate ZIP, extract it and choose the extracted folder instead. Keep the folder in place while Orca uses it.

## First build

1. Open a local or connected remote workspace and choose **TeXPane** for a `.tex` file. If the workspace contains several projects, choose one under **Project**.
2. Check the main file and engine in the sidebar. Enable compilation only if you trust the project.
3. Save your changes and click **Compile** above the preview.

Use **→** to find the cursor line in the PDF. Double-click the PDF to return to the source. **←** follows your last visible click or estimates the current reading position.

## Remote workspaces

Open the paired Linux workspace in Orca. Choose an **Environment** if prompted, review the host and click **Connect**. TeXPane starts a temporary service over SSH and checks the workspace root. Choose a project and enable compilation only if you trust it.

Switching sidebars or windows keeps the connection open. You can return to a background workspace within 30 minutes to resume work. **Disconnect** stops the service and removes temporary settings and build output. A fresh connection starts with compilation disabled.

Orca remote workspaces use only this managed SSH flow. For browser editing on a project host, the separate [browser workspace](https://github.com/gengdy1545/texpane/blob/master/docs/browser-workspace.md) distribution does not use the plugin. See [remote workspaces](https://github.com/gengdy1545/texpane/blob/master/docs/remote-development.md) for prerequisites, recovery and security.

## Permissions

The trusted worker runs as your user. It uses `workspace:read` to identify the active workspace and `workspace:write` to open source files. These capabilities also expose workspace and terminal metadata and allow workspace management and built-in commands. Code changes in an approved development folder may run automatically.

For managed remote workspaces, the worker reads Orca host, environment and worktree metadata through the Orca CLI. If prompted, choose an **Environment**; only the chosen environment is queried. OpenSSH starts only after you review the verified environment and click **Connect**. It does not install software globally or save tokens or connection endpoints. Connecting or selecting a project does not trust the project or enable compilation. TeX runs on the project host with shell escape and latexmk startup files disabled. These flags do not sandbox untrusted TeX. TeXPane stores local settings, logs and builds under `~/.texpane`. Managed remote state lives in a temporary runtime directory that is removed on disconnect.

[MIT license](https://github.com/gengdy1545/texpane/blob/master/LICENSE) · [Remote workspaces](https://github.com/gengdy1545/texpane/blob/master/docs/remote-development.md) · [Browser workspace](https://github.com/gengdy1545/texpane/blob/master/docs/browser-workspace.md)

Third-party notices ship in `dist/THIRD_PARTY_NOTICES.txt`.
