#!/usr/bin/env bash
# The server archive omits the declarative panel test kit. Use the CLI and
# matching resources from the desktop package without installing or opening it.
set -euo pipefail
version=1.4.313
sha=aaf512e7be31901540eeb128756987076f6f167817a298be9fcf277f66a447bb
dir="$(mktemp -d "${RUNNER_TEMP:?}/orca.XXXXXXXX")"
archive="$dir/orca.deb"
curl --fail --location --silent --show-error --retry 3 \
  "https://github.com/stablyai/orca/releases/download/v$version/orca-ide_${version}_amd64.deb" -o "$archive"
printf '%s  %s\n' "$sha" "$archive" | sha256sum -c -
dpkg-deb --extract "$archive" "$dir/desktop"
app="$dir/desktop/opt/Orca/resources/app.asar.unpacked"
test -s "$app/resources/plugins/declarative/orca-test-register.mjs"
cli="$app/out/cli/index.js"
chmod u+x "$cli"
"$cli" --version
printf 'ORCA_BIN=%s\n' "$cli" >> "${GITHUB_ENV:?}"
