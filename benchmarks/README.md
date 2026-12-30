# Benchmarks

Use Node.js 24 with `npm ci`. Each run prints one JSON record per case. Compare the same machine and browser over several runs. CI checks source reads because timings depend on the filesystem and runner load.

## Project operations

`npm run bench` builds the plugin and runs its worker against temporary projects with 10, 100 and 1,000 TeX files. Each project includes up to 100 sections from its main file. The remaining files participate in discovery and editor matching.

The output reports serialized state bytes, elapsed milliseconds and `.tex` reads through Node's promise-based `readFile` for opening, binding a unique buffer, changing compile mode, counting words and refreshing the outline after one external edit. The last time includes the watcher debounce. After packaging, `node benchmarks/project.mjs --check` enforces the read limits.

## PDF preview

Set up [Chromium and Playwright](../docs/development.md) and run `npm run bench:pdf`. The script bundles the shared viewer and serves generated 20-, 200- and 500-page PDFs over loopback to Chromium. It measures time to the first painted reference pixel, load completion and the 95th percentile frame interval across 36 wheel events. The largest sampled and final canvas storage estimates use four bytes per pixel. Frames are sampled until first paint and during the wheel sequence. They exclude PDF.js caches, browser memory and GPU buffers.

The last record drags over a page with 4,000 separately positioned words. It reports the time until the text can be selected, main thread and script time per pointer move, layouts and added elements. Main thread time includes painting the highlight.

Run `npm run bench:pdf -- --check` to verify that the first page renders before the entire document is measured and that an immediate jump to a landscape page uses its actual dimensions. The check also requires that dragging over the dense page causes no layout and adds no elements.

Use `npm run bench:pdf -- --extra-mib 50` or `100` to add an unused stream to each PDF. This isolates transfer and parsing overhead. Image decoding and complex typography need separate tests.
