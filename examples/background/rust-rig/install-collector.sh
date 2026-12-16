#!/usr/bin/env bash
set -euo pipefail
dest=${1:?Provide a destination directory for otelcol-contrib}
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    platform=linux_amd64
    digest=d18d46290e760f6bdd3bed1a5d867e3431609532f429976d70082f37418872b8 ;;
  Darwin-arm64)
    platform=darwin_arm64
    digest=0b4da1f3a069c99d4c065ddead9247c8a10a85c10879b439231ff4057db1b798 ;;
  *) echo "Install otelcol-contrib 0.167.0 for this platform manually" >&2; exit 1 ;;
esac
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
url=https://github.com/open-telemetry/opentelemetry-collector-releases/releases/download/v0.167.0
curl -fsSL --retry 3 "$url/otelcol-contrib_0.167.0_$platform.tar.gz" -o "$archive"
echo "$digest  $archive" | shasum -a 256 -c -
mkdir -p "$dest"
tar -xzf "$archive" -C "$dest" otelcol-contrib
