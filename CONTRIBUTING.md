# Contributing

Start with the [development instructions](docs/development.md) and [architecture](docs/architecture.md). Keep host-specific code in its adapter. Keep changes to compilation, revision storage or document handling covered by a focused regression test.

Use synthetic projects under `tests/fixtures` or create temporary ones during tests. Include the smallest reproducible example, the relevant engine and expected outcome. Remove identifying paths, document text, access tokens and account information from screenshots and logs.

Run `npm run format`, `npm run check:unused` and the tests for the changed area. For editor work, record which checks ran in Chromium and which ran in Orca Desktop. Include light and dark screenshots for visual changes.
