# Changelog

## v0.4.6

- Add Ctrl+B W keyboard shortcut for word wrap.

## v0.4.5

- Add a Wrap button to the editor and disable horizontal scrolling while active.

## v0.4.4

- Fix previews for Git-ignored images opened from Changes.

## v0.4.3

- Show Git-ignored files created or modified during the session in Changes.

## v0.4.2

- Mark unread changes as read when navigating with arrow keys.
- Keep the Next button fixed beside read-only badges.
- Copy absolute file paths from the viewer title.

## v0.4.1

- Update Vercel TUI to 0.5.3 for faster redraws and robust Unicode rendering.

## v0.4.0

- Browse large text files read-only with background indexing, Find, Go to line, and selection copying.
- Read self-extracting script headers without loading embedded binaries.
- Highlight CSV columns in the editor, previews, and diffs.
- Update edited lines incrementally and detect external changes in standalone mode.
- Smooth scrolling across panels and resize panes only when releasing the divider.
- Compress Kitty graphics and adapt image detail to the terminal’s pixel dimensions.
- Keep text native and improve folder chevrons, scrollbars, and resize guides.

## v0.3.2

- Avoid black seams between image tiles when zooming with Kitty Graphics.

## v0.3.1

- Recover original image detail when zooming with Kitty Graphics.
- Upload only visible image tiles at higher zoom levels.

## v0.3.0

- View PNG, JPEG, WebP, GIF, AVIF, and TIFF in Columns, Project, or standalone.
- Zoom up to 8× and drag in any direction using floating controls.
- Render images with Kitty Graphics or a Unicode fallback.

## v0.2.1

- Select rectangular blocks with Alt-drag and edit multiple lines in one undo step.
- Copy or cut whole lines, paste them above the cursor, and delete lines without copying.
- Support Command-Z for undo and Command-Shift-Z for redo when forwarded by the terminal.
- Find starts with the first selected line; Find and Go to line stay at bottom.
- Type to select within the focused column; clicking blank space focuses that column.
- Simplify the Columns preview and improve text fallbacks when Kitty Graphics is unavailable.
- Update Vercel TUI to 0.4.1.

## v0.2.0

- Reveal files from the viewer title, automatically showing hidden entries when needed.
- Use neutral grays for panels and folder indicators, with blue path highlights.
- Recommend Ghostty and Rex and document optional terminal protocols.

## v0.1.9

- Hide dotfiles and dotfolders by default; toggle visibility with `.` in Prefix.
- Hold `N` or `Shift+N` in Prefix to repeat search navigation.

## v0.1.8

- Navigate through clickable path segments with Ctrl or Option.
- Triple-click a folder in Columns to make it the project root.
- Open a project from a standalone file without losing unsaved edits.
- Click the viewer title to copy its path and reveal the file in Project.
- Scroll columns without rearranging names; preserve name endings in narrow columns.
- Detect 13 languages by content when the filename provides no match.
- Reorder Prefix shortcuts and show match navigation after Find.

## v0.1.7

- Create files, move entries by dragging, and confirm permanent deletion with a second `D`.
- Keep column previews read-only; double-click or press `Space` to open the editor.
- Preserve open columns when moving files and avoid false external-change highlights.
- Drag selected text or lines with a visible drop guide and undo support.
- Reveal and drag both scrollbars on hover.
- Wrap Prefix shortcuts, support held-Ctrl chords, and show search progress.
- Keep syntax colors stable during edits and refine panel contrast.
