# Ull

A mouse-first terminal companion for the agentic era. Open it beside your coding agent to see what changed, review the work, and step in when needed. No agent integration or configuration required.

- **See changes live.** Follow Git diffs or filesystem changes, even in projects without Git.
- **Review and edit in place.** Jump from a diff into the working file and make a fix without leaving Ull.
- **Find what matters.** Search files and diffs, or jump straight to the next unread change.
- **Preview visual work.** Open images and PDFs in the terminal. PDF previews require `mutool`.

## Quick start

From the cloned repository:

```sh
npm_config_cache="$PWD/.npm-cache" npm ci
npm run build
./ull ~/my-project
```

To use `ull` from anywhere, link the launcher into your `PATH`:

```sh
mkdir -p ~/.local/bin
ln -s "$PWD/ull" ~/.local/bin/ull
```

Click to explore. Press `Ctrl+B` to see the available shortcuts.

[MIT License](LICENSE)
