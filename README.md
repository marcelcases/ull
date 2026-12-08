# ull

![ull in a macOS-style terminal with the Prefix menu open](docs/prefix.png)

A mouse-first terminal companion for the agentic era. Open it beside your coding agent to see what changed, review the work, and step in when needed. No agent integration or configuration required.

- **See changes live.** Follow Git diffs or filesystem changes, even in projects without Git.
- **Review and edit in place.** Jump from a diff into the working file and make a fix without leaving ull.
- **Find what matters.** Search files and diffs, or jump straight to the next unread change.

## Install

```sh
curl -fsSL https://ull.rcel.xyz/install.sh | sh
```

macOS Apple Silicon and glibc-based Linux (x86-64 or ARM64). No `sudo`, Node.js, or npm needed. You can also download from [GitHub Releases](https://github.com/marcelcases/ull/releases).

## Quick start

- `ull` and `ull .` open the current directory in project mode; `ull ..` opens its parent. Run `ull -h` for help.
- `ull ~/my-project` opens the specified directory in project mode.
- `ull ~/my-project/README.md` opens a single file without the project or Changes panels. Edit text and press `Ctrl+S` to save.

Use `ull --update` (`-u`) to update or `ull remove` (`-r`) to remove ull. Neither command touches source checkouts.

Click to explore. Press `Ctrl+B` to see the available shortcuts.

[Build from source and release](RELEASING.md) · [MIT License](LICENSE)
