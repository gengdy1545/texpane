# Using TeXPane

## Edit and build

Orca owns the document and disk saves. Choose TeXPane when opening a `.tex` file, or keep using Orca's text editor. TeXPane leaves ordinary PDF files alone. Save before compiling manually. Choose the [build mode](configuration.md) in the project sidebar.

Click an outline entry or a diagnostic to open its source line. If the file opens in Orca's text editor, switch to TeXPane to follow the pending jump. If edits overlap with changes on disk, review both versions between the conflict markers before saving.

## Read and navigate

- Click **→** to highlight the current line in the PDF. Selecting text leaves the preview in place.
- Double-click a point in the PDF to jump to its source. Equations, figures and tables may map several lines to one box.
- Click **←** to follow your last visible PDF click. Without one, TeXPane estimates the reading position from visible text.
- Drag the divider to resize the panes. In a narrow window or PDF-only view, look for the arrows in the toolbar.
- Scroll to read. Hold Ctrl or ⌘ while scrolling to zoom around the pointer. Pinch works when the host forwards the gesture. Click the percentage to restore 100% or use **Fit to width**.

## Count words

Expand **Word count** for English words and Chinese characters. The default includes the body and abstract. Adjust the scope and categories to include headings, captions, references or appendices. Equations and citations have separate counts.

Project and file counts use saved content. Selection counts use the current editor buffer. Only totals cross the worker bridge for a selection. The built-in counter works without compilation. A current BibTeX build supplies external references. Macros and dynamic includes can make counts approximate.

## Remote projects

The desktop worker cannot run a compiler through Orca's remote workspace API. It rejects remote paths. For an SSH project, run the standalone workspace on the machine that holds the files and TeX installation.

From the TeXPane checkout on that machine, run

```sh
npm ci
npm run build
bin/texpane --project /path/to/project --port 43127
```

On your computer, forward the same loopback port.

```sh
ssh -N -L 127.0.0.1:43127:127.0.0.1:43127 user@host
```

Open the full launch URL in your local browser, including the token fragment. Keep it private. Matching ports allow the server to check the Host header. Stop the server and tunnel when finished.

For a local browser session, omit the tunnel and let the launcher select a port. See [security](../SECURITY.md) for the trust model.
