import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, renameSync, readdirSync, writeFileSync, readFileSync, existsSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createKeyReader, createTestApp, text } from 'tui';
import { drawCorners, drawFilterIcon, drawWrapIcon } from './corners.mjs';
import { edit, indexAt, readDocument, syncDocument, saveDocument, SaveConflict, redo, reindent, selectWord, selectLine, gotoLine, moveSelection, nextWord, previousWord } from './editor.mjs';
import { projectPathLabel, scanProject, git, ignoredPaths, diff, parseStatus, gitStatusLabel, tree } from './project.mjs';
import { groupChanges, mergeChanges, sortChanges, parsePatch, visiblePatch, createInbox, createLocalChanges } from './review.mjs';
import { lastEdited } from './time.mjs';
import { resizeGuide } from './resize-guide.mjs';
import { literalSearch, lowerBound } from './search.mjs';
import { detectLanguage } from './language.mjs';
import { csvColors } from './csv.mjs';

test('CSV colors follow columns through empty fields, escaped quotes and multiline values', () => {
  const lines = ['name,,note', 'α,,"one,""two""', 'three",tail', 'β,ok,done'];
  const row = csvColors(lines);
  const last = row(3), header = row(0), first = row(1), continued = row(2);
  assert.deepEqual([header, first, continued, last].map(spans => spans.map(span => span.value).join('')), lines);
  assert.deepEqual(first.map(span => span.value), ['α', ',,', '"one,""two""']);
  assert.equal(first[0].fg, header[0].fg);
  assert.equal(continued[0].fg, header[2].fg);
  assert.equal(last[0].fg, header[0].fg);
  assert.equal(last[4].fg, header[2].fg);
  assert.equal(new Set([last[0].fg, last[2].fg, last[4].fg]).size, 3);
});
import { decodeImage, imageRect, imageViewport, imageViewer, isImage } from './images.mjs';
import { imageCache, upload } from './graphics.mjs';
import { deflateSync, inflateSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';

test('Kitty chunks round-trip compressed RGBA without exceeding 4096 characters', () => {
  const pixels = randomBytes(96 * 64 * 4);
  const wire = upload(42, 96, 64, deflateSync(pixels, { level: 1 })).toString();
  assert.ok(wire.startsWith('\x1b_Ga=t,f=32,o=z,s=96,v=64,i=42,q=2,m=1;'));
  const chunks = [...wire.matchAll(/m=([01]);([^\x1b]*)\x1b\\/g)];
  assert.ok(chunks.length > 1);
  chunks.forEach(([, more, data], i) => {
    assert.equal(more, i === chunks.length - 1 ? '0' : '1');
    assert.ok(data.length <= 4096);
  });
  assert.deepEqual(inflateSync(Buffer.from(chunks.map(match => match[2]).join(''), 'base64')), pixels);
});

test('image cache evicts by bytes and recency, including retained zlib payloads', () => {
  const cache = imageCache(20);
  cache.set('a', { pixels: Buffer.alloc(8), compressed: Buffer.alloc(4) });
  cache.set('b', { pixels: Buffer.alloc(8) });
  assert.equal(cache.bytes, 20);
  assert.ok(cache.get('a'));
  cache.set('c', { pixels: Buffer.alloc(4) });
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.bytes, 16);
});

test('physical cells control image aspect ratio and icon raster dimensions', () => {
  const cellSize = { width: 16, height: 24 };
  const rect = imageRect({ x: 0, y: 0, columns: 62, rows: 62 }, { width: 600, height: 600 }, cellSize);
  assert.deepEqual([rect.columns, rect.rows], [60, 40]);
  const app = createTestApp({ graphics: true, cellSize, columns: 10, rows: 3,
    view: frame => drawFilterIcon(frame, 0, 0, '#23272e', '#e1e6eb') });
  assert.match(Buffer.from(app.graphics()).toString(), /f=32,o=z,s=32,v=24,/);
});

test('high resolution pan reuses the viewport until it crosses the overscan margin', async () => {
  let ready = Promise.withResolvers();
  const draw = imageViewer(() => ready.resolve());
  const camera = { zoom: 2, x: 0, y: 0 };
  function render() {
    const app = createTestApp({ graphics: true, cellSize: { width: 18, height: 36 }, rows: 30, columns: 90,
      view: frame => draw(frame, frame.rect, 'docs/prefix.png', 'test', camera) });
    return Buffer.from(app.graphics()).toString();
  }
  render();
  await ready.promise;
  ready = Promise.withResolvers();
  assert.match(render(), /o=z,s=1024,/);
  await ready.promise;
  ready = Promise.withResolvers();
  const first = render();
  assert.match(first, /o=z,s=1482,v=1208,/);
  camera.x += 5;
  assert.doesNotMatch(render(), /a=t,/);
  camera.x += 15;
  assert.doesNotMatch(render(), /a=t,/);
  await ready.promise;
  const next = render();
  assert.match(next, /o=z,s=1482,v=1208,/);
  assert.equal((next.match(/a=t,/g) ?? []).length, 1);
});

test('image zoom centers, clamps panning on both axes and resets to fit', () => {
  const body = { x: 2, y: 1, columns: 82, rows: 32 };
  const image = { width: 800, height: 400 };
  const camera = { zoom: 2, x: 0, y: 0 };
  assert.deepEqual(imageViewport(body, image, camera), { x: -37, y: -3, columns: 160, rows: 40 });
  camera.x = 100;
  camera.y = -100;
  assert.deepEqual(imageViewport(body, image, camera), { x: -76, y: 1, columns: 160, rows: 40 });
  assert.deepEqual(camera, { zoom: 2, x: 39, y: -4 });
  camera.zoom = 1;
  assert.deepEqual(imageViewport(body, image, camera), imageRect(body, image));
});

test('zoomed images stay inside the viewport without splitting normal Kitty viewports', async () => {
  for (const graphics of [true, false]) {
    const ready = Promise.withResolvers();
    const draw = imageViewer(ready.resolve);
    const body = { x: 4, y: 2, columns: 96, rows: 48 };
    const camera = { zoom: 4, x: 0, y: 0 };
    let placements = 0;
    const view = frame => {
      draw(frame, body, 'site/icon.png', 'test', camera);
      placements = frame.graphicsOut.filter(bytes => Buffer.from(bytes).includes('a=p,U=1')).length;
    };
    createTestApp({ view, rows: 52, columns: 104, graphics });
    await ready.promise;
    const app = createTestApp({ view, rows: 52, columns: 104, graphics });
    assert.equal(placements, graphics ? 1 : 0);
    for (let y = body.y; y < body.y + body.rows; y++) assert.notEqual(app.cell(50, y).text, ' ');
    for (const [x, y] of [[3, 16], [100, 16], [50, 1], [50, 50]]) assert.equal(app.cell(x, y).text, ' ');
  }
});

test('image previews decode bounded RGBA pixels for all supported formats', async t => {
  const { default: sharp } = await import('sharp');
  const dir = fixture(t);
  for (const ext of ['png', 'jpg', 'webp', 'gif', 'avif', 'tiff']) {
    const path = join(dir, `sample.${ext}`);
    assert.ok(isImage(path));
    await sharp({ create: { width: 1280, height: 640, channels: 3, background: 'red' } }).toFile(path);
    const image = await decodeImage(path);
    assert.equal(image.width, 1024);
    assert.equal(image.height, 512);
    assert.equal(image.pixels.length, 1024 * 512 * 4);
    assert.deepEqual(imageRect({ x: 2, y: 1, columns: 82, rows: 32 }, image), { x: 3, y: 7, columns: 80, rows: 20 });
  }
});

test('zoom recovers source detail beyond the preview resolution without upscaling', async t => {
  const { default: sharp } = await import('sharp');
  const path = join(fixture(t), 'detail.png');
  const width = 3072, height = 1536;
  const stripes = Buffer.alloc(width * height * 3);
  for (let i = 3; i < stripes.length; i += 6) stripes.fill(255, i, i + 3);
  await sharp(stripes, { raw: { width, height, channels: 3 } }).png().toFile(path);
  const preview = await decodeImage(path);
  const detail = await decodeImage(path, 4);
  assert.equal(preview.width, 1024);
  assert.equal(detail.width, width);
  assert.deepEqual([detail.pixels[0], detail.pixels[4]], [0, 255]);
});

test('image previews reject invalid inputs and leave SVG editable', async t => {
  assert.ok(isImage('photo.JPEG'));
  assert.ok(!isImage('logo.svg'));
  const path = join(fixture(t), 'fake.png');
  writeFileSync(path, '<svg/>');
  await assert.rejects(decodeImage(path), /Unsupported image/);
  symlinkSync(path, path + '.png');
  await assert.rejects(decodeImage(path + '.png'));
});

test('copy without a selection includes the current line and a trailing newline', () => {
  const doc = { value: 'first\nlast', cursor: 8, anchor: 8 };
  let copied;
  assert.ok(edit(doc, { base: 'c', ctrl: true }, text => { copied = text; }));
  assert.equal(copied, 'last\n');
  assert.equal(doc.cursor, 8);
  assert.equal(doc.value, 'first\nlast');
});

test('line clipboard pastes above the cursor while ordinary text uses the selection', () => {
  const clipboard = {};
  const doc = { value: 'first\nsecond\nlast', cursor: 8, anchor: 8, undo: [], redo: [] };
  let copied;
  const copy = text => { copied = text; };
  assert.ok(edit(doc, { base: 'x', ctrl: true }, copy, clipboard));
  assert.equal(copied, 'second\n');
  assert.equal(doc.value, 'first\nlast');
  doc.cursor = doc.anchor = 8;
  assert.ok(edit(doc, { name: 'paste', text: 'second' }, copy, clipboard));
  assert.equal(doc.value, 'first\nsecond\nlast');
  assert.equal(doc.cursor, 15);
  doc.anchor = 13;
  assert.ok(edit(doc, { base: 'x', ctrl: true }, copy, clipboard));
  assert.equal(copied, 'la');
  assert.equal(clipboard.line, undefined);
  assert.ok(edit(doc, { name: 'paste', text: 'second\n' }, copy, clipboard));
  assert.equal(doc.value, 'first\nsecond\nsecond\nst');
  assert.ok(edit(doc, { base: 'k', ctrl: true, shift: true }, copy, clipboard));
  assert.equal(doc.value, 'first\nsecond\nsecond');
  assert.equal(copied, 'la');
});

test('rectangular selections copy and replace rows independently in one undo step', () => {
  const value = 'a界cd\n12345\nx\nend';
  const doc = { value, cursor: 9, anchor: 9, undo: [], redo: [], rectangle: { row: 2, col: 3, endRow: 0, endCol: 1 } };
  let copied;
  assert.ok(edit(doc, { base: 'c', ctrl: true }, text => { copied = text; }));
  assert.equal(copied, '界\n23\n');
  assert.ok(edit(doc, { name: 'paste', text: 'A\nB\nC' }));
  assert.equal(doc.value, 'aAcd\n1B45\nxC\nend');
  assert.equal(doc.undo.length, 1);
  assert.ok(edit(doc, { base: 'z', ctrl: true }));
  assert.equal(doc.value, value);
});

test('project listings show dotfiles by default and can hide them recursively', t => {
  const root = mkdtempSync(join(tmpdir(), 'ull-hidden-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  mkdirSync(join(root, '.hidden'));
  mkdirSync(join(root, 'visible'));
  writeFileSync(join(root, 'visible', '.notes'), '');
  writeFileSync(join(root, 'visible', 'file'), '');
  const expanded = new Set(['visible']);
  assert.deepEqual(new Set(tree(root, expanded).map(entry => entry.path)),
    new Set(['.hidden', 'visible', 'visible/.notes', 'visible/file']));
  assert.deepEqual(tree(root, expanded, '', false).map(entry => entry.path), ['visible', 'visible/file']);
  assert.deepEqual(tree(root, expanded, 'visible', false).map(entry => entry.path), ['visible/file']);
});

test('content detection requires strong, unambiguous evidence in a bounded sample', () => {
  const shell = 'if [ -n "$name" ]; then\n  echo "$name"\nfi\n';
  const python = 'def greet(name):\n    print(name)\n';
  assert.equal(detectLanguage(shell), 'bash');
  assert.equal(detectLanguage(python), 'python');
  assert.equal(detectLanguage('{"enabled": true}'), 'json');
  assert.equal(detectLanguage('<root><name>Example</name></root>'), 'xml');
  for (const value of ['#!/bin/bash\necho hello\n', 'Use echo $HOME.', shell + python, '\0' + shell, ' '.repeat(4096) + shell]) {
    assert.equal(detectLanguage(value), undefined);
  }
});

test('content detection distinguishes common programming languages', () => {
  const examples = {
    javascript: 'const greet = name => console.log(name);',
    typescript: 'const name: string = "ull";\nconst greet = () => console.log(name);',
    go: 'package main\n\nfunc main() {\n  fmt.Println("ull")\n}',
    rust: 'fn main() {\n    println!("ull");\n}',
    java: 'public class Main {\n  public static void main(String[] args) {}\n}',
    c: '#include <stdio.h>\nint main(void) { printf("ull"); }',
    cpp: '#include <stdio.h>\nint main() { std::printf("ull"); }',
    sql: 'SELECT name, count(*)\nFROM station GROUP BY name;',
    ruby: 'def greet(name)\n  puts name\nend',
  };
  for (const [language, source] of Object.entries(examples)) assert.equal(detectLanguage(source), language);
  for (const source of ['const name = "ull";', 'package example', '#include <stdio.h>', 'Select a file from the menu.']) {
    assert.equal(detectLanguage(source), undefined);
  }
});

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

import { pagedText } from './pages.mjs';
import { statSync } from 'node:fs';

function pagesFor(path, redraw = () => {}) {
  const s = statSync(path);
  return pagedText(path, `${s.ino}:${s.mtimeMs}:${s.ctimeMs}:${s.size}`, () => true, redraw);
}

test('large text indexes CRLF, UTF-8 and a final line without a newline', async t => {
  const path = join(fixture(t), 'large.txt');
  writeFileSync(path, '\uFEFFfirst\r\n' + 'café,界\r\n'.repeat(100000) + 'last');
  const ready = Promise.withResolvers();
  const pages = pagesFor(path, () => { if (pages.done && pages.line(100001)) ready.resolve(); });
  await pages.ready;
  assert.equal(pages.count, 100002);
  assert.equal(pages.line(0), 'first');
  assert.equal(pages.line(1), 'café,界');
  await ready.promise;
  assert.equal(pages.line(100001), 'last');
});

test('large self-extracting scripts stop before their binary payload', async t => {
  const path = join(fixture(t), 'installer.sh');
  writeFileSync(path, Buffer.concat([Buffer.from('#!/bin/sh\nexit 0\n@@END_HEADER@@\n\x7fELF'), Buffer.alloc(1024 * 1024)]));
  const pages = pagesFor(path);
  await pages.ready;
  assert.equal(pages.binary, true);
  assert.equal(pages.count, 3);
  assert.equal(pages.line(2), '@@END_HEADER@@');
  writeFileSync(path, Buffer.alloc(1024 * 1024));
  const binary = pagesFor(path);
  await binary.ready;
  assert.match(binary.error, /UTF-8/);
});

test('long records keep complete UTF-8 code points across page boundaries', async t => {
  const path = join(fixture(t), 'long.txt');
  const value = 'a'.repeat(65535) + '界end';
  writeFileSync(path, value);
  const pages = pagesFor(path);
  await pages.ready;
  assert.equal(pages.line(0) + pages.line(1), value);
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
  assert.ok(edit(doc, reader.read('\x1b[107;6u')[0], () => assert.fail('Delete line must not copy')));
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

test('moving a line preserves newline style and undo restores the original selection', () => {
  const doc = { value: 'alpha\nbeta\ngamma', anchor: 0, cursor: 6, undo: [], redo: [] };
  assert.equal(moveSelection(doc, 4, true), false);
  assert.equal(moveSelection(doc, doc.value.length, true), true);
  assert.equal(doc.value, 'beta\ngamma\nalpha');
  assert.equal(doc.value.slice(doc.anchor, doc.cursor), 'alpha');
  edit(doc, { ctrl: true, base: 'z' });
  assert.equal(doc.value, 'alpha\nbeta\ngamma');
  assert.deepEqual([doc.anchor, doc.cursor], [0, 6]);
  redo(doc);
  assert.equal(doc.value, 'beta\ngamma\nalpha');
  assert.equal(doc.value.slice(doc.anchor, doc.cursor), 'alpha');
});

test('moving selected text between lines keeps its selection', () => {
  const doc = { value: 'one two\nthree\n', anchor: 7, cursor: 4, undo: [], redo: [] };
  assert.equal(moveSelection(doc, 9), true);
  assert.equal(doc.value, 'one \nttwohree\n');
  assert.deepEqual([doc.anchor, doc.cursor], [9, 6]);
});

test('project root labels abbreviate only paths inside the home directory', () => {
  assert.equal(projectPathLabel('/home/user/Repos/demo', '/home/user'), '~/Repos/demo');
  assert.equal(projectPathLabel('/home/user', '/home/user'), '~');
  assert.equal(projectPathLabel('/home/user-else/demo', '/home/user'), '/home/user-else/demo');
  assert.equal(projectPathLabel('/srv/demo', '/home/user'), '/srv/demo');
});

test('non-Git projects list nested changes and remove deleted files', async t => {
  const root = fixture(t), local = createLocalChanges();
  mkdirSync(join(root, 'closed/nested'), { recursive: true });
  const path = 'closed/nested/a.txt';
  writeFileSync(join(root, path), 'before');
  local.update(await scanProject(root));
  assert.deepEqual(local.list(), []);
  writeFileSync(join(root, path), 'modified content');
  local.update(await scanProject(root, path), path);
  assert.deepEqual(local.list().map(({ time, ...entry }) => entry), [{ path, unread: true }]);
  const read = local.list()[0];
  assert.equal(local.acknowledge(read), true);
  assert.equal(local.list()[0], read);
  assert.equal(read.unread, false);
  writeFileSync(join(root, path), 'changed again');
  local.update(await scanProject(root, path), path);
  assert.equal(local.list()[0].unread, true);
  assert.equal(local.acknowledge(read), false);
  const added = 'closed/nested/b.txt';
  writeFileSync(join(root, added), 'new');
  local.update(await scanProject(root), '');
  assert.deepEqual(local.list().map(({ path }) => path).sort(), [path, added]);
  const created = local.list().find(entry => entry.path === added);
  assert.ok(created.unread);
  assert.equal(local.acknowledge(created), true);
  rmSync(join(root, 'closed'), { recursive: true });
  local.update(await scanProject(root, 'closed'), 'closed');
  assert.deepEqual(local.list(), []);
});

test('Git ignored tracking surfaces nested and hidden session changes only', async t => {
  const root = fixture(t), local = createLocalChanges();
  await git(root, ['init', '-q']);
  writeFileSync(join(root, '.gitignore'), 'dist/\n*.log\n.env\ntracked.log\n');
  mkdirSync(join(root, 'dist/nested'), { recursive: true });
  writeFileSync(join(root, 'dist/nested/old.txt'), 'old');
  writeFileSync(join(root, '.env'), 'old');
  writeFileSync(join(root, 'tracked.log'), 'tracked');
  await git(root, ['add', '-f', 'tracked.log']);
  local.update(await scanProject(root));
  assert.deepEqual(local.list(), []);

  writeFileSync(join(root, 'dist/nested/old.txt'), 'updated');
  writeFileSync(join(root, 'dist/nested/new.txt'), 'new');
  writeFileSync(join(root, '.env'), 'updated');
  writeFileSync(join(root, 'notes.txt'), 'new');
  writeFileSync(join(root, 'tracked.log'), 'changed');
  local.update(await scanProject(root));
  const session = local.list().map(entry => entry.path).sort();
  assert.deepEqual(session, ['.env', 'dist/nested/new.txt', 'dist/nested/old.txt', 'notes.txt', 'tracked.log']);
  await git(root, ['update-index', '--add', '--cacheinfo', '160000,1111111111111111111111111111111111111111,submodule']);
  const ignored = await ignoredPaths(root, [...session, 'submodule/notes.txt']);
  assert.deepEqual([...ignored].sort(), ['.env', 'dist/nested/new.txt', 'dist/nested/old.txt']);

  const gitGroups = groupChanges(parseStatus('?? notes.txt\0 M tracked.log\0'));
  const ignoredGroups = [...ignored].map(path => ({ path, parts: [{ path, code: 'I', kind: 'ignored' }] }));
  const merged = mergeChanges(gitGroups, ignoredGroups);
  assert.deepEqual(merged.map(group => `${group.parts[0].code} ${group.path}`).sort(),
    ['I .env', 'I dist/nested/new.txt', 'I dist/nested/old.txt', 'U notes.txt', 'M tracked.log'].sort());
  const duplicate = mergeChanges(groupChanges(parseStatus('?? .env\0')), ignoredGroups);
  assert.deepEqual(duplicate.filter(group => group.path === '.env').map(group => group.parts[0].code), ['U']);

  rmSync(join(root, 'dist/nested'), { recursive: true });
  local.update(await scanProject(root));
  const remaining = local.list().map(entry => entry.path).sort();
  assert.deepEqual(remaining, ['.env', 'notes.txt', 'tracked.log']);
  assert.deepEqual([...(await ignoredPaths(root, remaining))].sort(), ['.env']);
});

test('Git ignored tracking retains scoped incremental changes and drops deleted ones', async t => {
  const root = fixture(t), local = createLocalChanges();
  await git(root, ['init', '-q']);
  writeFileSync(join(root, '.gitignore'), 'dist/\n.env\n*.log\n');
  mkdirSync(join(root, 'dist/nested'), { recursive: true });
  writeFileSync(join(root, 'dist/nested/old.txt'), 'old');
  writeFileSync(join(root, '.env'), 'old');
  writeFileSync(join(root, 'build.log'), 'old');
  local.update(await scanProject(root));
  assert.deepEqual(local.list(), []);

  writeFileSync(join(root, 'dist/nested/old.txt'), 'updated');
  local.update(await scanProject(root, 'dist/nested/old.txt'), 'dist/nested/old.txt');
  writeFileSync(join(root, '.env'), 'updated');
  local.update(await scanProject(root, '.env'), '.env');
  writeFileSync(join(root, 'dist/nested/new.txt'), 'new');
  local.update(await scanProject(root, 'dist/nested'), 'dist/nested');
  writeFileSync(join(root, 'build.log'), 'changed');
  local.update(await scanProject(root, 'build.log'), 'build.log');
  const session = local.list().map(entry => entry.path).sort();
  assert.deepEqual(session, ['.env', 'build.log', 'dist/nested/new.txt', 'dist/nested/old.txt']);
  assert.deepEqual([...(await ignoredPaths(root, session))].sort(), session);

  rmSync(join(root, 'dist/nested/old.txt'));
  assert.equal(local.update(await scanProject(root, 'dist/nested/old.txt'), 'dist/nested/old.txt'), true);
  const remaining = local.list().map(entry => entry.path).sort();
  assert.deepEqual(remaining, ['.env', 'build.log', 'dist/nested/new.txt']);
  assert.deepEqual([...(await ignoredPaths(root, remaining))].sort(), remaining);
  const scoped = await scanProject(root, 'dist/nested');
  assert.deepEqual([...scoped.files.keys()], ['dist/nested/new.txt']);
});

test('Git ignored changes stay unread after edits and merge without duplicates', async t => {
  const root = fixture(t), inbox = createInbox(), stamps = new Map();
  await git(root, ['init', '-q']);
  writeFileSync(join(root, '.gitignore'), '*.env\n');
  writeFileSync(join(root, '.env'), 'one\n');
  const ignored = [{ path: '.env', parts: [{ path: '.env', code: 'I', kind: 'ignored' }] }];
  const update = (status, stamp) => {
    const groups = mergeChanges(groupChanges(parseStatus(status)), ignored);
    stamps.set('.env', stamp);
    inbox.update(groups, stamps);
    return groups;
  };
  let groups = update('', 's1');
  assert.equal(groups.length, 1);
  assert.equal(groups[0].parts[0].kind, 'ignored');
  assert.equal(inbox.isUnread('.env'), false);
  groups = update('', 's2');
  assert.equal(groups.length, 1);
  assert.equal(inbox.isUnread('.env'), true);
  assert.equal(inbox.acknowledge(groups[0], 's2'), true);
  assert.equal(inbox.isUnread('.env'), false);
  groups = update('', 's3');
  assert.equal(inbox.isUnread('.env'), true);
  assert.equal(inbox.acknowledge(groups[0], 's3'), true);
  groups = update('?? .env\0', 's4');
  assert.deepEqual(groups.map(group => `${group.parts[0].code} ${group.path}`), ['U .env']);
  assert.equal(inbox.isUnread('.env'), true);
  assert.equal(await diff(root, { path: '.env', kind: 'ignored' }), 'Ignored file — open it from the project tree to edit.');
});

test('Git ignored tracking does not treat internal moves as session changes', async t => {
  const root = fixture(t), local = createLocalChanges();
  mkdirSync(join(root, 'old'));
  writeFileSync(join(root, 'old/keep.log'), 'keep');
  local.update(await scanProject(root));
  renameSync(join(root, 'old'), join(root, 'new'));
  const scan = await scanProject(root);
  local.relocate('old', 'new', true, scan.files.get('new/keep.log').stamp);
  assert.equal(local.update(scan), false);
  assert.deepEqual(local.list(), []);
});

test('internal moves preserve local read state and later edits become unread', async t => {
  const root = fixture(t), local = createLocalChanges();
  mkdirSync(join(root, 'destination'));
  writeFileSync(join(root, 'source.txt'), 'original');
  local.update(await scanProject(root));
  writeFileSync(join(root, 'source.txt'), 'updated');
  local.update(await scanProject(root));
  assert.ok(local.acknowledge(local.list()[0]));

  const next = 'destination/source.txt';
  renameSync(join(root, 'source.txt'), join(root, next));
  const scan = await scanProject(root);
  local.relocate('source.txt', next, false, scan.files.get(next).stamp);
  assert.equal(local.update(scan), false);
  assert.deepEqual(local.list().map(({ path, unread }) => [path, unread]), [[next, false]]);
  writeFileSync(join(root, next), 'updated externally again');
  assert.equal(local.update(await scanProject(root)), true);
  assert.equal(local.list()[0].unread, true);
});

test('Git inbox does not flag an internal move but flags the next edit', () => {
  const inbox = createInbox();
  const group = { path: 'destination/file.txt', parts: [{ code: 'U' }] };
  inbox.update([], new Map());
  inbox.update([group], new Map([[group.path, 'move']]), new Set([group.path]));
  assert.equal(inbox.isUnread(group.path), false);
  inbox.update([group], new Map([[group.path, 'edit']]));
  assert.equal(inbox.isUnread(group.path), true);
});

test('non-Git change scans report Vim swaps but ignore ull save temporaries', async t => {
  const root = fixture(t), local = createLocalChanges();
  local.update(await scanProject(root));
  const swap = '.notes.md.swp', temp = '.ull-save.tmp';
  writeFileSync(join(root, swap), 'swap');
  writeFileSync(join(root, temp), 'temporary');
  assert.equal(local.update(await scanProject(root, swap), swap), true);
  assert.equal(local.update(await scanProject(root, temp), temp), false);
  assert.equal(local.update(await scanProject(root)), false);
  assert.deepEqual(local.list().map(entry => entry.path), [swap]);
  rmSync(join(root, swap));
  assert.equal(local.update(await scanProject(root, swap), swap), true);
  assert.deepEqual(local.list(), []);
});

test('project scan yields and prioritizes folders expanded during the scan', async t => {
  const root = fixture(t), expanded = new Set();
  mkdirSync(join(root, 'a')); mkdirSync(join(root, 'z'));
  writeFileSync(join(root, 'a', 'closed.txt'), 'closed');
  writeFileSync(join(root, 'z', 'open.txt'), 'open');
  for (let i = 0; i < 160; i++) writeFileSync(join(root, `${i}.txt`), 'root');
  let batches = 0;
  const scanning = scanProject(root, '', { expanded, onBatch(scan) {
    if (++batches === 1) assert.ok(scan.files.size < 160);
  } });
  expanded.add('z');
  const scan = await scanning;
  assert.ok(batches > 0);
  assert.deepEqual([...scan.directories], ['', 'z', 'a']);
  assert.equal(scan.files.size, 162);
});

test('a temporarily inaccessible subtree keeps its known changes', () => {
  const local = createLocalChanges(), path = 'folder/notes.txt';
  const dir = new Set(['', 'folder']);
  local.update({ files: new Map([[path, { stamp: 'before' }]]), directories: dir });
  local.update({ files: new Map([[path, { stamp: 'after', time: 1 }]]), directories: new Set(dir) });
  local.update({ files: new Map(), directories: new Set(['']), skipped: new Set(['folder']) });
  assert.equal(local.list()[0].path, path);
  assert.equal(local.stamp(path), 'after');
  local.update({ files: new Map(), directories: new Set(['']) });
  assert.deepEqual(local.list(), []);
});

test('non-Git next unread follows the visible order and wraps', () => {
  const local = createLocalChanges();
  const scan = files => ({ directories: new Set(['']), files: new Map(files) });
  local.update(scan([]));
  local.update(scan(['old', 'middle', 'new'].map((path, time) => [path, { stamp: 'changed', time }])));
  assert.equal(local.next('middle').path, 'old');
  assert.equal(local.next('old').path, 'new');
  local.acknowledge(local.list()[2]);
  assert.equal(local.next('middle').path, 'new');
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

test('the wrap button icon draws as one image and leaves the cells alone otherwise', () => {
  const view = frame => drawWrapIcon(frame, 2, 1, true, '#23272e', '#e1e6eb');
  const plain = createTestApp({ view, rows: 3, columns: 6 });
  const graphics = createTestApp({ view, rows: 3, columns: 6, graphics: true });
  const placeholder = String.fromCodePoint(0x10eeee);
  assert.ok(graphics.cell(2, 1).text.startsWith(placeholder));
  assert.ok(graphics.cell(3, 1).text.startsWith(placeholder));
  assert.ok(!plain.cell(2, 1).text.startsWith(placeholder));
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

test('horizontal hit testing on long lines preserves graphemes and tabs', () => {
  const unit = '界\te\u0301';
  const line = unit.repeat(2048);
  for (const n of [1800, 100, 2047, 1800]) {
    assert.equal(indexAt(line, n * 7), n * unit.length);
    assert.equal(indexAt(line, n * 7 + 1), n * unit.length + 1);
    assert.equal(indexAt(line, n * 7 + 4), n * unit.length + 2);
  }
  assert.equal(indexAt('a'.repeat(2048), 1800.5), 1801);
});

test('Git diff accepts cancellation', async t => {
  const root = fixture(t);
  await git(root, ['init', '-q']);
  const signal = AbortSignal.abort();
  await assert.rejects(diff(root, { kind: 'worktree', path: 'example.txt' }, signal), { name: 'AbortError' });
});

test('launcher shows usage in help and refuses to remove a source checkout', t => {
  const root = fixture(t);
  const run = (...args) => spawnSync('sh', ['./ull', ...args], { encoding: 'utf8', env: { ...process.env, HOME: root } });
  assert.match(run('-h').stdout, /^Usage: ull .*\n/);
  assert.equal(run('--help').stdout, run('-h').stdout);
  assert.match(run('-h').stdout, /-r, remove/);
  assert.equal(run('--bogus').status, 1);
  for (const command of ['remove', '-r', '-u']) assert.match(run(command).stderr, /not from install\.sh/);
});

test('launcher defaults to the current directory', t => {
  const root = fixture(t), node = join(root, 'node_modules/.bin/node');
  mkdirSync(dirname(node), { recursive: true });
  writeFileSync(node, '#!/bin/sh\nprintf "%s\\n" "$PWD" "$2"\n', { mode: 0o755 });
  const launcher = join(root, 'ull');
  writeFileSync(launcher, readFileSync(new URL('./ull', import.meta.url)), { mode: 0o755 });
  const cwd = join(root, 'project');
  mkdirSync(cwd);
  for (const [args, path] of [[[], '.'], [['.'], '.'], [['..'], '..']]) {
    const result = spawnSync(launcher, args, { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `${realpathSync(cwd)}\n${path}\n`);
  }
});

test('installed launcher updates through the installer and removes only ull', t => {
  const root = fixture(t), install = join(root, '.local/share/ull');
  const release = join(install, 'v0.1.0'), bin = join(root, '.local/bin');
  mkdirSync(release, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(install, '.ull-install'), '');
  writeFileSync(join(release, 'ull'), readFileSync(new URL('./ull', import.meta.url)), { mode: 0o755 });
  const launcher = join(bin, 'ull'), other = join(bin, 'other');
  symlinkSync(join(release, 'ull'), launcher);
  writeFileSync(other, 'keep');
  const curl = join(bin, 'curl');
  writeFileSync(curl, '#!/bin/sh\n[ "$6" = https://ull.rcel.xyz/install.sh ] || exit 2\nprintf \'echo updated\\n\' > "$8"\nexit "${CURL_STATUS:-0}"\n', { mode: 0o755 });
  const run = (arg, extra) => spawnSync(launcher, [arg], { encoding: 'utf8', env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`, ...extra } });
  assert.equal(run('--update').stdout, 'updated\n');
  assert.equal(run('-u').stdout, 'updated\n');
  const failed = run('-u', { CURL_STATUS: '1' });
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, '');
  assert.equal(run('remove').stdout, 'ull  removed\n');
  assert.equal(existsSync(launcher), false);
  assert.equal(existsSync(install), false);
  assert.equal(readFileSync(other, 'utf8'), 'keep');
});

test('the text viewer rejects binary files and ASCII PDFs', t => {
  const root = fixture(t);
  for (const [name, bytes] of [
    ['image.png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])],
    ['binary', Buffer.from([0])],
    ['document.pdf', '%PDF-1.4\n%%EOF\n'],
  ]) {
    const path = join(root, name);
    writeFileSync(path, bytes);
    assert.throws(() => readDocument(path), /Not a UTF-8 text file/);
  }
});
