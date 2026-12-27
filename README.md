# ull

![ull in a macOS-style terminal with the Prefix menu open](docs/prefix.png)

ull is a mouse-first terminal text editor for following coding-agent changes. Browse the project, review what changed, and edit files without leaving the terminal. No agent integration or configuration required.

- **See changes live.** Follow Git diffs and the current branch, or track filesystem changes without Git.
- **Review and edit in place.** Jump from a diff into the working file and make a fix without leaving ull.
- **Find what matters.** Search syntax-highlighted files and diffs, or jump to the next unread change.
- **Browse in columns.** Navigate nested folders with a live preview and drag dividers to resize panes.

## Install

```sh
curl -fsSL https://ull.rcel.xyz/install.sh | sh
```

macOS Apple Silicon and glibc-based Linux (x86-64 or ARM64). No `sudo`, Node.js, or npm needed. You can also download from [GitHub Releases](https://github.com/marcelcases/ull/releases).

## Terminal support

[Ghostty](https://ghostty.org/) and [Rex](https://www.superlogical.com/rex) are the recommended terminals for ull. For the best experience, use a terminal with true color, mouse reporting, and the Kitty graphics protocol for icons, rounded corners, and image previews. All text uses the terminal font. Without Kitty graphics, ull uses text fallbacks. Clipboard copying requires OSC 52 support; held-key shortcuts work best with the Kitty keyboard protocol.

## Quick start

- `ull` and `ull .` open the current directory in project mode; `ull ..` opens its parent. Run `ull -h` for help.
- `ull ~/my-project` opens the specified directory in project mode.
- View PNG, JPEG, WebP, GIF, AVIF and TIFF in Columns or open them read-only. Use `−` / `+` to zoom, drag to pan, and `Fit` to reset. Displays the first frame, up to 32 MiB and 64 MP.
- `ull ~/my-project/README.md` opens a single file without the project or Changes panels. Edit text and press `Ctrl+S` to save.
- CSV fields are colored by column. Text over 512 KiB opens read-only with Find, Go to line and selection copying (up to 1 MiB). Indexing stops at binary data. Lines over 64 KiB span multiple numbered rows.

Use `ull --version` (`-v`) to check the installed version, `ull --update` (`-u`) to update, or `ull remove` (`-r`) to remove ull. Update and removal do not touch source checkouts.

Press `Ctrl+B` for shortcuts. In the editor, press `Ctrl+B`, then `W` to toggle word wrap. Use the columns button in Project or `Ctrl+B`, then `P` to toggle column browsing. Select a file to preview it and press `Space` to open it in the normal layout. Press `Enter` to rename a selected file or folder in Project or Columns. Drag the column dividers to resize. In Git projects, Changes shows the current branch and ignored files created or modified since opening ull, even when hidden files are not shown in Project. Internal exclusions such as `node_modules` still apply.

In the editor, `Ctrl+C` copies and `Ctrl+X` cuts the selection or current line. Prefix also offers `C Copy` and `X Cut`. Paste with your terminal's shortcut (`Cmd+V` on macOS, often `Ctrl+Shift+V` on Linux). With no selection, a whole line copied or cut in the current session pastes above the cursor line. `Ctrl+Shift+K` deletes the current line without copying it. Hold `Alt` or `Option` while dragging to select a rectangle. Press `Ctrl+D` to quit.

Dotfiles and dotfolders are hidden by default. Press `Ctrl+B`, then `.` to toggle them in Project and Columns.

Hold `Ctrl` or `Option` over a path to navigate its folders, including from standalone file mode. Triple-click a folder in Columns to make it the project root.

Double-click an empty area to create a file. Drag an entry onto a folder to move it. In Project or Columns, `Ctrl+B`, then `D` twice permanently deletes the selected entry.

[Changelog](CHANGELOG.md) · [Build and release](RELEASING.md) · [MIT License](LICENSE)
