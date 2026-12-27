#!/usr/bin/env node
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import { watch, statSync, readFileSync, lstatSync, linkSync, unlinkSync, mkdirSync, renameSync, rmdirSync, openSync, closeSync, rmSync } from 'node:fs';
import { runApp, paint, text, truncate, widthOf, clusterAt, clusterEnd, createKeyReader } from 'tui';
import { tree, scanProject, git, ignoredPaths, diff, parseStatus, gitStatusLabel, gitStatusColors, projectPathLabel } from './project.mjs';
import { pagedText } from './pages.mjs';
import { drawReaderLine, readerMouse, orderedRange } from './ui/reader.mjs';
import { clean, display, editLimit, readDocument, syncDocument, saveDocument, SaveConflict, layout, indexAt, seekCell, edit, redo, selectWord, selectLine, gotoLine, moveSelection, rectangleRange, wrapLayout, wrapPosition, wrapOffset } from './editor.mjs';
import { cellPixels } from './graphics.mjs';
import { drawScroll, drawCorners, drawPill, drawZoomIcon, drawWrapIcon, drawColumnsIcon, drawFourWayIcon, drawFilterIcon, drawFolderChevron, probeGraphics } from './corners.mjs';
import { groupChanges, mergeChanges, sortChanges, parsePatch, visiblePatch, createInbox, createLocalChanges } from './review.mjs';
import { lastEdited } from './time.mjs';
import { resizeGuide } from './resize-guide.mjs';
import { literalSearch, lowerBound } from './search.mjs';
import { imageViewer, isImage } from './images.mjs';
import { detectLanguage } from './language.mjs';
import { csvColors } from './csv.mjs';
// Load only the grammar the user opens, after the first editor frame.
const loadedGrammars = new Map(), readyGrammars = new Map();
function highlighter(language) {
  if (!loadedGrammars.has(language)) loadedGrammars.set(language, Promise.all([
    import('highlight.js/lib/core'), import(`highlight.js/lib/languages/${language}`),
  ]).then(([{ default: hl }, { default: grammar }]) => { hl.registerLanguage(language, grammar); readyGrammars.set(language, hl); return hl; }));
  return loadedGrammars.get(language);
}
const extensions = new Map(Object.entries({
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  csv: 'csv', json: 'json', jsonc: 'json', yaml: 'yaml', yml: 'yaml', toml: 'ini', ini: 'ini',
  sh: 'bash', bash: 'bash', zsh: 'bash', py: 'python', pyi: 'python', md: 'markdown', markdown: 'markdown',
  html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', vue: 'xml', css: 'css', scss: 'scss',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', cs: 'csharp',
  java: 'java', kt: 'kotlin', kts: 'kotlin', go: 'go', rs: 'rust', swift: 'swift',
  rb: 'ruby', php: 'php', lua: 'lua', sql: 'sql', r: 'r', jl: 'julia', f90: 'fortran',
  ps1: 'powershell', dockerfile: 'dockerfile', mk: 'makefile',
}));
const filenames = new Map(Object.entries({
  dockerfile: 'dockerfile', containerfile: 'dockerfile', makefile: 'makefile',
  gemfile: 'ruby', rakefile: 'ruby', '.bashrc': 'bash', '.zshrc': 'bash',
}));
function languageFor(path) {
  const name = basename(path).toLowerCase();
  return filenames.get(name) ?? (name.startsWith('dockerfile.') || name.startsWith('containerfile.') ? 'dockerfile' : extensions.get(extname(name).slice(1)));
}
const syntax = {
  keyword: '#bc9df8', string: '#9ddbaf', number: '#f5bc83', comment: '#81939d', literal: '#f5bc83',
  title: '#82c6fc', built_in: '#82c6fc', type: '#b5efde', attr: '#b5efde', attribute: '#a3a6e9',
  name: '#82c6fc', section: '#b5efde', meta: '#a3a6e9', variable: '#e5c4a0',
  symbol: '#f5bc83', 'selector-tag': '#82c6fc', 'selector-class': '#b5efde', 'selector-id': '#b5efde',
};
import { scroll, columnGap, layoutColumns } from './ui/layout.mjs';
import { C, scrollTrack, scrollThumb, box, clamp } from './ui/theme.mjs';
import { wheelMotion } from './ui/motion.mjs';
const target = resolve(process.argv[2] ?? '.');
let targetInfo;
try { targetInfo = statSync(target, { throwIfNoEntry: false }); }
catch (error) { console.error(`ull: ${error.message}`); process.exit(1); }
let singleFile = targetInfo?.isFile() ?? false;
if (!singleFile && !targetInfo?.isDirectory()) {
  console.error(`ull: expected an existing directory or regular file: ${target}`);
  process.exit(1);
}
let root = singleFile ? dirname(target) : target;
let projectBase = '';
const projectRoot = () => join(root, projectBase);
const inProjectScope = entry => !projectBase || entry.path.startsWith(projectBase + '/');
const expanded = new Set(), watches = new Map(), stamps = new Map(), pulse = new Map(), docs = new Map(), positions = new Map();
let changeTimes = new Map(), internalGitMoves = [];
const inbox = createInbox(), localChanges = createLocalChanges(path => { if (!isGit) mark(path); }), localPaths = new Set();
let localBaseline = false, pendingFullScan = false, lastGitFullScan = 0;
const gitFullScanInterval = 30_000;
const changeList = () => (isGit ? changes : localChanges.list()).filter(inProjectScope);
const groupKey = group => JSON.stringify(group.parts);
let files = [], changes = [], gitChanges = [], focus = 'tree', view = { type: 'empty' }, zoomed = false, wordWrap = false;
let treeIndex = 0, treeTop = 0, gitTop = 0, treeScrolled = false, gitScrolled = false;
const treeWheel = { get top() { return treeTop; }, set top(value) { treeTop = value; treeScrolled = true; } };
const gitWheel = { get top() { return gitTop; }, set top(value) { gitTop = value; gitScrolled = true; } };
let message = '', isGit = false, first = true, branch = '', columnsView;
let filterReads, showHidden = false;
const clipboard = {};
let railRatio, projectRatio, dividerDrag, dividerClick, blankClick, rename, deleteArmed, entryDrag, fileNotice;
const guide = resizeGuide();
const unreadChange = entry => isGit ? inbox.isUnread(entry.path) : entry.unread;
const visibleChange = entry => !filterReads || filterReads.has(entry.path) || unreadChange(entry);
let gitDir, gitWatch, rawStatus, treeVersion = '', indexVersion = '', poll, activity = Date.now();
let ctrlHeld = false, altHeld = false, mouseCtrl = false, mouseAlt = false, prefixMode = false, prefixChord = false, textPointer = false, ageTimer, ageDeadline;
let rootPinned = false, rootHoverSuppressed = false, copiedPath, copyTimer;
let prompt, textDrag, horizontalDrag, verticalDrag, search, lastQuery = '';
const multiClick = { at: 0, count: 1, row: -1, path: '' };
const menuVisible = () => !prompt && !finding() && (ctrlHeld || prefixMode);
const watched = new Set();
let app, geometry, debounce, pulseTimer, diffJob, busy = false, pending = false, openID = 0, quitArmed = false, conflict;
const dirty = doc => doc.value !== doc.original;
const stampAt = path => {
  const s = statSync(path, { throwIfNoEntry: false });
  return s ? `${s.ino}:${s.mtimeMs}:${s.ctimeMs}:${s.size}` : '';
};
const mtimeOf = stamp => stamp ? Number(stamp.split(':')[1]) : undefined;
function modifiedAt(stamp) {
  const [, mtime, ctime] = stamp.split(':');
  return Math.max(Number(mtime), Number(ctime));
}
function directoryTime(path) {
  let dir = dirname(join(root, path));
  while (dir.startsWith(root) && dir !== root) {
    const stamp = stampAt(dir);
    if (stamp) return modifiedAt(stamp);
    dir = dirname(dir);
  }
  return modifiedAt(stampAt(root));
}
function mark(path) {
  if (!path) return;
  pulse.set(path, Date.now() + 2000);
  if (!pulseTimer) schedulePulseExpiry();
}
function schedulePulseExpiry() {
  let earliest = Infinity;
  for (const deadline of pulse.values()) earliest = Math.min(earliest, deadline);
  pulseTimer = Number.isFinite(earliest) ? setTimeout(() => {
    const now = Date.now();
    for (const [path, deadline] of pulse) if (deadline <= now) pulse.delete(path);
    schedulePulseExpiry();
    app.redraw();
  }, Math.max(1, earliest - Date.now())) : undefined;
}
function scheduleRefresh(path = '') {
  if (path !== null) localPaths.add(path);
  activity = Date.now();
  debounce ??= setTimeout(() => { debounce = undefined; void refresh(); }, 45);
}
function watchFolders() {
  const wanted = new Set(['', projectBase, ...files.filter(f => f.folder && expanded.has(f.path)).map(f => f.path), ...watched]);
  for (const [dir, watcher] of watches) if (!wanted.has(dir)) { watcher.close(); watches.delete(dir); }
  for (const dir of wanted) if (!watches.has(dir)) {
    try {
      const watcher = watch(join(root, dir), { persistent: false }, (_event, file) => {
        if (file && /^(?:\.git|node_modules|\.npm-cache|\.runtime|\.ull\.mjs|\.ull-.*\.tmp)$/.test(file)) return;
        scheduleRefresh(file ? join(dir, file) : dir);
      });
      watcher.on('error', () => { watcher.close(); watches.delete(dir); });
      watches.set(dir, watcher);
    } catch { /* Directory disappeared. */ }
  }
}
function scanTree() {
  const selected = files[treeIndex]?.path;
  files = tree(root, expanded, projectBase, showHidden);
  const index = files.findIndex(file => file.path === selected);
  treeIndex = index >= 0 ? index : clamp(treeIndex, 0, files.length - 1);
  watchFolders();
}
function gitVersion() {
  if (!gitDir) return { label: '', version: '' };
  const head = join(gitDir, 'HEAD');
  let ref, headValue = '';
  try { headValue = readFileSync(head, 'utf8').trim(); ref = headValue.match(/^ref: (refs\/.+)$/)?.[1]; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const label = ref?.startsWith('refs/heads/') ? ref.slice(11) : /^[a-f\d]{7,}$/i.test(headValue) ? `@${headValue.slice(0, 7)}` : '';
  return { label, version: `${stampAt(join(gitDir, 'index'))}:${stampAt(head)}:${ref ? stampAt(join(gitDir, ref)) : ''}:${stampAt(join(gitDir, 'packed-refs'))}` };
}
function watchGit(path) {
  gitDir = path;
  try {
    gitWatch = watch(path, { persistent: false }, (_event, file) => {
      if (!file || /^(index|HEAD|packed-refs|refs)$/.test(file)) scheduleRefresh(null);
    });
    gitWatch.on('error', () => gitWatch.close());
  } catch { /* The fallback scan remains active. */ }
}
function addLocalWatches(directories) {
  const previous = watched.size;
  for (const path of directories) {
    if (watched.size >= 128) break;
    if (path) watched.add(path);
  }
  if (watched.size !== previous) watchFolders();
}
async function scanLocalChanges(full) {
  const scopes = !localBaseline || full || localPaths.has('') ? [''] : [...localPaths];
  localPaths.clear();
  if (!scopes.length) return false;
  let changed = false;
  const onBatch = localBaseline ? undefined : scan => addLocalWatches(scan.directories);
  for (const scope of scopes) {
    const scan = await scanProject(root, scope, { expanded, onBatch });
    changed = localChanges.update(scan, scope) || changed;
  }
  localBaseline = true;
  for (const path of watched) if (!localChanges.directories.has(path)) watched.delete(path);
  addLocalWatches(localChanges.directories);
  watchFolders();
  return changed;
}
async function refresh(full = false) {
  if (busy) { pending = true; pendingFullScan ||= full; return; }
  busy = true;
  let redraw = first;
  try {
    if (!first) scanTree();
    const nextTree = files.map(f => f.path + (f.folder ? '/' : '')).join('\0');
    if (treeVersion !== nextTree) { redraw = true; treeVersion = nextTree; }
    const next = new Map(), quietPaths = new Set();
    internalGitMoves = internalGitMoves.filter(move => Date.now() <= move.expires);
    const track = path => {
      if (next.has(path)) return;
      try {
        const stamp = isGit ? stampAt(join(root, path)) : localChanges.stamp(path) ?? '';
        next.set(path, stamp);
        if (isGit && internalGitMoves.some(move => quietMovePath(move, path, stamp))) quietPaths.add(path);
        if (!first && stamps.get(path) !== stamp) {
          if (isGit && stamps.has(path) && !quietPaths.has(path)) mark(path);
          redraw = true;
        }
      } catch { /* The file may disappear during a scan. */ }
    };
    if (isGit) {
      for (const file of files) if (!file.folder) track(file.path);
      const fullScan = full || !localBaseline || Date.now() - lastGitFullScan >= gitFullScanInterval;
      redraw = await scanLocalChanges(fullScan) || redraw;
      if (fullScan) lastGitFullScan = Date.now();
      const candidates = localChanges.list();
      const ignored = candidates.length ? await ignoredPaths(root, candidates.map(entry => entry.path)) : new Set();
      const status = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
      let orderChanged = rawStatus !== status;
      if (orderChanged) {
        gitChanges = groupChanges(parseStatus(status));
        rawStatus = status;
      }
      const ignoredGroups = candidates.filter(entry => ignored.has(entry.path))
        .map(entry => ({ path: entry.path, parts: [{ path: entry.path, code: 'I', kind: 'ignored' }] }));
      const combined = mergeChanges(gitChanges, ignoredGroups);
      const known = new Map(changes.map(group => [group.path, group.parts[0].kind]));
      if (combined.length !== changes.length || combined.some(group => known.get(group.path) !== group.parts[0].kind)) orderChanged = true;
      changes = combined;
      const times = new Map();
      for (const { path } of changes) {
        track(path);
        const stamp = next.get(path) ?? '';
        if (!first && !stamps.has(path) && !quietPaths.has(path)) mark(path);
        const previous = changeTimes.get(path);
        if (previous?.stamp === stamp) times.set(path, previous);
        else {
          const time = stamp ? modifiedAt(stamp) : previous?.stamp || stamps.get(path) ? Date.now() : directoryTime(path);
          times.set(path, { stamp, time });
          orderChanged = true;
        }
      }
      changeTimes = times;
      sortChanges(changes, changeTimes);
      if (orderChanged) {
        inbox.update(changes, next, quietPaths);
        redraw = true;
      }
      const { label, version: nextIndex } = gitVersion();
      if (branch !== label) { branch = label; redraw = true; }
      indexVersion = nextIndex;
      if (view.type === 'diff' || view.type === 'diff-cleared') {
        const current = changes.find(group => group.path === view.path);
        if (current && (view.type === 'diff-cleared' || view.token !== patchToken(current, nextIndex, next.get(current.path)))) {
          void showDiff(current, { keep: true, stamp: next.get(current.path) });
        } else if (!current && view.type === 'diff') {
          diffJob?.abort(); openID++; view = { ...view, type: 'diff-cleared', patch: null, content: [{ type: 'meta', text: 'This change is no longer present.' }], top: 0 }; redraw = true;
        }
      }
    } else redraw = await scanLocalChanges(full) || redraw;
    if (view.path && view.type !== 'diff' && view.type !== 'diff-cleared') {
      const { path } = view;
      track(path);
      const stamp = next.get(path);
      view.mtime = mtimeOf(stamp);
      if (view.type === 'image' && view.stamp !== stamp) { view.stamp = stamp; redraw = true; }
      if (view.type === 'paged' && view.stamp !== stampAt(join(root, path))) {
        const previous = view;
        openFile({ path });
        if (view.type === 'paged') view.jump = previous.top;
        redraw = true;
      }
      if (view.type === 'editor' && stamps.get(path) !== stamp) {
        if (Number(stamp?.split(':')[3]) > editLimit && !dirty(view.doc) && !view.doc.undo.length && !view.doc.redo.length) {
          const top = view.doc.top;
          openFile({ path });
          if (view.pages) view.jump = top;
          redraw = true;
        } else {
          view.doc = syncDocument(view.doc);
          docs.set(path, view.doc);
        }
      }
    }
    stamps.clear();
    for (const entry of next) stamps.set(...entry);
    first = false;
  } catch (error) { message = 'Refresh failed: ' + error.message.split('\n')[0]; redraw = true; }
  finally {
    busy = false;
    if (redraw) app.redraw();
    if (pending) {
      const full = pendingFullScan;
      pending = pendingFullScan = false;
      void refresh(full);
    }
    clearTimeout(poll);
    poll = setTimeout(() => refresh(!isGit), Date.now() - activity < 8000 ? 2200 : 8000).unref();
  }
}
function patchToken(group, index, stamp) {
  return JSON.stringify([groupKey(group), group.parts.some(row => row.kind !== 'new' && row.kind !== 'ignored') ? index : '', stamp ?? '']);
}
async function readPatch(group, signal) {
  const stagedOnly = group.parts.length === 1 && group.parts[0].kind === 'staged';
  return Promise.all(group.parts.map(async row => {
    if (row.kind === 'new' || row.kind === 'ignored') {
      const path = join(root, row.path);
      try {
        const doc = readDocument(path);
        return { kind: 'new', raw: doc.value.replace(/\n$/, ''), added: true };
      }
      catch { return { kind: 'new', raw: row.kind === 'ignored' ? 'Ignored binary or large file — open it from Project.' : 'Untracked binary or large file — open it from Project.' }; }
    }
    return { kind: row.kind, raw: await diff(root, row, signal), jump: stagedOnly || row.kind === 'worktree' || row.kind === 'conflict' };
  }));
}
async function showDiff(group, { keep = false, stamp, read = false } = {}) {
  if (!keep) { message = ''; gitScrolled = false; }
  let currentStamp = stamp;
  if (currentStamp === undefined) try { currentStamp = stampAt(join(root, group.path)); } catch { /* File disappeared. */ }
  const previous = keep ? view : {};
  const token = patchToken(group, indexVersion, currentStamp);
  const mtime = mtimeOf(currentStamp);
  const sameFile = (view.type === 'diff' || view.type === 'diff-cleared') && view.path === group.path;
  const unread = read && inbox.isUnread(group.path);
  const reading = unread || sameFile && view.reading;
  const activeFilter = filterReads;
  view = { ...previous, type: 'diff', path: group.path, token, mtime, reading, gitParts: group.parts, top: previous.top ?? 0, left: previous.left ?? 0, folds: previous.folds ?? new Set(), content: previous.content ?? [{ type: 'meta', text: 'Loading diff…' }] };
  const id = ++openID;
  diffJob?.abort();
  const job = diffJob = new AbortController();
  try {
    const sections = await readPatch(group, job.signal);
    if (id !== openID) return;
    view.patch = parsePatch(sections);
    if (read && inbox.acknowledge(group, currentStamp) && activeFilter === filterReads) activeFilter?.add(group.path);
    view.content = visiblePatch(view.patch, view.folds);
    view.top = clamp(view.top, 0, view.content.length - 1);
    void colorPatch(view);
  } catch { if (id === openID) { view.patch = null; view.content = [{ type: 'meta', text: 'Diff unavailable or too large.' }]; } }
  finally { if (diffJob === job) diffJob = undefined; }
  if (id === openID) app?.redraw();
}
const fromChanges = () => Boolean(view.gitParts || view.localChange);
function openChange(entry, read = false) {
  if (isGit) {
    if (entry.parts[0].kind !== 'ignored' || !isImage(entry.path)) { void showDiff(entry, { read }); return; }
    gitScrolled = false;
    openFile(entry);
    view.gitParts = entry.parts;
    view.reading = read && inbox.isUnread(entry.path);
    if (read && inbox.acknowledge(entry, view.stamp)) filterReads?.add(entry.path);
    return;
  }
  gitScrolled = false;
  openFile(entry);
  view.localChange = entry;
  if (read && localChanges.acknowledge(entry)) filterReads?.add(entry.path);
}
function nextUnread() {
  if (view.localChange) return localChanges.next(view.path, inProjectScope);
  if (view.reading && (view.patch || view.type === 'image')) return inbox.next(changeList(), view.path);
}
function openNextChange() {
  const group = nextUnread();
  if (!group) return;
  focus = 'main';
  openChange(group, true);
}
function browseFiles(direction, source = fromChanges() ? 'git' : view.path ? 'tree' : focus) {
  const inGit = source === 'git';
  const rows = inGit ? changeList() : files;
  const active = rows.findIndex(row => row.path === view.path);
  for (let i = (active < 0 && direction < 0 ? rows.length : active) + direction; i >= 0 && i < rows.length; i += direction) {
    const row = rows[i];
    if (row.folder || inGit && !visibleChange(row)) continue;
    if (inGit) { focus = 'git'; openChange(row, true); }
    else { treeIndex = i; focus = 'tree'; openFile(row); }
    return true;
  }
  return false;
}
function alignTree(path) {
  if (!files.some(file => file.path === path)) {
    for (let parent = dirname(path); parent !== projectBase && parent !== '.' && parent !== dirname(parent); parent = dirname(parent)) expanded.add(parent);
    scanTree();
  }
  const index = files.findIndex(file => file.path === path);
  if (index >= 0) treeIndex = index;
}
function openFile(file) {
  if (!file) return;
  treeScrolled = false;
  if (file.folder) {
    if (expanded.has(file.path)) expanded.delete(file.path); else expanded.add(file.path);
    scanTree(); return;
  }
  stopWheel();
  message = ''; openID++; diffJob?.abort();
  const { path } = file;
  let stamp;
  try { stamp = stampAt(join(root, path)); } catch { /* File disappeared. */ }
  const mtime = mtimeOf(stamp);
  if (isImage(path) && !docs.has(path)) {
    view = { type: 'image', path, stamp, mtime, camera: { zoom: 1, x: 0, y: 0 } };
    return;
  }
  try {
    const cached = docs.get(path);
    if (Number(stamp?.split(':')[3]) > editLimit && (!cached || !dirty(cached) && !cached.undo.length && !cached.redo.length)) {
      const state = view = { type: 'paged', path, stamp, mtime, top: 0, left: 0, widest: 0 };
      state.pages = pagedText(join(root, path), stamp, () => view === state, () => app.redraw());
      state.language = languageFor(path);
      if (state.language && state.language !== 'csv') {
        void highlighter(state.language).then(() => { if (view === state) app.redraw(); }).catch(() => {});
      }
      return;
    }
    const doc = cached ? syncDocument(cached) : readDocument(join(root, path));
    const position = positions.get(path);
    if (!cached && position) {
      doc.cursor = Math.min(position.cursor, doc.value.length);
      doc.anchor = position.hash === doc.hash ? position.anchor : doc.cursor;
      doc.top = position.top;
      doc.left = position.left;
      positions.delete(path);
    }
    docs.set(path, doc);
    for (const [name, candidate] of docs) {
      if (name === path || dirty(candidate) || candidate.undo.length || candidate.redo.length) continue;
      const { cursor, anchor, top, left, hash } = candidate;
      positions.set(name, { cursor, anchor, top, left, hash });
      docs.delete(name);
    }
    view = { type: 'editor', path, mtime, doc, editing: false };
  } catch (error) { view = { type: 'error', path, mtime, error: error.message }; }
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', '#x27': "'" };
let syntaxTimer;
function documentLanguage(doc) {
  return languageFor(doc.path) ?? (doc.detectedLanguage ??= detectLanguage(doc.value) || '');
}
function highlighted(doc, lines) {
  const language = documentLanguage(doc);
  if (language === 'csv') {
    if (doc.csvLines !== lines) { doc.csvLines = lines; doc.csvColor = csvColors(lines); }
    return doc.csvColor;
  }
  if (!language || doc.value.length > 96000) return null;
  if (doc.syntaxValue !== doc.value && doc.requestedSyntax !== doc.value) {
    const value = doc.requestedSyntax = doc.value;
    if (syntaxTimer) {
      clearTimeout(syntaxTimer.timer);
      syntaxTimer.doc.requestedSyntax = undefined;
      doc.requestedSyntax = value;
    }
    const timer = setTimeout(async () => {
      syntaxTimer = undefined;
      try {
        const hl = await highlighter(language);
        if (doc.value !== value) return;
        doc.syntaxLines = tokenize(hl, language, value);
        doc.syntaxSource = lines;
        doc.syntaxValue = value;
        if (view.doc === doc) app.redraw();
      } catch { /* Keep plain text available. */ }
    }, doc.syntaxLines ? 85 : 0);
    syntaxTimer = { timer, doc };
  }
  return doc.syntaxLines;
}
function readerSpans(state, value) {
  if (!state.language || value.length > 2048) return [{ value }];
  if (state.language === 'csv') return csvColors([value])(0);
  return styledLine(state, value, 0, []);
}
function styledLine(doc, value, index, colors) {
  if (typeof colors === 'function') return colors(index);
  if (doc.syntaxSource?.[index] === value && colors?.[index]) return colors[index];
  if (!colors || value.length > 2048) return [{ value }];
  const language = doc.language ?? documentLanguage(doc), hl = readyGrammars.get(language);
  if (!hl) return [{ value }];
  if (doc.liveSyntax?.size >= 128 || !doc.liveSyntax) doc.liveSyntax = new Map();
  if (!doc.liveSyntax.has(value)) {
    try { doc.liveSyntax.set(value, tokenize(hl, language, value)[0]); }
    catch { doc.liveSyntax.set(value, [{ value }]); }
  }
  return doc.liveSyntax.get(value);
}
function tokenize(hl, language, value) {
    const html = hl.highlight(value, { language, ignoreIllegals: true }).value;
    const rows = [[]], stack = [];
    let row = 0;
    for (const match of html.matchAll(/<span class="([^"]*)">|<\/span>|[^<]+/g)) {
      if (match[1]) stack.push(syntax[match[1].split(' ')[0].replace(/^hljs-/, '')] ?? stack.at(-1));
      else if (match[0] === '</span>') stack.pop();
      else {
        const bits = match[0].replace(/&(amp|lt|gt|quot|#x27);/g, (_, key) => entities[key]).split('\n');
        for (const [i, bit] of bits.entries()) {
          if (i) rows[++row] = [];
          if (bit) rows[row].push({ value: bit, fg: stack.at(-1) });
        }
      }
    }
    return rows;
}
async function colorPatch(state) {
  const language = languageFor(state.path);
  const patch = state.patch;
  if (!language || patch.reduce((n, row) => n + row.text.length, 0) > 96000) return;
  try {
    const hl = language === 'csv' ? null : await highlighter(language);
    if (view !== state || state.patch !== patch) return;
    await new Promise(resolve => setImmediate(resolve));
    if (view !== state || state.patch !== patch) return;
    let hunk = [];
    function apply() {
      for (const skip of ['add', 'del']) {
        const side = hunk.filter(row => row.type !== skip);
        if (!side.length) continue;
        const lines = side.map(row => row.text);
        const colors = hl ? tokenize(hl, language, lines.join('\n')) : csvColors(lines);
        side.forEach((row, i) => {
          if (!row.syntax || row.type === 'context' && skip === 'del') row.syntax = hl ? colors[i] : colors(i);
        });
      }
      hunk = [];
    }
    for (const row of patch) {
      if (['add', 'del', 'context'].includes(row.type)) hunk.push(row);
      else if (row.type === 'hunk' || row.type === 'section') apply();
    }
    apply();
    app.redraw();
  } catch { /* The uncolored patch is still usable. */ }
}
function setTextPointer(enabled) {
  if (!process.stdout.isTTY || textPointer === enabled) return;
  textPointer = enabled;
  process.stdout.write(`\x1b]22;${enabled ? 'text' : ''}\x1b\\`);
}
function updatePointer(x, y) {
  const body = geometry?.body;
  setTextPointer(Boolean(body && view.type === 'editor' && !columnsView && !conflict && !dividerDrag && !prefixMode && !insideRect(geometry.horizontal?.track, x, y) && !insideRect(geometry.verticalTrack, x, y) && x >= geometry.gutter && x < body.x + body.columns && y >= body.y && y < body.y + body.rows));
}
function scheduleAge(deadline) {
  if (deadline === ageDeadline) return;
  clearTimeout(ageTimer);
  ageDeadline = deadline;
  if (deadline !== undefined) ageTimer = setTimeout(() => {
    ageDeadline = undefined;
    app.redraw();
  }, clamp(Math.ceil(deadline - Date.now()), 1, 2 ** 31 - 1)).unref();
}
let scrollIndicator;
function scrollActivity(surface) {
  if (surface !== scrollIndicator?.surface) {
    clearTimeout(scrollIndicator?.leftTimer);
    clearTimeout(scrollIndicator?.topTimer);
    scrollIndicator = surface && { surface, left: surface.left, top: surface.top };
  }
  const state = scrollIndicator;
  if (!state) return {};
  for (const [axis, timer] of [['left', 'leftTimer'], ['top', 'topTimer']]) {
    if (surface[axis] === state[axis]) continue;
    state[axis] = surface[axis];
    clearTimeout(state[timer]);
    state[timer] = setTimeout(() => { state[timer] = undefined; app.redraw(); }, 650).unref();
  }
  return state;
}
const drawImageView = imageViewer(() => app.redraw());
function draw(frame) {
  const hadRootTooltip = Boolean(geometry?.rootTooltip);
  const hadProjectCrumbs = Boolean(geometry?.projectCrumbsActive);
  frame.graphics = graphics;
  const { columns: w, rows: h } = frame.rect;
  if (w < 20 || h < 7) {
    geometry = undefined;
    rootPinned = rootHoverSuppressed = false;
    cancelDividerDrag();
    scheduleAge(undefined);
    setTextPointer(false);
    text(frame, 0, 0, 'ull · resize pane');
    return;
  }
  const top = 1, end = h, left = 1, right = w - 1;
  const width = right - left - 2, height = end - top;
  const minRail = 17, maxRail = Math.min(Math.floor(width * 0.55), width - 24);
  const minGitY = top + 5, maxGitY = end - 4;
  const rail = columnsView || singleFile || zoomed || w < 46 || h < 12 ? 0 : clamp(railRatio === undefined ? Math.min(34, Math.floor(w * 0.29)) : Math.round(railRatio * width), minRail, maxRail);
  const showViewer = !columnsView || Boolean(columnsView.file);
  const cell = cellPixels(frame);
  const menuLayout = layoutPrefix(right - left, h, Boolean(rail));
  const menuRows = menuLayout.length;
  if (columnsView?.reveal) stopWheelScrollX();
  const columnLayout = columnsView && layoutColumns(columnsView, showViewer ? Math.max(10, maxRail) : right - left, w, height - menuRows, showViewer, Math.max(10, width - 24));
  const browserWidth = columnLayout?.width ?? 0;
  const mainX = browserWidth && showViewer ? left + browserWidth + 2 : rail ? left + rail + 2 : left;
  const gitY = clamp(projectRatio === undefined ? Math.floor(h * 0.57) : top + Math.round(projectRatio * height), minGitY, maxGitY);
  const projectPane = box(left, top, rail, gitY - top - 1);
  const gitPane = box(left, gitY, rail, end - gitY);
  const mainPane = box(mainX, top, right - mainX, end - top);
  const projectRows = Math.max(0, projectPane.rows - 1), gitRows = Math.max(0, gitPane.rows - 1);
  const find = finding();
  const doc = showViewer && view.type === 'editor' ? view.doc : null;
  const editor = doc && layout(doc);
  const wrapped = Boolean(wordWrap && doc && !columnsView);
  const gutter = mainX + 8, mapX = right - 2, diffGutter = mainX + 15;
  const rows = Math.max(1, mainPane.rows - 1 - menuRows - Number(Boolean(find || prompt)));
  const editorColumns = n => Math.max(1, (editor.lines.length > n ? mapX : right) - gutter - 1);
  const codeColumns = Math.max(1, mapX - diffGutter);
  if (view.content && view.widestOf !== view.content) {
    let widest = 0;
    for (const line of view.content) if (isDiffLine(line)) {
      widest = Math.max(widest, widthOf(display(line.text)));
    }
    view.widestOf = view.content;
    view.widest = widest;
  }
  const diffOverflow = view.content ? Math.max(0, view.widest - codeColumns) : 0;
  const body = box(mainX, top + 1, mainPane.columns, rows);
  const pages = showViewer && view.pages;
  let columns, maxLeft, wrapData;
  if (editor) {
    if (wrapped) {
      const wide = Math.max(1, right - gutter - 1);
      const candidate = wrapLayout(doc, wide);
      const hasMap = candidate.rows.length > rows;
      columns = hasMap ? Math.max(1, mapX - gutter - 1) : wide;
      wrapData = hasMap ? wrapLayout(doc, columns) : candidate;
      maxLeft = 0;
    } else {
      columns = editorColumns(rows);
      maxLeft = Math.max(0, editor.widest - columns);
    }
  } else {
    columns = pages ? Math.max(1, mapX - gutter - 1) : codeColumns;
    maxLeft = pages ? Math.max(0, view.widest - columns) : diffOverflow;
  }
  const surface = wrapped ? scrollTarget(doc) : doc ?? (view.content || pages ? view : undefined);
  if (surface) surface.left = clamp(surface.left ?? 0, 0, maxLeft);
  const activity = scrollActivity(surface);
  geometry = { cell, projectPane, gitPane, mainPane, projectRows, gitRows, body, gutter, maxLeft, menuRows, editorColumns: editor ? columns : undefined };
  if (rail) geometry.dividers = {
    vertical: box(left + rail, top, 2, height), horizontal: box(left, gitY - 1, rail, 1),
    rail, gitY, left, top, width, height, minRail, maxRail, minGitY, maxGitY,
  };
  else { rootPinned = rootHoverSuppressed = false; if (!columnsView) cancelDividerDrag(); }
  const label = (x, y, value, fg = C.ink, bold = false, clip = frame.rect, bg = C.canvas, underline = false) => {
    if (y >= 0 && y < h && x < w) text(frame, x, y, truncate(display(value), Math.max(0, clip.x + clip.columns - x)), { fg, bg, bold, underline }, clip);
  };
  const chip = (rect, value, bg = C.chip, fg = C.ink, outside = C.header) => {
    paint(frame, rect, { bg });
    drawPill(frame, rect, outside, bg);
    label(rect.x + Math.floor((rect.columns - widthOf(value)) / 2), rect.y, value, fg, true, rect, bg);
  };
  const toggleColors = active => active ? [C.ink, C.header] : [C.chip, C.ink];
  paint(frame, frame.rect, { bg: C.gap });
  if (columnLayout) drawColumns(frame, box(left, top, browserWidth, height), columnLayout);
  if (showViewer) paint(frame, mainPane, { bg: C.canvas });
  if (rail) {
    const browse = geometry.browseButton = box(left + rail - 5, top, 4, 1);
    geometry.projectTitle = box(left, top, browse.x - left, 1);
    const clip = box(left, top, rail - 1, end - top);
    const allChanges = changeList();
    const count = String(allChanges.length), countWidth = count.length + 2;
    const filter = box(left + rail - 5, gitY, 4, 1);
    const countX = filter.x - 1 - countWidth;
    for (const [pane, title] of [[projectPane, display(basename(projectRoot())) || projectRoot()], [gitPane, 'Changes']]) {
      paint(frame, pane, { bg: C.canvas });
      paint(frame, box(pane.x, pane.y, pane.columns, 1), { bg: C.header });
      label(left + 1, pane.y, title, C.ink, true, pane === gitPane ? box(left, gitY, countX - left, 1) : geometry.projectTitle, C.header);
    }
    chip(browse, frame.graphics ? ' ' : 'Cols');
    if (frame.graphics) drawColumnsIcon(frame, browse.x + 1, top, C.chip, C.ink);
    const branchX = left + 10;
    if (branch && countX - branchX >= 4) label(branchX, gitY, branch, C.muted, false, box(branchX, gitY, countX - branchX - 1, 1), C.header);
    const [filterBg, filterFg] = toggleColors(filterReads);
    chip(filter, frame.graphics ? ' ' : 'Filt', filterBg, filterFg);
    if (frame.graphics) drawFilterIcon(frame, filter.x + 1, gitY, filterBg, filterFg);
    geometry.changeFilter = filter;
    chip(box(countX, gitY, countWidth, 1), count);
    const fromGit = fromChanges();
    const gitList = filterReads ? allChanges.filter(visibleChange) : allChanges;
    geometry.gitList = gitList;
    treeTop = clamp(treeTop, 0, Math.max(0, files.length - projectRows));
    if (rename && rename.column === undefined) treeTop = scroll(treeIndex, treeTop, projectRows);
    if (!treeScrolled) treeTop = scroll(treeIndex, treeTop, projectRows);
    const gitSelected = fromGit ? gitList.findIndex(file => file.path === view.path) : -1;
    gitTop = clamp(gitTop, 0, Math.max(0, gitList.length - gitRows));
    if (!gitScrolled && gitSelected >= 0) gitTop = scroll(gitSelected, gitTop, gitRows);
    const now = Date.now();
    const row = (y, file, prefix, shown, color, inChanges = false) => {
      const live = (pulse.get(file.path) ?? 0) > now;
      const modified = docs.has(file.path) && dirty(docs.get(file.path));
      const change = Boolean(file.parts);
      const renaming = !inChanges && rename?.column === undefined && rename?.entry.path === file.path;
      const drop = !inChanges && file.folder && entryDrag?.active && entryDrag.target === file.path;
      const bg = drop ? C.selection : live || renaming ? C.chip : shown ? '#353940' : C.canvas;
      if (shown || live || renaming || drop) paint(frame, box(left, y, rail, 1), { bg });
      label(left, y, live ? '▏' : modified ? '•' : ' ', live ? C.mint : modified ? C.warm : C.muted, true, clip, bg);
      if (change) {
        for (const [i, code] of [...prefix.trimEnd()].entries()) label(left + 1 + i, y, code, gitStatusColors[code] ?? C.muted, false, clip, bg);
      } else label(left + 1, y, prefix, file.folder ? C.chevron : live ? C.mint : color, false, clip, bg);
      const nameClip = inChanges ? box(left, top, rail - 3, end - top) : clip;
      const nameX = left + 1 + widthOf(prefix);
      if (renaming) drawRenameInput(frame, nameX, y, nameClip, bg);
      else label(nameX, y, inChanges ? basename(file.path) : file.name ?? file.path, C.ink, shown || live, nameClip, bg);
      if (inChanges && unreadChange(file)) label(left + rail - 2, y, '●', '#ffffff', true, clip, bg);
      if (file.folder && frame.graphics) drawFolderChevron(frame, left + widthOf(prefix) - 1, y, expanded.has(file.path), bg, C.chevron);
    };
    files.slice(treeTop, treeTop + projectRows).forEach((file, i) => {
      const disclosure = file.folder ? frame.graphics ? '  ' : expanded.has(file.path) ? 'v ' : '> ' : '';
      row(top + 1 + i, file, '  '.repeat(Math.min(file.depth, 6)) + disclosure, !fromGit && view.path === file.path, C.muted);
    });
    gitList.slice(gitTop, gitTop + gitRows).forEach((file, i) => {
      const prefix = file.parts ? `${[...new Set(file.parts.map(part => part.code))].join('')} ` : '';
      row(gitY + 1 + i, file, prefix, fromGit && view.path === file.path, C.warm, true);
    });
    if (entryDrag?.active && entryDrag.target === projectBase) {
      paint(frame, geometry.projectTitle, { bg: C.selection });
      label(left + 1, top, basename(projectRoot()) || projectRoot(), C.ink, true, geometry.projectTitle, C.selection);
    }
    if (!gitList.length) {
      const hint = !isGit && !localBaseline ? 'Scanning…' : filterReads ? 'No unread files' : isGit ? 'Working tree clean' : 'No changes';
      label(left + 1, gitY + 1, hint, C.muted, false, clip, C.canvas);
    }
  }
  const imagePath = showViewer && view.type === 'image' ? join(root, view.path) : undefined;
  const imageError = drawImageView(frame, body, imagePath, view.stamp, view.camera);
  if (showViewer) drawViewer();
  if (imagePath && body.columns >= 15 && body.rows >= 4) {
    const { zoom } = view.camera;
    geometry.imageButtons = [['−', Math.max(1, zoom / 2)], ['Fit', 1], ['+', Math.min(8, zoom * 2)]];
    let x = right - 14;
    for (const button of geometry.imageButtons) {
      const [value, target] = button;
      const rect = button[2] = box(x, body.y + 1, value === 'Fit' ? 5 : 3, 1);
      chip(rect, value, C.chip, target === zoom ? C.muted : C.ink, C.canvas);
      x += rect.columns + 1;
    }
  }
  if (dividerDrag && !frame.graphics) paint(frame, dividerGuideRect(), { bg: '#78818d' });
  drawMenu();
  if (quitArmed && columnsView && !menuVisible()) label(left + 1, h - 1, message, C.warm);
  if (fileNotice || rename?.error && !columnsView) label(left + 1, h - 1 - menuRows, fileNotice ?? rename.error, C.warm);
  else if (entryDrag?.active) {
    const target = entryDrag.target;
    label(left + 1, h - 1 - menuRows, target !== undefined ? `Move ${entryDrag.entry.name} → ${target || basename(root)}` : 'Drop onto a folder', C.mint);
  }
  if (graphicsNotice && Date.now() < graphicsNotice) {
    const title = 'Kitty Graphics unavailable', detail = 'Graphics may look wrong.';
    const width = Math.min(right - left, widthOf(title) + 2);
    const toast = box(right - width, h - 2 - Math.max(menuRows, Number(Boolean(find || prompt))), width, 2);
    paint(frame, toast, { bg: C.warm });
    label(toast.x + 1, toast.y, title, C.gap, true, toast, C.warm);
    label(toast.x + 1, toast.y + 1, detail, C.gap, false, toast, C.warm);
    if (frame.cursor && insideRect(toast, frame.cursor.x, frame.cursor.y)) frame.cursor = null;
  }
  if (showViewer) updatePointer(frame.pointer.x, frame.pointer.y);

  function drawViewer() {
  function setVerticalScrollbar(surface, count) {
    const track = geometry.verticalTrack = box(mapX, body.y, 1, body.rows);
    const max = count - body.rows;
    const thumb = Math.max(1, Math.min(body.rows - 1, Math.round(body.rows * body.rows / count)));
    const travel = Math.max(0, body.rows - thumb);
    const start = Math.round(travel * clamp(surface.top, 0, max) / max);
    geometry.vertical = { track, surface, max, thumb, travel, start };
  }
  function verticalScrollbarVisible() {
    geometry.verticalHover = !conflict && insideRect(geometry.verticalTrack, frame.pointer.x, frame.pointer.y);
    return geometry.verticalHover || activity.topTimer || verticalDrag?.surface === surface;
  }
  const name = view.path ?? '';
  const unsaved = doc && dirty(doc);
  const badge = pages && !pages.error ? (pages.binary ? 'Read-only · Binary data hidden' : 'Read-only') : columnsView ? '' : unsaved ? '● Unsaved · Ctrl+S' : doc?.conflict ? 'Changed on disk' : '';
  const zoomButton = box(right - 5, top, 4, 1);
  const canZoom = !singleFile && !columnsView;
  const canWrap = Boolean(doc) && !columnsView;
  const wrapButton = canWrap ? box(canZoom ? zoomButton.x - 5 : right - 5, top, 4, 1) : undefined;
  const controlsEnd = wrapButton ? wrapButton.x - 1 : canZoom ? zoomButton.x - 1 : right - 1;
  const mainHeader = C.header;
  paint(frame, box(mainX, top, mainPane.columns, 1), { bg: mainHeader });
  if (canZoom) {
    const [zoomBg, zoomFg] = toggleColors(zoomed);
    chip(zoomButton, frame.graphics ? ' ' : 'Zoom', zoomBg, zoomFg);
    if (frame.graphics) drawZoomIcon(frame, zoomButton.x + 1, top, zoomed, zoomBg, zoomFg);
    geometry.zoomButton = zoomButton;
  }
  if (wrapButton) {
    const [wrapBg, wrapFg] = toggleColors(wordWrap);
    chip(wrapButton, frame.graphics ? ' ' : 'Wrap', wrapBg, wrapFg);
    if (frame.graphics) drawWrapIcon(frame, wrapButton.x + 1, top, wordWrap, wrapBg, wrapFg);
    geometry.wrapButton = wrapButton;
  }
  const next = !columnsView && nextUnread();
  const nextWidth = mainPane.columns < 55 ? 6 : 8;
  const nextButton = !columnsView && fromChanges() && next && controlsEnd - mainX >= 17
    ? box(controlsEnd - nextWidth, top, nextWidth, 1) : undefined;
  if (nextButton) { chip(nextButton, 'Next'); geometry.nextButton = nextButton; }
  const badgeX = (nextButton ? nextButton.x - 1 : controlsEnd) - widthOf(badge);
  const showBadge = badge && badgeX > mainX + 6;
  let titleEnd = showBadge ? badgeX - 1 : nextButton ? nextButton.x - 1 : controlsEnd;
  let ageNext;
  const age = !columnsView && view.type !== 'diff-cleared' && lastEdited(view.mtime);
  function placeAge(end, minX) {
    if (!age) return;
    const value = [age.text, age.compact].filter(Boolean).map(s => `Last edited ${s}`).find(s => widthOf(s) <= end - minX);
    if (!value) return;
    const x = end - widthOf(value);
    label(x, top, value, C.muted, false, mainPane, mainHeader);
    ageNext = age.next;
    return x;
  }
  if (!columnsView && fromChanges() && controlsEnd - mainX >= 15) {
    const infoEnd = showBadge ? badgeX : nextButton ? nextButton.x : controlsEnd;
    const parts = view.gitParts ?? [];
    const state = isGit ? truncate(view.type === 'diff-cleared' ? 'No change' : gitStatusLabel(parts), Math.max(0, infoEnd - mainX - 8)) : '';
    const gap = 3;
    const ageX = state ? placeAge(infoEnd - 1, mainX + 4 + widthOf(state) + gap) : undefined;
    const stateX = (ageX === undefined ? infoEnd - 1 : ageX - gap) - widthOf(state);
    if (state && view.type === 'diff' && parts.length > 1) {
      const stateClip = box(stateX, top, widthOf(state), 1);
      label(stateX, top, state.slice(0, 6), gitStatusColors[parts[0].code] ?? C.muted, false, stateClip, mainHeader);
      label(stateX + 6, top, state.slice(6, 9), C.muted, false, stateClip, mainHeader);
      label(stateX + 9, top, state.slice(9), gitStatusColors[parts[1].code] ?? C.muted, false, stateClip, mainHeader);
    } else if (state) label(stateX, top, state, gitStatusColors[view.type === 'diff' ? parts[0]?.code : undefined] ?? C.muted, false, mainPane, mainHeader);
    titleEnd = (state ? stateX : infoEnd) - 1;
  } else {
    const ageX = placeAge(titleEnd - 1, mainX + 5);
    if (ageX !== undefined) titleEnd = ageX - 1;
  }
  scheduleAge(ageNext);
  const title = columnsView ? 'Preview' : basename(name);
  const titleClip = box(mainX, top, titleEnd - mainX, 1);
  if (title && !columnsView) {
    geometry.viewerTitle = titleClip;
    geometry.viewerName = box(mainX + 1, top, Math.min(widthOf(display(title)), titleClip.columns - 1), 1);
  }
  label(mainX + 1, top, title, C.ink, true, titleClip, mainHeader);
  if (showBadge) label(badgeX, top, badge, C.warm, true, mainPane, mainHeader);
  if (doc) {
    const { lines, offsets, row, col } = editor;
    doc.top = clamp(doc.top, 0, lines.length - 1);
    const available = columns;
    const editing = !columnsView && focus === 'main' && view.editing;
    const colors = highlighted(doc, lines);
    const matches = visibleSearch();
    const searchBg = index => matchBackground(matches, index);
    const selection = [Math.min(doc.cursor, doc.anchor), Math.max(doc.cursor, doc.anchor)];
    const rectangle = !columnsView && doc.rectangle;
    const drawRow = (i, y, lineNumber, startChar, endChar, viewLeft) => {
      const baseBg = i === row && editing ? C.line : C.canvas;
      if (i === row && editing) paint(frame, box(mainX, y, body.columns, 1), { bg: baseBg });
      if (lineNumber) label(mainX + 1, y, String(i + 1).padStart(4), C.muted, false, frame.rect, baseBg);
      const line = lines[i];
      const [low, high] = rectangle ? rectangleRange(rectangle, line, i, offsets[i]) ?? [0, 0] : selection;
      if (startChar === endChar) {
        if (!line && i + 1 < lines.length && viewLeft === 0 && low <= offsets[i] && offsets[i] < high) {
          paint(frame, box(gutter, y, 1, 1), { bg: C.selection });
        }
        return;
      }
      let x = 0, spanStart = 0;
      for (const span of styledLine(doc, line, i, colors)) {
        const spanEnd = spanStart + span.value.length;
        if (spanEnd <= startChar || spanStart >= endChar) { spanStart = spanEnd; continue; }
        const fromChar = Math.max(startChar, spanStart) - spanStart;
        const toChar = Math.min(endChar, spanEnd) - spanStart;
        const value = span.value.slice(fromChar, toChar);
        const baseOffset = offsets[i] + spanStart + fromChar;
        if (!/[^\x20-\x7e]/.test(value)) {
          const endX = x + value.length;
          const from = Math.max(0, viewLeft - x), to = Math.min(value.length, viewLeft + available - x);
          const a = clamp(low - baseOffset, from, to), b = clamp(high - baseOffset, from, to);
          const write = (start, end, bg) => {
            if (start < end) text(frame, gutter + x + start - viewLeft, y, value.slice(start, end), { fg: span.fg ?? C.ink, bg });
          };
          if (from < to && matches && matches.scan.groups.some(group =>
            group[lowerBound(group, baseOffset + from - matches.scan.length + 1)] < baseOffset + to)) {
            let start = from, bg;
            for (let j = from; j < to; j++) {
              const next = searchBg(baseOffset + j) ?? (a <= j && j < b ? C.selection : baseBg);
              if (next !== bg) { write(start, j, bg); start = j; bg = next; }
            }
            write(start, to, bg);
          } else if (from < to) { write(from, a, baseBg); write(a, b, C.selection); write(b, to, baseBg); }
          x = endX;
        } else {
          let [j, skipped] = seekCell(value, viewLeft - x);
          x += skipped;
          while (j < value.length && x < viewLeft + available) {
            const end = clusterEnd(clusterAt(value, j)), cells = display(value.slice(j, end));
            const width = widthOf(cells);
            if (x >= viewLeft && x + width <= viewLeft + available) {
              text(frame, gutter + x - viewLeft, y, cells, { fg: span.fg ?? C.ink, bg: (matches && searchBg(baseOffset + j)) || (low <= baseOffset + j && baseOffset + j < high ? C.selection : baseBg) });
            }
            x += width; j = end;
          }
        }
        spanStart = spanEnd;
        if (x >= viewLeft + available) break;
      }
    };
    if (wrapped) {
      const data = wrapData;
      if (doc.wrapFromLine !== undefined) {
        doc.wrapTop = data.lineFirst[clamp(doc.wrapFromLine, 0, lines.length - 1)] ?? 0;
        delete doc.wrapFromLine;
      }
      const total = data.rows.length;
      const top = doc.wrapTop = clamp(doc.wrapTop ?? data.lineFirst[clamp(doc.top, 0, lines.length - 1)] ?? 0, 0, Math.max(0, total - 1));
      doc.top = clamp(data.rows[top]?.line ?? doc.top, 0, lines.length - 1);
      const endRow = Math.min(total, top + body.rows);
      for (let visual = top; visual < endRow; visual++) {
        const segment = data.rows[visual];
        drawRow(segment.line, body.y + visual - top, visual === data.lineFirst[segment.line], segment.start, segment.end, 0);
      }
      if (total > body.rows) setVerticalScrollbar(surface, total);
      if (total > body.rows && verticalScrollbarVisible()) {
        const { start: first, thumb } = geometry.vertical;
        const last = first + thumb - 1;
        for (let i = 0; i < body.rows; i++) {
          drawScroll(frame, mapX, body.y + i, i >= first && i <= last ? scrollThumb : scrollTrack, C.canvas);
        }
      }
      const visual = wrapPosition(doc, columns);
      if (editing && !prefixMode && visual.row >= top && visual.row < top + body.rows && visual.col <= columns) {
        frame.cursor = { x: gutter + visual.col, y: body.y + visual.row - top };
      }
    } else {
      const map = lines.length > body.rows;
      for (let i = doc.top; i < Math.min(lines.length, doc.top + body.rows); i++) {
        drawRow(i, body.y + i - doc.top, true, 0, lines[i].length, doc.left);
      }
      if (map) setVerticalScrollbar(surface, lines.length);
      if (map && verticalScrollbarVisible()) {
        const { start: first, thumb } = geometry.vertical;
        const last = first + thumb - 1;
        for (let i = 0; i < body.rows; i++) {
          drawScroll(frame, mapX, body.y + i, i >= first && i <= last ? scrollThumb : scrollTrack, C.canvas);
        }
      }
      if (editing && !prefixMode && row >= doc.top && row < doc.top + body.rows && col >= doc.left && col <= doc.left + available) {
        frame.cursor = { x: gutter + col - doc.left, y: body.y + row - doc.top };
      }
    }
    if (textDrag?.view === view && textDrag.move?.active) drawTextDrop(frame, doc, body, gutter, available);
  } else if (view.content) {
    geometry.diffGutter = diffGutter;
    geometry.diffColumns = codeColumns;
    geometry.hoveredDiffRow = diffHoverRow(frame.pointer.x, frame.pointer.y);
    const code = box(diffGutter, body.y, codeColumns, body.rows);
    const matches = visibleSearch();
    view.content.slice(view.top, view.top + body.rows).forEach((line, i) => {
      const y = body.y + i;
      if (!isDiffLine(line)) {
        const fg = line.type === 'hunk' ? '#bc9df8' : line.type === 'fold' ? C.muted : C.mint;
        label(mainX + 1, y, line.text, fg, line.type === 'section', box(mainX, body.y, body.columns - 2, body.rows));
        return;
      }
      const bg = line.type === 'add' ? '#122721' : line.type === 'del' ? '#2b1d22' : C.canvas;
      const markBg = line.type === 'add' ? '#285348' : '#583340';
      const fg = line.type === 'add' ? C.mint : line.type === 'del' ? C.red : C.ink;
      paint(frame, box(mainX, y, body.columns - 1, 1), { bg });
      const number = n => String(n ?? '').slice(-5).padStart(5);
      const gutterFg = line.jump ? fg : C.muted;
      label(mainX, y, `${number(line.old)} ${number(line.next)} ${line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '}`, gutterFg, false, body, bg);
      const hovered = geometry.hoveredDiffRow === y;
      if (hovered) {
        const digits = number(line.next).trim();
        text(frame, mainX + 11 - digits.length, y, digits, { fg: gutterFg, bg, underline: true }, body);
      }
      const lineOffset = matches?.offsets?.[view.top + i];
      let x = code.x, offset = 0, displayOffset = 0;
      for (const span of line.syntax ?? [{ value: line.text }]) {
        const edges = line.emphasis ? [0, ...line.emphasis.map(n => clamp(n - offset, 0, span.value.length)), span.value.length] : [0, span.value.length];
        for (let j = 0; j + 1 < edges.length; j++) {
          const value = display(span.value.slice(edges[j], edges[j + 1]));
          const ascii = !/[^\x20-\x7e]/.test(value);
          const width = ascii ? value.length : widthOf(value);
          const skip = view.left - displayOffset;
          displayOffset += width;
          if (skip >= width || x >= mapX) continue;
          let start = 0, skipped = 0;
          if (ascii) start = skipped = Math.max(0, skip);
          else {
            [start, skipped] = seekCell(value, skip);
            while (skipped < skip && start < value.length) {
              const end = clusterEnd(clusterAt(value, start));
              skipped += widthOf(value.slice(start, end));
              start = end;
            }
          }
          x += skipped - Math.max(0, skip);
          const baseBg = j === 1 ? markBg : bg;
          const startOffset = lineOffset + offset + edges[j];
          if (matches && matches.scan.groups.some(group =>
            group[lowerBound(group, startOffset - matches.scan.length + 1)] < lineOffset + offset + edges[j + 1])) {
            const raw = span.value.slice(edges[j], edges[j + 1]);
            let [index, cells] = raw === value ? [start, skipped] : seekCell(raw, skipped);
            for (; index < raw.length;) {
              const end = clusterEnd(clusterAt(raw, index));
              const glyph = display(raw.slice(index, end));
              const size = widthOf(glyph);
              if (cells >= skipped) {
                const at = x + cells - skipped;
                if (at + size > mapX) break;
                text(frame, at, y, glyph, { fg: span.fg ?? fg, bg: matchBackground(matches, startOffset + index) ?? baseBg, underline: hovered }, code);
              }
              cells += size; index = end;
            }
          } else label(x, y, value.slice(start), span.fg ?? fg, false, code, baseBg, hovered);
          x += width - skipped;
        }
        offset += span.value.length;
        if (x >= mapX) break;
      }
    });
    if (view.patch && view.content.length > body.rows) setVerticalScrollbar(view, view.content.length);
    if (geometry.vertical && verticalScrollbarVisible()) {
      const scale = i => Math.floor(i * body.rows / view.content.length);
      if (view.map?.source !== view.content || view.map.rows !== body.rows) {
        const marks = new Map();
        view.content.forEach((line, i) => { if (line.type === 'add' || line.type === 'del') marks.set(scale(i), line.type); });
        view.map = { source: view.content, rows: body.rows, marks };
      }
      const { marks } = view.map;
      const { start: first, thumb } = geometry.vertical;
      const last = first + thumb - 1;
      for (let i = 0; i < body.rows; i++) {
        const active = i >= first && i <= last, type = marks.get(i);
        const fg = type === 'add' ? (active ? '#649e8e' : '#3f6b60') : type === 'del' ? (active ? '#a7717c' : '#6b3f47') : active ? scrollThumb : scrollTrack;
        drawScroll(frame, mapX, body.y + i, fg, C.canvas);
      }
    }
  } else if (pages && !pages.error) {
    const max = Math.max(0, pages.count - 1);
    if (view.jump !== undefined && (pages.done || view.jump <= max)) {
      view.top = Math.min(max, view.jump);
      view.jump = undefined;
    }
    view.top = clamp(view.top, 0, max);
    pages.top = view.top;
    pages.rows = body.rows;
    const clip = box(gutter, body.y, columns, body.rows);
    const match = visibleSearch();
    for (let i = view.top; i < Math.min(pages.count, view.top + body.rows); i++) {
      const y = body.y + i - view.top;
      label(mainX + 1, y, String(i + 1).padStart(4), C.muted, false, box(mainX, y, 8, 1));
      const raw = pages.line(i);
      if (!raw) continue;
      drawReaderLine(frame, view, i, raw, clip, y, readerSpans(view, raw), match);
    }
    if (pages.count > body.rows) {
      setVerticalScrollbar(view, pages.count);
      if (verticalScrollbarVisible()) {
        const { start, thumb } = geometry.vertical;
        for (let i = 0; i < body.rows; i++) drawScroll(frame, mapX, body.y + i, i >= start && i < start + thumb ? scrollThumb : scrollTrack, C.canvas);
      }
    }
  } else if (view.error || imageError || pages?.error) {
    label(mainX + 1, body.y + Math.floor(body.rows / 2), view.error || imageError || pages.error, C.warm, false, body);
  }
  if (maxLeft > 0 && !find && !prompt && !conflict && !menuVisible()) {
    const track = box(doc || pages ? gutter : diffGutter, h - 1, columns, 1);
    const thumb = Math.max(1, Math.min(columns - 1, Math.round(columns * columns / (columns + maxLeft))));
    const travel = columns - thumb;
    const start = Math.round(travel * surface.left / maxLeft);
    geometry.horizontal = { track, thumb, travel, start, surface };
    geometry.horizontalHover = insideRect(track, frame.pointer.x, frame.pointer.y);
    if (geometry.horizontalHover || activity.leftTimer || horizontalDrag?.surface === surface) {
      const drawTrack = (offset, width, fg) => {
        if (width > 0) drawScroll(frame, track.x + offset, track.y, fg, C.canvas, width);
      };
      drawTrack(0, start, scrollTrack);
      drawTrack(start, thumb, scrollThumb);
      drawTrack(start + thumb, travel - start, scrollTrack);
      if (frame.cursor && insideRect(track, frame.cursor.x, frame.cursor.y)) frame.cursor = null;
    }
  }
  if (conflict) {
    frame.cursor = null;
    const panel = box(mainX, body.y, body.columns, Math.min(4, body.rows));
    paint(frame, panel, { bg: C.active });
    label(mainX + 1, panel.y, conflict.snapshot.missing ? 'File deleted on disk' : 'File changed on disk', C.warm, true, panel, C.active);
    if (panel.rows > 1) label(mainX + 1, panel.y + 1, 'Your edits have not been saved.', C.ink, false, panel, C.active);
    if (panel.rows > 2) label(mainX + 1, panel.y + 2, 'C  Keep editing', C.ink, false, panel, C.active);
    if (panel.rows > 3) label(mainX + 1, panel.y + 3, conflict.snapshot.missing ? 'O  Recreate file' : 'R  Discard edits & reload    O  Overwrite disk', C.ink, false, panel, C.active);
  }
  if (find || prompt) {
    const title = find ? 'Find: ' : 'Go to line: ';
    let status = find?.query ? `  ${matchProgress(find)}` : '';
    const maxWidth = body.columns - 2;
    if (widthOf(title + status) + 5 > maxWidth) status = '';
    const available = Math.max(0, maxWidth - widthOf(title + status) - 3);
    let input = display((find?.query ?? prompt.value).replaceAll('\n', '↵'));
    if (widthOf(input) > available) {
      let suffix = '', width = 1;
      for (const char of [...input].reverse()) {
        width += widthOf(char);
        if (width > available) break;
        suffix = char + suffix;
      }
      input = available ? `…${suffix}` : '';
    }
    const value = title + input;
    const rect = box(body.x + 1, body.y + body.rows, Math.min(maxWidth, widthOf(value + status) + 3), 1);
    paint(frame, rect, { bg: C.header });
    drawPill(frame, rect, C.canvas, C.header);
    label(rect.x + 1, rect.y, value, C.ink, true, rect, C.header);
    const cursor = Math.min(rect.x + rect.columns - 1, rect.x + 1 + widthOf(value));
    if (status) label(cursor, rect.y, status, C.muted, false, rect, C.header);
    frame.cursor = { x: cursor, y: rect.y };
    if (find) geometry.searchBar = rect;
  }
  if (rail) {
    drawCorners(frame, projectPane, C.gap, C.header, C.canvas);
    drawCorners(frame, gitPane, C.gap, C.header, C.canvas);
  }
  drawCorners(frame, mainPane, C.gap, mainHeader, C.canvas);
  if (!conflict && !dividerDrag) {
    const fitPath = (path, name, room, lead) =>
      widthOf(path) <= room ? path : truncate(lead + truncate(display(name), Math.max(0, room - widthOf(lead))), room);
    const pathTip = (tip, value, bg) => {
      paint(frame, tip, { bg: C.chip });
      drawPill(frame, tip, bg, C.chip);
      label(tip.x + 1, tip.y, value, C.ink, false, tip, C.chip);
    };
    const { x: px, y: py } = frame.pointer;
    if (rail) {
      const available = geometry.browseButton.x - left - 3;
      const path = projectRoot();
      const rootLabel = display(projectPathLabel(path, homedir()));
      const value = fitPath(rootLabel, basename(path), available, rootLabel.startsWith('~/') ? '~/…/' : '/…/');
      const tip = box(left, top, Math.max(9, widthOf(value) + 3), 1);
      geometry.rootHover = !rootHoverSuppressed && (overProjectTitle(px, py) || hadRootTooltip && insideRect(tip, px, py));
      const crumbClip = box(left, top, Math.max(geometry.projectTitle.columns, available + 3), 1);
      const crumbs = pathBreadcrumbs(projectBase, crumbClip);
      const last = crumbs.tiles.at(-1)?.rect;
      geometry.projectCrumbBounds = box(left, top, last ? last.x + last.columns + 1 - left : 0, 1);
      geometry.projectCrumbs = crumbs.tiles;
      geometry.projectCrumbsActive = pathModifier() && (overProjectTitle(px, py) || (hadRootTooltip || hadProjectCrumbs) && insideRect(geometry.projectCrumbBounds, px, py));
      if (geometry.projectCrumbsActive) {
        geometry.projectCrumbHover = drawPathBreadcrumbs(frame, geometry.projectCrumbBounds, crumbs, px, py);
      } else if (rootPinned || geometry.rootHover) {
        geometry.rootTooltip = tip;
        pathTip(tip, copiedPath === path ? 'Copied' : value, C.header);
      }
    }
    geometry.viewerHover = !geometry.projectCrumbsActive && overViewerTitle(px, py);
    geometry.viewerCrumbsActive = singleFile && geometry.viewerHover && pathModifier();
    if (singleFile && view.path) {
      const crumbs = pathBreadcrumbs(dirname(join(root, name)), titleClip, '', '/');
      geometry.viewerCrumbs = crumbs.tiles;
      if (geometry.viewerCrumbsActive) {
        geometry.viewerCrumbHover = drawPathBreadcrumbs(frame, titleClip, crumbs, px, py);
        const last = crumbs.tiles.at(-1)?.rect;
        label(last ? last.x + last.columns + 1 : mainX + 2, top, title, C.muted, false, titleClip, mainHeader);
      }
    }
    if (geometry.viewerHover && !geometry.viewerCrumbsActive) {
      const room = titleClip.columns - 3;
      const path = viewerDisplayPath(name);
      const copy = join(root, name);
      const value = fitPath(display(path), title, room, path === title ? '' : singleFile ? '/…/' : '…/');
      const copied = copiedPath === copy;
      const tip = box(mainX, top, Math.min(titleClip.columns, Math.max(copied ? 9 : 0, widthOf(value) + 3)), 1);
      geometry.viewerTooltip = tip;
      pathTip(tip, copied ? 'Copied' : value, mainHeader);
    }
  }
  }
  function drawMenu() {
    if (!menuRows) return;
    const bar = box(left, h - menuRows, right - left, menuRows);
    paint(frame, bar, { bg: C.bar });
    if (frame.cursor?.y >= bar.y) frame.cursor = null;
    geometry.menuBar = bar;
    geometry.menu = [];
    menuLayout.forEach((blocks, row) => {
      const y = bar.y + row;
      for (const { x: offset, width, keyWidth, shortcut, description, active, action, status } of blocks) {
        const x = bar.x + offset;
        if (status) { label(x, y, status, C.warm, false, bar, C.bar); continue; }
        const [bg, fg] = toggleColors(active);
        const arrows = shortcut === '✥' && frame.graphics;
        chip(box(x, y, keyWidth, 1), arrows ? ' ' : shortcut, bg, fg, C.bar);
        if (arrows) drawFourWayIcon(frame, x + Math.floor((keyWidth - 2) / 2), y, bg, fg);
        if (description) label(x + keyWidth + 1, y, description, C.ink, false, bar, C.bar);
        if (action) geometry.menu.push({ rect: box(x, y, width, 1), action });
      }
    });
  }
}

function layoutPrefix(width, height, projectVisible) {
  if (!menuVisible()) return [];
  const controls = ctrlHeld && !prefixMode;
  const items = controls ? [['Ctrl+B', 'Prefix', '', togglePrefix], ['Ctrl+D', 'Quit', '', requestQuit]] : prefixItems(projectVisible);
  const rows = [[]];
  const gap = 1;
  let x = 1;
  const add = (block, separation = gap) => {
    if (x + block.width > width && rows.at(-1).length) {
      if (rows.length >= height - 3) return;
      rows.push([]);
      x = 1;
    }
    rows.at(-1).push({ ...block, width: Math.min(block.width, width - x), x });
    x += block.width + separation;
  };
  if (prefixMode) add({ shortcut: 'PREFIX', keyWidth: 10, width: 10, active: true });
  for (const [shortcut, description, , action, active] of items) {
    const keyWidth = widthOf(shortcut) + (width < 30 ? 2 : 4);
    add({ shortcut, description, keyWidth, width: keyWidth + 1 + widthOf(description), active, action });
  }
  const searchState = currentSearch();
  const progress = !columnsView && prefixMode && searchState?.query && !deleteArmed ? matchProgress(searchState) : '';
  if (message || progress) {
    if (rows.at(-1).length) x += 2;
    const status = display([message, progress].filter(Boolean).join(' · '));
    if (x + widthOf(status) <= width) add({ status, width: widthOf(status) });
    else for (const word of status.split(' ')) if (word) add({ status: word, width: widthOf(word) }, 1);
  }
  return rows;
}

const wrapping = () => Boolean(wordWrap && !columnsView && view.type === 'editor' && view.doc);
const wrapScrollers = new WeakMap();
function scrollTarget(doc) {
  if (!wrapping() || view.doc !== doc) return doc;
  let surface = wrapScrollers.get(doc);
  if (!surface) {
    surface = {
      doc,
      get left() { return doc.left ?? 0; },
      set left(value) { doc.left = value; },
      get top() { return doc.wrapTop ?? 0; },
      set top(value) { doc.wrapTop = value; },
    };
    wrapScrollers.set(doc, surface);
  }
  return surface;
}
function editorWrapData(doc = view.doc) {
  return wrapLayout(doc, Math.max(1, geometry?.editorColumns ?? 1));
}
function editorLastRow(doc = view.doc) {
  return wrapping() && doc === view.doc ? editorWrapData(doc).rows.length - 1 : layout(doc).lines.length - 1;
}
function editorHit(doc, body, gutter, x, y) {
  if (wrapping() && doc === view.doc) {
    const columns = Math.max(1, geometry?.editorColumns ?? 1);
    const data = wrapLayout(doc, columns);
    const visual = clamp((doc.wrapTop ?? 0) + y - body.y, 0, data.rows.length - 1);
    const segment = data.rows[visual], line = data.lines[segment.line];
    const value = line.slice(segment.start, segment.end);
    const index = indexAt(value, Math.max(0, x - gutter));
    return {
      offset: data.offsets[segment.line] + segment.start + index,
      line: segment.line,
      col: widthOf(display(line.slice(0, segment.start + index))),
      visual, cell: widthOf(display(value.slice(0, index))),
    };
  }
  const { lines, offsets } = layout(doc);
  const line = clamp(doc.top + y - body.y, 0, lines.length - 1);
  const col = Math.max(0, x - gutter + doc.left);
  return { offset: offsets[line] + indexAt(lines[line], col), line, col };
}
function reveal(doc) {
  if (wrapping() && doc === view.doc) {
    if (geometry?.editorColumns && geometry?.body) {
      const columns = Math.max(1, geometry.editorColumns);
      const pos = wrapPosition(doc, columns);
      doc.wrapTop = scroll(pos.row, doc.wrapTop ?? 0, geometry.body.rows);
      delete doc.wrapFromLine;
    }
    doc.left = 0;
    return;
  }
  const { row, col } = layout(doc);
  doc.top = scroll(row, doc.top, geometry?.body.rows ?? 1);
  doc.left = scroll(col, doc.left, geometry?.editorColumns ?? 1);
}
const wheel = wheelMotion(() => app.redraw());
function stopWheelScrollX() { wheel.stop('left'); }
function stopWheel() { wheel.stop(); }
function scrollWithWheelX(target, delta) {
  const browser = target === columnsView;
  wheel.move(target, 'left', delta, () => {
    if (browser) return columnsView === target ? geometry?.columnMaxLeft ?? 0 : -1;
    if (wrapping() && (target === view.doc || target?.doc === view.doc)) return -1;
    return (view.doc ?? view) === target ? geometry?.maxLeft ?? 0 : -1;
  });
}
function scrollWithWheel(surface, delta, lastRow) {
  const column = columnsView?.columns.includes(surface);
  wheel.move(surface, 'top', delta, () => {
    if (!geometry) return -1;
    if (surface === treeWheel || surface === gitWheel) {
      if (!geometry.dividers) return -1;
      return surface === treeWheel ? Math.max(0, files.length - geometry.projectRows) : Math.max(0, geometry.gitList.length - geometry.gitRows);
    }
    if (column) return columnsView?.columns.includes(surface) ? Math.max(0, surface.entries.length - geometry.columnRows) : -1;
    return (view.doc ?? view) === (surface?.doc ?? surface) ? lastRow : -1;
  });
}
function diffHoverRow(x, y) {
  const body = geometry?.body;
  if (!body || view.type !== 'diff' || conflict || y < body.y || y >= body.y + body.rows || x < body.x) return -1;
  const mapWidth = view.patch && view.content.length > body.rows ? 1 : 0;
  if (x >= body.x + body.columns - 1 - mapWidth) return -1;
  return view.content[view.top + y - body.y]?.jump ? y : -1;
}
function dividerGuideRect() {
  const d = activeDivider();
  if (!dividerDrag || !d) return;
  return dividerDrag.axis === 'vertical'
    ? box(d.left + clamp(dividerDrag.value, d.minRail, d.maxRail), d.top, 1, d.height - (geometry.menuRows ?? 0))
    : box(d.horizontal.x, clamp(dividerDrag.value, d.minGitY, d.maxGitY) - 1, d.horizontal.columns, 1);
}
function writeGuide(force = false) {
  if (!graphics) return;
  const output = (force ? guide() : '') + guide(dividerGuideRect(), dividerDrag?.axis, geometry?.cell);
  if (output) process.stdout.write(output);
}
function cancelDividerDrag() {
  if (!dividerDrag) return;
  dividerDrag = undefined;
  writeGuide();
}
function activeDivider() {
  if (dividerDrag?.columnSplit) return geometry?.columnSplit;
  return dividerDrag?.column ? geometry?.columnDividers?.find(d => d.column === dividerDrag.column) : geometry?.dividers;
}
function handleDividerMouse(mouse) {
  const { x, y, action, button } = mouse;
  const d = dividerDrag ? activeDivider() : geometry?.dividers ?? (insideRect(geometry?.columnSplit?.vertical, x, y) ? geometry.columnSplit : geometry?.columnDividers?.find(d => insideRect(d.vertical, x, y)));
  if (!d) { if (dividerDrag) cancelDividerDrag(); return; }
  if (dividerDrag) {
    const { axis, offset } = dividerDrag;
    if (action !== 'drag' && action !== 'release') return false;
    const value = axis === 'vertical'
      ? clamp(x - d.left - offset, d.minRail, d.maxRail)
      : clamp(y + 1, d.minGitY, d.maxGitY);
    if (value !== dividerDrag.value) dividerClick = undefined;
    if (action === 'drag') {
      if (value === dividerDrag.value) return false;
      dividerDrag.value = value;
      writeGuide();
      return !graphics;
    }
    cancelDividerDrag();
    if (value === (axis === 'vertical' ? d.rail : d.gitY)) return !graphics;
    if (d.columnSplit) {
      columnsView.splitWidth = value;
      columnsView.alignSplit = true;
    } else if (d.column) {
      d.column.width = value;
      columnsView.reveal = true;
    } else if (axis === 'vertical') railRatio = value / d.width;
    else projectRatio = (value - d.top) / d.height;
    return true;
  }
  if (action !== 'press' || button !== 'left' || conflict || insideRect(geometry.menuBar, x, y)) return;
  const inside = rect => x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
  if ((d.column || d.columnSplit) && inside(d.vertical)) {
    const target = d.column ?? columnsView;
    const now = Date.now();
    if (dividerClick?.target === target && now - dividerClick.at < 400) {
      dividerClick = undefined;
      autoFitColumn(d);
      return true;
    }
    dividerClick = { target, at: now };
  }
  if (inside(d.vertical)) dividerDrag = { axis: 'vertical', offset: x - d.vertical.x, value: d.rail, column: d.column, columnSplit: d.columnSplit };
  else if (d.horizontal && inside(d.horizontal)) dividerDrag = { axis: 'horizontal', value: d.gitY };
  else return;
  stopWheel();
  setTextPointer(false);
  writeGuide();
  return !graphics;
}
function autoFitColumn(divider) {
  const column = divider.column ?? columnsView.columns.at(-1);
  let width = 17;
  for (const entry of column.entries) width = Math.max(width, widthOf(display(entry.name)) + 3);
  if (divider.columnSplit) {
    const previous = divider.columnRail ?? divider.minRail;
    column.width = clamp(width, Math.min(17, divider.maxRail), divider.maxRail);
    columnsView.splitWidth = clamp(divider.rail + column.width - previous, column.width, divider.maxRail);
  } else column.width = clamp(width, divider.minRail, divider.maxRail);
  columnsView.reveal = true;
}
function insideRect(rect, x, y) {
  return Boolean(rect && x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows);
}
function overProjectTitle(x, y) { return insideRect(geometry?.projectTitle, x, y); }
function overViewerTitle(x, y) {
  return !conflict && !dividerDrag && geometry?.viewerTitle?.columns > 3 && insideRect(geometry.viewerTitle, x, y);
}
function viewerDisplayPath(path) {
  if (singleFile || columnsView) return join(root, path);
  return projectBase && inProjectScope({ path }) ? path.slice(projectBase.length + 1) : path;
}
function copyPath(frame, path) {
  clipboard.line = undefined;
  frame.copy(path);
  copiedPath = path;
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => { copiedPath = undefined; app.redraw(); }, 950).unref();
}
let imageDrag;
function imageMouse({ action, button, x, y }) {
  if (imageDrag && (action === 'drag' || action === 'release')) {
    const drag = imageDrag;
    if (action === 'release') imageDrag = undefined;
    if (drag.camera !== view.camera) return false;
    drag.camera.x = drag.left + drag.x - x;
    drag.camera.y = drag.top + drag.y - y;
    if (columnsView && (drag.x !== x || drag.y !== y)) columnsView.previewClick = undefined;
    return true;
  }
  if (action !== 'press') return;
  imageDrag = undefined;
  if (!view.camera || button !== 'left' || !insideRect(geometry?.body, x, y) || dividerDrag || conflict || !geometry.imageButtons) return;
  const camera = view.camera;
  const control = geometry.imageButtons.find(([, , rect]) => insideRect(rect, x, y));
  if (control) {
    const zoom = control[1], factor = zoom / camera.zoom;
    camera.x = zoom === 1 ? 0 : camera.x * factor;
    camera.y = zoom === 1 ? 0 : camera.y * factor;
    camera.zoom = zoom;
    if (columnsView) columnsView.previewClick = undefined;
    return true;
  }
  if (camera.zoom > 1) imageDrag = { camera, x, y, left: camera.x, top: camera.y };
}
function click(mouse, frame) {
  if (!geometry) return false;
  if (prompt && mouse.action === 'press') { prompt = undefined; app.redraw(); return true; }
  const divider = handleDividerMouse(mouse);
  if (divider !== undefined) return divider;
  const { projectPane, gitPane, mainPane, projectRows, gitRows, body, gutter } = geometry;
  const { x, y, action } = mouse;
  const inside = rect => insideRect(rect, x, y);
  const vertical = geometry.vertical;
  if (action === 'release' && verticalDrag) { verticalDrag = undefined; return true; }
  if (action === 'press' && mouse.button === 'left' && !conflict && !inside(geometry.menuBar) && inside(vertical?.track)) {
    stopWheel();
    const offset = y - vertical.track.y - vertical.start;
    verticalDrag = { surface: vertical.surface, offset: offset >= 0 && offset < vertical.thumb ? offset : Math.floor(vertical.thumb / 2) };
  }
  if (verticalDrag && vertical?.surface === verticalDrag.surface && (action === 'press' || action === 'drag')) {
    setTextPointer(false);
    if (vertical.travel) vertical.surface.top = Math.round(vertical.max * clamp((y - vertical.track.y - verticalDrag.offset) / vertical.travel, 0, 1));
    return true;
  }
  const bar = geometry.horizontal;
  if (action === 'release' && horizontalDrag) { horizontalDrag = undefined; return true; }
  if (action === 'press' && mouse.button === 'left' && inside(bar?.track)) {
    stopWheel();
    const offset = x - bar.track.x - bar.start;
    horizontalDrag = { surface: bar.surface, offset: offset >= 0 && offset < bar.thumb ? offset : Math.floor(bar.thumb / 2) };
  } else if (action !== 'drag' || horizontalDrag?.surface !== bar?.surface) {
    if (action === 'press' || action === 'drag') horizontalDrag = undefined;
  }
  if (horizontalDrag && bar?.surface === horizontalDrag.surface && (action === 'press' || action === 'drag')) {
    setTextPointer(false);
    if (bar.travel) bar.surface.left = Math.round(geometry.maxLeft * clamp((x - bar.track.x - horizontalDrag.offset) / bar.travel, 0, 1));
    return true;
  }
  const overTitle = overProjectTitle(x, y), overTip = inside(geometry.rootTooltip);
  const projectCrumbs = !conflict && pathModifier() && (overTitle || (overTip || geometry.projectCrumbsActive) && inside(geometry.projectCrumbBounds));
  const crumb = projectCrumbs && geometry.projectCrumbs.find(tile => inside(tile.rect));
  const viewerCrumbs = singleFile && Boolean(geometry.viewerCrumbs) && overViewerTitle(x, y) && pathModifier();
  const viewerCrumb = viewerCrumbs && geometry.viewerCrumbs.find(tile => tile.enabled && inside(tile.rect));
  if (!overTitle && !overTip) rootHoverSuppressed = false;
  updatePointer(x, y);
  if (textDrag && (action === 'drag' || action === 'release')) return handleTextDrag(mouse, body, gutter);
  if (view.pages && !columnsView && !conflict && !prompt && !finding() && (view.selecting || !inside(geometry.menuBar)) &&
      readerMouse(view, mouse, geometry)) {
    focus = 'main';
    stopWheel();
    return true;
  }
  if (action === 'move' || action === 'drag') {
    const hover = (overTitle || overTip) && !conflict && !rootHoverSuppressed;
    return Boolean(viewerCrumbs) !== Boolean(geometry.viewerCrumbsActive) ||
      (viewerCrumb ? viewerCrumb.path : undefined) !== geometry.viewerCrumbHover ||
      Boolean(projectCrumbs) !== Boolean(geometry.projectCrumbsActive) ||
      (crumb ? crumb.path : undefined) !== geometry.projectCrumbHover ||
      inside(geometry.horizontal?.track) !== Boolean(geometry.horizontalHover) ||
      (!conflict && inside(geometry.verticalTrack)) !== Boolean(geometry.verticalHover) ||
      hover !== Boolean(geometry.rootHover) || overViewerTitle(x, y) !== Boolean(geometry.viewerHover) || diffHoverRow(x, y) !== (geometry.hoveredDiffRow ?? -1);
  }
  if (action === 'press' && mouse.button === 'left') {
    if (projectCrumbs) { if (crumb) changeProjectRoot(crumb.path); return true; }
    if (overTip && !conflict) { copyPath(frame, projectRoot()); return true; }
    if (viewerCrumbs) {
      if (viewerCrumb) enterProject(resolve('/', viewerCrumb.path));
      return true;
    }
    if (overViewerTitle(x, y) && (inside(geometry.viewerTooltip) || inside(geometry.viewerName))) {
      const path = join(root, view.path);
      if (!columnsView && !singleFile && inProjectScope(view)) {
        stopWheel();
        treeScrolled = false;
        if (!showHidden && viewerDisplayPath(view.path).split('/').some(part => part.startsWith('.'))) toggleHidden();
        alignTree(view.path);
      }
      copyPath(frame, path);
      return true;
    }
    if (overTitle && !conflict) {
      rootPinned = !rootPinned;
      rootHoverSuppressed = !rootPinned;
      return true;
    }
    if (rootPinned) { rootPinned = false; app.redraw(); }
  }
  if (geometry.menu && inside(geometry.menuBar)) {
    const item = geometry.menu.find(({ rect }) => inside(rect));
    if (action === 'press' && mouse.button === 'left') {
      if (deleteArmed && item?.action !== deleteSelected) { deleteArmed = undefined; message = ''; }
      item?.action(frame);
    }
    return true;
  }
  if (conflict) return true;
  const inProject = inside(projectPane), inGit = inside(gitPane), inMain = inside(mainPane);
  if (!inProject && !inGit && !inMain) return false;
  if (action === 'scroll-left' || action === 'scroll-right') {
    if (!inMain) return false;
    const delta = action === 'scroll-left' ? -5 : 5;
    if (view.type === 'editor') scrollWithWheelX(view.doc, delta);
    else if (view.content || view.pages) scrollWithWheelX(view, delta);
    return false;
  }
  if (action === 'scroll-up' || action === 'scroll-down') {
    const step = action === 'scroll-up' ? -3 : 3;
    if (inProject || inGit) {
      scrollWithWheel(inProject ? treeWheel : gitWheel, step);
      return false;
    }
    if (view.type === 'editor') scrollWithWheel(scrollTarget(view.doc), step, editorLastRow());
    else if (view.pages) scrollWithWheel(view, step, Math.max(0, view.pages.count - 1));
    else if (view.content) scrollWithWheel(view, step, view.content.length - 1);
    return false;
  }
  if (action !== 'press' || mouse.button !== 'left') return false;
  stopWheel();
  message = '';
  if (inProject) {
    if (inside(geometry.browseButton)) { toggleColumns(); return true; }
    focus = 'tree';
    const row = y - projectPane.y - 1;
    if (row >= 0) {
      if (files[treeTop + row]) { blankClick = undefined; treeIndex = treeTop + row; openFile(files[treeIndex]); }
      else clickBlankProject(mouse);
    }
  } else if (inGit) {
    if (inside(geometry.changeFilter)) { toggleChangeFilter(); return true; }
    focus = 'git';
    const row = y - gitPane.y - 1;
    const file = geometry.gitList?.[gitTop + row];
    if (row >= 0 && file) openChange(file, true);
  } else {
    focus = 'main';
    if (geometry.wrapButton && inside(geometry.wrapButton)) { toggleWrap(); return true; }
    if (geometry.zoomButton && inside(geometry.zoomButton)) { toggleZoom(); return true; }
    if (geometry.nextButton && inside(geometry.nextButton)) { openNextChange(); return true; }
    if (columnsView?.file && inside(body)) {
      const previous = columnsView.previewClick;
      const now = Date.now();
      if (previous?.path === columnsView.file.path && previous.x === x && previous.y === y && now - previous.time < 400) openColumnFile();
      else columnsView.previewClick = { path: columnsView.file.path, x, y, time: now };
      return true;
    }
    if (view.type === 'diff' && inside(body)) {
      const line = view.content[view.top + y - body.y];
      if (line?.type === 'fold') {
        if (view.folds.has(line.id)) view.folds.delete(line.id); else view.folds.add(line.id);
        view.content = visiblePatch(view.patch, view.folds);
      } else if (diffHoverRow(x, y) === y) {
        openFile({ path: view.path });
        if (view.pages) view.jump = line.jump - 1;
        if (view.type === 'editor') {
          view.editing = true;
          alignTree(view.path);
          const { doc } = view, { offsets } = layout(doc);
          const row = clamp(line.jump - 1, 0, offsets.length - 1);
          doc.cursor = doc.anchor = offsets[row];
          if (wrapping()) {
            doc.wrapFromLine = Math.max(0, row - Math.floor(body.rows / 3));
            doc.wrapTop = undefined;
          } else doc.top = Math.max(0, row - Math.floor(body.rows / 3));
          doc.left = 0;
        }
      }
      return true;
    }
    if (!columnsView && view.type === 'editor' && y >= body.y && y < body.y + body.rows) {
      const { doc } = view, { offsets } = layout(doc);
      view.editing = true;
      const hit = editorHit(doc, body, gutter, x, y);
      const { line, col, offset } = hit;
      if ((mouseAlt || altHeld) && x >= gutter) {
        multiClick.count = 0;
        doc.cursor = doc.anchor = offset;
        doc.rectangle = { row: line, col, endRow: line, endCol: col };
        textDrag = { view, rectangle: doc.rectangle };
        return true;
      }
      doc.rectangle = undefined;
      const lo = Math.min(doc.anchor, doc.cursor), hi = Math.max(doc.anchor, doc.cursor);
      const linewise = offsets.includes(lo) && (offsets.includes(hi) || hi === doc.value.length);
      const inSelection = lo <= offset && offset < hi || linewise && lo <= offsets[line] && offsets[line] < hi;
      if (inSelection && x >= gutter) textDrag = { view, move: { x, y, offset, line, linewise } };
      else { selectEditorClick(doc, offset, line); textDrag = { view }; }
    }
  }
  return true;
}
function selectEditorClick(doc, offset, line) {
  const now = Date.now();
  multiClick.count = now - multiClick.at < 500 && multiClick.row === line && multiClick.path === view.path ? multiClick.count % 3 + 1 : 1;
  multiClick.at = now;
  multiClick.row = line;
  multiClick.path = view.path;
  if (multiClick.count === 2) selectWord(doc, offset);
  else if (multiClick.count === 3) selectLine(doc, offset);
  else doc.anchor = doc.cursor = offset;
}

function textDropTarget(doc, move, body, gutter, x, y) {
  if (wrapping() && doc === view.doc) {
    const columns = Math.max(1, geometry?.editorColumns ?? 1);
    const data = wrapLayout(doc, columns);
    const position = (doc.wrapTop ?? 0) + y - body.y;
    if (move.linewise && position >= data.rows.length) {
      return { offset: doc.value.length, row: data.rows.length - 1, col: 0, after: true, wrapped: true };
    }
    const visual = clamp(position, 0, data.rows.length - 1);
    const segment = data.rows[visual], line = data.lines[segment.line];
    const value = line.slice(segment.start, segment.end);
    const index = move.linewise ? 0 : indexAt(value, Math.max(0, x - gutter));
    return {
      offset: data.offsets[segment.line] + segment.start + index,
      row: visual,
      line: segment.line,
      col: move.linewise ? 0 : widthOf(display(value.slice(0, index))),
      wrapped: true,
    };
  }
  const { lines, offsets } = layout(doc);
  const position = doc.top + y - body.y;
  if (move.linewise && position >= lines.length) return { offset: doc.value.length, row: lines.length - 1, after: true };
  const row = clamp(position, 0, lines.length - 1);
  const index = move.linewise ? 0 : indexAt(lines[row], Math.max(0, x - gutter + doc.left));
  return { offset: offsets[row] + index, row, col: widthOf(display(lines[row].slice(0, index))) };
}

function drawTextDrop(frame, doc, body, gutter, width) {
  const move = textDrag.move, target = move.target;
  if (!target || target.offset >= Math.min(doc.cursor, doc.anchor) && target.offset <= Math.max(doc.cursor, doc.anchor)) return;
  const y = body.y + target.row - (target.wrapped ? doc.wrapTop ?? 0 : doc.top);
  if (y < body.y || y >= body.y + body.rows) return;
  if (move.linewise) text(frame, gutter, y, (target.after ? '▁' : '▔').repeat(width), { fg: C.mint, bg: C.canvas });
  else text(frame, gutter + clamp(target.wrapped ? target.col : target.col - doc.left, 0, width - 1), y, '▏', { fg: C.mint, bg: C.canvas });
  frame.cursor = null;
}

function handleTextDrag(mouse, body, gutter) {
  const { x, y, action } = mouse, drag = textDrag;
  if (columnsView || view.type !== 'editor' || view !== drag.view) { textDrag = undefined; return true; }
  const { doc } = view;
  if (drag.rectangle && doc.rectangle !== drag.rectangle) { textDrag = undefined; return true; }
  if (action === 'release') {
    textDrag = undefined;
    if (drag.rectangle) {
      const rect = drag.rectangle;
      updateRectangle(doc, rect, body, gutter, x, y);
      if (rect.row === rect.endRow && rect.col === rect.endCol) doc.rectangle = undefined;
      return true;
    }
    if (drag.move?.active && insideRect(body, x, y)) {
      const target = textDropTarget(doc, drag.move, body, gutter, x, y);
      if (moveSelection(doc, target.offset, drag.move.linewise)) {
        multiClick.count = 0;
        message = '';
        reveal(doc);
      }
    } else if (drag.move && !drag.move.active) selectEditorClick(doc, drag.move.offset, drag.move.line);
    return true;
  }
  if (wrapping() && doc === view.doc) {
    const total = editorWrapData(doc).rows.length;
    if (y < body.y) doc.wrapTop = Math.max(0, (doc.wrapTop ?? 0) - 1);
    else if (y >= body.y + body.rows) doc.wrapTop = Math.min((doc.wrapTop ?? 0) + 1, Math.max(0, total - body.rows));
  } else {
    const { lines } = layout(doc);
    if (y < body.y) doc.top = Math.max(0, doc.top - 1);
    else if (y >= body.y + body.rows) doc.top = Math.min(doc.top + 1, Math.max(0, lines.length - body.rows));
  }
  if (drag.move) {
    if (drag.move.x !== x || drag.move.y !== y) drag.move.active = true;
    if (drag.move.active) drag.move.target = textDropTarget(doc, drag.move, body, gutter, x, y);
  } else if (drag.rectangle) updateRectangle(doc, drag.rectangle, body, gutter, x, y);
  else doc.cursor = textDropTarget(doc, {}, body, gutter, x, y).offset;
  return true;
}

function updateRectangle(doc, rectangle, body, gutter, x, y) {
  if (wrapping() && doc === view.doc) {
    const columns = Math.max(1, geometry?.editorColumns ?? 1);
    const data = wrapLayout(doc, columns);
    const visual = clamp((doc.wrapTop ?? 0) + y - body.y, 0, data.rows.length - 1);
    const segment = data.rows[visual], line = data.lines[segment.line];
    const index = indexAt(line.slice(segment.start, segment.end), Math.max(0, x - gutter));
    rectangle.endRow = segment.line;
    rectangle.endCol = widthOf(display(line.slice(0, segment.start + index)));
    doc.anchor = doc.cursor = data.offsets[segment.line] + segment.start + index;
    return;
  }
  const { lines, offsets } = layout(doc);
  rectangle.endRow = clamp(doc.top + y - body.y, 0, lines.length - 1);
  rectangle.endCol = Math.max(0, x - gutter + doc.left);
  doc.anchor = doc.cursor = offsets[rectangle.endRow] + indexAt(lines[rectangle.endRow], rectangle.endCol);
}

function save(doc, approved) {
  try {
    if (dirty(doc)) {
      saveDocument(doc, approved);
      if (singleFile) view.mtime = mtimeOf(stampAt(doc.path));
      else localPaths.add(view.path);
    }
    conflict = undefined;
    message = `Saved ${basename(doc.path)}`;
    if (!singleFile) void refresh();
  } catch (error) {
    conflict = error instanceof SaveConflict ? { doc, snapshot: error.snapshot } : undefined;
    message = approved && conflict ? 'Disk changed again' : conflict ? '' : error.message;
  }
}
function toggleColumns(keepPrefix = false) {
  stopWheel();
  cancelDividerDrag();
  if (!keepPrefix) prefixMode = false;
  if (columnsView) {
    const file = columnsView.file;
    columnsView = undefined;
    if (file) { alignTree(file.path); focus = 'main'; }
    return;
  }
  if (singleFile) return;
  rootPinned = false;
  message = '';
  setTextPointer(false);
  populateColumns(view.path);
}

function toggleHidden() {
  stopWheel();
  showHidden = !showHidden;
  blankClick = undefined;
  treeScrolled = false;
  scanTree();
  if (!columnsView) return;
  const state = columnsView;
  state.click = undefined;
  for (const [index, list] of state.columns.entries()) {
    const path = list.entries[list.selected]?.path;
    list.entries = directoryColumn(list.path).entries;
    list.selected = list.entries.findIndex(entry => entry.path === path);
    if (path && list.selected < 0) {
      state.columns.length = index + 1;
      state.active = Math.min(state.active, index);
      state.file = undefined;
      focus = 'tree';
      break;
    }
  }
  state.reveal = true;
}

function rootColumns(path) {
  stopWheel();
  cancelDividerDrag();
  setTextPointer(false);
  columnsView = { columns: [directoryColumn(path)], active: 0, first: 0 };
  focus = 'tree';
}

function enterProject(directory) {
  const path = relative(directory, join(root, view.path));
  if (!path || path === '..' || path.startsWith('../')) return;
  stopWheel();
  cancelDividerDrag();
  if (view.doc) {
    docs.delete(view.path);
    docs.set(path, view.doc);
  }
  view.path = path;
  root = directory;
  singleFile = false;
  stopStandalone?.();
  updatePointer(-1, -1);
  alignTree(path);
  startProjectTracking();
}

function changeProjectRoot(path) {
  projectBase = path;
  treeIndex = treeTop = gitTop = 0;
  treeScrolled = gitScrolled = false;
  rootPinned = rootHoverSuppressed = false;
  if (view.path && !inProjectScope(view)) {
    diffJob?.abort();
    openID++;
    view = { type: 'empty' };
  }
  scanTree();
  if (columnsView) rootColumns(path);
  else focus = 'tree';
  if (view.path) alignTree(view.path);
  scheduleRefresh();
}

function populateColumns(selectedPath) {
  const base = projectBase;
  rootColumns(base);
  if (selectedPath && selectedPath !== base && (!base || selectedPath.startsWith(base + '/'))) {
    let path = base;
    for (const part of selectedPath.slice(base ? base.length + 1 : 0).split('/')) {
      path = join(path, part);
      const { columns, active } = columnsView;
      const index = columns[active].entries.findIndex(entry => entry.path === path);
      if (index < 0) break;
      selectColumn(active, index);
      if (columns[active + 1] && path !== selectedPath) columnsView.active++;
    }
  }
}

function openColumnFile() {
  toggleColumns();
  if (view.type === 'editor') view.editing = true;
}

function directoryColumn(path) {
  return { path, entries: tree(root, new Set(), path, showHidden), selected: -1, top: 0 };
}

function selectColumn(column, index) {
  const state = columnsView;
  const list = state.columns[column];
  const entry = list.entries[index];
  if (!entry) return;
  state.active = column;
  list.selected = index;
  state.columns.length = column + 1;
  state.file = entry.folder ? undefined : entry;
  focus = 'tree';
  if (entry.folder) { state.columns.push(directoryColumn(entry.path)); setTextPointer(false); }
  else if (view.type === 'diff' || view.type === 'diff-cleared' || view.path !== entry.path) openFile(entry);
  state.reveal = true;
}

const pathModifier = () => ctrlHeld || altHeld || mouseCtrl || mouseAlt;
function pathBreadcrumbs(directory, clip, base = '', origin = root) {
  const absolute = origin === '/';
  const rootName = basename(origin) || origin;
  const rootPath = projectPathLabel(origin, homedir());
  const folders = absolute ? [] : [{ text: rootName, path: '' }];
  let path = '';
  for (const part of directory.split('/').filter(Boolean)) {
    path = join(path, part);
    folders.push({ text: part, path });
  }
  const room = clip.columns - 1;
  let lead = absolute ? '/' : rootPath.slice(0, -rootName.length);
  const length = () => widthOf(display(lead + folders.map(part => part.text).join('/')));
  if (length() > room) lead = '';
  if (length() > room) {
    while (folders.length > 1 && length() + 2 > room) folders.shift();
    if (folders[0]?.path && room >= 4) folders.unshift({ text: '…', path: base, disabled: absolute });
  }
  let x = clip.x + 1 + widthOf(display(lead));
  return {
    lead,
    tiles: folders.map(folder => {
      const width = Math.max(0, Math.min(clip.x + clip.columns - x, widthOf(display(folder.text))));
      const rect = box(x, clip.y, width, 1);
      x += width + 1;
      return { ...folder, rect, enabled: !folder.disabled && (!base || folder.path === base || folder.path.startsWith(base + '/')) };
    }).filter(tile => tile.rect.columns),
  };
}

function drawPathBreadcrumbs(frame, clip, crumbs, x, y) {
  let hovered;
  const label = (x, value, fg, bg, bold = false) => text(frame, x, clip.y,
    truncate(display(value), Math.max(0, clip.x + clip.columns - x)), { fg, bg, bold }, clip);
  paint(frame, clip, { bg: C.header });
  label(clip.x + 1, crumbs.lead, C.muted, C.header);
  for (const tile of crumbs.tiles) {
    const { rect } = tile;
    const active = tile.enabled && insideRect(rect, x, y);
    const bg = active ? C.blueSelection : tile.enabled ? C.active : C.header;
    paint(frame, rect, { bg });
    const fg = tile.enabled ? C.ink : C.muted;
    label(rect.x, tile.text, fg, bg, active);
    label(rect.x + rect.columns, '/', C.muted, C.header);
    if (active) hovered = tile.path;
  }
  return hovered;
}

function drawColumns(frame, pane, { items, rows, min, offsets, maxLeft, viewport, split }) {
  const state = columnsView;
  const { columns, active } = state;
  const close = box(pane.x + pane.columns - 5, pane.y, 4, 1);
  const painted = [], dividers = [];
  Object.assign(geometry, { closeColumns: close, columns: painted, columnRows: rows, columnOffsets: offsets, columnMaxLeft: maxLeft, columnViewport: viewport, columnSingle: items.filter(item => item.offset + item.rail > 0).length === 1, columnDividers: dividers });
  if (split) geometry.columnSplit = {
    ...split, columnSplit: true, rail: pane.columns, left: pane.x, top: pane.y, height: pane.rows,
    columnRail: items.at(-1)?.index === columns.length - 1 ? items.at(-1).rail : undefined,
    vertical: box(pane.x + pane.columns, pane.y, 2, pane.rows),
  };
  const label = (x, y, value, clip, fg = C.ink, bg = C.canvas, bold = false) => {
    text(frame, x, y, truncate(display(value), Math.max(0, clip.x + clip.columns - x)), { fg, bg, bold }, clip);
  };
  paint(frame, pane, { bg: C.canvas });
  paint(frame, box(1, 1, pane.columns, 1), { bg: C.header });
  const path = join(root, state.file?.path ?? columns.at(-1).path);
  const pathLabel = display(projectPathLabel(path, homedir()));
  const clip = geometry.columnsTitle = box(pane.x, pane.y, close.x - pane.x - 1, 1);
  geometry.columnsTitlePath = path;
  const directory = state.file ? dirname(state.file.path) : columns.at(-1).path;
  const crumbs = pathBreadcrumbs(directory === '.' ? '' : directory, clip, projectBase);
  geometry.columnsCrumbs = crumbs.tiles;
  let title = pathLabel;
  if (widthOf(title) >= clip.columns) {
    const parts = pathLabel.split('/');
    const lead = pathLabel.startsWith('~/') ? '~/…/' : '/…/';
    while (parts.length > 1 && widthOf(lead + parts.join('/')) >= clip.columns) parts.shift();
    title = lead + parts.join('/');
  }
  label(pane.x + 1, pane.y, title, clip, C.ink, C.header, true);
  paint(frame, close, { bg: C.ink });
  drawPill(frame, close, C.header, C.ink);
  if (frame.graphics) drawColumnsIcon(frame, close.x + 1, close.y, C.ink, C.header);
  else label(close.x, close.y, 'Cols', close, C.header, C.ink, true);
  for (const { index, offset, rail, maxRail } of items) {
    const x = pane.x + offset;
    const list = columns[index];
    const start = Math.max(pane.x, x), end = Math.min(pane.x + pane.columns, x + rail);
    const rect = box(start, pane.y + 1, end - start, pane.rows - 1 - geometry.menuRows);
    const inner = rect;
    painted.push({ rect, index });
    if (maxRail >= min && x + rail >= pane.x && x + rail <= pane.x + pane.columns) {
      const vertical = box(x + rail, rect.y, Math.min(columnGap, pane.x + pane.columns - x - rail), rect.rows);
      paint(frame, vertical, { bg: C.gap });
      if (maxRail > min && vertical.columns && (!split || x + rail < pane.x + pane.columns)) dividers.push({ vertical, column: list, rail, minRail: min, maxRail, left: x, top: rect.y, height: pane.rows - 1 });
    }
    list.top = clamp(list.top, 0, Math.max(0, list.entries.length - rows));
    if (!list.entries.length) label(x + 1, rect.y, 'No entries', inner, C.muted);
    if (entryDrag?.active && list.path === entryDrag.target) paint(frame, rect, { bg: C.line });
    list.entries.slice(list.top, list.top + rows).forEach((entry, row) => {
      const selected = list.top + row === list.selected;
      const drop = entry.folder && entryDrag?.active && entry.path === entryDrag.target;
      const bg = drop ? C.selection : selected ? index === state.active ? C.chip : C.active : entryDrag?.active && list.path === entryDrag.target ? C.line : C.canvas;
      const y = rect.y + row;
      if (selected || drop) paint(frame, box(start, y, rect.columns, 1), { bg });
      const name = box(start, y, Math.min(end, x + rail - 2) - start, 1);
      if (rename?.column === index && rename.entry.path === entry.path) drawRenameInput(frame, x + 1, y, name, bg);
      else {
        const value = display(entry.name);
        const right = x + rail - 2;
        let at = x + 1, width = widthOf(value), from = 0;
        // Fit to the column itself, then clip the positioned text to the viewport.
        while (width > right - at && from < value.length) {
          const next = clusterEnd(clusterAt(value, from));
          width -= widthOf(value.slice(from, next));
          from = next;
        }
        if (from) at = right - width;
        while (at < start && from < value.length) {
          const next = clusterEnd(clusterAt(value, from));
          at += widthOf(value.slice(from, next));
          from = next;
        }
        if (at < name.x + name.columns && from < value.length) {
          text(frame, at, y, value.slice(from), { fg: C.ink, bg, bold: selected }, name);
        }
      }
      const arrow = x + rail - 2;
      if (!entry.folder && docs.has(entry.path) && dirty(docs.get(entry.path)) && insideRect(inner, x, y)) {
        label(x, y, '•', inner, C.warm, bg, true);
      }
      if (entry.folder && insideRect(inner, arrow, y)) {
        if (frame.graphics) drawFolderChevron(frame, arrow, y, false, bg, C.chevron);
        else label(arrow, y, '>', inner, C.chevron, bg);
      }
    });
  }
  drawCorners(frame, pane, C.gap, C.header, C.canvas);
  if (rename?.error) label(pane.x + 1, pane.y + pane.rows - 1 - (geometry.menuRows ?? 0), rename.error, pane, C.warm);
  const { x, y } = frame.pointer;
  geometry.columnsHover = !rename && !conflict && !dividerDrag && insideRect(clip, x, y);
  geometry.columnsCrumbsActive = geometry.columnsHover && pathModifier();
  if (geometry.columnsCrumbsActive) {
    geometry.columnCrumbHover = drawPathBreadcrumbs(frame, clip, crumbs, x, y);
  } else if (geometry.columnsHover) {
    const room = clip.columns - 3;
    const value = copiedPath === path ? 'Copied' : widthOf(pathLabel) <= room ? pathLabel : `…/${display(basename(path))}`;
    const tip = box(clip.x, clip.y, Math.min(clip.columns, widthOf(value) + 3), 1);
    paint(frame, tip, { bg: C.chip });
    drawPill(frame, tip, C.header, C.chip);
    label(tip.x + 1, tip.y, value, tip, C.ink, C.chip);
  }
}

function drawRenameInput(frame, x, y, clip, bg) {
  const fieldX = Math.max(clip.x, x);
  const room = clip.x + clip.columns - fieldX;
  if (room < 1) return;
  paint(frame, box(fieldX, y, room, 1), { bg });
  const input = display(rename.value);
  const caret = widthOf(display(rename.value.slice(0, rename.cursor)));
  const skip = indexAt(input, Math.max(0, caret - room + 1));
  const hidden = widthOf(input.slice(0, skip));
  const from = Math.max(skip, display(rename.value.slice(0, Math.min(rename.anchor, rename.cursor))).length);
  const to = display(rename.value.slice(0, Math.max(rename.anchor, rename.cursor))).length;
  const draw = (x, value, bg) => text(frame, x, y, truncate(value, Math.max(0, clip.x + clip.columns - x)), { fg: C.ink, bg, bold: true }, clip);
  draw(fieldX, input.slice(skip), bg);
  if (from < to) draw(fieldX + widthOf(input.slice(skip, from)), input.slice(from, to), C.blueSelection);
  frame.cursor = { x: fieldX + clamp(caret - hidden, 0, room - 1), y };
}

function clickBlankProject(mouse, column) {
  const viewState = columnsView;
  const list = column === undefined ? undefined : viewState.columns[column];
  const dir = list?.path ?? projectBase;
  const { x, y } = mouse;
  const now = Date.now(), previous = blankClick;
  blankClick = { viewState, dir, x, y, now };
  if (!previous || previous.viewState !== viewState || previous.dir !== dir || previous.x !== x || previous.y !== y || now - previous.now >= 400) return;
  blankClick = undefined;
  let path;
  for (let suffix = 1; suffix <= 1000; suffix++) {
    path = join(dir, suffix === 1 ? 'file' : `file-${suffix}`);
    try { closeSync(openSync(join(root, path), 'wx')); break; }
    catch (error) {
      path = undefined;
      if (error.code !== 'EEXIST') { message = `Cannot create file: ${error.code ?? error.message}`; return; }
    }
  }
  if (!path) { message = 'No available filename.'; return; }
  scanTree();
  alignTree(path);
  if (list) {
    list.entries = directoryColumn(dir).entries;
    selectColumn(column, list.entries.findIndex(entry => entry.path === path));
  } else openFile(files[treeIndex]);
  startRename();
  scheduleRefresh(path);
}

function startRename() {
  const column = columnsView?.active;
  const list = columnsView?.columns[column];
  const entry = list ? list.entries[list.selected] : files[treeIndex];
  if (!entry) return;
  stopWheel();
  focus = 'tree';
  treeScrolled = false;
  rename = { entry, column, value: entry.name, cursor: entry.name.length - (entry.folder ? 0 : extname(entry.name).length), anchor: 0 };
  if (columnsView) columnsView.reveal = true;
}

function applyRename() {
  const { entry, value, column } = rename;
  if (value === entry.name) { rename = undefined; return; }
  if (!value || value === '.' || value === '..' || /[\/\x00-\x1f\x7f]/.test(value)) {
    rename.error = 'Enter a valid filename.';
    return;
  }
  const path = join(dirname(entry.path), value);
  try { moveEntryOnDisk(entry, path); }
  catch (error) { rename.error = entryError('Rename', error); return; }
  const moved = remapEntry(entry, path);
  const previousViewPath = view.path;
  const viewerPath = moved(previousViewPath);
  rename = undefined;
  scanTree();
  alignTree(path);
  if (column !== undefined) {
    const list = columnsView.columns[column];
    list.entries = directoryColumn(list.path).entries;
    const index = list.entries.findIndex(file => file.path === path);
    if (index >= 0) selectColumn(column, index);
    else {
      list.selected = -1;
      columnsView.file = entry.folder ? undefined : { ...entry, path, name: value };
      if (columnsView.file) openFile(columnsView.file);
    }
  }
  if (viewerPath !== previousViewPath && view.path === previousViewPath) openFile({ path: viewerPath });
  scheduleRefresh(entry.path);
  scheduleRefresh(path);
}

function entryError(action, error) {
  return error.code === 'EEXIST' ? 'An entry with that name already exists.' : `${action} failed: ${error.code ?? error.message}`;
}

function moveEntryOnDisk(entry, path) {
  const old = join(root, entry.path), next = join(root, path);
  if (!lstatSync(dirname(next)).isDirectory()) throw Error('Destination is not a directory.');
  const source = lstatSync(old);
  if (entry.folder ? !source.isDirectory() : !source.isFile()) throw Error('The selected entry changed on disk.');
  if (entry.folder) {
    // Reserve the name before moving the folder; never replace an existing entry.
    mkdirSync(next, { mode: 0o700 });
    const reserved = lstatSync(next);
    try { renameSync(old, next); }
    catch (error) {
      const current = lstatSync(next, { throwIfNoEntry: false });
      if (current?.ino === reserved.ino && current.dev === reserved.dev) rmdirSync(next);
      throw error;
    }
  } else {
    linkSync(old, next);
    try { unlinkSync(old); }
    catch (error) { unlinkSync(next); throw error; }
  }
}

function withinEntry(entry, path) {
  return path === entry.path || Boolean(entry.folder && path?.startsWith(entry.path + '/'));
}

function quietMovePath(move, path, stamp) {
  if (!stamp) return withinEntry(move.entry, path);
  if (!withinEntry({ path: move.path, folder: move.entry.folder }, path)) return false;
  return move.entry.folder ? Number(stamp.split(':')[2]) <= move.at : stamp === move.stamp;
}

function remapEntry(entry, path) {
  let stamp;
  if (!entry.folder) {
    try { stamp = stampAt(join(root, path)); } catch { /* The destination changed again. */ }
  }
  if (isGit) {
    const at = Date.now();
    internalGitMoves.push({ entry, path, stamp, at, expires: at + 2000 });
  }
  localChanges.relocate(entry.path, path, entry.folder, stamp);
  const moved = name => withinEntry(entry, name) ? path + name.slice(entry.path.length) : name;
  for (const [name, doc] of [...docs]) if (moved(name) !== name) {
    docs.delete(name);
    doc.path = join(root, moved(name));
    docs.set(moved(name), doc);
  }
  for (const [name, position] of [...positions]) if (moved(name) !== name) {
    positions.delete(name);
    positions.set(moved(name), position);
  }
  for (const name of [...expanded]) if (moved(name) !== name) {
    expanded.delete(name);
    expanded.add(moved(name));
  }
  return moved;
}

function selectedProjectEntry(projectVisible = Boolean(geometry?.projectPane.columns)) {
  if (columnsView) {
    const list = columnsView.columns[columnsView.active];
    return list.entries[list.selected];
  }
  if (!columnsView && focus === 'tree' && projectVisible) return files[treeIndex];
}

function deleteSelected() {
  const entry = selectedProjectEntry();
  if (!entry || !prefixMode) return;
  const target = join(root, entry.path);
  try {
    const stat = lstatSync(target);
    if (entry.folder ? !stat.isDirectory() : !stat.isFile()) throw Error('The selected entry changed on disk.');
    const armed = deleteArmed;
    if (armed?.path !== entry.path || armed.ino !== stat.ino || armed.dev !== stat.dev) {
      deleteArmed = { path: entry.path, ino: stat.ino, dev: stat.dev };
      message = `Press D again to permanently delete ${entry.name}`;
      return;
    }
    deleteArmed = undefined;
    if ([...docs].some(([name, doc]) => withinEntry(entry, name) && dirty(doc))) throw Error('Save unsaved edits before deleting.');
    rmSync(target, { recursive: entry.folder });
    for (const map of [docs, positions, pulse]) for (const name of map.keys()) if (withinEntry(entry, name)) map.delete(name);
    for (const name of expanded) if (withinEntry(entry, name)) expanded.delete(name);
    if (withinEntry(entry, view.path)) {
      diffJob?.abort();
      openID++;
      view = { type: 'empty' };
    }
    scanTree();
    if (columnsView) populateColumns(dirname(entry.path));
    if (dirname(entry.path) !== '.') alignTree(dirname(entry.path));
    scheduleRefresh(entry.path);
    message = `Deleted ${entry.name}`;
  } catch (error) {
    deleteArmed = undefined;
    message = entryError('Delete', error);
  }
}

function projectHit(x, y) {
  if (columnsView) {
    const hit = geometry?.columns?.find(({ rect }) => insideRect(rect, x, y));
    if (!hit) return;
    const list = columnsView.columns[hit.index];
    return { entry: list.entries[list.top + y - hit.rect.y], directory: list.path };
  }
  if (insideRect(geometry?.projectPane, x, y) && y > geometry.projectPane.y) {
    return { entry: files[treeTop + y - geometry.projectPane.y - 1], directory: projectBase };
  }
}

function dropDirectory(entry, x, y) {
  const hit = projectHit(x, y);
  if (!hit) return;
  const dir = hit.entry?.folder ? hit.entry.path : hit.entry ? dirname(hit.entry.path) : hit.directory;
  const normalized = dir === '.' ? '' : dir;
  if (join(normalized, entry.name) !== entry.path && !withinEntry(entry, normalized)) return normalized;
}

function moveDroppedEntry(entry, directory) {
  const path = join(directory, entry.name);
  try { moveEntryOnDisk(entry, path); }
  catch (error) { fileNotice = entryError('Move', error); return; }
  const moved = remapEntry(entry, path);
  const oldViewPath = view.path, nextViewPath = moved(oldViewPath);
  scanTree();
  if (columnsView) {
    const state = columnsView;
    const parents = new Set([dirname(entry.path), dirname(path)].map(dir => dir === '.' ? '' : dir));
    const removed = state.columns.findIndex(list => moved(list.path) !== list.path);
    if (removed >= 0) state.columns.length = removed;
    for (const list of state.columns) if (parents.has(list.path)) {
      const selectedPath = list.entries[list.selected]?.path;
      list.entries = directoryColumn(list.path).entries;
      list.selected = list.entries.findIndex(item => item.path === selectedPath);
    }
    state.active = Math.min(state.active, state.columns.length - 1);
    if (state.file && withinEntry(entry, state.file.path)) {
      state.file = undefined;
      state.scrollWidth = undefined;
      view = { type: 'empty' };
    }
  } else if (nextViewPath !== oldViewPath) {
    if (view.type === 'diff' || view.type === 'diff-cleared') {
      diffJob?.abort();
      openID++;
      view = { type: 'empty' };
    } else view.path = nextViewPath;
  }
  focus = 'tree';
  scheduleRefresh(entry.path);
  scheduleRefresh(path);
}

function handleEntryDrag(mouse, frame) {
  const { action, button, x, y } = mouse;
  if (action === 'press') {
    entryDrag = undefined;
    if (button !== 'left' || conflict || prompt || finding() || dividerDrag || insideRect(geometry?.menuBar, x, y)) return;
    const hit = projectHit(x, y);
    if (!hit?.entry) return;
    stopWheel();
    if (prefixMode) togglePrefix();
    entryDrag = { entry: hit.entry, press: mouse };
    return true;
  }
  if (!entryDrag) return;
  const drag = entryDrag;
  if (action === 'drag') {
    if (!drag.active && x === drag.press.x && y === drag.press.y) return true;
    if (!drag.active) { stopWheel(); setTextPointer(false); drag.active = true; }
    drag.target = dropDirectory(drag.entry, x, y);
    return true;
  }
  if (action === 'release') {
    entryDrag = undefined;
    if (drag.active) {
      const target = dropDirectory(drag.entry, x, y);
      if (target !== undefined) moveDroppedEntry(drag.entry, target);
      return true;
    }
    if (!geometry) return true;
    return columnsView ? columnsKey({ mouse: drag.press }) : click(drag.press, frame);
  }
}

function renameKey(key) {
  if (key.mouse || key.event === 'release') return true;
  const { name, base, ctrl, shift, alt } = key;
  if (name === 'escape') { rename = undefined; return true; }
  if (name === 'enter' || name === 'newline') { applyRename(); return true; }
  const { value, cursor, anchor } = rename;
  const from = Math.min(cursor, anchor), to = Math.max(cursor, anchor);
  const points = [0];
  while (points.at(-1) < value.length) points.push(clusterEnd(clusterAt(value, points.at(-1))));
  const prior = points[lowerBound(points, cursor) - 1] ?? 0;
  const next = points[lowerBound(points, cursor + 1)] ?? value.length;
  if (ctrl && base === 'a') { rename.anchor = 0; rename.cursor = value.length; }
  else if (!ctrl && !alt && ['left', 'right', 'home', 'end'].includes(name)) {
    rename.cursor = name === 'home' ? 0 : name === 'end' ? value.length : name === 'left' ? !shift && from !== to ? from : prior : !shift && from !== to ? to : next;
    if (!shift) rename.anchor = rename.cursor;
  } else if (!ctrl && !alt) {
    let a = from, b = to, input;
    if (name === 'backspace') { if (a === b) a = prior; input = ''; }
    else if (name === 'delete') { if (a === b) b = next; input = ''; }
    else if (name === 'char' || name === 'paste' || name === 'space') input = key.text ?? '';
    if (input !== undefined && !/[\/\x00-\x1f\x7f]/.test(input)) {
      rename.value = value.slice(0, a) + input + value.slice(b);
      rename.anchor = rename.cursor = a + input.length;
      rename.error = undefined;
    }
  }
  return true;
}

const typeSelectTimeout = 1000;
const typeSelectText = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();

function typeSelectColumn(state, list, key) {
  const now = Date.now();
  const previous = state.typeSelect;
  const query = previous?.list === list && now - previous.time < typeSelectTimeout ? previous.query : '';
  const tab = key.name === 'tab';
  if (!tab && (key.name !== 'char' || !key.text || key.base === 'space' && !query)) return false;
  if (tab && !query) return false;
  const prefix = tab ? query : query + typeSelectText(key.text);
  state.typeSelect = { list, query: prefix, time: now };
  if (!prefix) return true;
  const entries = list.entries;
  const step = tab && key.shift ? -1 : 1;
  for (let i = 0; i < entries.length; i++) {
    const index = tab ? (list.selected + step * (i + 1) + entries.length) % entries.length : i;
    if (typeSelectText(entries[index].name).startsWith(prefix)) {
      if (index !== list.selected) selectColumn(state.active, index);
      break;
    }
  }
  return true;
}

function columnsKey(key) {
  const state = columnsView;
  if (key.mouse) {
    const { x, y, action, button } = key.mouse;
    const left = action === 'press' && button === 'left';
    if (left && insideRect(geometry?.closeColumns, x, y)) { toggleColumns(); return true; }
    if (action === 'scroll-left' || action === 'scroll-right') {
      const direction = action === 'scroll-left' ? -1 : 1;
      if (!geometry?.columnOffsets) return false;
      if (geometry.columnSingle) {
        stopWheelScrollX();
        state.scrollWidth = undefined;
        state.first = clamp(state.first + direction, 0, state.columns.length - 1);
      } else if (geometry.columnMaxLeft > 0) {
        if (state.scrollWidth === undefined) {
          state.left = geometry.columnOffsets[state.first];
          state.scrollWidth = geometry.columnViewport;
        }
        scrollWithWheelX(state, direction * 5);
        return false;
      }
      return true;
    }
    const hit = geometry?.columns?.find(({ rect }) => insideRect(rect, x, y));
    const list = hit && state.columns[hit.index];
    if (!list) return false;
    if (action === 'scroll-up' || action === 'scroll-down') {
      scrollWithWheel(list, action === 'scroll-up' ? -3 : 3, Math.max(0, list.entries.length - geometry.columnRows));
      return false;
    }
    if (left) {
      state.typeSelect = undefined;
      const index = list.top + y - hit.rect.y;
      if (!list.entries[index]) {
        state.active = hit.index;
        state.click = undefined;
        focus = 'tree';
        clickBlankProject(key.mouse, hit.index);
        return true;
      }
      blankClick = undefined;
      const entry = list.entries[index], now = Date.now(), previous = state.click;
      const count = previous?.path === entry.path && now - previous.time < 400 ? previous.count + 1 : 1;
      if (entry.folder && count === 3) changeProjectRoot(entry.path);
      else if (!entry.folder && count === 2) openColumnFile();
      else {
        selectColumn(hit.index, index);
        state.click = { path: entry.path, count, time: now };
      }
      return true;
    }
    return false;
  }
  const { name, ctrl, base } = key;
  if (ctrl && base === 'd') { if (key.event !== 'repeat') requestQuit(); return true; }
  if (key.event === 'release') return false;
  quitArmed = false;
  message = '';
  if (name === 'escape') { toggleColumns(); return true; }
  const { active, columns } = state;
  const list = columns[active];
  if (!prefixMode && !key.ctrl && !key.alt && typeSelectColumn(state, list, key)) return true;
  state.typeSelect = undefined;
  if (name === 'left' && active > 0) {
    state.active--; state.first = Math.min(state.first, state.active); state.reveal = true;
  } else if (name === 'enter' || name === 'newline') {
    startRename();
  } else if (name === 'right' || name === 'space' || base === 'space') {
    if (columns[active + 1]) {
      state.active++;
      if (columns[state.active].entries.length) selectColumn(state.active, 0);
      else state.reveal = true;
    } else if (state.file && name !== 'right') openColumnFile();
  } else if (['up', 'down', 'pageup', 'pagedown', 'home', 'end'].includes(name)) {
    const page = geometry?.columnRows ?? 1;
    const next = { up: list.selected - 1, down: list.selected + 1, pageup: list.selected - page, pagedown: list.selected + page, home: 0, end: list.entries.length - 1 };
    selectColumn(active, clamp(next[name], 0, list.entries.length - 1));
  } else return false;
  return true;
}

function toggleChangeFilter() {
  stopWheel();
  filterReads = filterReads ? undefined : new Set();
}
function toggleZoom() {
  if (columnsView) return;
  cancelDividerDrag();
  zoomed = !zoomed;
  if (zoomed) focus = 'main';
}
function toggleWrap() {
  if (columnsView || view.type !== 'editor' || !view.doc) return;
  const { doc } = view;
  stopWheel();
  horizontalDrag = undefined;
  wordWrap = !wordWrap;
  if (wordWrap) {
    doc.left = 0;
    doc.wrapFromLine = doc.top;
    doc.wrapTop = undefined;
  } else {
    if (doc.wrapTop !== undefined && geometry?.editorColumns) {
      const data = wrapLayout(doc, Math.max(1, geometry.editorColumns));
      doc.top = data.rows[clamp(doc.wrapTop, 0, data.rows.length - 1)]?.line ?? doc.top;
    }
    doc.wrapTop = undefined;
    delete doc.wrapFromLine;
    doc.left = 0;
    for (const cached of docs.values()) { delete cached.wrapTop; delete cached.wrapFromLine; }
  }
}
function togglePrefix() {
  cancelDividerDrag();
  prefixMode = !prefixMode;
  if (deleteArmed) { deleteArmed = undefined; message = ''; }
  quitArmed = false;
}
function requestQuit() {
  if (!quitArmed && [...docs.values()].some(dirty)) { quitArmed = true; message = 'Unsaved edits · press Ctrl+D again to quit'; }
  else app.exit();
}
function applyEditorKey(key, frame) {
  const wrapColumns = wrapping() && geometry?.editorColumns ? geometry.editorColumns : undefined;
  if (!edit(view.doc, key, frame.copy, clipboard, wrapColumns)) return false;
  message = '';
  reveal(view.doc);
  return true;
}
function isDiffLine(line) { return line.type === 'add' || line.type === 'del' || line.type === 'context'; }
function currentSearch() {
  if (!search || view !== search.view) return;
  if (search.doc ? view.doc === search.doc && view.doc.value === search.source : view.content === search.content) return search;
}
function visibleSearch() {
  if (columnsView) return;
  const state = currentSearch();
  if (state?.open || prefixMode) return state;
}
function matchBackground(state, index) {
  if (state.active <= index && index < state.active + state.scan.length) return '#9b5b28';
  for (const group of state.scan.groups) {
    const start = group[lowerBound(group, index + 1) - 1];
    if (index < start + state.scan.length) return '#554627';
  }
}
function finding() { return currentSearch()?.open ? search : undefined; }
function matchCount(state) { return state.scan.groups[0].length + state.scan.groups[1].length; }
function matchProgress(state) {
  if (state.view.pages) return state.active ? 'Line ' + (state.active.row + 1) : state.done ? 'No match' : 'Searching…';
  return `${matchIndex(state) + 1}/${matchCount(state)}${state.done ? '' : '+'}`;
}
function matchIndex(state) {
  const [after, before] = state.scan.groups;
  if (state.active === undefined) return -1;
  return state.active >= state.origin ? lowerBound(after, state.active) : after.length + lowerBound(before, state.active);
}
function showMatch(state, index) {
  state.active = index;
  const { doc } = state;
  if (!doc) {
    const row = lowerBound(state.offsets, index + 1) - 1;
    const rows = geometry?.body.rows ?? 1;
    state.view.top = scroll(row, state.view.top, rows);
    const start = index - state.offsets[row];
    const { text } = state.content[row];
    const col = widthOf(display(text.slice(0, start)));
    const width = widthOf(display(text.slice(start, start + state.scan.length)));
    const columns = geometry?.diffColumns ?? 1;
    state.view.left = scroll(col, state.view.left, columns);
    if (width <= columns) state.view.left = scroll(col + width - 1, state.view.left, columns);
    focus = 'main';
    return;
  }
  doc.rectangle = undefined;
  doc.cursor = doc.anchor = index;
  focus = 'main';
  state.view.editing = true;
  reveal(doc);
  if (wrapping() && doc === view.doc) return;
  const columns = geometry?.editorColumns ?? 1;
  const { row, col } = layout(doc);
  if (menuVisible()) doc.top = scroll(row, doc.top, geometry?.body.rows ?? 1);
  const width = widthOf(display(state.source.slice(index, index + state.scan.length).split('\n', 1)[0]));
  if (width <= columns) doc.left = scroll(col + width - 1, doc.left, columns);
}
function findInPages(state, query, direction, origin) {
  const request = state.request = {};
  state.active = undefined;
  state.done = !query;
  if (!query) return;
  const cancelled = () => currentSearch() !== state || state.request !== request;
  state.timer = setTimeout(async () => {
    try {
      const match = await state.view.pages.find(query, origin, direction || 1, cancelled);
      if (cancelled()) return;
      if (match) {
        state.active = match;
        const col = widthOf(display(match.prefix));
        const surface = state.view;
        surface.widest = Math.max(surface.widest, col + widthOf(display(query)));
        surface.top = scroll(match.row, surface.top, geometry?.body.rows ?? 1);
        surface.left = Math.max(0, col - 6);
        surface.jump = undefined;
        focus = 'main';
      }
    } catch (error) { if (!cancelled()) message = error.message; }
    if (!cancelled()) { state.done = true; app.redraw(); }
  }, direction ? 0 : 80);
}
function runSearch(state, query, direction = 0) {
  clearTimeout(state.timer);
  state.query = query;
  if (state.view.pages) return findInPages(state, query, direction, { row: state.saved.top, col: 0 });
  state.origin = direction > 0 && state.doc ? Math.min(state.source.length, state.cursor + 1) : state.cursor;
  state.scan = literalSearch(state.source, query, state.origin);
  state.done = !query;
  state.active = undefined;
  if (!query) return;
  const batch = () => {
    if (currentSearch() !== state) return;
    state.done = state.scan.batch();
    const [after, before] = state.scan.groups;
    if (direction < 0 && state.done) {
      const index = before.at(-1) ?? after.at(-1);
      if (index !== undefined) showMatch(state, index);
    } else if (direction >= 0 && state.active === undefined) {
      const index = after[0] ?? before[0];
      if (index !== undefined) showMatch(state, index);
    }
    if (!state.done) state.timer = setTimeout(batch, 0);
    app.redraw();
  };
  batch();
}
function openFind() {
  const { doc } = view;
  if (!doc || !doc.rectangle && doc.cursor === doc.anchor) return startSearch(lastQuery);
  let start, end;
  if (doc.rectangle) {
    const { lines, offsets } = layout(doc);
    const row = Math.min(doc.rectangle.row, doc.rectangle.endRow);
    [start, end] = rectangleRange(doc.rectangle, lines[row], row, offsets[row]);
  } else {
    start = Math.min(doc.cursor, doc.anchor);
    const newline = doc.value.indexOf('\n', start);
    end = Math.min(Math.max(doc.cursor, doc.anchor), newline < 0 ? doc.value.length : newline);
  }
  const query = Array.from(doc.value.slice(start, Math.min(end, start + 2048))).slice(0, 1024).join('');
  startSearch(query, true, 0, start);
}
function startSearch(query = '', open = true, direction = 0, origin) {
  stopWheel();
  clearTimeout(search?.timer);
  message = '';
  const { doc } = view;
  const surface = doc ?? view;
  const saved = { top: surface.top, left: surface.left };
  let source, offsets, content;
  if (doc) {
    Object.assign(saved, { cursor: doc.cursor, anchor: doc.anchor, wrapTop: doc.wrapTop, wrapFromLine: doc.wrapFromLine });
    source = doc.value;
  } else if (!view.pages) {
    content = view.content;
    if (view.searchIndex?.content !== content) {
      const offsets = [];
      let next = 0;
      const source = content.map(line => {
        offsets.push(next);
        const text = isDiffLine(line) ? line.text : '';
        next += text.length + 1;
        return text;
      }).join('\n');
      view.searchIndex = { content, offsets, source };
    }
    ({ offsets, source } = view.searchIndex);
  }
  search = { view, doc, surface, content, offsets, source, open, saved, cursor: origin ?? saved.cursor ?? offsets?.[saved.top] ?? 0, editing: view.editing, focus };
  if (prefixMode && open) togglePrefix();
  runSearch(search, query, direction);
}
function closeSearch(confirm) {
  if (confirm && search.query) {
    lastQuery = search.query;
    search.open = false;
    if (!prefixMode) togglePrefix();
  } else {
    clearTimeout(search.timer);
    Object.assign(search.surface, search.saved);
    search.view.editing = search.editing;
    focus = search.focus;
    search = undefined;
    if (confirm) {
      lastQuery = '';
      if (!prefixMode) togglePrefix();
    }
  }
}
function stepSearch(direction) {
  const state = currentSearch();
  stopWheel();
  if (!state || state.query !== lastQuery) { startSearch(lastQuery, false, direction); return; }
  if (state.view.pages) {
    if (!state.done) return;
    const origin = state.active ? { row: state.active.row, col: state.active.col + Number(direction > 0) } : { row: view.top, col: 0 };
    return findInPages(state, lastQuery, direction, origin);
  }
  const [after, before] = state.scan.groups;
  const groups = [before, after];
  let next;
  const cursor = state.doc?.cursor ?? state.active ?? state.cursor - 1;
  if (direction > 0) {
    for (const group of groups) {
      next = group[lowerBound(group, cursor + 1)];
      if (next !== undefined) break;
    }
    if (next === undefined && state.done) next = before[0] ?? after[0];
  } else {
    for (const group of groups.reverse()) {
      next = group[lowerBound(group, cursor) - 1];
      if (next !== undefined) break;
    }
    if (next === undefined && state.done) next = after.at(-1) ?? before.at(-1);
  }
  if (next !== undefined) showMatch(state, next);
}
function searchKey(key) {
  const { name, ctrl, alt, text: input } = key;
  if (name === 'escape' || ctrl && key.base === 'b') closeSearch(false);
  else if (name === 'enter' || name === 'newline') {
    if (search.done || search.active !== undefined) closeSearch(true);
  } else {
    let query = search.query;
    if (ctrl && key.base === 'u') query = '';
    else if (name === 'backspace') query = [...query].slice(0, -1).join('');
    else if (!ctrl && !alt && (name === 'char' || name === 'paste')) query += (input ?? '').split(/[\r\n]/, 1)[0].replace(/[\x00-\x1f\x7f]/g, '');
    if (query !== search.query) {
      Object.assign(search.surface, search.saved);
      search.view.editing = search.editing;
      focus = search.focus;
      runSearch(search, Array.from(query).slice(0, 1024).join(''));
    }
  }
  return true;
}
function copyEditorText(frame) {
  if (view.pages && !columnsView) {
    const target = view;
    const [a, b] = view.range ? orderedRange(view.range) : [{ row: view.top, col: 0 }];
    if (!b || a.row === b.row && a.col === b.col) {
      const line = target.pages.line(a.row);
      if (line !== undefined) frame.copy(line + '\n');
    } else {
      target.pages.copy(a, b).then(value => {
        if (view === target) frame.copy(value);
      }).catch(error => { if (view === target) { message = error.message; app.redraw(); } });
    }
    return;
  }
  if (!columnsView && view.type === 'editor') edit(view.doc, { base: 'c', ctrl: true }, frame.copy, clipboard);
}
function editorClipboardCommand(base, frame) {
  if (base === 'c') copyEditorText(frame);
  else applyEditorKey({ base, ctrl: true }, frame);
  if (prefixMode) togglePrefix();
}
function prefixItems(projectVisible = Boolean(geometry?.projectPane.columns)) {
  if (conflict) return [];
  const items = singleFile ? [] : [
    ['P', 'Columns', 'p', () => toggleColumns(true), Boolean(columnsView)],
    ['.', 'Hidden', '.', toggleHidden, showHidden],
  ];
  if (columnsView) return [
    ...items,
    ...(selectedProjectEntry() ? [['D', 'Delete', 'd', deleteSelected, Boolean(deleteArmed)]] : []),
    [graphics ? '✥' : '←→↑↓', 'Select', ''],
    ['Space', 'Open', '', () => columnsKey({ name: 'space' })],
    ['Enter', 'Rename', '', startRename],
  ];
  if (!singleFile) items.push(['F', 'Filter', 'f', toggleChangeFilter, Boolean(filterReads)],
    ['M', 'Zoom', 'm', toggleZoom, zoomed]);
  if (!columnsView && view.type === 'editor' && view.doc) {
    items.push(['W', 'Wrap', 'w', toggleWrap, wordWrap]);
  }
  if (!columnsView && view.type === 'editor') {
    items.push(['S', 'Save', 's', () => save(view.doc)]);
    if (view.doc.undo.length) items.push(['Z', 'Undo', 'z', frame => applyEditorKey({ name: 'char', base: 'z', ctrl: true }, frame)]);
  }
  if (view.pages) items.push(['C', 'Copy', 'c', frame => editorClipboardCommand('c', frame)]);
  if (view.type === 'editor') items.push(['C', 'Copy', 'c', frame => editorClipboardCommand('c', frame)],
    ['X', 'Cut', 'x', frame => editorClipboardCommand('x', frame)]);
  if (view.type === 'editor' && view.doc.redo.length) items.push(['R', 'Redo', 'r', () => { redo(view.doc); reveal(view.doc); }]);
  if (selectedProjectEntry(projectVisible)) items.push(['D', 'Delete', 'd', deleteSelected, Boolean(deleteArmed)]);
  if (!columnsView && focus === 'tree' && projectVisible && files[treeIndex]) items.push(['Enter', 'Rename', '', startRename]);
  if (nextUnread()) items.push(['U', 'Next unread', 'u', openNextChange]);
  if (view.type === 'editor' || view.pages) items.push(['G', 'Go to line', 'g', () => { prompt = { value: '' }; if (prefixMode) togglePrefix(); }]);
  if (!columnsView && (view.type === 'editor' || view.pages || view.type === 'diff' && view.patch)) {
    items.push(['/', 'Find', '/', openFind]);
    if (lastQuery) {
      items.push(['N', 'Next match', 'n', () => stepSearch(1)]);
      items.push(['Shift+N', 'Previous match', 'N', () => stepSearch(-1)]);
    }
  }
  return items;
}
function runPrefixCommand(command, key, frame) {
  const binding = command?.[2];
  // Match Vim: each terminal repeat event advances once, with no app timer.
  if (key.event !== 'release' && (key.event !== 'repeat' || binding === 'n' || binding === 'N')) command?.[3](frame);
}
function jumpToPrompt() {
  const line = Number(prompt?.value);
  if (line && view.pages) { view.jump = line - 1; return; }
  if (!line || view.type !== 'editor') return;
  view.editing = true;
  const row = gotoLine(view.doc, line);
  if (wrapping()) {
    view.doc.wrapFromLine = Math.max(0, row - Math.floor((geometry?.body.rows ?? 6) / 3));
    view.doc.wrapTop = undefined;
  } else view.doc.top = Math.max(0, row - Math.floor((geometry?.body.rows ?? 6) / 3));
}

function keys(key, frame) {
  if (rename) return renameKey(key);
  if (!key.mouse && key.ctrl && key.base === 'c') {
    if (!key.alt && !conflict && !prompt && !finding() && (focus === 'main' || prefixMode && prefixChord) &&
        key.event !== 'repeat' && key.event !== 'release') copyEditorText(frame);
    return true;
  }
  if (deleteArmed && (key.mouse?.action === 'press' && !insideRect(geometry?.menuBar, key.mouse.x, key.mouse.y) ||
      !key.mouse && key.event !== 'release' && (key.base !== 'd' || key.ctrl && !prefixChord || key.alt))) {
    deleteArmed = undefined;
    message = '';
  }
  if (key.mouse) {
    mouseCtrl = key.ctrl;
    mouseAlt = key.alt;
    if (key.mouse.action === 'press') fileNotice = undefined;
    const imageHandled = imageMouse(key.mouse);
    if (imageHandled !== undefined) return imageHandled;
    const handled = handleEntryDrag(key.mouse, frame);
    if (handled !== undefined) return handled;
  } else if (key.event !== 'release') {
    fileNotice = undefined;
    if (entryDrag && key.name === 'escape') { entryDrag = undefined; return true; }
    if (textDrag?.move && key.name === 'escape') { textDrag = undefined; return true; }
  }
  if (!key.mouse && !key.ctrl && key.event !== 'release') prefixChord = false;
  if (prefixMode && prefixChord && !key.mouse && key.ctrl && !key.alt && key.base !== 'b') {
    const trigger = key.shift && key.base === 'n' ? 'N' : key.base;
    const command = prefixItems().find(([, , binding]) => binding && binding === trigger);
    if (command) {
      runPrefixCommand(command, key, frame);
      return true;
    }
  }
  if (!key.mouse && prefixMode && key.base === 'd' && !key.ctrl && !key.alt && selectedProjectEntry()) {
    if (key.event !== 'repeat' && key.event !== 'release') deleteSelected();
    return true;
  }
  if (columnsView && !conflict && !prompt && !finding()) {
    if (key.mouse) {
      const { x, y, action } = key.mouse;
      if (insideRect(geometry?.menuBar, x, y)) return click(key.mouse, frame);
      if (prefixMode && action === 'press') togglePrefix();
      const divider = handleDividerMouse(key.mouse);
      if (divider !== undefined) return divider;
      const overTitle = insideRect(geometry?.columnsTitle, x, y);
      const breadcrumbs = overTitle && pathModifier();
      const crumb = breadcrumbs && geometry.columnsCrumbs.find(tile => tile.enabled && insideRect(tile.rect, x, y));
      if (overTitle && action === 'press' && key.mouse.button === 'left') {
        if (crumb) populateColumns(crumb.path);
        else if (!breadcrumbs) copyPath(frame, geometry.columnsTitlePath);
        return true;
      }
      if ((overTitle !== Boolean(geometry?.columnsHover) || breadcrumbs !== Boolean(geometry?.columnsCrumbsActive) ||
          (crumb ? crumb.path : undefined) !== geometry?.columnCrumbHover) && (action === 'move' || action === 'drag')) {
        updatePointer(x, y);
        return true;
      }
      if (columnsView.file && (textDrag || horizontalDrag || verticalDrag || insideRect(geometry?.mainPane, x, y) ||
          action === 'move' && (geometry?.horizontalHover || geometry?.verticalHover))) return click(key.mouse, frame);
      return columnsKey(key);
    }
    if (prefixMode && !key.ctrl && !key.alt && key.base) {
      const command = prefixItems().find(([, , binding]) => binding === key.base);
      if (command) {
        if (key.event !== 'repeat' && key.event !== 'release') command[3](frame);
        return true;
      }
    }
    if (!(key.ctrl && key.base === 'b') && !(prefixMode && key.name === 'escape') &&
        (prefixMode || focus !== 'main' || !columnsView.file || key.name === 'escape' ||
          !key.ctrl && !key.alt && (key.name === 'char' || key.name === 'tab'))) return columnsKey(key);
  }
  if (key.mouse) {
    const { x, y, action } = key.mouse, bar = geometry?.menuBar;
    const insideBar = insideRect(bar, x, y);
    if (finding() && action === 'press') {
      if (insideRect(geometry?.searchBar, x, y)) return true;
      if (!insideRect(geometry?.horizontal?.track, x, y)) closeSearch(false);
    }
    const dismiss = prefixMode && action === 'press' && !insideBar && !insideRect(geometry?.horizontal?.track, x, y);
    if (dismiss) togglePrefix();
    return click(key.mouse, frame) || dismiss;
  }
  const { name, base, ctrl, shift } = key;
  if (finding()) return searchKey(key);
  if (ctrl && !shift && !key.alt && base === 'b') {
    if (key.event !== 'repeat' && key.event !== 'release') { togglePrefix(); prefixChord = prefixMode; }
    return true;
  }
  if (prefixMode && name === 'escape' && !ctrl && !key.alt) { togglePrefix(); return true; }
  if (ctrl && base === 'd') { if (key.event !== 'repeat') requestQuit(); return true; }
  if (conflict) {
    if (!ctrl && !key.alt && name === 'char' && key.alone && base === 'c') { conflict = undefined; message = ''; }
    else if (!ctrl && !key.alt && name === 'char' && key.alone && base === 'o') save(conflict.doc, conflict.snapshot);
    else if (!ctrl && !key.alt && name === 'char' && key.alone && base === 'r' && !conflict.snapshot.missing) {
      try {
        const doc = readDocument(conflict.doc.path);
        docs.set(view.path, doc);
        view.doc = doc;
        conflict = undefined;
        message = `Reloaded ${view.path}`;
      } catch (error) { message = error.message; }
    }
    return true;
  }
  if (prompt) {
    if (name === 'escape' || ctrl || name === 'enter' || name === 'newline') prompt = undefined;
    else if (name === 'backspace' || name === 'delete') { prompt.value = prompt.value.slice(0, -1); jumpToPrompt(); }
    else if (!key.alt && name === 'char' && /^[0-9]$/.test(key.text ?? '')) { prompt.value += key.text; jumpToPrompt(); }
    return true;
  }
  if (columnsView) {
    if ((name === 'space' || base === 'space') && !ctrl && !key.alt && columnsView.file) { openColumnFile(); return true; }
    if (!prefixMode && !ctrl && !key.alt && ['left', 'right', 'up', 'down', 'pageup', 'pagedown'].includes(name) && view.type === 'editor') {
      const { doc } = view;
      if (name === 'left' || name === 'right') doc.left = clamp(doc.left + (name === 'left' ? -4 : 4), 0, geometry?.maxLeft ?? 0);
      else {
        const step = name === 'up' ? -1 : name === 'down' ? 1 : (name === 'pageup' ? -1 : 1) * (geometry?.body.rows ?? 1);
        doc.top = clamp(doc.top + step, 0, Math.max(0, layout(doc).lines.length - (geometry?.body.rows ?? 1)));
      }
    }
    return true;
  }
  if (ctrl && base === 'z' && shift) {
    if (view.type === 'editor' && redo(view.doc)) reveal(view.doc);
    return true;
  }
  // If left unhandled, tui treats Ctrl+Z as a request to suspend the terminal app.
  if (ctrl && base === 'z' && (view.type !== 'editor' || !view.doc.undo.length)) return true;
  stopWheel();
  quitArmed = false;
  if (!columnsView && focus === 'tree' && geometry?.projectPane.columns && !ctrl && !key.alt && (name === 'enter' || name === 'newline')) {
    startRename();
    return true;
  }
  if (ctrl && base === 'n') { if (!columnsView) openNextChange(); return true; }
  if (ctrl && base === 's' && view.type === 'editor') { save(view.doc); return true; }
  if (view.type === 'editor' && focus === 'main' && (ctrl && !key.alt && (base === 'x' && !shift || base === 'k' && shift) || name === 'paste')) {
    if (prefixMode) togglePrefix();
    view.editing = true;
    return applyEditorKey(key, frame);
  }
  if (prefixMode && !ctrl && !key.alt) {
    const trigger = shift && base === 'n' ? 'N' : key.text ?? base;
    const command = prefixItems().find(([, , commandKey]) => commandKey === trigger || (trigger !== 'N' && commandKey === base));
    runPrefixCommand(command, key, frame);
    return true;
  }
  if (view.type === 'editor' && (ctrl && base === 'z' || focus === 'main' && view.editing) && applyEditorKey(key, frame)) return true;
  if (view.type === 'editor' && focus === 'main' && !view.editing && (name === 'left' || name === 'right')) {
    const { doc } = view;
    doc.left = clamp((doc.left ?? 0) + (name === 'left' ? -4 : 4), 0, geometry?.maxLeft ?? 0);
    return true;
  }
  if (view.pages && focus === 'main' && !columnsView) {
    const step = geometry?.body.rows ?? 1;
    const delta = { up: -1, down: 1, pageup: -step, pagedown: step }[name];
    if (delta) { view.jump = undefined; view.top = clamp(view.top + delta, 0, Math.max(0, view.pages.count - 1)); return true; }
    if (name === 'home' || name === 'end') { view.jump = name === 'home' ? 0 : Infinity; return true; }
    if (name === 'left' || name === 'right') { view.left = clamp(view.left + (name === 'left' ? -4 : 4), 0, geometry?.maxLeft ?? 0); return true; }
  }
  if (!columnsView && !ctrl && !key.alt && (name === 'up' || name === 'down')) return browseFiles(name === 'up' ? -1 : 1);
  if (focus === 'tree' && name === 'right') { openFile(files[treeIndex]); return true; }
  if (focus === 'main' && view.content) {
    if (name === 'pageup' || name === 'pagedown') {
      view.top = clamp(view.top + (name === 'pageup' ? -1 : 1) * (geometry?.body.rows ?? 1), 0, view.content.length - 1); return true;
    }
    if (name === 'left' || name === 'right') { view.left = clamp((view.left ?? 0) + (name === 'left' ? -4 : 4), 0, geometry?.maxLeft ?? 0); return true; }
  }
  return false;
}

function setCtrlHeld(held) {
  if (!held) { prefixChord = false; mouseCtrl = false; }
  if (ctrlHeld === held) return;
  ctrlHeld = held;
  if (dividerDrag) writeGuide();
  app?.redraw();
}
function quietOutput(stream) {
  const start = Buffer.from('\x1b[?2026h\x1b[?25l');
  const end = Buffer.from('\x1b[?2026l');
  const clear = Buffer.from('\x1b[0m\x1b[2J');
  const showCursor = Buffer.from('\x1b[?25h\x1b[?2026l');
  let cursorVisible;
  return {
    get columns() { return stream.columns; },
    get rows() { return stream.rows; },
    get isTTY() { return stream.isTTY; },
    on: stream.on.bind(stream),
    off: stream.off.bind(stream),
    write(bytes) {
      if (typeof bytes !== 'string') {
        const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (data.subarray(0, start.length).equals(start)) {
          const visible = data.subarray(-showCursor.length).equals(showCursor);
          const tail = visible ? showCursor : end;
          // An unchanged frame contains only sync markers and cursor visibility.
          if (cursorVisible === visible && data.length === start.length + tail.length && data.subarray(-tail.length).equals(tail)) return;
          cursorVisible = visible;
          if (dividerDrag && graphics && data.subarray(start.length, start.length + clear.length).equals(clear)) {
            stream.write(bytes);
            writeGuide(true);
            return;
          }
        }
      } else if (bytes.includes('\x1b[?1049')) cursorVisible = undefined;
      stream.write(bytes);
    },
  };
}
// tui ignores Super-modified Kitty events. Handle editor shortcuts the terminal forwards.
function superArrow(name, shift) {
  if (view.type !== 'editor' || conflict || columnsView) return;
  const { doc } = view;
  const { lines, offsets, row } = layout(doc);
  const visual = wrapping() && (name === 'left' || name === 'right')
    ? wrapPosition(doc, Math.max(1, geometry?.editorColumns ?? 1)) : undefined;
  const next = name === 'up' ? 0 : name === 'down' ? doc.value.length
    : name === 'left' ? offsets[row] + (visual ? visual.lineStart : 0)
    : offsets[row] + (visual ? visual.lineEnd : lines[row].length);
  view.editing = true;
  doc.cursor = next;
  if (!shift) doc.anchor = next;
  reveal(doc);
  app?.redraw();
}
if (process.stdin.isTTY) {
  let tail = '';
  process.stdin.on('data', chunk => {
    tail = (tail + Buffer.from(chunk).toString('latin1')).slice(-32);
    const undoKey = tail.match(/\x1b\[(?:90|122)(?::[\d:]*)?;(9|10)(?::([123]))?(?:;[\d:]+)?u$/);
    if (undoKey) {
      tail = '';
      if ((!undoKey[2] || undoKey[2] === '1') && !columnsView && !conflict && !prompt && !finding() && !rename &&
          focus === 'main' && view.type === 'editor') {
        if (undoKey[1] === '10') {
          if (redo(view.doc)) reveal(view.doc);
        } else applyEditorKey({ name: 'char', base: 'z', ctrl: true }, app.frame);
        app.redraw();
      }
      return;
    }
    const coded = tail.match(/\x1b\[(5741[7-9]|57420)(?:;(\d+))?(?::(\d+))?u$/);
    const legacy = tail.match(/\x1b\[(?:1;)?(\d+)([ABCD])$/);
    if (!coded && !legacy) return;
    const bits = Number((coded ? coded[2] : legacy[1]) ?? 1) - 1;
    if (Number(coded?.[3] ?? 1) === 3) return;
    const name = coded
      ? { 57417: 'left', 57418: 'right', 57419: 'up', 57420: 'down' }[coded[1]]
      : { A: 'up', B: 'down', C: 'right', D: 'left' }[legacy[2]];
    tail = '';
    if (bits & 8 && !finding()) superArrow(name, Boolean(bits & 1));
  });
}
let graphics, graphicsNotice;
if (singleFile) {
  openFile({ path: basename(target) });
  focus = 'main';
  if (view.type === 'editor') view.editing = true;
} else scanTree();
app = runApp({ view: draw, keys, mouse: true, heldKeys: true, output: quietOutput(process.stdout) });
void probeGraphics().then(supported => {
  graphics = supported;
  if (!supported) {
    graphicsNotice = Date.now() + 3000;
    setTimeout(() => { graphicsNotice = undefined; app.redraw(); }, 3000).unref();
  }
  app.redraw();
});
if (process.stdin.isTTY) {
  // runApp tracks modifier events internally but does not redraw on them.
  const reader = createKeyReader(), decoder = new TextDecoder();
  process.stdin.on('data', chunk => {
    for (const key of reader.read(decoder.decode(chunk, { stream: true }))) {
      if (key.name === 'ctrl') setCtrlHeld(key.event !== 'release');
      else if (key.name === 'alt') {
        altHeld = key.event !== 'release';
        if (!altHeld) mouseAlt = false;
        if (geometry?.columnsHover || geometry?.rootHover || geometry?.projectCrumbsActive || singleFile && geometry?.viewerHover) app.redraw();
      } else if (key.name === 'blur') {
        altHeld = mouseAlt = false;
        app.frame.pointer.x = app.frame.pointer.y = -1;
        if (rootPinned || geometry?.rootHover || geometry?.viewerHover || geometry?.columnsHover || geometry?.projectCrumbsActive) { rootPinned = rootHoverSuppressed = false; app.redraw(); }
        if (dividerDrag) { cancelDividerDrag(); app.redraw(); }
        if (view.pages) view.selecting = false;
        setTextPointer(false);
        setCtrlHeld(false);
      }
    }
  });
  process.on('SIGCONT', () => setCtrlHeld(false));
}
if (process.stdout.isTTY) {
  const beam = () => process.stdout.write('\x1b[5 q\x1b]12;#e1e6eb\x1b\\');
  beam();
  process.on('SIGCONT', beam);
  process.once('exit', () => {
    cancelDividerDrag();
    setTextPointer(false);
    process.stdout.write('\x1b[0 q\x1b]112\x1b\\');
  });
}
function startProjectTracking() {
  const dotGit = join(root, '.git');
  const metadata = statSync(dotGit, { throwIfNoEntry: false });
  if (metadata?.isDirectory()) {
    isGit = true;
    watchGit(dotGit);
  } else if (metadata?.isFile()) {
    const location = readFileSync(dotGit, 'utf8').match(/^gitdir: (.+)/m)?.[1]?.trim();
    if (location) { isGit = true; watchGit(resolve(root, location)); }
  }
  void refresh();
}
// Watch the directory so atomic replacements are visible. Never scan siblings in standalone mode.
function trackStandalone() {
  const path = basename(target);
  let stamp = stampAt(target), timer, watcher;
  function update() {
    if (!singleFile) return;
    try {
      const next = stampAt(target);
      if (next === stamp) return;
      stamp = next;
      const previous = view;
      if (view.doc && (dirty(view.doc) || view.doc.undo.length || view.doc.redo.length || Number(next.split(':')[3]) <= editLimit)) {
        view.doc = syncDocument(view.doc);
        docs.set(path, view.doc);
        view.mtime = mtimeOf(next);
      } else {
        openFile({ path });
        if (view.pages) view.jump = previous.top ?? previous.doc?.top ?? 0;
        if (view.doc) view.editing = true;
      }
      app.redraw();
    } catch { /* Retry on the next filesystem notification or poll. */ }
  }
  try {
    watcher = watch(dirname(target), { persistent: false }, (_, file) => {
      if (file && file !== path) return;
      clearTimeout(timer);
      timer = setTimeout(update, 60);
    });
    watcher.on('error', () => watcher.close());
  } catch { /* Poll if the directory cannot be watched. */ }
  const poll = setInterval(update, 4000).unref();
  return () => { watcher?.close(); clearInterval(poll); clearTimeout(timer); };
}
const stopStandalone = singleFile ? trackStandalone() : undefined;
if (!singleFile) startProjectTracking();
