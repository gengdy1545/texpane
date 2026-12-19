# Getting started

## Install

TeXPane 0.1.0 needs Orca Desktop 1.4.313 or later and a TeX distribution with `latexmk`, `synctex` and at least one of `pdflatex`, `xelatex` or `lualatex`. Install any fonts, classes and bibliography tools your project needs.

Run the following command in a terminal.

```sh
orca plugin install gengdy1545/texpane@v0.1.0
```

Outside Orca on Linux, run `orca-ide plugin install gengdy1545/texpane@v0.1.0`. Alternatively, extract [the release ZIP](https://github.com/gengdy1545/texpane/releases/download/v0.1.0/texpane-0.1.0-orca.zip) and in Orca's plugin manager select **Add plugin → From a folder**, then choose the extracted folder.

Review the [worker permissions](../SECURITY.md) before approving. Disable any development copy before installing the release.

Node.js 24 and npm are needed only for source builds.

```sh
npm ci
npm run plugin:stage
```

That stages a development copy in `dist/orca-plugin`, which you can choose with **Add plugin → From a folder**. Keep the folder in place while Orca uses it.

## Compile a document

1. Open a local project. For a first build, copy the [oscillator example](../tests/fixtures/oscillator-en) to a temporary folder. Include its `sections` directory.
2. Open `waves.tex` with TeXPane. In the project sidebar, check **Main file** and choose **pdfLaTeX**. The example requires TikZ, amsmath and booktabs.
3. Turn on **Enable compilation** for this trusted example. Save and click **Compile** above the preview.
4. Place the cursor in a paragraph and click **→**. Double-click the corresponding PDF text to return.

TeXPane follows Orca's UI language. It supports English and Simplified Chinese and falls back to English. The standalone workspace uses the browser language.

## If the preview is empty

| Symptom | What to check |
| --- | --- |
| Compile is disabled | Open the correct local workspace, choose a main file and check the project trust switch. |
| A tool works in the shell but fails in Orca | Check the PATH inherited by the desktop process. A GUI app may not load your shell profile. |
| The PDF looks outdated | Save, check the selected engine and main file, then open Diagnostics. Refresh reloads the existing PDF. |
| The arrows do nothing | Build again to create matching SyncTeX data. Identical source files can prevent unique document identification. |
| A character is missing | Check that the selected engine supports the document fonts. Try the [Chinese example](../tests/fixtures/oscillator) with XeLaTeX and Fandol. |

[User guide](user-guide.md) · [Configuration](configuration.md) · [Report a problem](../CONTRIBUTING.md)
