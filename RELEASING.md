# Build and release

Always write the project name as `ull`, including in headings and release titles.

## Build from source

```sh
npm_config_cache="$PWD/.npm-cache" npm ci
npm run build
npm test
./ull .
```

## First release

1. Push `main` to the public GitHub repository. Confirm GitHub Actions is enabled.
2. Create and push a stable tag, for example `git tag -a v0.1.0 -m 'ull v0.1.0' && git push origin v0.1.0`. The Release workflow builds and tests all three platforms before publishing the artifacts. Do not reuse a published tag.
3. In Cloudflare, create a Pages project from `marcelcases/ull`. Select `main`, no framework or build command, and set the build output directory to `site`.
4. Add `ull.rcel.xyz` under the Pages project's Custom domains. If DNS is hosted elsewhere, add the CNAME to the Pages hostname after associating the domain.
5. Test `curl -fsSL https://ull.rcel.xyz/install.sh | sh` on macOS and Linux, then test `ull --update` and `ull uninstall`.

The installer checks archive SHA-256 against the matching release asset before activating a version. It installs under `~/.local/share/ull`, with `~/.local/bin/ull` as the entry point. Use `sh -s -- --no-modify-path` after the pipe to prevent changes to shell startup files. Uninstall leaves the shared user-bin PATH entry in place.

The installer refuses to overwrite an unmanaged `~/.local/bin/ull`, including a link to a source checkout. Move that entry aside before trying a managed install on a development machine.
