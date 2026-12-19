<img src="plugin/icon.png" width="64" alt="">

# TeXPane

Write LaTeX in [Orca](https://orca.dev) with a live PDF beside your source. Compile locally and jump between files and pages with SyncTeX.

![TeXPane showing a LaTeX article and its compiled PDF side by side](plugin/screenshots/cover.png)

TeXPane finds your main document, builds on save and keeps the last good PDF if a build fails. The sidebar shows the outline, diagnostics and separate counts for English words and Chinese characters.

## Install 0.1.0

Install Orca Desktop 1.4.313 or later and a TeX distribution with `latexmk`, `synctex` and at least one of `pdflatex`, `xelatex` or `lualatex`. Node.js is needed only to build from source.

Run the following command in a terminal.

```sh
orca plugin install gengdy1545/texpane@v0.1.0
```

Outside Orca on Linux, use `orca-ide` in place of `orca`. Alternatively, extract [the release ZIP](https://github.com/gengdy1545/texpane/releases/download/v0.1.0/texpane-0.1.0-orca.zip), then choose **Add plugin → From a folder** in Orca and select the extracted folder.

Review the [worker permissions](SECURITY.md) before approving. Enable compilation only for projects you trust. Disable any development copy before installing the release.

[Installation](docs/getting-started.md) · [User guide](docs/user-guide.md) · [Development](docs/development.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
