import { readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { createImage } from 'tui';
import { exec } from './project.mjs';

const runtime = fileURLToPath(new URL('./.runtime/usr/', import.meta.url));
const localMutool = join(runtime, 'bin/mutool');

export const mediaType = path => /\.(png|jpe?g|pdf)$/i.test(path);

export async function loadMedia(path, page, zoom, signal) {
  const ext = extname(path).toLowerCase();
  let bytes;
  if (ext === '.pdf') {
    try {
      const local = existsSync(localMutool);
      const libraries = join(runtime, 'lib', 'x86_64-linux-gnu');
      const env = local ? { ...process.env, LD_LIBRARY_PATH: [libraries, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') } : process.env;
      ({ stdout: bytes } = await exec(local ? localMutool : 'mutool', ['draw', '-F', 'png', '-r', String(Math.round(100 * zoom)), '-o', '-', path, String(page)], { encoding: 'buffer', maxBuffer: 16 << 20, timeout: 5000, signal, env }));
    } catch (error) {
      if (error.code === 'ENOENT') throw Error('PDF preview requires mutool (optional).');
      throw Error('Could not render this PDF page.');
    }
  } else {
    if ((await stat(path)).size > 16 << 20) throw Error('Image exceeds 16 MiB.');
    bytes = await readFile(path, { signal });
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    const { default: jpeg } = await import('jpeg-js');
    return jpeg.decode(bytes, { maxResolutionInMP: 16, maxMemoryUsageInMB: 128 });
  }
  const { PNG } = await import('pngjs');
  if (bytes.length < 24 || bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 16e6) throw Error('Invalid or oversized PNG.');
  return PNG.sync.read(bytes);
}

export function viewport({ data, width, height }, zoom, x, y) {
  const w = Math.max(1, Math.floor(width / zoom)), h = Math.max(1, Math.floor(height / zoom));
  const left = Math.round((width - w) * x), top = Math.round((height - h) * y);
  const scale = Math.min(1, 1200 / Math.max(w, h));
  if (zoom === 1 && scale === 1) return createImage(data, width, height);
  const outW = Math.max(1, Math.round(w * scale)), outH = Math.max(1, Math.round(h * scale));
  const pixels = new Uint8Array(outW * outH * 4);
  if (scale === 1) {
    for (let row = 0; row < outH; row++) {
      const start = ((top + row) * width + left) * 4;
      pixels.set(data.subarray(start, start + outW * 4), row * outW * 4);
    }
    return createImage(pixels, outW, outH);
  }
  const columns = Int32Array.from({ length: outW }, (_, col) => (left + Math.floor(col * w / outW)) * 4);
  for (let row = 0; row < outH; row++) {
    const offset = (top + Math.floor(row * h / outH)) * width * 4;
    for (let col = 0; col < outW; col++) {
      const src = offset + columns[col];
      const dst = (row * outW + col) * 4;
      pixels[dst] = data[src]; pixels[dst + 1] = data[src + 1]; pixels[dst + 2] = data[src + 2]; pixels[dst + 3] = data[src + 3];
    }
  }
  return createImage(pixels, outW, outH);
}
