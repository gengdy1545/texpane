# TeXPane for Orca

Edit LaTeX and read the compiled PDF in one tab. The TeXPane sidebar follows your workspace and keeps project settings, the document outline, diagnostics and English and Chinese counts together.

![LaTeX and its compiled PDF side by side in Orca](screenshots/editor-light.png)

## Install

Use Orca Desktop 1.4.313 or later. Install [TeXPane from the Orca directory](https://orca.dev/plugins/gengdy1545/texpane) or run `orca plugin install gengdy1545/texpane`. Both install as `gengdy1545.texpane`. Review the permissions below before you enable the plugin.

For a [release ZIP](https://github.com/gengdy1545/texpane/releases), verify the checksum, extract it and choose **Add plugin → From a folder**. Select the folder containing `orca-plugin.json` and keep it in place. A fresh folder install uses `local.texpane` and needs separate approval.

Install `latexmk`, `synctex` and pdfLaTeX, XeLaTeX or LuaLaTeX on the machine that holds your project.

## First build

1. Open a workspace and a `.tex` file. For a working example, copy the entire [sample project](https://github.com/gengdy1545/texpane/tree/master/examples/texpane).
2. In **TeXPane**, check the selected project, **Main file** and **Engine**. Use `main.tex` and pdfLaTeX for the sample.
3. Turn on **Enable compilation** only if you trust the project. Save your file and click **Compile** above the PDF.
4. Click **→** between the panes to find the cursor line in the PDF. Double-click PDF text to return to its source. **←** follows your reading position.

A failed build leaves the last successful PDF visible. Check **Diagnostics** for the first error. See the [user guide](https://github.com/gengdy1545/texpane/blob/master/docs/user-guide.md) for project discovery, navigation and counts.

## Remote workspaces

Open a paired Linux worktree in Orca. The desktop needs OpenSSH and a matching SSH host entry. The remote host needs Node.js 22 or later and TeX. Review the selected environment and click **Connect** to start a temporary service. Choose the project and enable compilation separately.

Switching workspaces keeps the session open. **Disconnect** removes the temporary settings and build output. A new session starts with compilation off. See [remote setup and recovery](https://github.com/gengdy1545/texpane/blob/master/docs/remote-development.md).

## Permissions

The trusted worker runs as your user. TeXPane uses `workspace:read` to identify the active workspace and `workspace:write` to open files. These grants also allow access to workspace and terminal metadata, workspace management and built-in commands. Changes to an approved development folder may run automatically.

TeXPane stores local settings and builds under `~/.texpane`. It reads pairing information through the Orca CLI and starts SSH only after you choose **Connect**. TeX can read files available to your account even with shell escape disabled.

Also available for [VS Code](https://marketplace.visualstudio.com/items?itemName=gengdy1545.texpane).

[Security](https://github.com/gengdy1545/texpane/blob/master/SECURITY.md) · [Report an issue](https://github.com/gengdy1545/texpane/issues) · [MIT license](https://github.com/gengdy1545/texpane/blob/master/LICENSE)

Bundled licenses are in `dist/THIRD_PARTY_NOTICES.txt`.
