import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createCells, createImage, drawImage, freeImage, setCell, setCluster } from 'tui';

export const isImage = path => /\.(?:png|jpe?g|webp|gif|avif|tiff?)$/i.test(path);
const maxBytes = 32 * 1024 * 1024;

// Check the signature before invoking a decoder that also accepts SVG and PDF.
function raster(bytes) {
  const head = bytes.toString('latin1', 0, 32);
  return /^(?:\x89PNG\r\n\x1a\n|\xff\xd8\xff|GIF8[79]a|RIFF....WEBP|II\x2a\0|MM\0\x2a|....ftyp(?:avif|avis|mif1))/s.test(head);
}

export async function decodeImage(path, detail = 1) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytes;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw Error('Expected a regular image up to 32 MiB.');
    bytes = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw Error('Image changed while reading.');
      offset += bytesRead;
    }
  } finally { await file.close(); }
  if (!raster(bytes)) throw Error('Unsupported image.');
  const { default: sharp } = await import('sharp');
  const { data, info } = await sharp(bytes, { limitInputPixels: 64_000_000, pages: 1 })
    .autoOrient().resize(1024 * detail, 768 * detail, { fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return createImage(data, info.width, info.height);
}

export function imageRect(body, image) {
  const width = Math.max(0, body.columns - 2), height = Math.max(0, body.rows - 2);
  const scale = Math.min(width / image.width, height * 2 / image.height);
  const columns = Math.min(width, Math.max(1, Math.round(image.width * scale)));
  const rows = Math.min(height, Math.max(1, Math.round(image.height * scale / 2)));
  return { x: body.x + Math.floor((body.columns - columns) / 2), y: body.y + Math.floor((body.rows - rows) / 2), columns, rows };
}

export function imageViewport(body, image, camera) {
  const fit = imageRect(body, image);
  const columns = Math.round(fit.columns * camera.zoom), rows = Math.round(fit.rows * camera.zoom);
  const limitX = Math.max(0, columns - body.columns), limitY = Math.max(0, rows - body.rows);
  const left = Math.round(Math.max(0, Math.min(limitX, limitX / 2 + camera.x)));
  const top = Math.round(Math.max(0, Math.min(limitY, limitY / 2 + camera.y)));
  camera.x = left - limitX / 2;
  camera.y = top - limitY / 2;
  return { columns, rows, x: body.x + Math.max(0, Math.floor((body.columns - columns) / 2)) - left,
    y: body.y + Math.max(0, Math.floor((body.rows - rows) / 2)) - top };
}

function imageTile(image, columns, rows, x, y, w, h) {
  const sx = Math.round(image.width * x / columns), sy = Math.round(image.height * y / rows);
  const width = Math.max(1, Math.round(image.width * (x + w) / columns) - sx);
  const height = Math.max(1, Math.round(image.height * (y + h) / rows) - sy);
  return { x, y, columns: w, rows: h, sx, sy, width, height };
}

// Kitty addresses cells with combining marks. Keep each placement below its 297-cell limit.
function imageTiles(image, columns, rows) {
  const tiles = [];
  const nx = Math.ceil(columns / 128), ny = Math.ceil(rows / 96);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = Math.round(columns * i / nx), y = Math.round(rows * j / ny);
    const w = Math.round(columns * (i + 1) / nx) - x, h = Math.round(rows * (j + 1) / ny) - y;
    tiles.push(imageTile(image, columns, rows, x, y, w, h));
  }
  return tiles;
}

// A single viewport crop avoids seams between Kitty placements. Keep some
// overscan so small drags still move placeholders without uploading pixels again.
function viewportTile(image, body, rect, previous) {
  const left = Math.max(0, body.x - rect.x), top = Math.max(0, body.y - rect.y);
  const right = Math.min(rect.columns, body.x + body.columns - rect.x);
  const bottom = Math.min(rect.rows, body.y + body.rows - rect.y);
  if (previous && previous.x <= left && previous.y <= top &&
      previous.x + previous.columns >= right && previous.y + previous.rows >= bottom) return previous;
  const extraX = Math.min(12, Math.floor((256 - (right - left)) / 2));
  const extraY = Math.min(8, Math.floor((256 - (bottom - top)) / 2));
  const x = Math.max(0, left - extraX), y = Math.max(0, top - extraY);
  return imageTile(image, rect.columns, rect.rows, x, y,
    Math.min(rect.columns, right + extraX) - x, Math.min(rect.rows, bottom + extraY) - y);
}

function tileImage(source, { sx, sy, width, height }) {
  const pixels = Buffer.allocUnsafe(width * height * 4);
  for (let row = 0; row < height; row++) {
    const start = (Math.min(sy + row, source.height - 1) * source.width + Math.min(sx, source.width - 1)) * 4;
    source.pixels.copy(pixels, row * width * 4, start, start + width * 4);
  }
  return createImage(pixels, width, height);
}

// Clip placeholders, not pixels: dragging never re-encodes an already visible tile.
function drawTile(frame, body, rect, tile, source) {
  const x = rect.x + tile.x, y = rect.y + tile.y;
  const left = Math.max(0, body.x - x), top = Math.max(0, body.y - y);
  const end = Math.min(tile.columns, body.x + body.columns - x);
  const bottom = Math.min(tile.rows, body.y + body.rows - y);
  if (left >= end || top >= bottom) {
    if (source && tile.image) { freeImage(frame, tile.image); tile.image = undefined; }
    return;
  }
  tile.image ??= tileImage(source, tile);
  const cells = createCells(tile.columns, tile.rows);
  drawImage({ ...frame, cells }, { ...tile, x: 0, y: 0 }, tile.image);
  for (let j = top; j < bottom; j++) for (let i = left; i < end; i++) {
    const at = j * tile.columns + i, code = cells.chars[at];
    if (code >= 0x80000000) setCluster(frame.cells, x + i, y + j, cells.clusters[code - 0x80000000], cells.styles[at]);
    else if (code !== 32) setCell(frame.cells, x + i, y + j, code, cells.styles[at]);
  }
}

// One decode in flight, one pending selection. Only the visible image stays on the terminal.
export function imageViewer(redraw) {
  const cache = new Map();
  let current, active, visible, timer, placement;
  async function load() {
    timer = undefined;
    if (active || !current || current.error) return;
    const request = active = current;
    const detail = request.image ? request.wanted : 1;
    if (detail === 1 && request.image) { active = undefined; return; }
    try {
      const image = await decodeImage(request.path, detail);
      if (detail === 1) {
        request.image = image;
        cache.set(request.key, image);
        if (cache.size > 3) cache.delete(cache.keys().next().value);
      } else if (current === request) request.detailed = image;
      request.full = image.width < 1024 * detail && image.height < 768 * detail;
    } catch {
      if (detail === 1) request.error = 'Cannot display image (limit: 32 MiB / 64 MP).';
    }
    request.level = detail;
    active = undefined;
    redraw();
  }
  return (frame, body, path, stamp, camera) => {
    const key = path && `${path}\0${stamp}`;
    if (current?.key !== key) {
      clearTimeout(timer);
      timer = undefined;
      const image = cache.get(key);
      current = path ? { key, path, image, level: image ? 1 : 0,
        full: image && image.width < 1024 && image.height < 768 } : undefined;
    }
    const wanted = frame.graphics && camera?.zoom > 1 ? Math.min(4, camera.zoom) : 1;
    if (current && current.wanted !== wanted) {
      current.wanted = wanted;
      if (current.image) { clearTimeout(timer); timer = undefined; }
    }
    if (current && !current.error && !active && !timer && (!current.image || !current.full && wanted > current.level)) {
      timer = setTimeout(load, current.image ? 85 : 45);
    }
    const image = wanted > 1 && current?.detailed || current?.image;
    if (visible && visible !== image) freeImage(frame, visible);
    visible = image;
    const rect = image && imageViewport(body, current.image, camera);
    const tiled = rect && (image !== current.image || rect.columns > 256 || rect.rows > 256);
    if (placement && (placement.image !== image || placement.columns !== rect.columns || placement.rows !== rect.rows)) {
      for (const tile of placement.tiles) if (tile.image) freeImage(frame, tile.image);
      placement = undefined;
    }
    if (tiled && rect.columns && rect.rows && body.columns && body.rows) {
      const single = frame.graphics && Math.min(body.columns, rect.columns) <= 256 && Math.min(body.rows, rect.rows) <= 256;
      if (placement && placement.single !== single) {
        for (const tile of placement.tiles) if (tile.image) freeImage(frame, tile.image);
        placement = undefined;
      }
      placement ??= { ...rect, image, single, tiles: single ? [] : imageTiles(image, rect.columns, rect.rows) };
      if (single) {
        const previous = placement.tiles[0];
        const next = viewportTile(image, body, rect, previous);
        if (previous !== next && previous?.image) freeImage(frame, previous.image);
        placement.tiles[0] = next;
      }
      for (const tile of placement.tiles) drawTile(frame, body, rect, tile, image);
    } else if (image && camera.zoom > 1) drawTile(frame, body, rect, { ...rect, x: 0, y: 0, image });
    else if (image) drawImage(frame, rect, image);
    return current?.error;
  };
}
