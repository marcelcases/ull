import { deflate, deflateSync } from 'node:zlib';
import { promisify } from 'node:util';
import { drawImage as place, freeImage } from 'tui';

const compress = promisify(deflate);
const fallback = { width: 12, height: 24 };
export function cellPixels(frame) {
  const cell = frame.graphics && frame.cellSize;
  if (!cell || !(cell.width > 0 && cell.height > 0 && cell.width <= 128 && cell.height <= 256)) return fallback;
  return { width: Math.max(1, Math.round(cell.width)), height: Math.max(1, Math.round(cell.height)) };
}

// Only the upload differs from TUI. Keep its IDs, virtual placements, clipping and deletion.
export function upload(id, width, height, compressed) {
  const data = compressed.toString('base64');
  const chunks = [];
  for (let i = 0; i < data.length; i += 4096) {
    const keys = i ? '' : `a=t,f=32,o=z,s=${width},v=${height},i=${id},q=2,`;
    chunks.push(`\x1b_G${keys}m=${Number(i + 4096 < data.length)};${data.slice(i, i + 4096)}\x1b\\`);
  }
  return Buffer.from(chunks.join(''), 'ascii');
}

export async function prepareImage(image) {
  image.compressed = await compress(image.pixels, { level: 1 });
  return image;
}

export function drawImage(frame, rect, image) {
  if (frame.graphics && !image.sent && rect.columns && rect.rows) {
    const data = image.compressed ?? deflateSync(image.pixels, { level: 1 });
    frame.graphicsOut.push(upload(image.id, image.width, image.height, data));
    if (!image.cached) image.compressed = undefined;
    image.sent = image.held = true;
    image.columns = image.rows = 0;
  }
  place(frame, rect, image);
}

// Budget the RGBA and any prepared payload retained for subsequent visits.
export function imageCache(limit) {
  const entries = new Map();
  let bytes = 0;
  function drop(key, frame) {
    const image = entries.get(key);
    if (!image) return;
    bytes -= image.cached;
    image.cached = 0;
    entries.delete(key);
    if (frame) freeImage(frame, image);
  }
  return {
    get bytes() { return bytes; },
    get(key) {
      const image = entries.get(key);
      if (image) { entries.delete(key); entries.set(key, image); }
      return image;
    },
    set(key, image, frame) {
      drop(key, frame);
      const size = image.pixels.byteLength + (image.compressed?.byteLength ?? 0);
      if (size > limit) return;
      while (bytes + size > limit) drop(entries.keys().next().value, frame);
      entries.set(key, image);
      image.cached = size;
      bytes += size;
    },
  };
}
