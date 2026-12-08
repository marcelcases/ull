#!/bin/sh
set -eu

archive=${1:?usage: test-release.sh ARCHIVE}
base=${archive##*/}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
export HOME=$work/home RELEASE_FIXTURES=$work SITE=$PWD/site
export PATH=$work/bin:$PATH SHELL=/bin/bash
mkdir "$HOME" "$work/bin"
ln -s "$(cd "${archive%/*}" && pwd -P)/$base" "$work/$base"
shasum -a 256 "$archive" > "$work/$base.sha256"
cat > "$work/bin/curl" <<'EOF'
#!/bin/sh
set -eu
while [ "$#" -gt 0 ]; do
  case "$1" in
    https://*) url=$1; shift ;;
    -o) out=$2; shift 2 ;;
    *) shift ;;
  esac
done
case "$url" in
  https://ull.rcel.xyz/install.sh) source=$SITE/install.sh ;;
  https://github.com/marcelcases/ull/releases/*) source=$RELEASE_FIXTURES/${url##*/} ;;
  *) exit 2 ;;
esac
if [ -n "${out-}" ]; then cp "$source" "$out"; else cat "$source"; fi
EOF
chmod +x "$work/bin/curl"
version=$(printf '%s\n' "$base" | cut -d- -f2)
printf '%s\n' "$version" > "$work/VERSION"
launcher=$HOME/.local/bin/ull

installed=$(sh site/install.sh </dev/null)
printf '%s\n' "$installed" | grep -Fx "ull  installed $version"
[ "$(readlink "$launcher")" = "$HOME/.local/share/ull/$version/ull" ]
"$launcher" --help >/dev/null
[ "$("$launcher" --version)" = "ull $version" ]
[ "$("$launcher" -v)" = "ull $version" ]
[ "$("$launcher" --update </dev/null)" = "ull  up to date · $version" ]
[ "$(grep -c 'ull: add user binaries to PATH' "$HOME/.bashrc")" = 1 ]

next=v999.0.0
if [ "$next" = "$version" ]; then next=v999.0.1; fi
next_base=ull-$next-${base#ull-"$version"-}
ln -s "$work/$base" "$work/$next_base"
printf '%064d\n' 0 > "$work/$next_base.sha256"
printf '%s\n' "$next" > "$work/VERSION"
if "$launcher" -u; then echo 'An invalid checksum was accepted' >&2; exit 1; fi
[ "$(readlink "$launcher")" = "$HOME/.local/share/ull/$version/ull" ]
shasum -a 256 "$archive" > "$work/$next_base.sha256"
[ "$("$launcher" -u </dev/null)" = "ull  updated to $next" ]
[ "$(readlink "$launcher")" = "$HOME/.local/share/ull/$next/ull" ]
[ "$(grep -c 'ull: add user binaries to PATH' "$HOME/.bashrc")" = 1 ]
[ "$("$launcher" remove </dev/null)" = 'ull  removed' ]
[ ! -e "$launcher" ] && [ ! -e "$HOME/.local/share/ull" ]

rm "$HOME/.bashrc" "$HOME/.profile"
sh site/install.sh --no-modify-path </dev/null >/dev/null
[ "$("$launcher" --update </dev/null)" = "ull  up to date · $next" ]
[ ! -e "$HOME/.bashrc" ] && [ ! -e "$HOME/.profile" ]
[ "$("$launcher" -r </dev/null)" = 'ull  removed' ]
[ ! -e "$launcher" ] && [ ! -e "$HOME/.local/share/ull" ]
