# TeXPane for VS Code

Keep your native LaTeX editor and open a PDF beside it. Build with latexmk, follow a paragraph across included files with SyncTeX, and check the outline, diagnostics and bilingual counts in the TeXPane sidebar.

[Command reference](https://github.com/gengdy1545/texpane/blob/master/docs/vscode.md#open-a-project-and-build) · [Example project](https://github.com/gengdy1545/texpane/tree/master/examples/texpane) · [Troubleshooting](https://github.com/gengdy1545/texpane/blob/master/docs/vscode.md#troubleshooting)

## Requirements

Use VS Code 1.150 or later with a local folder or Remote SSH workspace. Install `latexmk`, `synctex` and at least one of pdfLaTeX, XeLaTeX or LuaLaTeX where the project lives. VS Code supplies the extension runtime. In Remote SSH, install TeXPane in the remote window and put the TeX tools on the SSH host.

To install a downloaded package, [verify the VSIX](https://github.com/gengdy1545/texpane/blob/master/docs/getting-started.md#verify-a-download) and run **Extensions: Install from VSIX…**.

## First preview

1. Open a trusted project folder and a `.tex` file. To try the example, open the complete example folder and choose `main.tex`.
2. Select **TeXPane** in the Activity Bar. Check **Project**, **Main file** and **Engine**. Choose **Enable Compilation** and confirm the project directory.
3. Save the file and click the split T icon (**Open Preview**) above the editor. Choose **Compile** in the PDF toolbar. The button changes to **Stop** during a build.
4. Place the cursor on a saved line and click **Locate in PDF**. Double-click text on the page to jump back to its source.

## While you write

| Task | Where to look |
| --- | --- |
| Switch projects or engines | Use the folder button in **Project** or edit an individual setting. |
| Navigate long documents | Choose a heading in **Outline** or use **Go to source** in the PDF toolbar. |
| Check a limit | Expand **Word Count** and choose the project, current file or selection. |
| Fix a failed build | Open **Diagnostics** or run **TeXPane: Show Build Log**. The previous PDF remains available. |

TeXPane is disabled in Restricted Mode and virtual workspaces. Workspace Trust lets the extension activate. Compilation requires separate consent for each project because TeX can read files available to your account. Settings and builds are stored outside the project on the workspace host.

Also available for [Orca](https://orca.dev/plugins/gengdy1545/texpane).

[Security](https://github.com/gengdy1545/texpane/blob/master/SECURITY.md) · [Report an issue](https://github.com/gengdy1545/texpane/issues) · [MIT license](https://github.com/gengdy1545/texpane/blob/master/LICENSE)
