# TeXPane

Edit LaTeX and preview the compiled PDF side by side in Orca.

![Source and PDF preview](screenshots/editor-light.png)

## Install

TeXPane 0.1.0 needs Orca Desktop 1.4.313 or later and a TeX distribution with `latexmk`, `synctex` and at least one of `pdflatex`, `xelatex` or `lualatex`.

Run the following command in a terminal.

```sh
orca plugin install gengdy1545/texpane@v0.1.0
```

Outside Orca on Linux, use `orca-ide` in place of `orca`. Alternatively, extract [the release ZIP](https://github.com/gengdy1545/texpane/releases/download/v0.1.0/texpane-0.1.0-orca.zip), then in Orca select **Add plugin → From a folder** and choose the extracted folder. Keep the folder in place while Orca uses it. Disable any development copy before installing the release.

## First build

1. Open a local project and choose **TeXPane** for a `.tex` file.
2. Check the main file and engine in the sidebar. Enable compilation only if you trust the project.
3. Save your changes and click **Compile** above the preview.

Use **→** to find the cursor line in the PDF. Double-click the PDF to return to the source. **←** follows your last visible click or estimates the current reading position.

## Permissions

The trusted worker runs as your user. It uses `workspace:read` to identify the local workspace and `workspace:write` to open source files. These capabilities also expose workspace and terminal metadata and allow workspace management and built-in commands. Code changes in an approved development folder may run automatically.

TeXPane stores settings, logs and builds under `~/.texpane`. Disabling shell escape and latexmk startup files limits what a build can do. TeX can still read local files. The desktop worker declines remote projects.

[MIT license](LICENSE) · [Third-party notices](dist/THIRD_PARTY_NOTICES.txt)
