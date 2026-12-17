# Build and release

Always write the project name as `ull`, including in headings and release titles.

## Build from source

```sh
npm_config_cache="$PWD/.npm-cache" npm ci
npm run build
npm test
./ull .
```

## Interaction checks

Run `npm run bench -- --check` after building. `npm run bench -- --rtt 40` models 40 ms of round-trip delay; it measures PTY output, not display time or real SSH throughput. Compare initial draw, scroll traffic, divider drag, opening a file, and memory at rest.

| Terminal mode | Check |
| --- | --- |
| Ghostty and Rex | Check pixel reports, pointer alignment, resize on release, zoom, and clipboard over SSH. |
| Kitty graphics | Confirm only the guide moves during a drag, including across column boundaries. |
| No graphics (`TMUX=1`) | Check text lists, native editing, keyboard navigation, and block previews. |

## Website

Preview with `python3 -m http.server 8874 --bind 127.0.0.1 --directory site`. Edit `scenes()` in `scripts/capture-demo.py`, then run `npm run build` and `python3 scripts/capture-demo.py`. The recorder drives real ull in a temporary Git project at two terminal sizes and writes ANSI timelines, real Kitty sprites and their cell placements, and pinned xterm.js assets to `site/terminal/`. The page replays ANSI in xterm.js and draws Kitty sprites on a device-pixel canvas. The recorder handles ull's Kitty transmissions and virtual placements; the browser is not a general Kitty emulator.

## First release

1. Push `main` to the public GitHub repository. Confirm GitHub Actions is enabled.
2. Add the version's release notes to `CHANGELOG.md`, then create and push an annotated stable tag. The Release workflow builds and tests all three platforms before publishing with those notes. Do not reuse a published tag.
3. In Cloudflare, create a Pages project from `marcelcases/ull`. Select `main`, no framework or build command, and set the build output directory to `site`.
4. Add `ull.rcel.xyz` under the Pages project's Custom domains. If DNS is hosted elsewhere, add the CNAME to the Pages hostname after associating the domain.
5. Test `curl -fsSL https://ull.rcel.xyz/install.sh | sh` on macOS and Linux, then test `ull --update` and `ull remove`.

The installer checks archive SHA-256 against the matching release asset before activating a version. It installs under `~/.local/share/ull`, with `~/.local/bin/ull` as the entry point. Use `sh -s -- --no-modify-path` after the pipe to prevent changes to shell startup files. `ull remove` leaves the shared user-bin PATH entry in place.

The installer leaves an existing `~/.local/bin/ull` alone if it did not create it. Move source checkout links aside before installing.
