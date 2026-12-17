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
cp -R node_modules/highlight.js node_modules/sharp node_modules/detect-libc node_modules/semver "$stage/node_modules/"
mkdir -p "$stage/node_modules/@img"
vips="node_modules/@img/sharp-libvips-$platform"
cp -R node_modules/@img/colour "node_modules/@img/sharp-$platform" "$vips" "$stage/node_modules/@img/"
vips_version=$(node -p "require('./$vips/package.json').version")
cp "$vips/README.md" "$stage/licenses/libvips.md"
printf '\nSource and build scripts: https://github.com/lovell/sharp-libvips/tree/v%s\n' "$vips_version" >> "$stage/licenses/libvips.md"
cp LICENSE "$stage/"
cp "$node_license" "$stage/licenses/Node.txt"
cp node_modules/tui/LICENSE "$stage/licenses/tui.txt"
chmod +x "$stage/ull" "$stage/node_modules/.bin/node"
"$stage/ull" --help >/dev/null
(cd "$stage" && ./node_modules/.bin/node -e 'require("sharp"); require("highlight.js/lib/core"); require("highlight.js/lib/languages/markdown")')
asset=ull-$version-$platform.tar.gz
tar -C "$stage" -czf "$out/$asset" .
bytes=$(wc -c < "$out/$asset")
echo "$asset: $bytes bytes"
[ "$bytes" -le 67108864 ] || { echo 'Archive exceeds 64 MiB' >&2; exit 1; }
(cd "$out" && shasum -a 256 "$asset" > "$asset.sha256")
