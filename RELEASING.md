# Build and release

Always write the project name as `ull`, including in headings and release titles.

## Build from source

```sh
npm_config_cache="$PWD/.npm-cache" npm ci
npm run build
npm test
./ull .
```

## Website

Preview the static site with `python3 -m http.server 8765 --bind 127.0.0.1 --directory site`. To refresh the demo, run `npm run build` and `python3 scripts/capture-demo.py`. The script records terminal output and Kitty Graphics from ull in a temporary Git repository. The website plays back the resulting SVG frames, using scripted file changes as the example agent's work.

## First release

1. Push `main` to the public GitHub repository. Confirm GitHub Actions is enabled.
2. Create and push an annotated stable tag. Use the version's bullets from `CHANGELOG.md` as the tag message; the Release workflow uses them as release notes. The workflow builds and tests all three platforms before publishing. Do not reuse a published tag.
3. In Cloudflare, create a Pages project from `marcelcases/ull`. Select `main`, no framework or build command, and set the build output directory to `site`.
4. Add `ull.rcel.xyz` under the Pages project's Custom domains. If DNS is hosted elsewhere, add the CNAME to the Pages hostname after associating the domain.
5. Test `curl -fsSL https://ull.rcel.xyz/install.sh | sh` on macOS and Linux, then test `ull --update` and `ull remove`.

The installer checks archive SHA-256 against the matching release asset before activating a version. It installs under `~/.local/share/ull`, with `~/.local/bin/ull` as the entry point. Use `sh -s -- --no-modify-path` after the pipe to prevent changes to shell startup files. `ull remove` leaves the shared user-bin PATH entry in place.

The installer leaves an existing `~/.local/bin/ull` alone if it did not create it. Move source checkout links aside before installing.
