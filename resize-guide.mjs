import { randomInt } from 'node:crypto';
import { deflateSync } from 'node:zlib';

const apc = command => `\x1b_G${command}\x1b\\`;

export function resizeGuide() {
  const id = randomInt(0x70000000, 0x7fffffff);
  const remove = apc(`a=d,d=I,i=${id},q=2;`);
  let size, position;
  return (rect, axis) => {
    if (!rect) {
      if (!size) return '';
      size = position = undefined;
      return remove;
    }
    const nextSize = `${rect.columns}:${rect.rows}:${axis}`;
    const nextPosition = `${rect.x}:${rect.y}`;
    let out = '';
    if (size !== nextSize) {
      if (size) out += remove;
      size = nextSize;
      position = undefined;
      const width = rect.columns * 12, height = rect.rows * 24;
      const pixels = Buffer.alloc(width * height * 4);
      const ink = Buffer.from([120, 129, 141, 220]);
      if (axis === 'vertical') {
        for (let y = 0; y < height; y++) pixels.fill(ink, (y * width + 5) * 4, (y * width + 7) * 4);
      } else pixels.fill(ink, 11 * width * 4, 13 * width * 4);
      const encoded = deflateSync(pixels, { level: 1 }).toString('base64');
      for (let i = 0; i < encoded.length; i += 4096) {
        const more = Number(i + 4096 < encoded.length);
        const args = i === 0 ? `a=t,f=32,o=z,s=${width},v=${height},i=${id},q=2,` : '';
        out += apc(`${args}m=${more};${encoded.slice(i, i + 4096)}`);
      }
    }
    if (position !== nextPosition) {
      position = nextPosition;
      const { x, y, columns, rows } = rect;
      out += `\x1b7\x1b[${y + 1};${x + 1}H${apc(`a=p,i=${id},p=1,c=${columns},r=${rows},z=1,C=1,q=2;`)}\x1b8`;
    }
    return out;
  };
}
