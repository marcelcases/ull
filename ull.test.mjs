import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createKeyReader, createTestApp, text } from 'tui';
import { drawCorners, drawFilterIcon } from './corners.mjs';
import { edit, indexAt, readDocument, syncDocument, saveDocument, SaveConflict, redo, reindent, selectWord, selectLine, gotoLine, nextWord, previousWord } from './editor.mjs';
import { projectPathLabel, scanProject, git, diff, parseStatus, gitStatusLabel } from './project.mjs';
import { loadMedia, viewport } from './preview.mjs';
import { PNG } from 'pngjs';
import { groupChanges, sortChanges, parsePatch, visiblePatch, createInbox, createLocalChanges } from './review.mjs';
import { lastEdited } from './time.mjs';
import { resizeGuide } from './resize-guide.mjs';
import { literalSearch, lowerBound } from './search.mjs';

test('literal search starts at the cursor, wraps, and preserves offsets across batches', () => {
  const collect = (source, query, origin) => {
    const scan = literalSearch(source, query, origin);
    while (!scan.batch(2)) {}
    return scan.groups.flat();
  };
  assert.deepEqual(collect('A.a a.A a.a', 'a.a', 2), [4, 8, 0]);
  assert.deepEqual(collect('A.a a.A a.a', 'A.a', 2), [0]);
  assert.deepEqual(collect('😀ääÄ😀', 'ä', 1), [2, 3, 4]);
  assert.deepEqual(collect('😀😀', '😀', 1), [2, 0]);
  assert.deepEqual(collect('aaaa', 'aa', 1), [1, 2, 0]);
  assert.deepEqual(collect('abc', '[', 3), []);
  assert.equal(lowerBound([4, 8, 12], 8), 1);
  assert.equal(lowerBound([4, 8, 12], 9), 2);
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ull-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('click coordinates, multiline paste, undo and save preserve Unicode and CRLF', t => {
  const path = join(fixture(t), 'example.js');
  writeFileSync(path, '\uFEFFα界\r\noriginal\r\n');
  const doc = readDocument(path);
  const reader = createKeyReader();
  assert.equal(indexAt('α界', 1), 1);
  assert.equal(indexAt('α界', 3), 2);
  doc.anchor = doc.cursor = indexAt('α界', 1);
  edit(doc, reader.read('\x1b[200~one\ntwo\x1b[201~')[0], () => {});
  assert.equal(doc.value, 'αone\ntwo界\noriginal\n');
  edit(doc, reader.read('\x1a')[0], () => {});
  assert.equal(doc.value, doc.original);
  edit(doc, reader.read('X')[0], () => {});
  saveDocument(doc);
  assert.equal(readFileSync(path, 'utf8'), '\uFEFFαX界\r\noriginal\r\n');
  assert.deepEqual(readdirSync(dirname(path)), ['example.js']);
});

test('undo survives saving and refreshing without overwriting the disk', t => {
  const path = join(fixture(t), 'example.js');
  writeFileSync(path, 'original');
  const doc = readDocument(path), reader = createKeyReader(), copy = () => {};
  for (let i = 0; i < 40; i++) edit(doc, reader.read('X')[0], copy);
  saveDocument(doc);
  assert.equal(syncDocument(doc), doc);
  assert.equal(doc.undo.length, 40);
  for (let i = 0; i < 40; i++) edit(doc, reader.read('\x1a')[0], copy);
  assert.equal(doc.value, 'original');
  assert.equal(readFileSync(path, 'utf8'), 'X'.repeat(40) + 'original');
  saveDocument(doc);
  assert.equal(readFileSync(path, 'utf8'), 'original');
});

test('redo, delete line, reindent and word or line selection follow the cursor', t => {
  const path = join(fixture(t), 'example.js');
  writeFileSync(path, 'alpha beta\nsecond line\nthird\n');
  const doc = readDocument(path), reader = createKeyReader(), copy = () => {};
  edit(doc, reader.read('X')[0], copy);
  edit(doc, reader.read('\x1a')[0], copy);
  assert.equal(doc.value, 'alpha beta\nsecond line\nthird\n');
  assert.equal(redo(doc), true);
  assert.equal(doc.value, 'Xalpha beta\nsecond line\nthird\n');
  assert.equal(redo(doc), false);
  selectWord(doc, 4);
  assert.equal(doc.value.slice(doc.anchor, doc.cursor), 'Xalpha');
  selectLine(doc, 3);
  assert.equal(doc.value.slice(doc.anchor, doc.cursor), 'Xalpha beta\n');
  gotoLine(doc, 3);
  assert.equal(doc.cursor, doc.value.indexOf('third'));
  doc.anchor = 0;
  doc.cursor = doc.value.length;
  reindent(doc, 2);
  assert.equal(doc.value, '  Xalpha beta\n  second line\n  third\n');
  reindent(doc, -2);
  assert.equal(doc.value, 'Xalpha beta\nsecond line\nthird\n');
  const row = 'Xalpha beta\n'.length;
  gotoLine(doc, 2);
  doc.anchor = row + 3;
  assert.ok(edit(doc, reader.read('\x18')[0], () => assert.fail('Delete line must not copy')));
  assert.equal(doc.value, 'Xalpha beta\nthird\n');
  edit(doc, reader.read('\x1a')[0], copy);
  assert.equal(doc.value, 'Xalpha beta\nsecond line\nthird\n');
  assert.equal(doc.anchor, row + 3);
});

test('word movement skips words, punctuation and line breaks', t => {
  const value = 'const total = sum(alpha, beta);\nnext line';
  assert.equal(nextWord(value, 0), 5);
  assert.equal(nextWord(value, 5), 6);
  assert.equal(nextWord(value, 6), 11);
  assert.equal(previousWord(value, 11), 6);
  assert.equal(previousWord(value, 6), 0);
  assert.equal(nextWord(value, value.indexOf(')') + 1), value.indexOf('next'));
  assert.equal(previousWord(value, value.indexOf('next')), value.indexOf('beta'));

  const path = join(fixture(t), 'words.js');
  writeFileSync(path, 'alpha beta gamma\n');
  const doc = readDocument(path), copy = () => {};
  const key = (name, extra = {}) => ({ name, base: '', ctrl: false, alt: false, shift: false, ...extra });
  doc.anchor = doc.cursor = 0;
  edit(doc, key('right', { ctrl: true }), copy);
  assert.equal(doc.cursor, 5);
  edit(doc, key('right', { ctrl: true, shift: true }), copy);
  assert.equal(doc.cursor, 6);
  edit(doc, key('right', { ctrl: true, shift: true }), copy);
  assert.equal(doc.cursor, 10);
  assert.equal(doc.value.slice(doc.anchor, doc.cursor), ' beta');
  edit(doc, key('backspace', { ctrl: true }), copy);
  assert.equal(doc.value, 'alpha gamma\n');
  edit(doc, key('delete', { ctrl: true }), copy);
  assert.equal(doc.value, 'alphagamma\n');

  const path2 = join(dirname(path), 'escapes.txt');
  writeFileSync(path2, 'one two three\n');
  const other = readDocument(path2), reader = createKeyReader();
  other.anchor = other.cursor = 0;
  edit(other, reader.read('\x1bf')[0], copy);
  assert.equal(other.cursor, 3);
  edit(other, reader.read('\x1bf')[0], copy);
  assert.equal(other.cursor, 4);
  edit(other, reader.read('\x1bB')[0], copy);
  assert.equal(other.cursor, 0);
  assert.equal(other.value, 'one two three\n');
});

test('Ctrl arrows and a following plain arrow are decoded independently', t => {
  const path = join(fixture(t), 'words.txt');
  writeFileSync(path, 'alpha beta gamma');
  for (const [right, left] of [['\x1b[1;5C', '\x1b[1;5D'], ['\x1b[57418;5u', '\x1b[57417;5u']]) {
    const doc = readDocument(path), reader = createKeyReader();
    const positions = reader.read(right + '\x1b[C' + right + left).map(key => {
      assert.ok(edit(doc, key, () => {}));
      return doc.cursor;
    });
    assert.deepEqual(positions, [5, 6, 10, 6]);
  }
});

test('Down on the last line moves to the end of the line', t => {
  const path = join(fixture(t), 'tail.txt');
  writeFileSync(path, 'first\nlast line');
  const doc = readDocument(path), reader = createKeyReader(), copy = () => {};
  doc.anchor = doc.cursor = 6;
  edit(doc, reader.read('\x1b[B')[0], copy);
  assert.equal(doc.cursor, 15);
  assert.equal(doc.cursor, doc.value.length);
});

test('a multiline selection indents with Tab and outdents with Shift+Tab', t => {
  const path = join(fixture(t), 'example.py');
  writeFileSync(path, 'one\ntwo\nthree\n');
  const doc = readDocument(path), reader = createKeyReader(), copy = () => {};
  doc.anchor = 0;
  doc.cursor = doc.value.indexOf('three');
  edit(doc, reader.read('\t')[0], copy);
  assert.equal(doc.value, '  one\n  two\nthree\n');
  assert.equal(doc.value.slice(doc.anchor, doc.cursor), '  one\n  two');
  edit(doc, reader.read('\x1b[Z')[0], copy);
  assert.equal(doc.value, 'one\ntwo\nthree\n');
});

test('external content changes do not reuse an incompatible undo history', t => {
  const path = join(fixture(t), 'example.js');
  writeFileSync(path, 'original');
  const doc = readDocument(path);
  edit(doc, createKeyReader().read('X')[0], () => {});
  saveDocument(doc);
  writeFileSync(path, 'agent output');
  const refreshed = syncDocument(doc);
  assert.equal(refreshed.value, 'agent output');
  assert.deepEqual(refreshed.undo, []);
});

test('save does not overwrite external edits', t => {
  const path = join(fixture(t), 'example.js');
  writeFileSync(path, 'first');
  const doc = readDocument(path);
  doc.value = 'local';
  writeFileSync(path, 'agent');
  let approved;
  assert.throws(() => saveDocument(doc), error => {
    assert.ok(error instanceof SaveConflict);
    approved = error.snapshot;
    return true;
  });
  assert.equal(readFileSync(path, 'utf8'), 'agent');
  writeFileSync(path, 'agent again');
  assert.throws(() => saveDocument(doc, approved), error => {
    assert.ok(error instanceof SaveConflict);
    approved = error.snapshot;
    return true;
  });
  assert.equal(readFileSync(path, 'utf8'), 'agent again');
  saveDocument(doc, approved);
  assert.equal(readFileSync(path, 'utf8'), 'local');
});

test('Git keeps staged and worktree diffs distinct and handles literal paths', async t => {
  const dir = fixture(t), name = 'x [1].txt';
  await git(dir, ['init', '-q']);
  writeFileSync(join(dir, name), 'staged\n');
  await git(dir, ['add', '--', name]);
  writeFileSync(join(dir, name), 'working\n');
  const rows = parseStatus(await git(dir, ['status', '--porcelain=v1', '-z']));
  assert.deepEqual(rows.map(row => row.kind), ['staged', 'worktree']);
  assert.match(await diff(dir, rows[0]), /^\+staged$/m);
  assert.match(await diff(dir, rows[1]), /^\+working$/m);
});

test('Git previews do not start configured filesystem monitors or clean filters', async t => {
  const dir = fixture(t), name = 'example.txt';
  const marker = join(dir, 'helper-ran'), monitor = join(dir, '.git', 'monitor');
  await git(dir, ['init', '-q']);
  writeFileSync(join(dir, name), 'staged\n');
  await git(dir, ['add', '--', name]);
  writeFileSync(monitor, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o700 });
  await git(dir, ['config', 'core.fsmonitor', monitor]);
  await git(dir, ['config', 'filter.external.clean', `touch '${marker}'; cat`]);
  await git(dir, ['config', 'filter.external.required', 'true']);
  writeFileSync(join(dir, '.gitattributes'), '*.txt filter=external\n');
  writeFileSync(join(dir, name), 'working\n');
  assert.match(await git(dir, ['status', '--porcelain=v1']), /^AM example\.txt$/m);
  assert.match(await diff(dir, { path: name, kind: 'worktree' }), /^\+working$/m);
  assert.equal(existsSync(marker), false);
});

test('Git groups staged and unstaged changes and sorts newest first', () => {
  const groups = groupChanges(parseStatus('MM a.js\0?? b.js\0 D c.js\0'));
  assert.deepEqual(groups.map(g => g.parts.length), [2, 1, 1]);
  sortChanges(groups, new Map([['a.js', { time: 10 }], ['b.js', { time: 30 }], ['c.js', { time: 20 }]]));
  assert.deepEqual(groups.map(g => g.path), ['b.js', 'c.js', 'a.js']);
});

test('Git inbox tracks only session changes and acknowledges the version that was opened', () => {
  const groups = groupChanges(parseStatus('?? a.js\0?? b.js\0 M c.js\0'));
  const [a, b, c] = groups;
  const inbox = createInbox();
  const stamps = new Map([['a.js', 'a1'], ['b.js', 'b1']]);
  inbox.update([a, b], stamps);
  assert.equal(inbox.isUnread(a.path), false);
  stamps.set(a.path, 'a2');
  stamps.set(c.path, 'c1');
  inbox.update(groups, stamps);
  assert.equal(inbox.isUnread(a.path), true);
  assert.equal(inbox.isUnread(b.path), false);
  assert.equal(inbox.isUnread(c.path), true);
  assert.equal(inbox.next(groups, a.path).path, c.path);
  assert.equal(inbox.acknowledge(a, 'a1'), false);
  assert.equal(inbox.acknowledge(a, 'a2'), true);
  assert.equal(inbox.acknowledge(c, 'c1'), true);
  assert.equal(inbox.next(groups, a.path), undefined);
  stamps.set(a.path, 'a3');
  inbox.update(groups, stamps);
  assert.equal(inbox.isUnread(a.path), true);
  inbox.update([b, c], stamps);
  assert.equal(inbox.isUnread(a.path), false);
});

test('project root labels abbreviate only paths inside the home directory', () => {
  assert.equal(projectPathLabel('/home/user/Repos/demo', '/home/user'), '~/Repos/demo');
  assert.equal(projectPathLabel('/home/user', '/home/user'), '~');
  assert.equal(projectPathLabel('/home/user-else/demo', '/home/user'), '/home/user-else/demo');
  assert.equal(projectPathLabel('/srv/demo', '/home/user'), '/srv/demo');
});

test('non-Git projects report nested creates, modifications and deletions after the baseline', t => {
  const root = fixture(t), local = createLocalChanges();
  mkdirSync(join(root, 'closed/nested'), { recursive: true });
  const path = 'closed/nested/a.txt';
  writeFileSync(join(root, path), 'before');
  local.update(scanProject(root));
  assert.deepEqual(local.list(), []);
  writeFileSync(join(root, path), 'modified content');
  local.update(scanProject(root, path), path);
  assert.deepEqual(local.list().map(({ path, code }) => [path, code]), [[path, 'M']]);
  assert.equal(local.acknowledge(local.list()[0]), true);
  const added = 'closed/nested/b.txt';
  writeFileSync(join(root, added), 'new');
  local.update(scanProject(root), '');
  assert.equal(local.list()[0].code, 'A');
  assert.equal(local.acknowledge(local.list()[0]), true);
  rmSync(join(root, 'closed'), { recursive: true });
  local.update(scanProject(root, 'closed'), 'closed');
  assert.deepEqual(local.list().map(({ path, code }) => [path, code]), [[path, 'D'], [added, 'D']]);
});

test('Git decorations use VS Code letters and show a readable status', () => {
  const groups = groupChanges(parseStatus('?? a.js\0MM b.js\0UU c.js\0T  d.js\0'));
  assert.deepEqual(groups.map(group => group.parts.map(part => part.code).join('')), ['U', 'MM', '!', 'T']);
  assert.deepEqual(groups.map(group => gitStatusLabel(group.parts)), ['Untracked', 'Staged + unstaged', 'Conflict', 'Staged · Type changed']);
  assert.equal(parsePatch([{ kind: 'new', raw: 'const x = 1;', added: true }])[0].type, 'add');
});

test('review diff pairs inline edits, folds context and preserves worktree line numbers', () => {
  const raw = '@@ -8,8 +12,8 @@\n-const v = "before";\n+const v = "after";\n a\n b\n c\n d\n e\n f\n-last\n+end\n';
  const patch = parsePatch([{ kind: 'worktree', raw, jump: true }]);
  const changed = patch.find(row => row.type === 'add');
  assert.equal(changed.next, 12);
  assert.equal(changed.jump, 12);
  assert.equal(changed.text.slice(...changed.emphasis), 'after');
  const visible = visiblePatch(patch, new Set());
  const fold = visible.find(row => row.type === 'fold');
  assert.equal(fold.text, '+ 4 unchanged lines');
  assert.equal(visiblePatch(patch, new Set([fold.id])).length, patch.length + 1);
  assert.equal(parsePatch([{ kind: 'staged', raw }]).find(row => row.type === 'add').jump, undefined);
});

test('last-edited labels update at minute and day boundaries, then fall back to a timestamp', () => {
  const start = new Date(2026, 0, 1, 14, 30).getTime(), minute = 60_000, day = 1440 * minute;
  assert.deepEqual(lastEdited(start, start + 35_000), { text: 'just now', next: start + minute });
  assert.equal(lastEdited(start, start + 5 * minute).text, '5m ago');
  assert.deepEqual(lastEdited(start, start + 80 * minute), { text: '1h 20m ago', compact: '1h ago', next: start + 81 * minute });
  assert.equal(lastEdited(start, start + 29 * day).text, '29d ago');
  assert.equal(lastEdited(start, start + 30 * day).text, '1 Jan, 14:30');
  assert.match(lastEdited(start, start + 400 * day).text, /2026/);
  assert.equal(lastEdited(undefined, start), undefined);
});

test('Kitty header corners stay within the header and leave the first entry intact', () => {
  const pane = { x: 1, y: 1, columns: 8, rows: 4 };
  const view = frame => {
    text(frame, 2, 1, 'Git');
    text(frame, 2, 2, 'file');
    drawCorners(frame, pane, '#0f1115', '#23272e', '#14171b');
  };
  const plain = createTestApp({ view, rows: 5, columns: 10 });
  const graphics = createTestApp({ view, rows: 5, columns: 10, graphics: true });
  assert.ok(graphics.cell(1, 1).text.startsWith(String.fromCodePoint(0x10eeee)));
  assert.equal(graphics.screen()[0], plain.screen()[0]);
  assert.equal(graphics.screen()[2], plain.screen()[2]);
});

test('the filter button draws its bars as one image and leaves the cells alone otherwise', () => {
  const view = frame => drawFilterIcon(frame, 2, 1, '#23272e', '#e1e6eb');
  const plain = createTestApp({ view, rows: 3, columns: 6 });
  const graphics = createTestApp({ view, rows: 3, columns: 6, graphics: true });
  const placeholder = String.fromCodePoint(0x10eeee);
  assert.ok(graphics.cell(2, 1).text.startsWith(placeholder));
  assert.ok(graphics.cell(3, 1).text.startsWith(placeholder));
  assert.ok(!plain.cell(2, 1).text.startsWith(placeholder));
  assert.ok(!plain.cell(3, 1).text.startsWith(placeholder));
});

test('resize guide moves a single image placement without uploading new pixels', () => {
  const guide = resizeGuide(), rect = { x: 16, y: 1, columns: 1, rows: 20 };
  const first = guide(rect, 'vertical');
  assert.match(first, /a=t,/);
  assert.match(first, /a=p,/);
  const moved = guide({ ...rect, x: 20 }, 'vertical');
  assert.doesNotMatch(moved, /a=t,/);
  assert.match(moved, /\x1b\[2;21H/);
  assert.equal(guide({ ...rect, x: 20 }, 'vertical'), '');
  assert.match(guide(), /a=d,d=I/);
  assert.equal(guide(), '');
});

test('PNG preview scales and crops', async t => {
  const path = join(fixture(t), 'fixture.png');
  const png = new PNG({ width: 12, height: 8 });
  png.data.fill(255);
  writeFileSync(path, PNG.sync.write(png));
  const pixels = await loadMedia(path, 1, 1);
  const image = viewport(pixels, 2, 0.5, 0.5);
  assert.equal(image.width, 6);
  assert.equal(image.height, 4);
});

test('local MuPDF rasterizes a page and zoom increases resolution', { skip: !existsSync(new URL('./.runtime/usr/bin/mutool', import.meta.url)) }, async t => {
  const path = join(fixture(t), 'fixture.pdf');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const [i, body] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += 'xref\n0 4\n0000000000 65535 f \n' + offsets.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  writeFileSync(path, pdf);
  const page = await loadMedia(path, 1, 1);
  const zoom = await loadMedia(path, 1, 2);
  assert.equal(zoom.width, 2 * page.width);
});
