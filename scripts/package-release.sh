#!/bin/sh
set -eu

version=${1:?usage: package-release.sh VERSION OUTPUT_DIR}
out=${2:?usage: package-release.sh VERSION OUTPUT_DIR}
node=$(node -p 'process.execPath')
platform=$(node -p 'process.platform + "-" + process.arch')
case "$platform" in darwin-arm64|linux-x64|linux-arm64) ;; *) echo "Unsupported platform: $platform" >&2; exit 1 ;; esac
node_license=${node%/bin/node}/LICENSE
[ -f "$node_license" ] || { echo 'Use Node from an official distribution with its LICENSE' >&2; exit 1; }

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
trap 'exit 1' HUP INT TERM
mkdir -p "$out" "$stage/node_modules/.bin" "$stage/licenses"
cp ull .ull.mjs "$stage/"
printf '%s\n' "$version" > "$stage/VERSION"
cp -L "$node" "$stage/node_modules/.bin/node"
cp -R node_modules/highlight.js "$stage/node_modules/"
cp LICENSE "$stage/"
cp "$node_license" "$stage/licenses/Node.txt"
cp node_modules/tui/LICENSE "$stage/licenses/tui.txt"
chmod +x "$stage/ull" "$stage/node_modules/.bin/node"
"$stage/ull" --help >/dev/null
(cd "$stage" && ./node_modules/.bin/node -e 'require("highlight.js/lib/core"); require("highlight.js/lib/languages/markdown")')
asset=ull-$version-$platform.tar.gz
tar -C "$stage" -czf "$out/$asset" .
(cd "$out" && shasum -a 256 "$asset" > "$asset.sha256")
