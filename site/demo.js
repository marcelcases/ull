const frame = document.querySelector('#terminal-frame');
const prompt = document.querySelector('.terminal-prompt');
const commandText = document.querySelector('#typed-command');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const poster = frame.getAttribute('src');
const demoKey = document.querySelector('#demo-key');
const shots = [['tree', 900], ['expanded', 950], ['project', 1800], ['changes', 2000], ['diff', 3500], ['jump', 850], ['edit', 1400], ['prefix', 2700, 'Ctrl+B'], ['find', 2300, '/'], ['columns', 2600, 'P']];
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
let cancelled = false;

async function runDemo() {
  await Promise.all(shots.map(async ([name]) => {
    const image = new Image();
    image.src = `demo/${name}.svg`;
    await image.decode();
  }));
  while (!cancelled && !motion.matches) {
    commandText.textContent = '';
    demoKey.hidden = true;
    prompt.hidden = false;
    await wait(650);
    for (const letter of 'ull') {
      if (cancelled) return;
      commandText.textContent += letter;
      await wait(180);
    }
    await wait(950);
    if (cancelled) return;
    prompt.hidden = true;
    for (const [name, duration, key] of shots) {
      if (cancelled) return;
      frame.src = `demo/${name}.svg`;
      demoKey.textContent = key ?? '';
      demoKey.hidden = !key;
      await wait(duration);
    }
  }
}

motion.addEventListener('change', () => {
  if (!motion.matches) return;
  cancelled = true;
  demoKey.hidden = true;
  prompt.hidden = true;
  frame.src = poster;
});
if (!motion.matches && !navigator.connection?.saveData) {
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    void runDemo().catch(() => { prompt.hidden = true; frame.src = poster; });
  }, { threshold: .12 });
  observer.observe(frame);
}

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
