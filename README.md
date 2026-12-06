# Ull

Watch a project change while an agent works beside you. The project tree opens editable files; the Changes panel opens Git diffs or reports filesystem activity without Git. A brief mint pulse marks activity without moving the editor cursor.

```sh
npm_config_cache="$PWD/.npm-cache" npm ci
npm run build
./ull .
npm test
```

To run Ull from any directory, link the launcher into a directory on your `PATH`:

```sh
mkdir -p ~/.local/bin
ln -s "$PWD/ull" ~/.local/bin/ull
ull ~/my-project
```

The Project title shows the name of the project's root folder. Hover it to reveal the full root path in its place, or click the title to pin the tooltip when using touch. Click the tooltip to copy the absolute path via OSC 52. Click a file to preview it. Click in the editor to activate and position the cursor. Double-click selects a word, triple-click selects a line, and dragging extends the selection. `Ctrl+S` saves, `Ctrl+Z` undoes, `Ctrl+Shift+Z` redoes, and Shift+Arrow selects. `Tab` indents the current line or a multiline selection, and `Shift+Tab` outdents. `Ctrl+Left` and `Ctrl+Right` move by whole words, with `Shift` to extend the selection, and `Ctrl+Backspace` and `Ctrl+Delete` remove one. Terminals that send Option+Arrow as `ESC b` and `ESC f` get the same motion. `Home` and `End` go to the edges of the line, and `Ctrl+Home` and `Ctrl+End` to the edges of the file; `Cmd+Left`/`Right` and `Cmd+Up`/`Down` do the same where the terminal sends the Cmd modifier. Undo and redo history is per file and survives saves and file switches until exit. Reloading a real change made outside Ull starts a new history for that file. `Tab` indents in the editor; click to select a pane. Up and Down open the adjacent file when the editor is inactive. The mouse wheel over Project or Changes scrolls the list without opening a different file; over the viewer it scrolls the open file, and sideways it scrolls long lines in small steps instead of wrapping them. Viewer scrollbars appear while scrolling and hide shortly after it stops. When visible, the horizontal scrollbar can be clicked or dragged. Drag either separator to resize its panes. A guide previews the new split; the layout updates on release. Hold `Ctrl` to see `Ctrl+B` for Prefix and `Ctrl+D` to quit. Prefix stays active until `Ctrl+B`, `Esc`, or a click outside its bar. Press `M` to zoom the viewer or `F` to toggle the Git filter, or click the corresponding action in the prefix bar. Prefix commands on a file add `S` save, `Z` undo, `R` redo, and `G` go to line, which jumps as each digit is typed. `Ctrl+X` deletes the current line without copying it, if the terminal passes the shortcut through. The viewer's top-right button still toggles zoom. `Ctrl+D` requires a second press if there are unsaved edits. An unsaved badge shows when `Ctrl+S` is needed. If the file changed on disk, `C` keeps your edits, `R` discards them and reloads, and `O` explicitly overwrites the version on disk. A second external change requires a new decision.

Press `Prefix /` to search the open text file or the Changes diff. In a diff, search includes added, removed, and expanded context lines; expand folded context to search it. Search is literal and incremental: lowercase queries ignore case; an uppercase letter makes the query case-sensitive. The viewer highlights matches, reveals the current match, and counts the rest in the background. `Enter` accepts the match and reopens Prefix so you can press `N` or `Shift+N` repeatedly to jump forward or backward with wraparound. `Esc` cancels the search and restores the original cursor and scroll position, or closes Prefix after accepting. `Prefix /` prefills the last confirmed query from this session. Edit it with `Backspace` or clear it with `Ctrl+U`. Use `Prefix U` or `Ctrl+N` for the next unread change.

In a Git repository, Changes groups staged and unstaged changes by file, newest first. Existing files use filesystem timestamps. Deletions use the time Ull notices them, or the nearest existing parent directory's timestamp if the file was already gone. Changes made on disk during the session get a white unread dot. Clicking their Git preview marks them as read. The funnel button in the Git header (or `F` in Prefix mode) toggles unread-only filtering without changing the total count. Changes marked as read while filtering stay in the list until you turn the filter off. **Next** (`Ctrl+N`) appears while reading a new change and opens the next unread file. It disappears when there are no other unread changes. Project and Git previews show the file's last content modification as a relative age when the title has room; at 30 days it becomes a date and time in the host's timezone. Hover a diff line to see whether it is clickable; click anywhere on a clickable line to edit it in the worktree. Click an unchanged-lines row to fold or expand it, or use the right-edge map to jump through long diffs.

Without Git, Changes starts from a filesystem baseline. New, changed and deleted files appear as unread, including files in collapsed folders. Opening a change shows the current file, or a deletion notice, and clears the entry without closing its preview. There is no unread filter in this mode.

PNG, JPEG and PDF previews support `+`/`-` zoom and panning with Left/Right and Alt+Up/Down; `[`/`]` change PDF pages. `tui` uses Kitty graphics on supported terminals and half-block previews otherwise. PDF uses `mutool` from `PATH` or `.runtime/usr/bin/mutool` (local Ubuntu amd64 setup on the VPS).

Run `./ull <project>` directly after building. Ull has no configuration, persistent history, tracking files, cache, or daemon. Undo history, read markers, filters and layout live only in memory. Previewing files does not write to disk. Saving explicitly replaces the selected file atomically and cleans up its temporary sibling on exit from the save operation.

Ull watches visible and shallow folders, coalesces bursts, and checks for changes in unwatched folders every eight seconds when idle. Highlighting loads on demand; the editor remains usable while colors are pending.

The runtime and dependencies are local. Remove `node_modules`, `.npm-cache` and `.runtime` to remove them. No daemon is installed.

## License

Ull is licensed under the [MIT License](LICENSE). Third-party dependencies retain their own licenses.
