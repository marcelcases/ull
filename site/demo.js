import { Terminal } from './terminal/xterm.mjs';

const stage = document.querySelector('.terminal-stage');
const mount = document.querySelector('#terminal-screen');
const pointer = document.querySelector('#terminal-pointer');
const graphics = document.querySelector('#terminal-graphics');
const status = document.querySelector('#terminal-status');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const compact = matchMedia('(max-width: 700px)');
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const recordings = new Map();
let terminal, sizeObserver, generation = 0;

function load(name) {
  if (!recordings.has(name)) recordings.set(name, fetch(`terminal/${name}.json`).then(response => {
    if (!response.ok) throw new Error('Terminal recording unavailable');
    return response.json();
  }));
  return recordings.get(name);
}

function fit(instance) {
  const screen = mount.querySelector('.xterm-screen');
  const available = stage.parentElement.clientWidth;
  if (!available || !screen) return;
  if (stage.dataset.width === String(available)) return;
  stage.dataset.width = available;
  let size = Math.min(20, available / instance.cols / .602);
  instance.options.fontSize = size;
  while (screen.offsetWidth > available && size > 5) instance.options.fontSize = size -= .2;
  stage.style.width = `${screen.offsetWidth}px`;
  stage.style.height = `${screen.offsetHeight}px`;
}

function kittyLayer(data, instance) {
  const ctx = graphics.getContext('2d');
  const sprites = new Map(Object.entries(data.images).map(([id, [width, height, payload]]) => {
    const source = document.createElement('canvas');
    source.width = width;
    source.height = height;
    const pixels = Uint8ClampedArray.from(atob(payload), char => char.charCodeAt(0));
    source.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
    const flatEdge = column => {
      const first = column * 4;
      for (let y = 1; y < height; y++) {
        const offset = (y * width + column) * 4;
        for (let c = 0; c < 4; c++) if (pixels[first + c] !== pixels[offset + c]) return false;
      }
      return pixels[first + 3] === 255;
    };
    const left = flatEdge(0), right = flatEdge(width - 1);
    return [Number(id), { source, join: left === right ? 0 : left ? -1 : 1 }];
  }));
  let tiles = [];
  return function paint(next = tiles) {
    tiles = next;
    const screen = mount.querySelector('.xterm-screen').getBoundingClientRect();
    const width = Math.round(screen.width * devicePixelRatio);
    const height = Math.round(screen.height * devicePixelRatio);
    if (graphics.width !== width) graphics.width = width;
    if (graphics.height !== height) graphics.height = height;
    ctx.clearRect(0, 0, width, height);
    let prefixRow = data.rows;
    for (let row = data.rows - 1; row >= Math.max(0, data.rows - 4); row--) {
      if (/^\s*PREFIX\s/.test(instance.buffer.active.getLine(row)?.translateToString() ?? '')) {
        prefixRow = row;
        break;
      }
    }
    for (const [x, y, id, col, row, cols, rows] of tiles) {
      const { source: sprite, join } = sprites.get(id);
      const sw = sprite.width / cols, sh = sprite.height / rows;
      const left = Math.round(x * width / data.cols), top = Math.round(y * height / data.rows);
      const right = Math.round((x + 1) * width / data.cols), bottom = Math.round((y + 1) * height / data.rows);
      ctx.drawImage(sprite, col * sw, row * sh, sw, sh, left, top, right - left, bottom - top);
      // Bridge subpixel gaps between a rounded cap and the xterm text-cell fill.
      if (y >= prefixRow && cols === 1 && rows === 1 && join) {
        const bleed = Math.ceil(2 * devicePixelRatio);
        ctx.drawImage(sprite, join < 0 ? 0 : sw - 1, 0, 1, sh,
          join < 0 ? left - bleed : right, top, bleed, bottom - top);
      }
    }
  };
}

async function startDemo() {
  const id = ++generation;
  const still = motion.matches || navigator.connection?.saveData;
  try {
    const [data] = await Promise.all([load(compact.matches ? 'compact' : 'wide'), document.fonts.load('14px "JetBrains Mono"')]);
    if (id !== generation) return;
    sizeObserver?.disconnect();
    terminal?.dispose();
    pointer.setAttribute('hidden', '');
    const instance = terminal = new Terminal({
      cols: data.cols, rows: data.rows, scrollback: 0, disableStdin: true,
      fontFamily: 'JetBrains Mono, monospace', fontSize: 14, lineHeight: 1,
      cursorStyle: 'bar', cursorBlink: false, minimumContrastRatio: 1,
      theme: { background: '#111111', foreground: '#e1e6eb', cursor: '#e1e6eb' },
    });
    instance.open(mount);
    delete stage.dataset.width;
    fit(instance);
    const paint = kittyLayer(data, instance);
    sizeObserver = new ResizeObserver(() => { fit(instance); paint(); });
    sizeObserver.observe(stage.parentElement);
    const write = data => new Promise(resolve => instance.write(data, resolve));

    if (still) {
      const output = data.events.slice(0, data.poster).filter(([kind]) => kind === 'ansi');
      await write(output.map(([, ansi]) => ansi).join(''));
      paint(output.findLast(([, , tiles]) => tiles)?.[2] ?? []);
      return;
    }

    while (id === generation) {
      while (document.hidden && id === generation) await wait(350);
      if (id !== generation) return;
      pointer.setAttribute('hidden', '');
      let position = [.1, .14];
      instance.reset();
      paint([]);
      await write('\x1b[38;2;164;235;211m~/relay\x1b[0m $ ');
      await wait(600);
      for (const letter of 'ull') {
        if (id !== generation) return;
        await write(letter);
        await wait(letter === 'u' ? 160 : 120);
      }
      await wait(480);
      for (const [kind, a, b] of data.events) {
        if (id !== generation) return;
        if (kind === 'ansi') {
          await write(a);
          if (b) paint(b);
        } else if (kind === 'hold') await wait(a);
        else if (kind === 'click') {
          pointer.animate([{ opacity: 1 }, { opacity: .56, offset: .5 }, { opacity: 1 }], { duration: 280 });
        } else if (a === undefined) pointer.setAttribute('hidden', '');
        else {
          const next = [(a - .55) / data.cols, (b - .55) / data.rows];
          const place = ([x, y]) => ({ left: `${x * 100}%`, top: `${y * 100}%` });
          const distance = Math.hypot((next[0] - position[0]) * stage.clientWidth,
            (next[1] - position[1]) * stage.clientHeight);
          Object.assign(pointer.style, place(next));
          pointer.removeAttribute('hidden');
          const movement = pointer.animate([place(position), place(next)],
            { duration: Math.min(1150, 360 + distance * 1.15), easing: 'ease-in-out' });
          position = next;
          await movement.finished;
        }
      }
    }
  } catch {
    if (id === generation) status.hidden = false;
  }
}

compact.addEventListener('change', startDemo);
motion.addEventListener('change', startDemo);
void startDemo();

const install = document.querySelector('#install');
let copyTimer;
if (navigator.clipboard) {
  install.dataset.copy = '';
  install.title = 'Copy installation command';
}
if (navigator.clipboard) install.addEventListener('click', async event => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const command = install.querySelector('code');
  const status = document.querySelector('#copy-status');
  try {
    await navigator.clipboard.writeText(command.textContent);
    status.textContent = 'Copied';
    install.classList.add('copied');
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      install.classList.remove('copied');
      status.textContent = '';
    }, 1400);
  } catch {
    const range = document.createRange();
    range.selectNodeContents(command);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    status.textContent = 'Select and copy';
  }
});
