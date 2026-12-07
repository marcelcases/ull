#!/bin/sh
set -eu

fail() { printf 'ull: %s\n' "$1" >&2; exit 1; }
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
  fail "$install already exists and is not a managed installation"
fi
if [ -e "$link" ] || [ -L "$link" ]; then
  [ -f "$install/.ull-install" ] && [ -L "$link" ] || fail "$link already exists and is not managed by ull"
  target=$(readlink "$link")
  case "$target" in
    "$install"/v*/ull) ;;
    *) fail "$link already exists and is not managed by ull" ;;
  esac
  target_version=${target#"$install"/}
  target_version=${target_version%/ull}
  printf '%s\n' "$target_version" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || fail "$link already exists and is not managed by ull"
fi

version=$(fetch "$repo/latest/download/VERSION") || fail 'could not check the latest release'
printf '%s\n' "$version" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || fail 'invalid release version'
case "$version" in *[!v.0-9]*) fail 'invalid release version' ;; esac
release=$install/$version
if [ "${target-}" = "$release/ull" ] && [ -x "$release/ull" ]; then
  printf 'ull %s is already installed.\n' "$version"
else
  mkdir -p "$bin" "${install%/*}"
  work=$(mktemp -d "${install%/*}/.ull.XXXXXXXX")
  link_work=
  cleanup() { rm -rf "$work"; if [ -n "$link_work" ]; then rm -rf "$link_work"; fi; }
  trap cleanup EXIT
  trap 'exit 1' HUP INT TERM
  if [ ! -e "$release" ]; then
    asset=ull-$version-$platform.tar.gz
    source=$repo/download/$version
    fetch "$source/$asset" -o "$work/$asset" || fail 'could not download ull'
    expected=$(fetch "$source/$asset.sha256" | awk 'NR == 1 { print $1 }')
    printf '%s\n' "$expected" | grep -Eq '^[0-9a-f]{64}$' || fail 'invalid release checksum'
    if command -v sha256sum >/dev/null 2>&1; then
      actual=$(sha256sum "$work/$asset")
    else
      actual=$(shasum -a 256 "$work/$asset")
    fi
    [ "${actual%% *}" = "$expected" ] || fail 'download checksum mismatch'
    mkdir "$work/release"
    tar -xzf "$work/$asset" -C "$work/release"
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
  printf 'Installed ull %s at %s\n' "$version" "$link"
fi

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
      case "${SHELL##*/}" in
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
      printf 'Open a new terminal to use ull, or run %s now.\n' "$link"
    else
      printf 'Add %s to your PATH, or run %s directly.\n' "$bin" "$link"
    fi
    ;;
esac
