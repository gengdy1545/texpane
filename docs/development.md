# Development

Use Node.js 24 and npm. CI exercises macOS and Linux. Install TeX Live with latexmk, SyncTeX, BibTeX, all three engines, ctex, Fandol and the LaTeX extra packages. Install Orca 1.4.313 or point `ORCA_BIN` at its CLI. Linux CI extracts the CLI and panel test kit from the checksum-pinned Orca desktop package. It runs the CLI under Node.js without installing or starting the desktop application.

```sh
npm ci
npm run build
npm run plugin:stage
npm run test:unit
```

The browser tests need Python 3.12 or newer, Chromium and either Poppler (`pdfinfo` and `pdftotext`) or PyMuPDF.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r tests/browser/requirements.txt
python -m playwright install --only-shell chromium
npm run release:check
```

If Poppler is unavailable, install PyMuPDF in the virtual environment. To use another browser binary set `TEXPANE_CHROMIUM`. To use another Python environment set `TEXPANE_PYTHON`.

| Command | Scope |
| --- | --- |
| `npm run dev` | Watch browser scripts and styles. Run `npm start -- --project /path/to/project` in a second terminal after a build. |
| `npm run lint`, `npm run format:check`, `npm run typecheck` | Static analysis, formatting and strict TypeScript checks. |
| `npm run check:unused` | Detect unused files and packages, missing dependencies and unresolved imports. |
| `npm run test:unit` | Core, shared editor, worker and server tests with stand-ins for TeX. |
| `npm run test:integration` | Real PDF generation and SyncTeX on isolated fixtures. |
| `npm run test:orca` | Validate and inspect the built development plugin, run the host test kit and check its surfaces. |
| `npm run test:e2e` | Four Chromium flows using the built server and a simulated Orca bridge, plus a mixed-page PDF geometry check. |
| `npm run verify` | Static checks, application build, Vitest, plugin packaging and Orca validation. |
| `npm run release:check` | Full local verification including the staged directory and browser flows. No publishing. |

Use `npm run format` to apply Prettier. Rebuild after editing plugin code. The test kit and Chromium bridge cannot verify desktop permissions, native input or workspace switching. See [architecture](architecture.md) for the host boundaries and [benchmarks](../benchmarks/README.md) for repeatable measurements.

## CI and release checks

Each push and pull request runs static checks, macOS and Linux unit tests, source read limits, TeX integration, Orca CLI checks and five Chromium checks. The weekly workflow adds dependency audit, coverage and a clean offline rebuild. Scheduled and manual workflows need to be on the default branch.

Before shipping a build, run these checks from a clean commit.

1. Run `npm ci`, `npm run check:unused`, `npm audit` and `npm run release:check`. Check versions, the change log, PDF.js changes, font licenses and bundled notices.
2. Install `dist/orca-plugin` in Orca Desktop. Review permissions. Open copies of the [examples](../tests/fixtures). Test both themes, narrow layouts, saves, conflicts, cancellation, error recovery, navigation and reopening files. Check physical trackpad input and remote workspace rejection separately.
3. Add a `## X.Y.Z` entry to `CHANGELOG.md` and align all workspace versions with the manifest. Run `node scripts/prepare-release.mjs vX.Y.Z` with Info-ZIP's `zip` and `unzip` installed. Check the extracted files, notes and checksum in `dist/release`.

## Publish a GitHub release

Run **Actions → Publish Release** on `master`. Leave the tag blank for a read-only rehearsal. The workflow runs CI, validates the distribution with Orca and verifies the ZIP against the staged files. Download the candidate from the workflow run to test it.

To publish, enter the exact tag, such as `v0.1.0`. A separate job checks the current head of `master`, verifies the candidate checksum and pushes an annotated tag on a distribution commit. The tag contains the runnable plugin at its root. The release notes link to the source commit and the release includes the ZIP and SHA-256 checksum. The job never moves an existing tag. If publishing stops after the push, verify the remote tag against the candidate before completing the release with `gh release create --verify-tag`.

Test a fresh install from the tag. Community listing is a separate decision. The workflow does not change repository topics. See the [directory requirements](https://orca.dev/plugins/add) and [listing policy](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-listing-policy.md).
