# Contributing

Start with the [development instructions](docs/development.md) and [architecture](docs/architecture.md). Keep host-specific code in its adapter. Keep changes to compilation, revision storage or document handling covered by a focused regression test.

Use the [showcase example](examples/texpane) or generate temporary input for a focused test. Include the smallest reproducible example, the relevant engine and expected outcome. Remove identifying paths, document text, access tokens and account information from screenshots and logs.

Open a draft PR to run the full CI suite before review. Feature branch pushes alone skip CI. See [required checks and failure diagnosis](docs/development.md#required-checks-and-failure-diagnosis).

Run `npm run check` and the tests for the changed area. Use `npm run format` to fix formatting. For packaging changes, follow the [release checklist](docs/development.md#ci-and-release-checks). For editor work, record which checks ran in Chromium and which ran in Orca Desktop. Include light and dark screenshots for visual changes. Report security issues privately as described in [Security](SECURITY.md).

## Maintainer workflow

Maintainers start each change with a short issue that states the problem and expected outcome. Use a lowerCamelCase branch name with a short prefix, for example `feature/remoteWorkspaces` or `fixbug/workspaceResolution`. Write conventional English commit messages, for example `feat: ...` or `fix: ...`. Use a pull request title that names the issue and outcome, for example `[Issue #123] Support remote Orca workspaces`. Review the change with another maintainer before submitting the pull request.

Public contributors can open issues and pull requests directly. The branch, commit and pull request conventions are recommended for contributor changes too.
