#!/usr/bin/env bash
set -euo pipefail

version=1.7.12
sha=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8
dir="$(mktemp -d "${RUNNER_TEMP:?}/actionlint.XXXXXXXX")"
archive="$dir/actionlint.tar.gz"
curl --fail --location --silent --show-error --retry 3 \
  "https://github.com/rhysd/actionlint/releases/download/v$version/actionlint_${version}_linux_amd64.tar.gz" -o "$archive"
printf '%s  %s\n' "$sha" "$archive" | sha256sum -c -
tar -xzf "$archive" -C "$dir" actionlint
"$dir/actionlint"
