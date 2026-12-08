#!/bin/sh
set -eu

color() { [ -z "${NO_COLOR-}" ] && [ "${TERM:-dumb}" != dumb ]; }
progress_visible=false
clear_progress() {
  if "$progress_visible"; then printf '\r\033[K' >&2; progress_visible=false; fi
}
progress() {
  if [ -t 2 ] && color; then
    printf '\r\033[K\033[1;32mull\033[0m  \033[2m%s\033[0m' "$1" >&2
    progress_visible=true
  fi
}
finish() {
  clear_progress
  if [ -t 1 ] && color; then printf '\033[1;32mull\033[0m  %s\n' "$1"
  else printf 'ull  %s\n' "$1"; fi
}
fail() { clear_progress; printf 'ull: %s\n' "$1" >&2; exit 1; }
trap clear_progress EXIT
trap 'exit 1' HUP INT TERM
modify_path=true
case "$#:${1-}" in
  0:) ;;
  1:--no-modify-path) modify_path=false ;;
  *) fail 'usage: sh install.sh [--no-modify-path]' ;;
esac

case "$(uname -s):$(uname -m)" in
  Darwin:arm64) platform=darwin-arm64 ;;
  Linux:x86_64) platform=linux-x64 ;;
  Linux:aarch64|Linux:arm64) platform=linux-arm64 ;;
  *) fail 'supported platforms: macOS Apple Silicon, Linux x86-64 and ARM64' ;;
esac

repo=https://github.com/marcelcases/ull/releases
install=$HOME/.local/share/ull
bin=$HOME/.local/bin
link=$bin/ull
fetch() { curl --proto '=https' --proto-redir '=https' -fsSL --retry 2 "$@"; }

if [ -L "$install" ] || { [ -e "$install" ] && [ ! -f "$install/.ull-install" ]; }; then
  fail "$install already exists; leaving it untouched"
fi
if [ -e "$link" ] || [ -L "$link" ]; then
  conflict="$link already exists; leaving it untouched"
  [ -f "$install/.ull-install" ] && [ -L "$link" ] || fail "$conflict"
  target=$(readlink "$link")
  case "$target" in
    "$install"/v*/ull) ;;
    *) fail "$conflict" ;;
  esac
  target_version=${target#"$install"/}
  target_version=${target_version%/ull}
  printf '%s\n' "$target_version" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || fail "$conflict"
fi

progress 'checking for the latest version…'
version=$(fetch "$repo/latest/download/VERSION") || fail 'could not check the latest release'
printf '%s\n' "$version" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || fail 'invalid release version'
case "$version" in *[!v.0-9]*) fail 'invalid release version' ;; esac
release=$install/$version
if [ "${target-}" = "$release/ull" ] && [ -x "$release/ull" ]; then
  finish "up to date · $version"
else
  mkdir -p "$bin" "${install%/*}"
  work=$(mktemp -d "${install%/*}/.ull.XXXXXXXX")
  link_work=
  cleanup() { clear_progress; rm -rf "$work"; if [ -n "$link_work" ]; then rm -rf "$link_work"; fi; }
  trap cleanup EXIT
  if [ ! -e "$release" ]; then
    progress "downloading ${version}…"
    asset=ull-$version-$platform.tar.gz
    source=$repo/download/$version
    fetch "$source/$asset" -o "$work/$asset" || fail 'could not download ull'
    progress 'verifying download…'
    expected=$(fetch "$source/$asset.sha256" | awk 'NR == 1 { print $1 }')
    printf '%s\n' "$expected" | grep -Eq '^[0-9a-f]{64}$' || fail 'invalid release checksum'
    if command -v sha256sum >/dev/null 2>&1; then
      actual=$(sha256sum "$work/$asset")
    else
      actual=$(shasum -a 256 "$work/$asset")
    fi
    [ "${actual%% *}" = "$expected" ] || fail 'download checksum mismatch'
    progress 'installing…'
    mkdir "$work/release"
    tar -xzf "$work/$asset" -C "$work/release" || fail 'could not unpack the release'
    [ -s "$work/release/.ull.mjs" ] && "$work/release/ull" --help >/dev/null &&
      "$work/release/node_modules/.bin/node" --version >/dev/null || fail 'this release could not run on this system'
    if [ ! -d "$install" ]; then
      mkdir "$install"
      touch "$install/.ull-install"
    fi
    mv "$work/release" "$release"
  fi
  [ ! -L "$release" ] && [ -x "$release/ull" ] || fail "invalid installation at $release"
  link_work=$(mktemp -d "$bin/.ull.XXXXXXXX")
  ln -s "$release/ull" "$link_work/ull"
  mv -f "$link_work/ull" "$link"
  if [ -n "${target_version-}" ]; then finish "updated to $version"
  else finish "installed $version"; fi
fi

# Updating never changes shell startup files.
[ -z "${target-}" ] || exit 0

add_path() {
  file=$1
  marker='# ull: add user binaries to PATH'
  if ! grep -Fixq "$marker" "$file" 2>/dev/null; then
    printf '\n%s\n%s\n' "$marker" "$2" >> "$file"
  fi
}
case ":$PATH:" in
  *":$bin:"*) ;;
  *)
    line='case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac'
    if "$modify_path"; then
      shell=${SHELL:-sh}
      case "${shell##*/}" in
        zsh) add_path "${ZDOTDIR:-$HOME}/.zshrc" "$line" ;;
        bash)
          add_path "$HOME/.bashrc" "$line"
          if [ -f "$HOME/.bash_profile" ]; then profile=$HOME/.bash_profile
          elif [ -f "$HOME/.bash_login" ]; then profile=$HOME/.bash_login
          else profile=$HOME/.profile; fi
          add_path "$profile" "$line"
          ;;
        fish)
          config=${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d
          mkdir -p "$config"
          add_path "$config/ull-path.fish" 'fish_add_path "$HOME/.local/bin"'
          ;;
        sh|dash|'') add_path "$HOME/.profile" "$line" ;;
        *) modify_path=false ;;
      esac
    fi
    if "$modify_path"; then
      printf '     Open a new terminal, or run ~/.local/bin/ull now.\n'
    else
      printf '     Run ~/.local/bin/ull, or add ~/.local/bin to your PATH.\n'
    fi
    ;;
esac
