import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createCells, createImage, freeImage, setCell, setCluster } from 'tui';
import { cellPixels, drawImage, imageCache, prepareImage } from './graphics.mjs';

export const isImage = path => /\.(?:png|jpe?g|webp|gif|avif|tiff?)$/i.test(path);
const maxBytes = 32 * 1024 * 1024;

// Check the signature before invoking a decoder that also accepts SVG and PDF.
function raster(bytes) {
  const head = bytes.toString('latin1', 0, 32);
  return /^(?:\x89PNG\r\n\x1a\n|\xff\xd8\xff|GIF8[79]a|RIFF....WEBP|II\x2a\0|MM\0\x2a|....ftyp(?:avif|avis|mif1))/s.test(head);
}

async function openRaster(path) {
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
  return sharp(bytes, { limitInputPixels: 64_000_000, pages: 1 }).autoOrient();
}

async function pixels(source, width, height) {
  const { data, info } = await source.resize(width, height, { fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return createImage(data, info.width, info.height);
}

export async function decodeImage(path, detail = 1, bounds) {
  const source = await openRaster(path);
  const meta = await source.metadata();
  const image = await pixels(source, Math.min(1024 * detail, bounds?.width ?? Infinity),
    Math.min(768 * detail, bounds?.height ?? Infinity));
  image.original = meta.autoOrient ?? { width: meta.width, height: meta.height };
  return image;
}

export function imageRect(body, image, cell = { width: 1, height: 2 }) {
  const width = Math.max(0, body.columns - 2), height = Math.max(0, body.rows - 2);
  const scale = Math.min(width * cell.width / image.width, height * cell.height / image.height);
  const columns = Math.min(width, Math.max(1, Math.round(image.width * scale / cell.width)));
  const rows = Math.min(height, Math.max(1, Math.round(image.height * scale / cell.height)));
  return { x: body.x + Math.floor((body.columns - columns) / 2), y: body.y + Math.floor((body.rows - rows) / 2), columns, rows };
}

export function imageViewport(body, image, camera, cell) {
  const fit = imageRect(body, image, cell);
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
  const extraX = Math.max(0, Math.min(12, Math.floor((256 - (right - left)) / 2)));
  const extraY = Math.max(0, Math.min(8, Math.floor((256 - (bottom - top)) / 2)));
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

// Keep a single high-resolution crop, splitting only at Kitty's placement limit.
const regionBudget = 32 * 1024 * 1024;
async function refine(request, plan) {
  const { rect, area, cell } = plan;
  const source = request.source ??= await openRaster(request.path);
  const original = request.image.original;
  const scale = Math.min(1, Math.sqrt(regionBudget / (4 * area.columns * area.rows * cell.width * cell.height)));
  const tiles = [];
  for (let y = area.y; y < area.y + area.rows; y += 256) {
    for (let x = area.x; x < area.x + area.columns; x += 256) {
      if (request.plan !== plan) return;
      const tile = imageTile(original, rect.columns, rect.rows, x, y,
        Math.min(256, area.x + area.columns - x), Math.min(256, area.y + area.rows - y));
      const crop = source.clone().extract({ left: Math.min(tile.sx, original.width - 1),
        top: Math.min(tile.sy, original.height - 1), width: tile.width, height: tile.height });
      const image = await pixels(crop, Math.max(1, Math.floor(tile.columns * cell.width * scale)),
        Math.max(1, Math.floor(tile.rows * cell.height * scale)));
      tile.image = await prepareImage(image);
      tiles.push(tile);
    }
  }
  return tiles;
}

export function imageViewer(redraw) {
  const cache = imageCache(12 * 1024 * 1024);
  let current, active, visible, timer, placement;
  async function load() {
    timer = undefined;
    if (active || !current || current.error) return;
    const request = active = current, plan = request.plan;
    try {
      if (!request.image) {
        const image = await decodeImage(request.path, 1, request.bounds);
        if (request.bounds) await prepareImage(image);
        request.image = image;
        cache.set(request.key, image);
      } else if (plan) {
        plan.tiles = await refine(request, plan);
      }
    } catch {
      if (!request.image) request.error = 'Cannot display image (limit: 32 MiB / 64 MP).';
      else if (plan) plan.failed = true;
    } finally {
      active = undefined;
      redraw();
    }
  }
  function release(frame, group) {
    for (const tile of group?.tiles ?? []) if (tile.image) freeImage(frame, tile.image);
  }
  return (frame, body, path, stamp, camera) => {
    const key = path && `${path}\0${stamp}`;
    if (current?.key !== key) {
      clearTimeout(timer);
      timer = undefined;
      release(frame, current?.plan);
      if (current) current.plan = undefined;
      current = path ? { key, path, image: cache.get(key) } : undefined;
    }
    const cell = cellPixels(frame);
    if (current && !current.image && frame.graphics) current.bounds = {
      width: Math.max(1, body.columns - 2) * cell.width, height: Math.max(1, body.rows - 2) * cell.height,
    };
    const image = current?.image;
    if (visible && visible !== image) freeImage(frame, visible);
    visible = image;
    const rect = image && imageViewport(body, image.original, camera, cell);
    const sized = rect?.columns && rect.rows && body.columns && body.rows;
    const high = sized && frame.graphics && (image.original.width > image.width || image.original.height > image.height) &&
      (rect.columns * cell.width > image.width + cell.width || rect.rows * cell.height > image.height + cell.height);
    if (image) {
      const previous = current.plan;
      const sameSize = previous && previous.rect.columns === rect.columns && previous.rect.rows === rect.rows &&
        previous.cell.width === cell.width && previous.cell.height === cell.height;
      const area = high ? viewportTile(image.original, body, rect, sameSize ? previous.area : undefined) : undefined;
      if (area !== previous?.area) {
        release(frame, previous);
        current.plan = area && { area, rect, cell };
        clearTimeout(timer);
        timer = undefined;
      }
    }
    const detail = current?.plan;
    if (current && !current.error && !active && !timer && (!image || detail && !detail.tiles && !detail.failed)) {
      timer = setTimeout(load, image ? 65 : 45);
    }
    const tiled = sized && (rect.columns > 256 || rect.rows > 256);
    const single = tiled && frame.graphics && Math.min(body.columns, rect.columns) <= 256 && Math.min(body.rows, rect.rows) <= 256;
    if (placement && (detail?.tiles || placement.image !== image || placement.columns !== rect.columns ||
        placement.rows !== rect.rows || placement.single !== single)) {
      release(frame, placement);
      placement = undefined;
    }
    if (detail?.tiles) {
      for (const tile of detail.tiles) drawTile(frame, body, rect, tile);
    } else if (tiled) {
      placement ??= { ...rect, image, single, tiles: single ? [] : imageTiles(image, rect.columns, rect.rows) };
      if (single) {
        const previous = placement.tiles[0];
        const next = viewportTile(image, body, rect, previous);
        if (previous !== next && previous?.image) freeImage(frame, previous.image);
        placement.tiles[0] = next;
      }
      for (const tile of placement.tiles) drawTile(frame, body, rect, tile, image);
    } else if (sized && camera.zoom > 1) drawTile(frame, body, rect, { ...rect, x: 0, y: 0, image });
    else if (sized) drawImage(frame, rect, image);
    return current?.error;
  };
}
