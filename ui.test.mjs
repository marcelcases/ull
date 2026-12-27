import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { orderedRange, readerMouse } from './ui/reader.mjs';
import { wheelMotion } from './ui/motion.mjs';
import { pagedText } from './pages.mjs';
import { edit, layout, readDocument, redo, wrapLayout, wrapOffset, wrapPosition } from './editor.mjs';
import { clusterAt, clusterEnd } from 'tui';
import { layoutColumns } from './ui/layout.mjs';

function reader(t, value) {
  const dir = mkdtempSync(join(tmpdir(), 'ull-pages-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'events.log');
  writeFileSync(path, value);
  const s = statSync(path);
  return pagedText(path, `${s.ino}:${s.mtimeMs}:${s.ctimeMs}:${s.size}`, () => true, () => {});
}

test('incremental editor layout matches a fresh layout across Unicode edits and undo', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ull-layout-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'edit.txt');
  writeFileSync(path, 'α\nlongest line\nβ\n');
  const doc = readDocument(path);
  doc.cursor = doc.anchor = 14;
  const before = layout(doc);
  for (const key of [{ name: 'backspace' }, { name: 'char', text: '界' }, { name: 'paste', text: '👩‍💻' },
    { name: 'char', base: 'z', ctrl: true }, { name: 'enter' }, { name: 'char', base: 'z', ctrl: true }]) {
    edit(doc, key, () => {}, {});
    assert.deepEqual(layout(doc), layout({ value: doc.value, cursor: doc.cursor }));
  }
  redo(doc);
  assert.deepEqual(layout(doc), layout({ value: doc.value, cursor: doc.cursor }));
  assert.equal(before.lines[1], 'longest line');
});

test('column layout keeps the selected item visible at different heights', () => {
  for (const height of [12, 25, 50]) {
    const state = { active: 2, first: 0, reveal: true, columns: [0, 1, 2].map(() => ({ selected: 60, top: 0 })) };
    const page = layoutColumns(state, 47, 120, height, true, 94);
    assert.equal(page.rows, height - 1);
    assert.equal(state.columns[2].top + page.rows, 61);
    assert.equal(page.items.at(-1).index, 2);
  }
});

test('paged search wraps in both directions, honours smart case and cancels', async t => {
  const pages = reader(t, 'ONE one\r\n' + 'none here\r\n'.repeat(100000) + 'Ωmega ONE');
  await pages.ready;
  const find = (row, col, direction, text = 'ONE') => pages.find(text, { row, col }, direction);
  assert.equal((await find(0, 1, 1)).row, 100001);
  assert.equal((await find(0, 1, 1, 'one')).col, 4);
  assert.equal((await find(0, 0, -1)).row, 100001);
  assert.equal((await find(100001, 7, 1)).row, 0);
  assert.equal((await find(100001, 6, -1)).row, 0);
  assert.equal(await pages.find('x', { row: 0, col: 0 }, 1, () => true), undefined);
  assert.equal(await find(0, 0, 1, 'missing'), undefined);
});

test('paged copying preserves graphemes and does not add newlines at soft boundaries', async t => {
  const value = 'a'.repeat(65535) + '界👩‍💻\r\nβeta';
  const pages = reader(t, value);
  await pages.ready;
  assert.equal(await pages.copy({ row: 0, col: 65534 }, { row: 2, col: 1 }), 'a界👩‍💻\nβ');
  const view = { pages, top: 0, left: 0 };
  const geometry = { gutter: 8, body: { x: 0, y: 1, rows: 10, columns: 60 } };
  for (const [action, x] of [['press', 12], ['drag', 8], ['release', 8]]) {
    readerMouse(view, { action, button: 'left', x, y: 2 }, geometry);
  }
  assert.equal(await pages.copy(...orderedRange(view.range)), '界👩‍💻');
});

test('viewer wheel advances one line at a time and reverses without overshoot', async () => {
  const surface = { top: 10 }, frames = [];
  const done = Promise.withResolvers();
  const wheel = wheelMotion(() => {
    frames.push(surface.top);
    if (surface.top === 8) done.resolve();
  });
  wheel.move(surface, 'top', 3, () => 100);
  wheel.move(surface, 'top', -3, () => 100);
  await done.promise;
  assert.deepEqual(frames, [11, 10, 9, 8]);
});

test('soft word wrap splits visual rows without changing content or splitting graphemes', () => {
  const value = 'alpha beta gamma\n界界界界\na👩‍💻b\n  lead\n\nlongwordwithoutspaces';
  const doc = { value, cursor: 0, anchor: 0 };
  const data = wrapLayout(doc, 8);
  for (let line = 0; line < data.lines.length; line++) {
    const rows = data.rows.slice(data.lineFirst[line], data.lineFirst[line] + data.lineRowCount[line]);
    assert.equal(rows.map(row => data.lines[line].slice(row.start, row.end)).join(''), data.lines[line]);
  }
  const rowTexts = (width, line) => {
    const wrapped = wrapLayout(doc, width);
    return wrapped.rows.slice(wrapped.lineFirst[line], wrapped.lineFirst[line] + wrapped.lineRowCount[line])
      .map(row => wrapped.lines[line].slice(row.start, row.end));
  };
  assert.deepEqual(rowTexts(8, 0), ['alpha ', 'beta ', 'gamma']);
  assert.deepEqual(rowTexts(2, 1), ['界', '界', '界', '界']);
  assert.deepEqual(rowTexts(2, 2), ['a', '👩‍💻', 'b']);
  assert.deepEqual(rowTexts(8, 5), ['longword', 'withouts', 'paces']);
  assert.equal(doc.value, value);
});

test('wrapped cursor mapping round-trips across visual rows and Unicode boundaries', () => {
  const value = 'alpha beta gamma\n界界x\n\nend';
  const doc = { value, cursor: 0, anchor: 0 };
  const columns = 5;
  const boundaries = [0];
  for (let i = 0; i < value.length;) {
    i = value[i] === '\n' ? i + 1 : clusterEnd(clusterAt(value, i));
    boundaries.push(i);
  }
  for (const offset of boundaries) {
    const pos = wrapPosition(doc, columns, offset);
    assert.equal(wrapOffset(doc, columns, pos.row, pos.col), offset, `offset ${offset}`);
  }
  assert.equal(wrapPosition(doc, 8, 6).row, 1);
  assert.equal(wrapPosition(doc, 8, 6).col, 0);
  assert.equal(wrapOffset(doc, 8, 1, 2), 8);
});

test('wrapped arrows and Home/End navigate visual rows without editing content', () => {
  const value = 'alpha beta gamma\nsecond';
  const doc = { value, cursor: 0, anchor: 0, undo: [], redo: [] };
  const key = name => ({ name, base: '', ctrl: false, alt: false, shift: false });
  const move = name => assert.equal(edit(doc, key(name), () => {}, undefined, 8), true);
  move('down');
  assert.equal(doc.cursor, 6);
  move('down');
  assert.equal(doc.cursor, 11);
  move('down');
  assert.equal(doc.cursor, 17);
  move('down');
  assert.equal(doc.cursor, value.length);
  doc.cursor = doc.anchor = 2;
  move('down');
  assert.equal(doc.cursor, 8);
  move('down');
  assert.equal(doc.cursor, 13);
  move('down');
  assert.equal(doc.cursor, 19);
  move('up');
  assert.equal(doc.cursor, 13);
  move('home');
  assert.equal(doc.cursor, 11);
  move('end');
  assert.equal(doc.cursor, 16);
  assert.equal(doc.value, value);
  assert.deepEqual(doc.undo, []);
});
