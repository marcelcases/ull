import { createImage, text } from 'tui';
import { cellPixels, drawImage, imageCache } from './graphics.mjs';

// Probe the terminal rather than changing TERM: Rex advertises xterm-rex.
export function probeGraphics(input = process.stdin, output = process.stdout) {
  if (!input.isTTY || !output.isTTY || process.env.TMUX || process.env.STY) return Promise.resolve(false);
  return new Promise(resolve => {
    let buffer = '', fallback;
    function done(supported) {
      clearTimeout(timer);
      clearImmediate(fallback);
      input.off('data', read);
      resolve(supported);
    }
    function read(chunk) {
      buffer = (buffer + chunk).slice(-4096);
      if (/\x1b_Gi=74163;OK\x1b\\/.test(buffer)) done(true);
      else if (/\x1b_Gi=74163;[^\x1b]+\x1b\\/.test(buffer)) done(false);
    }
    // A synchronous scan can leave both the timer and the terminal reply ready.
    const timer = setTimeout(() => { fallback = setImmediate(() => done(false)); }, 200).unref();
    input.on('data', read);
    output.write('\x1b_Gi=74163,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\');
  });
}

const cache = imageCache(4 * 1024 * 1024);
const rgb = color => color.slice(1).match(/../g).map(value => parseInt(value, 16));

// Sample vector shapes in a 12 × 24 design grid at the terminal's device resolution.
function sprite(frame, x, y, columns, name, bg, fg, contains) {
  const cell = cellPixels(frame), width = cell.width * columns, height = cell.height;
  const key = `${name}:${bg}:${fg}:${width}:${height}`;
  let image = cache.get(key);
  if (!image) {
    const base = rgb(bg), ink = rgb(fg), pixels = new Uint8Array(width * height * 4);
    for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
      let coverage = 0;
      for (const dy of [.25, .75]) for (const dx of [.25, .75]) {
        if (contains((col + dx) * 12 / cell.width, (row + dy) * 24 / height)) coverage += .25;
      }
      const at = (row * width + col) * 4;
      for (let c = 0; c < 3; c++) pixels[at + c] = Math.round(base[c] + (ink[c] - base[c]) * coverage);
      pixels[at + 3] = 255;
    }
    image = createImage(pixels, width, height);
    cache.set(key, image, frame);
  }
  drawImage(frame, { x, y, columns, rows: 1 }, image);
}

function corner(frame, rect, right, bottom, outside, inside, pill = false) {
  const radius = pill ? 10.5 : 10;
  sprite(frame, rect.x + (right ? rect.columns - 1 : 0), rect.y + (bottom ? rect.rows - 1 : 0),
    1, `corner:${right}:${bottom}:${pill}`, outside, inside, (x, y) => {
      const cx = right ? 12 - x : x, cy = pill ? Math.min(y, 24 - y) : bottom ? 24 - y : y;
      return Math.hypot(Math.max(0, radius - cx), Math.max(0, radius - cy)) <= radius;
    });
}

export function drawCorners(frame, rect, outside, top, bottom) {
  if (!frame.graphics || rect.columns < 3 || rect.rows < 2) return;
  for (const right of [false, true]) {
    corner(frame, rect, right, false, outside, top);
    corner(frame, rect, right, true, outside, bottom);
  }
}

export function drawPill(frame, rect, outside, inside) {
  if (frame.graphics) for (const right of [false, true]) corner(frame, rect, right, false, outside, inside, true);
}

export function drawZoomIcon(frame, x, y, zoomed, bg, fg) {
  sprite(frame, x, y, 2, 'zoom:' + zoomed, bg, fg, (u, v) => {
    const dx = Math.min(u, 24 - u), dy = Math.min(v, 24 - v);
    return dx >= 4 && dx < 10 && dy >= 4 && dy < 10 && (zoomed ? dx >= 7 || dy >= 7 : dx < 7 || dy < 7);
  });
}

export function drawWrapIcon(frame, x, y, wrapped, bg, fg) {
  sprite(frame, x, y, 2, 'wrap:' + wrapped, bg, fg, (u, v) => {
    const segment = (x0, y0, x1, y1) => {
      const dx = x1 - x0, dy = y1 - y0;
      const t = Math.max(0, Math.min(1, ((u - x0) * dx + (v - y0) * dy) / (dx * dx + dy * dy)));
      return Math.hypot(u - x0 - t * dx, v - y0 - t * dy) <= 1.05;
    };
    return segment(3, 6, 21, 6) || segment(3, 12, 18, 12) ||
      segment(18, 12, 21, 16) || segment(21, 16, 17, 17) || segment(3, 18, 21, 18);
  });
}

export function drawColumnsIcon(frame, x, y, bg, fg) {
  sprite(frame, x, y, 2, 'columns', bg, fg, (u, v) => v >= 5 && v < 19 && u >= 4 && u < 20 && (u - 4) % 6 < 4);
}

export function drawFourWayIcon(frame, x, y, bg, fg) {
  sprite(frame, x, y, 2, 'four-way', bg, fg, (u, v) => {
    const dx = Math.abs(u - 12), dy = Math.abs(v - 12);
    const length = Math.max(dx, dy), spread = Math.min(dx, dy);
    return length < 9 && (spread < 1 || length >= 4 && Math.abs(length + spread - 9) < 1);
  });
}

export function drawFolderChevron(frame, x, y, expanded, bg, fg) {
  const points = expanded ? [[2, 10], [6, 14], [10, 10]] : [[4, 7], [9, 12], [4, 17]];
  sprite(frame, x, y, 1, 'folder:' + expanded, bg, fg, (u, v) => {
    for (let i = 0; i < 2; i++) {
      const [ax, ay] = points[i], [bx, by] = points[i + 1];
      const dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((u - ax) * dx + (v - ay) * dy) / (dx * dx + dy * dy)));
      if (Math.hypot(u - ax - t * dx, v - ay - t * dy) <= 1.15) return true;
    }
    return false;
  });
}

export function drawFilterIcon(frame, x, y, bg, fg) {
  sprite(frame, x, y, 2, 'filter', bg, fg, (u, v) => {
    for (let i = 0; i < 3; i++) {
      if (Math.hypot(Math.max(Math.abs(u - 12) - (7 - 3 * i), 0), v - (7 + i * 5)) <= 2) return true;
    }
    return false;
  });
}

export function drawScroll(frame, x, y, fg, bg, width) {
  if (!frame.graphics) return text(frame, x, y, width ? '▁'.repeat(width) : '▎', { fg, bg });
  if (width) {
    for (let i = 0; i < width; i++) sprite(frame, x + i, y, 1, 'horizontal', bg, fg, (_, v) => v >= 21);
  } else sprite(frame, x, y, 1, 'vertical', bg, fg, u => u < 3);
}
