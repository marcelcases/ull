import { createImage, drawImage } from 'tui';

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

const cache = new Map();
const cellHeight = 24;

function sprite(outside, inside, right, bottom) {
  const key = `${outside}:${inside}:${right}:${bottom}`;
  if (cache.has(key)) return cache.get(key);
  const rgb = color => color.slice(1).match(/../g).map(value => parseInt(value, 16));
  const outer = rgb(outside), inner = rgb(inside);
  const width = 12, height = cellHeight, radius = 10;
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cx = right ? width - x - 0.5 : x + 0.5;
      const cy = bottom ? height - y - 0.5 : y + 0.5;
      const distance = Math.hypot(Math.max(0, radius - cx), Math.max(0, radius - cy));
      const coverage = Math.min(1, Math.max(0, radius + 0.5 - distance));
      const p = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) pixels[p + c] = Math.round(outer[c] + (inner[c] - outer[c]) * coverage);
      pixels[p + 3] = 255;
    }
  }
  const image = createImage(pixels, width, height);
  cache.set(key, image);
  return image;
}

export function drawPill(frame, rect, outside, inside) {
  if (!frame.graphics) return;
  for (const right of [false, true]) {
    const key = `pill:${outside}:${inside}:${right}`;
    if (!cache.has(key)) {
      const width = 12, height = 24, radius = 10.5;
      const pixels = new Uint8Array(width * height * 4);
      const rgb = color => color.slice(1).match(/../g).map(value => parseInt(value, 16));
      const outer = rgb(outside), inner = rgb(inside);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const cx = right ? width - x - 0.5 : x + 0.5;
          const cy = Math.min(y + 0.5, height - y - 0.5);
          const distance = Math.hypot(Math.max(0, radius - cx), Math.max(0, radius - cy));
          const coverage = Math.min(1, Math.max(0, radius + 0.5 - distance));
          const at = (y * width + x) * 4;
          for (let c = 0; c < 3; c++) pixels[at + c] = Math.round(outer[c] + (inner[c] - outer[c]) * coverage);
          pixels[at + 3] = 255;
        }
      }
      cache.set(key, createImage(pixels, width, height));
    }
    drawImage(frame, { x: rect.x + (right ? rect.columns - 1 : 0), y: rect.y, columns: 1, rows: 1 }, cache.get(key));
  }
}

export function drawZoomIcon(frame, x, y, zoomed, bg, fg) {
  const key = `zoom:${zoomed}:${bg}:${fg}`;
  if (!cache.has(key)) {
    const width = 24, height = cellHeight;
    const rgba = color => [...color.slice(1).match(/../g).map(value => parseInt(value, 16)), 255];
    const base = rgba(bg), ink = rgba(fg), pixels = new Uint8Array(width * height * 4);
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const dx = Math.min(col, width - 1 - col), dy = Math.min(row, height - 1 - row);
        const inCorner = dx >= 4 && dx <= 9 && dy >= 4 && dy <= 9;
        const stroke = zoomed ? dx >= 7 || dy >= 7 : dx <= 6 || dy <= 6;
        pixels.set(inCorner && stroke ? ink : base, (row * width + col) * 4);
      }
    }
    cache.set(key, createImage(pixels, width, height));
  }
  drawImage(frame, { x, y, columns: 2, rows: 1 }, cache.get(key));
}

export function drawColumnsIcon(frame, x, y, bg, fg) {
  const key = `columns:${bg}:${fg}`;
  if (!cache.has(key)) {
    const width = 24, height = cellHeight;
    const rgba = color => [...color.slice(1).match(/../g).map(value => parseInt(value, 16)), 255];
    const base = rgba(bg), ink = rgba(fg), pixels = new Uint8Array(width * height * 4);
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const bar = row >= 5 && row < height - 5 && col >= 4 && col < 20 && (col - 4) % 6 < 4;
        pixels.set(bar ? ink : base, (row * width + col) * 4);
      }
    }
    cache.set(key, createImage(pixels, width, height));
  }
  drawImage(frame, { x, y, columns: 2, rows: 1 }, cache.get(key));
}

export function drawFourWayIcon(frame, x, y, bg, fg) {
  const key = `four-way:${bg}:${fg}`;
  if (!cache.has(key)) {
    const width = 24, height = cellHeight;
    const rgba = color => [...color.slice(1).match(/../g).map(value => parseInt(value, 16)), 255];
    const base = rgba(bg), ink = rgba(fg), pixels = new Uint8Array(width * height * 4);
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const dx = Math.abs(col - 11.5), dy = Math.abs(row - (height - 1) / 2);
        const length = Math.max(dx, dy), spread = Math.min(dx, dy);
        const shaft = length <= 8.5 && spread <= .5;
        const head = length >= 4.5 && length <= 8.5 && Math.abs(length + spread - 8.5) <= .75;
        pixels.set(shaft || head ? ink : base, (row * width + col) * 4);
      }
    }
    cache.set(key, createImage(pixels, width, height));
  }
  drawImage(frame, { x, y, columns: 2, rows: 1 }, cache.get(key));
}

export function drawFolderChevron(frame, x, y, expanded, bg, fg) {
  const key = `folder-chevron:${expanded}:${bg}:${fg}`;
  if (!cache.has(key)) {
    const width = 12, height = cellHeight;
    const rgb = color => color.slice(1).match(/../g).map(value => parseInt(value, 16));
    const base = rgb(bg), ink = rgb(fg), pixels = new Uint8Array(width * height * 4);
    const points = expanded ? [[2, 10], [6, 14], [10, 10]] : [[4, 7], [9, 12], [4, 17]];
    const distance = (x, y, [ax, ay], [bx, by]) => {
      const dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
      return Math.hypot(x - ax - t * dx, y - ay - t * dy);
    };
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const d = Math.min(distance(col + 0.5, row + 0.5, points[0], points[1]), distance(col + 0.5, row + 0.5, points[1], points[2]));
        const coverage = Math.max(0, Math.min(1, 1.65 - d));
        const at = (row * width + col) * 4;
        for (let c = 0; c < 3; c++) pixels[at + c] = Math.round(base[c] + (ink[c] - base[c]) * coverage);
        pixels[at + 3] = 255;
      }
    }
    cache.set(key, createImage(pixels, width, height));
  }
  drawImage(frame, { x, y, columns: 1, rows: 1 }, cache.get(key));
}

export function drawFilterIcon(frame, x, y, bg, fg) {
  const key = `filter:${bg}:${fg}`;
  if (!cache.has(key)) {
    const width = 24, height = cellHeight;
    const rgb = color => color.slice(1).match(/../g).map(value => parseInt(value, 16));
    const base = rgb(bg), ink = rgb(fg), pixels = new Uint8Array(width * height * 4);
    // Three centered bars, longest first, with rounded ends.
    const bars = [[3, 5, 21, 9], [6, 10, 18, 14], [9, 15, 15, 19]];
    const coverage = (px, py, bar) => {
      const [x0, y0, x1, y1] = bar, radius = (y1 - y0) / 2;
      const dx = Math.max(x0 + radius - px, 0, px - (x1 - radius));
      const dy = Math.max(y0 + radius - py, 0, py - (y1 - radius));
      return Math.max(0, Math.min(1, radius + 0.5 - Math.hypot(dx, dy)));
    };
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        let alpha = 0;
        for (const bar of bars) alpha = Math.max(alpha, coverage(col + 0.5, row + 0.5, bar));
        const at = (row * width + col) * 4;
        for (let c = 0; c < 3; c++) pixels[at + c] = Math.round(base[c] + (ink[c] - base[c]) * alpha);
        pixels[at + 3] = 255;
      }
    }
    cache.set(key, createImage(pixels, width, height));
  }
  drawImage(frame, { x, y, columns: 2, rows: 1 }, cache.get(key));
}

export function drawCorners(frame, rect, outside, top, bottom) {
  if (!frame.graphics || rect.columns < 3 || rect.rows < 2) return;
  for (const right of [false, true]) {
    const x = rect.x + (right ? rect.columns - 1 : 0);
    drawImage(frame, { x, y: rect.y, columns: 1, rows: 1 }, sprite(outside, top, right, false));
    drawImage(frame, { x, y: rect.y + rect.rows - 1, columns: 1, rows: 1 }, sprite(outside, bottom, right, true));
  }
}
