import { clusterAt, clusterEnd, widthOf } from 'tui';
const nextCluster = (value, index) => clusterEnd(clusterAt(value, index));
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

export const clean = s => s.replace(/[\x00-\x1f\x7f-\x9f]/g, '�');
export const display = s => clean(s.replaceAll('\t', '    '));
const digest = data => createHash('sha256').update(data).digest('hex');

export const editLimit = 512 * 1024;
export function readDocument(path) {
  const stat = lstatSync(path);
  if (!stat.isFile()) throw Error('Not a regular file.');
  if (stat.size > editLimit) throw Error('Open large files in read-only mode.');
  const bytes = readFileSync(path);
  const eol = bytes.includes(Buffer.from('\r\n')) ? '\r\n' : '\n';
  const bom = bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191]));
  let value;
  try { value = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replaceAll('\r\n', '\n'); }
  catch { throw Error('Not a UTF-8 text file.'); }
  if (value.includes('\0') || value.startsWith('%PDF-')) throw Error('Not a UTF-8 text file.');
  return { path, eol, bom, mode: stat.mode & 0o777, hash: digest(bytes), original: value, value, cursor: 0, anchor: 0, undo: [], redo: [], top: 0, left: 0, conflict: false };
}

export function syncDocument(doc) {
  let disk;
  try { disk = readDocument(doc.path); }
  catch { doc.conflict = true; return doc; }
  if (disk.hash === doc.hash) { doc.conflict = false; return doc; }
  if (doc.value !== doc.original) { doc.conflict = true; return doc; }
  disk.cursor = disk.anchor = Math.min(doc.cursor, disk.value.length);
  disk.top = doc.top;
  disk.left = doc.left;
  return disk;
}

export class SaveConflict extends Error {
  constructor(snapshot) {
    super(snapshot.missing ? 'Deleted on disk — not saved.' : 'Changed on disk — not saved.');
    this.snapshot = snapshot;
  }
}

function diskSnapshot(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return { token: 'missing', missing: true };
  if (!stat.isFile() || stat.size > editLimit) throw Error('Destination is no longer a regular file under 512 KiB.');
  const hash = digest(readFileSync(path));
  return { hash, mode: stat.mode & 0o777, token: `${stat.dev}:${stat.ino}:${stat.ctimeMs}:${hash}` };
}

export function saveDocument(doc, approved) {
  const check = () => {
    const disk = diskSnapshot(doc.path);
    if (approved ? disk.token !== approved.token : disk.hash !== doc.hash) {
      doc.conflict = true;
      throw new SaveConflict(disk);
    }
    return disk;
  };
  const disk = check();
  const bytes = Buffer.from((doc.bom ? '\uFEFF' : '') + doc.value.replaceAll('\n', doc.eol));
  if (bytes.length > editLimit) throw Error('Save exceeds the 512 KiB editor limit.');
  const temp = join(dirname(doc.path), `.ull-${randomUUID()}.tmp`);
  const fd = openSync(temp, 'wx', disk.mode ?? doc.mode);
  try {
    try { writeFileSync(fd, bytes); } finally { closeSync(fd); }
    check();
    renameSync(temp, doc.path);
  } finally { try { unlinkSync(temp); } catch {} }
  doc.hash = digest(bytes);
  doc.original = doc.value;
  doc.conflict = false;
}

const lineWidth = line => /[^\x20-\x7e]/.test(line) ? widthOf(display(line)) : line.length;

function rowAt(offsets, cursor) {
  let low = 0, high = offsets.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (offsets[mid] <= cursor) low = mid;
    else high = mid - 1;
  }
  return low;
}

export function layout(doc) {
  const { value, cursor } = doc;
  if (doc.layoutValue !== value) {
    const lines = value.split('\n'), offsets = [0];
    let widest = 0;
    for (let i = 1; i < lines.length; i++) offsets.push(offsets[i - 1] + lines[i - 1].length + 1);
    for (const line of lines) widest = Math.max(widest, lineWidth(line));
    doc.layoutValue = value;
    doc.layoutData = { lines, offsets, widest };
  }
  const data = doc.layoutData;
  if (data.cursor !== cursor) {
    data.cursor = cursor;
    data.row = rowAt(data.offsets, cursor);
    data.col = lineWidth(data.lines[data.row].slice(0, cursor - data.offsets[data.row]));
  }
  return data;
}

const wrapTokens = line => {
  const tokens = [];
  for (let i = 0; i < line.length;) {
    const end = nextCluster(line, i);
    const raw = line.slice(i, end);
    tokens.push({ start: i, end, width: widthOf(display(raw)), space: /^\s+$/.test(raw) });
    i = end;
  }
  return tokens;
};

function wrapLine(line, columns) {
  if (!line) return [{ start: 0, end: 0, width: 0 }];
  const tokens = wrapTokens(line), prefix = [0];
  for (const token of tokens) prefix.push(prefix.at(-1) + token.width);
  const rows = [];
  let start = 0;
  while (start < tokens.length) {
    let end = start, width = 0, lastBreak = -1, content = false;
    while (end < tokens.length) {
      const token = tokens[end];
      if (width > 0 && width + token.width > columns) {
        // Hang trailing spaces on a full row instead of giving them a row of their own.
        if (!token.space || !content) break;
      }
      width += token.width;
      if (token.space) lastBreak = end + 1;
      else content = true;
      end++;
    }
    const stop = end < tokens.length && lastBreak > start ? lastBreak : end;
    rows.push({ start: tokens[start].start, end: tokens[stop - 1].end, width: prefix[stop] - prefix[start] });
    start = stop;
  }
  return rows;
}

// Wrap visual rows never alter the document; each row is a slice of one logical line.
export function wrapLayout(doc, columns) {
  const width = Math.max(1, Math.floor(columns) || 1);
  if (doc.wrapData?.value === doc.value && doc.wrapData.columns === width) return doc.wrapData;
  const { lines, offsets } = layout(doc);
  const rows = [], lineFirst = [], lineRowCount = [];
  for (let line = 0; line < lines.length; line++) {
    lineFirst.push(rows.length);
    const wrapped = wrapLine(lines[line], width);
    for (const row of wrapped) rows.push({ line, ...row });
    lineRowCount.push(wrapped.length);
  }
  return doc.wrapData = { value: doc.value, columns: width, lines, offsets, rows, lineFirst, lineRowCount };
}

export function wrapPosition(doc, columns, offset = doc.cursor) {
  const data = wrapLayout(doc, columns);
  const at = Math.max(0, Math.min(offset, doc.value.length));
  const line = rowAt(data.offsets, at), lineStart = data.offsets[line];
  const rel = at - lineStart, first = data.lineFirst[line], count = data.lineRowCount[line];
  let row = first;
  for (let i = 0; i < count; i++) {
    const candidate = data.rows[first + i];
    if (rel < candidate.end || i === count - 1) { row = first + i; break; }
  }
  const segment = data.rows[row];
  const from = segment.start, to = Math.max(from, Math.min(rel, segment.end));
  return { row, col: widthOf(display(data.lines[line].slice(from, to))), line, lineStart: segment.start, lineEnd: segment.end };
}

export function wrapOffset(doc, columns, row, cell) {
  const data = wrapLayout(doc, columns);
  const segment = data.rows[Math.max(0, Math.min(row, data.rows.length - 1))];
  const line = data.lines[segment.line];
  return data.offsets[segment.line] + segment.start +
    indexAt(line.slice(segment.start, segment.end), Math.max(0, cell));
}

// A normal keystroke changes one line. Keep prior arrays immutable for syntax jobs and undo.
function spliceText(doc, start, removed, text) {
  const cached = doc.layoutValue === doc.value && doc.layoutData;
  doc.value = doc.value.slice(0, start) + text + doc.value.slice(start + removed.length);
  if (!cached || text.includes('\n') || removed.includes('\n')) return;
  const row = rowAt(cached.offsets, start), at = start - cached.offsets[row];
  const previous = cached.lines[row];
  const next = previous.slice(0, at) + text + previous.slice(at + removed.length);
  const lines = cached.lines.slice(), offsets = cached.offsets.slice();
  lines[row] = next;
  const delta = text.length - removed.length;
  if (delta) for (let i = row + 1; i < offsets.length; i++) offsets[i] += delta;
  let widest = Math.max(cached.widest, lineWidth(next));
  if (lineWidth(previous) === cached.widest && lineWidth(next) < cached.widest) {
    widest = 0;
    for (const line of lines) widest = Math.max(widest, lineWidth(line));
  }
  doc.layoutValue = doc.value;
  doc.layoutData = { lines, offsets, widest };
}

// Sparse grapheme boundaries for seeking into long, horizontally scrolled lines.
const cellIndexes = new Map();
export function seekCell(line, col) {
  if (line.length < 1024 || col < 256) return [0, 0];
  let points = cellIndexes.get(line);
  if (!points) {
    if (cellIndexes.size === 8) cellIndexes.delete(cellIndexes.keys().next().value);
    cellIndexes.set(line, points = [[0, 0]]);
  }
  let [index, width] = points.at(-1);
  while (width < col && index < line.length) {
    const next = nextCluster(line, index);
    width += widthOf(display(line.slice(index, next)));
    index = next;
    if (width - points.at(-1)[1] >= 128 || index === line.length) points.push([index, width]);
  }
  let low = 0, high = points.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (points[mid][1] <= col) low = mid;
    else high = mid - 1;
  }
  return points[low];
}

export function indexAt(line, col) {
  if (/^[\x20-\x7e]*$/.test(line)) return Math.max(0, Math.min(line.length, Math.round(col)));
  let [i, width] = seekCell(line, col);
  while (i < line.length && width < col) {
    const next = nextCluster(line, i);
    const cells = widthOf(display(line.slice(i, next)));
    if (col < width + cells / 2) break;
    width += cells;
    i = next;
  }
  return i;
}

function previous(value, cursor) {
  if (!cursor || value[cursor - 1] === '\n') return Math.max(0, cursor - 1);
  let i = value.lastIndexOf('\n', cursor - 1) + 1;
  while (nextCluster(value, i) < cursor) i = nextCluster(value, i);
  return i;
}

const lineStartAt = (value, index) => value.lastIndexOf('\n', index - 1) + 1;

function push(doc, start, text, removed, cursor, anchor) {
  doc.undo.push({ start, text, removed, cursor, anchor });
  doc.redo.length = 0;
  spliceText(doc, start, removed, text);
  doc.anchor = doc.cursor = start + text.length;
}

export function redo(doc) {
  const change = doc.redo.pop();
  if (!change) return false;
  spliceText(doc, change.start, change.removed, change.text);
  doc.undo.push(change);
  doc.cursor = change.after?.cursor ?? change.cursor + change.text.length;
  doc.anchor = change.after?.anchor ?? change.anchor + change.text.length;
  return true;
}

export function moveSelection(doc, target, linewise = false) {
  const { value, cursor, anchor } = doc;
  const lo = Math.min(cursor, anchor), hi = Math.max(cursor, anchor);
  if (lo === hi || target >= lo && target <= hi || target < 0 || target > value.length) return false;
  let result, start, end;
  if (linewise) {
    const { lines, offsets } = layout(doc);
    const trailing = value.endsWith('\n');
    const rows = trailing ? lines.slice(0, -1) : [...lines];
    const from = offsets.indexOf(lo);
    const after = hi === value.length ? rows.length : offsets.indexOf(hi);
    const drop = target === value.length ? rows.length : offsets.indexOf(target);
    if (from < 0 || after <= from || drop < 0) return false;
    const block = rows.splice(from, after - from);
    const index = drop < from ? drop : drop - block.length;
    const before = rows.slice(0, index), afterDrop = rows.slice(index);
    result = before.concat(block, afterDrop).join('\n') + (trailing ? '\n' : '');
    start = before.reduce((sum, line) => sum + line.length + 1, 0);
    end = start + block.reduce((sum, line) => sum + line.length + 1, 0) - Number(!trailing && !afterDrop.length);
  } else {
    const selected = value.slice(lo, hi);
    const without = value.slice(0, lo) + value.slice(hi);
    start = target < lo ? target : target - selected.length;
    end = start + selected.length;
    result = without.slice(0, start) + selected + without.slice(start);
  }
  if (result === value) return false;
  let from = 0, tail = 0;
  while (value[from] === result[from] && from < value.length) from++;
  while (tail < value.length - from && value[value.length - 1 - tail] === result[result.length - 1 - tail]) tail++;
  push(doc, from, result.slice(from, result.length - tail), value.slice(from, value.length - tail), cursor, anchor);
  doc.anchor = anchor <= cursor ? start : end;
  doc.cursor = anchor <= cursor ? end : start;
  doc.undo.at(-1).after = { anchor: doc.anchor, cursor: doc.cursor };
  return true;
}

export function selectWord(doc, offset) {
  const { value } = doc;
  const word = ch => ch !== undefined && /[\w$]/.test(ch);
  let start = offset, end = offset;
  if (word(value[offset])) {
    while (start > 0 && word(value[start - 1])) start--;
    while (end < value.length && word(value[end])) end++;
  } else if (value[offset] !== undefined && value[offset] !== '\n') end = nextCluster(value, offset);
  doc.anchor = start;
  doc.cursor = end;
}

export function selectLine(doc, offset) {
  const { value } = doc;
  const found = value.indexOf('\n', offset);
  doc.anchor = lineStartAt(value, offset);
  doc.cursor = found === -1 ? value.length : found + 1;
}

export function gotoLine(doc, line) {
  const { lines, offsets } = layout(doc);
  const row = Math.max(0, Math.min(lines.length - 1, line - 1));
  doc.cursor = doc.anchor = offsets[row];
  doc.top = Math.max(0, row - 1);
  doc.left = 0;
  return row;
}

const isWord = ch => ch !== undefined && /[\w$]/.test(ch);

export function nextWord(value, index) {
  let i = index;
  if (isWord(value[i])) { while (i < value.length && isWord(value[i])) i++; return i; }
  while (i < value.length && !isWord(value[i])) i++;
  return i;
}

export function previousWord(value, index) {
  let i = index;
  while (i > 0 && !isWord(value[i - 1])) i--;
  while (i > 0 && isWord(value[i - 1])) i--;
  return i;
}

export function deleteLine(doc) {
  const { value, cursor } = doc;
  let start = lineStartAt(value, cursor);
  let end = value.indexOf('\n', cursor);
  if (end === -1) { end = value.length; if (start > 0) start--; } else end++;
  if (start === end) return;
  push(doc, start, '', value.slice(start, end), cursor, doc.anchor);
  doc.cursor = doc.anchor = Math.min(start, doc.value.length);
}

export function reindent(doc, delta) {
  const { value, cursor, anchor } = doc;
  const lo = Math.min(cursor, anchor), hi = Math.max(cursor, anchor);
  const start = lineStartAt(value, lo);
  const found = value.indexOf('\n', hi);
  const stop = hi > start && value[hi - 1] === '\n' ? hi - 1 : found === -1 ? value.length : found;
  const block = value.slice(start, stop);
  const text = block.split('\n').map(line => {
    if (delta > 0) return '  ' + line;
    const strip = line.match(/^ {0,2}|^\t/)?.[0] ?? '';
    return line.slice(strip.length);
  }).join('\n');
  if (text === block) return true;
  push(doc, start, text, block, cursor, anchor);
  doc.anchor = start;
  doc.cursor = start + text.length;
  return true;
}

export function rectangleRange(rect, line, row, offset = 0) {
  if (row < Math.min(rect.row, rect.endRow) || row > Math.max(rect.row, rect.endRow)) return;
  return [offset + indexAt(line, Math.min(rect.col, rect.endCol)),
    offset + indexAt(line, Math.max(rect.col, rect.endCol))];
}

function editRectangle(doc, key, copy) {
  const { base, name, ctrl, alt, shift, text } = key;
  const { rectangle, value, cursor, anchor } = doc;
  const cut = ctrl && !alt && !shift && base === 'x';
  const copying = ctrl && base === 'c';
  const removing = name === 'backspace' || name === 'delete' || cut;
  let insertion;
  if (name === 'paste') insertion = text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  else if (!ctrl && !alt && name === 'char') insertion = text;
  else if (name === 'tab' && !ctrl && !alt && !shift) insertion = '  ';
  if (!copying && !removing && insertion === undefined) return false;

  const { lines, offsets } = layout(doc);
  const first = Math.min(rectangle.row, rectangle.endRow);
  const last = Math.max(rectangle.row, rectangle.endRow);
  const start = offsets[first], end = offsets[last] + lines[last].length;
  const inserts = insertion?.split('\n');
  const distribute = inserts?.length === last - first + 1;
  const selected = [], replaced = [];
  let caret = start;
  for (let row = first; row <= last; row++) {
    const line = lines[row];
    let [lo, hi] = rectangleRange(rectangle, line, row);
    selected.push(line.slice(lo, hi));
    if (copying) continue;
    if (lo === hi && rectangle.col === rectangle.endCol) {
      if (name === 'backspace' && lo > 0) lo = previous(line, lo);
      if (name === 'delete' && hi < line.length) hi = nextCluster(line, hi);
    }
    const change = distribute ? inserts[row - first] : insertion ?? '';
    if (row === rectangle.endRow) caret += lo + change.length;
    else if (row < rectangle.endRow) caret += line.length + change.length - (hi - lo) + 1;
    replaced.push(line.slice(0, lo) + change + line.slice(hi));
  }
  if (copying || cut) copy(selected.join('\n'));
  if (!copying) {
    doc.rectangle = undefined;
    const replacement = replaced.join('\n');
    if (replacement !== value.slice(start, end)) {
      push(doc, start, replacement, value.slice(start, end), cursor, anchor);
      doc.anchor = doc.cursor = caret;
      doc.undo.at(-1).after = { anchor: caret, cursor: caret };
    }
  }
  return true;
}

export function edit(doc, key, copy, clipboard, wrapColumns) {
  const writeClipboard = (text, line = false) => {
    if (clipboard) clipboard.line = line ? text : undefined;
    copy?.(text);
  };
  if (doc.rectangle) {
    if (editRectangle(doc, key, writeClipboard)) return true;
    doc.rectangle = undefined;
    if (key.name === 'escape') return true;
  }
  const { base, name, ctrl, alt, shift, text } = key;
  const { value, cursor, anchor } = doc;
  let lo = Math.min(cursor, anchor), hi = Math.max(cursor, anchor), insertion;
  if (ctrl && base === 'a') { doc.anchor = 0; doc.cursor = value.length; return true; }
  if (ctrl && !alt && shift && base === 'k') { deleteLine(doc); return true; }
  const cut = ctrl && !alt && !shift && base === 'x';
  if (cut || ctrl && base === 'c') {
    if (lo !== hi) {
      writeClipboard(value.slice(lo, hi));
      if (cut) push(doc, lo, '', value.slice(lo, hi), cursor, anchor);
    } else {
      const { lines, row } = layout(doc);
      writeClipboard(lines[row] + '\n', true);
      if (cut) deleteLine(doc);
    }
    return true;
  }
  if (ctrl && base === 'z') {
    const change = doc.undo.pop();
    if (change) {
      spliceText(doc, change.start, change.text, change.removed);
      doc.redo.push(change);
      doc.cursor = change.cursor;
      doc.anchor = change.anchor;
    }
    return true;
  } else if (['left', 'right', 'up', 'down', 'home', 'end'].includes(name)) {
    const { lines, offsets, row, col } = layout(doc);
    const wrapped = wrapColumns > 0 && ['up', 'down', 'home', 'end'].includes(name);
    const visual = wrapped ? wrapPosition(doc, wrapColumns, cursor) : undefined;
    let next = cursor;
    if (name === 'left') next = !shift && lo !== hi ? lo : previous(value, cursor);
    if (name === 'right') next = !shift && lo !== hi ? hi : cursor >= value.length ? cursor : value[cursor] === '\n' ? cursor + 1 : nextCluster(value, cursor);
    if (name === 'home') next = ctrl ? 0 : wrapped ? offsets[row] + visual.lineStart : offsets[row];
    if (name === 'end') next = ctrl ? value.length : wrapped ? offsets[row] + visual.lineEnd : offsets[row] + lines[row].length;
    if (name === 'up' || name === 'down') {
      if (wrapped) {
        const data = wrapLayout(doc, wrapColumns);
        const target = Math.max(0, Math.min(data.rows.length - 1, visual.row + (name === 'up' ? -1 : 1)));
        next = target === visual.row && name === 'down'
          ? offsets[row] + lines[row].length
          : wrapOffset(doc, wrapColumns, target, visual.col);
      } else {
        const target = Math.max(0, Math.min(lines.length - 1, row + (name === 'up' ? -1 : 1)));
        next = target === row && name === 'down'
          ? offsets[row] + lines[row].length
          : offsets[target] + indexAt(lines[target], col);
      }
    }
    if ((ctrl || alt) && (name === 'left' || name === 'right')) {
      next = name === 'left' ? previousWord(value, cursor) : nextWord(value, cursor);
    }
    doc.cursor = next;
    if (!shift) doc.anchor = next;
    return true;
  } else if (alt && !ctrl && name === 'char' && (base === 'b' || base === 'f')) {
    // Terminals that send Option+Arrow as the readline escape: ESC b and ESC f.
    const next = base === 'b' ? previousWord(value, cursor) : nextWord(value, cursor);
    doc.cursor = next;
    if (!shift) doc.anchor = next;
    return true;
  } else if (name === 'paste') {
    insertion = text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
    const line = clipboard?.line;
    if (lo === hi && line && (line === insertion || insertion && line === insertion + '\n')) {
      insertion = line;
      const start = lineStartAt(value, cursor);
      push(doc, start, insertion, '', cursor, anchor);
      doc.anchor = doc.cursor = cursor + insertion.length;
      doc.undo.at(-1).after = { anchor: doc.anchor, cursor: doc.cursor };
      return true;
    }
  } else if (!ctrl && !alt && name === 'char') insertion = text;
  else if (name === 'enter' || name === 'newline') insertion = '\n' + (value.slice(value.lastIndexOf('\n', lo - 1) + 1, lo).match(/^[ \t]*/)?.[0] ?? '');
  else if (name === 'tab' && !ctrl && !alt) {
    if (shift || value.slice(lo, hi).includes('\n')) return reindent(doc, shift ? -2 : 2);
    insertion = '  ';
  }
  else if (name === 'backspace' || name === 'delete') {
    if (lo === hi && (ctrl || alt)) {
      if (name === 'backspace') lo = previousWord(value, lo);
      else hi = nextWord(value, hi);
    } else if (lo === hi && name === 'backspace') lo = previous(value, lo);
    else if (lo === hi && name === 'delete' && hi < value.length) hi = value[hi] === '\n' ? hi + 1 : nextCluster(value, hi);
    insertion = '';
  }
  if (insertion === undefined) return false;
  if (lo === hi && !insertion) return true;
  push(doc, lo, insertion, value.slice(lo, hi), cursor, anchor);
  return true;
}
