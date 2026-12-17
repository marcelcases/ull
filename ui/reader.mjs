import { text, widthOf } from 'tui';
import { display, indexAt } from '../editor.mjs';
import { C, clamp } from './theme.mjs';

export function orderedRange({ anchor, end }) {
  return anchor.row < end.row || (anchor.row === end.row && anchor.col <= end.col) ? [anchor, end] : [end, anchor];
}

export function readerMouse(view, mouse, { body, gutter }) {
  const { action, x, y, button } = mouse;
  if (action === 'press') {
    if (button !== 'left' || y < body.y || y >= body.y + body.rows || x < gutter - 8 || x >= body.x + body.columns - 2) return;
  } else if (!view.selecting || (action !== 'drag' && action !== 'release')) return;
  if (action === 'release') view.selecting = false;
  const max = Math.max(0, view.pages.count - 1);
  if (action === 'drag' && (y < body.y || y >= body.y + body.rows)) {
    view.top = clamp(view.top + (y < body.y ? -1 : 1), 0, max);
  }
  const row = clamp(view.top + y - body.y, 0, max);
  const line = view.pages.line(row);
  if (line === undefined) return true;
  const pos = { row, col: indexAt(line, Math.max(0, x - gutter + view.left)) };
  if (action === 'press') {
    view.jump = undefined;
    view.selecting = true;
    view.range = { anchor: pos, end: pos };
  } else view.range.end = pos;
  return true;
}

export function drawReaderLine(frame, view, row, raw, clip, y, spans, match) {
  const ascii = !/[^\x20-\x7e]/.test(raw);
  view.widest = Math.max(view.widest, ascii ? raw.length : widthOf(display(raw)));
  const from = ascii ? view.left : indexAt(raw, view.left);
  const to = ascii ? Math.min(raw.length, from + clip.columns) : indexAt(raw, view.left + clip.columns + 1);
  if (from >= to) return;
  const [a, b] = view.range ? orderedRange(view.range) : [];
  let low = 0, high = 0, bg = C.selection;
  if (a && row >= a.row && row <= b.row) {
    low = row === a.row ? a.col : 0;
    high = row === b.row ? b.col : raw.length;
  }
  if (match?.active?.row === row) {
    low = match.active.col;
    high = low + match.query.length;
    bg = '#9b5b28';
  }
  let x = clip.x + (ascii ? 0 : widthOf(display(raw.slice(0, from))) - view.left), offset = 0;
  for (const span of spans) {
    const end = offset + span.value.length;
    let at = Math.max(from, offset);
    while (at < Math.min(to, end)) {
      const stop = Math.min(end, to, at < low ? low : at < high ? high : to);
      const value = display(raw.slice(at, stop));
      text(frame, x, y, value, { fg: span.fg ?? C.ink, bg: low <= at && at < high ? bg : C.canvas }, clip);
      x += ascii ? value.length : widthOf(value);
      at = stop;
    }
    offset = end;
    if (end >= to) break;
  }
}
