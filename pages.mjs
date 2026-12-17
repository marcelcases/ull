import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isUtf8 } from 'node:buffer';

const size = 64 * 1024;
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

async function checkedOpen(path, stamp) {
  const file = await open(path, flags);
  try {
    const s = await file.stat();
    if (!s.isFile() || `${s.ino}:${s.mtimeMs}:${s.ctimeMs}:${s.size}` !== stamp) throw Error('Changed on disk.');
    return file;
  } catch (error) { await file.close(); throw error; }
}

// Keep one checkpoint per block, not one JS string or offset per line.
export function pagedText(path, stamp, current, redraw) {
  const pages = [], cache = new Map();
  const state = { count: 0, done: false, binary: false, line, find, copy, ready: scan(), top: 0, rows: 0 };
  let pending;
  function decode(page, bytes) {
    const text = bytes.toString('utf8').replace(/\r?\n$/, '');
    return page.start ? text : text.replace(/^\uFEFF/, '');
  }
  async function read(file, page) {
    const data = Buffer.alloc(page.length);
    const { bytesRead } = await file.read(data, 0, data.length, page.start);
    if (bytesRead !== data.length) throw Error('Changed on disk.');
    return decode(page, data);
  }
  function remember(page, text) {
    const lines = text.split(/\r?\n/);
    cache.set(page, lines);
    for (const [key, values] of cache) {
      if (cache.size <= 4) break;
      if (key.row + values.length <= state.top || key.row >= state.top + state.rows) cache.delete(key);
    }
  }
  function fail(error) { state.error = error.message; }
  async function fetch(page) {
    pending = page;
    try {
      const file = await checkedOpen(path, stamp);
      try {
        remember(page, await read(file, page));
      } finally { await file.close(); }
    } catch (error) { fail(error); }
    pending = undefined;
    if (current()) redraw();
  }
  function locate(index) {
    let lo = 0, hi = pages.length;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (pages[mid].row <= index) lo = mid;
      else hi = mid;
    }
    return lo;
  }
  function line(index) {
    if (index < 0 || index >= state.count || state.error) return;
    const page = pages[locate(index)], lines = cache.get(page);
    if (!lines && !pending) void fetch(page);
    return lines?.[index - page.row];
  }
  async function copy(start, end) {
    const file = await checkedOpen(path, stamp);
    try {
      let text = '';
      for (let i = locate(start.row); i <= locate(end.row); i++) {
        const page = pages[i];
        const lines = (await read(file, page)).split(/\r?\n/);
        const first = Math.max(start.row - page.row, 0), last = Math.min(end.row - page.row, lines.length - 1);
        if (page.row + last === end.row) lines[last] = lines[last].slice(0, end.col);
        if (page.row + first === start.row) lines[first] = lines[first].slice(start.col);
        if (page.row > start.row && !pages[i - 1].continued) text += '\n';
        text += lines.slice(first, last + 1).join('\n');
        if (text.length > 1048576) throw Error('Selection exceeds 1 MiB.');
      }
      if (Buffer.byteLength(text) > 1048576) throw Error('Selection exceeds 1 MiB.');
      return text;
    } finally { await file.close(); }
  }
  // Read one block per turn. Keep a single result even if the query matches millions of rows.
  async function find(query, origin, direction, cancelled = () => false) {
    if (!query) return;
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), /[\p{Lu}\p{Lt}]/u.test(query) ? 'gu' : 'giu');
    if (!pages.length || direction < 0) await state.ready;
    if (cancelled() || !pages.length) return;
    const file = await checkedOpen(path, stamp);
    const first = locate(origin.row);
    try {
      let i = first, wrapped = false;
      while (!cancelled()) {
        if (i === pages.length && !state.done) await state.ready;
        if (i < 0 || i >= pages.length) { wrapped = true; i = direction < 0 ? pages.length - 1 : 0; }
        const page = pages[i], text = await read(file, page);
        if (cancelled()) return;
        let from = 0, to = text.length;
        if (i === first) {
          let offset = 0;
          for (let row = page.row; row < origin.row; row++) offset = text.indexOf('\n', offset) + 1;
          const at = offset + origin.col;
          if ((direction > 0) !== wrapped) from = at;
          else to = at;
        }
        pattern.lastIndex = from;
        let hit;
        for (let match; (match = pattern.exec(text)) && match.index < to;) {
          hit = match.index;
          if (direction > 0) break;
          pattern.lastIndex = hit + (text.codePointAt(hit) > 0xffff ? 2 : 1);
        }
        if (hit !== undefined) {
          let row = page.row, start = 0;
          for (let lf = text.indexOf('\n'); lf >= 0 && lf < hit; lf = text.indexOf('\n', start)) { start = lf + 1; row++; }
          return { row, col: hit - start, prefix: text.slice(start, hit) };
        }
        if (wrapped && i === first) break;
        i += direction;
      }
    } finally { await file.close(); }
  }
  async function scan() {
    let file;
    try {
      file = await checkedOpen(path, stamp);
      const total = (await file.stat()).size;
      const buffer = Buffer.alloc(size + 4);
      let start = 0, last = 0;
      while (current() && start < total) {
        const length = Math.min(buffer.length, total - start);
        const { bytesRead } = await file.read(buffer, 0, length, start);
        if (!current()) break;
        if (bytesRead !== length) throw Error('Changed on disk.');
        let end = Math.min(size, length);
        if (start + end < total) {
          const lf = buffer.lastIndexOf(10, end - 1);
          if (lf >= 0) end = lf + 1;
          else {
            // Bound even a single enormous line, without splitting UTF-8 or CRLF.
            while (end > size - 3 && (buffer[end] & 192) === 128) end--;
            if (buffer[end - 1] === 13 && buffer[end] === 10) end--;
          }
        }
        let bytes = buffer.subarray(0, end);
        if (!start && bytes.toString('ascii', 0, 5) === '%PDF-') throw Error('Not a UTF-8 text file.');
        if (bytes.includes(0) || !isUtf8(bytes)) {
          state.binary = true;
          let valid = 0;
          for (let i = bytes.indexOf(10); i >= 0; i = bytes.indexOf(10, valid)) {
            const row = bytes.subarray(valid, i + 1);
            if (row.includes(0) || !isUtf8(row)) break;
            valid = i + 1;
          }
          if (!valid) break;
          bytes = bytes.subarray(0, valid);
        }
        const page = { start, length: bytes.length, row: state.count };
        pages.push(page);
        for (let i = bytes.indexOf(10); i >= 0; i = bytes.indexOf(10, i + 1)) state.count++;
        if (bytes.at(-1) !== 10) { state.count++; page.continued = true; }
        if (pages.length <= 2) remember(page, decode(page, bytes));
        start += bytes.length;
        if (state.binary) break;
        if (Date.now() - last > 100) { redraw(); last = Date.now(); }
      }
      if (!state.count) throw Error('Not a UTF-8 text file.');
    } catch (error) { fail(error); }
    finally {
      await file?.close();
      state.done = true;
      if (current()) redraw();
    }
  }
  return state;
}
