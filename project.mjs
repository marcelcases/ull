import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { lstatSync, readdirSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { setImmediate } from 'node:timers/promises';

export const exec = promisify(execFile);
const excluded = new Set(['.git', 'node_modules', '.npm-cache', '.runtime', '.ull.mjs']);

export function projectPathLabel(root, home) {
  const path = relative(home, root);
  if (!path) return '~';
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`) ? `~/${path}` : root;
}

export function tree(root, expanded, dir = '', showHidden = true, depth = 0) {
  let entries;
  try { entries = readdirSync(join(root, dir), { withFileTypes: true }); }
  catch { return []; }
  return entries.filter(e => !excluded.has(e.name) && (showHidden || !e.name.startsWith('.')) && (e.isDirectory() || e.isFile()))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .flatMap(e => {
      const path = join(dir, e.name), folder = e.isDirectory();
      return [{ path, name: e.name, depth, folder }, ...(folder && expanded.has(path) ? tree(root, expanded, path, showHidden, depth + 1) : [])];
    });
}

function isTemporary(name) { return /^\.ull-.*\.tmp$/.test(name); }

function* scanEntries(root, scope, expanded, scan) {
  if (isTemporary(basename(scope))) return;
  const folders = new Set([scope]);
  const attempt = (path, read) => {
    try { return read(); }
    catch (error) {
      if (error.code === 'EACCES' || error.code === 'EPERM') scan.skipped.add(path);
      else if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
  };
  const statAt = path => attempt(path, () => (path ? lstatSync : statSync)(join(root, path), { throwIfNoEntry: false }));
  const record = (path, stat) => {
    if (stat?.isFile()) scan.files.set(path, {
      stamp: `${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`, time: Math.max(stat.mtimeMs, stat.ctimeMs),
    });
  };
  while (folders.size) {
    let path = folders.values().next().value;
    for (const open of expanded) if (folders.has(open)) { path = open; break; }
    folders.delete(path);
    const stat = statAt(path);
    if (stat?.isDirectory()) {
      const children = attempt(path, () => readdirSync(join(root, path), { withFileTypes: true }));
      if (children) scan.directories.add(path);
      for (const child of children ?? []) {
        if (excluded.has(child.name) || isTemporary(child.name)) continue;
        const name = join(path, child.name);
        if (child.isDirectory()) folders.add(name);
        else if (child.isFile()) record(name, statAt(name));
        yield;
      }
    } else record(path, stat);
    yield;
  }
}

export async function scanProject(root, scope = '', { expanded = [], onBatch } = {}) {
  const scan = { files: new Map(), directories: new Set(), skipped: new Set() };
  let steps = 0, deadline = performance.now() + 6;
  for (const _ of scanEntries(root, scope, expanded, scan)) {
    if (++steps < 128 && performance.now() < deadline) continue;
    onBatch?.(scan);
    await setImmediate();
    steps = 0;
    deadline = performance.now() + 6;
  }
  return scan;
}

const unmerged = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
const statusNames = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', U: 'Untracked', I: 'Ignored', '!': 'Conflict' };
// VS Code Git extension's dark defaults; staged M/D use the same colors as unstaged M/D.
export const gitStatusColors = { M: '#e2c08d', T: '#e2c08d', A: '#81b88b', D: '#c74e39', R: '#73c991', C: '#73c991', U: '#73c991', I: '#8c8c8c', '!': '#e4676b' };

export function gitStatusLabel(parts) {
  if (parts.length > 1) return 'Staged + unstaged';
  const part = parts[0];
  if (!part) return '';
  const label = statusNames[part.code] ?? part.code;
  return part.kind === 'staged' ? `Staged · ${label}` : label;
}

export function parseStatus(output) {
  const fields = output.split('\0'), rows = [];
  for (let i = 0; i < fields.length; i++) {
    const record = fields[i];
    if (!record) continue;
    const code = record.slice(0, 2), path = record.slice(3);
    const original = /[RC]/.test(code) ? fields[++i] : undefined;
    if (code === '??') rows.push({ path, code: 'U', kind: 'new' });
    else if (code === '!!') rows.push({ path, code: 'I', kind: 'ignored' });
    else if (unmerged.has(code)) rows.push({ path, code: '!', kind: 'conflict' });
    else {
      if (code[0] !== ' ') rows.push({ path, original, code: code[0], kind: 'staged' });
      if (code[1] !== ' ') rows.push({ path, original, code: code[1], kind: 'worktree' });
    }
  }
  return rows;
}

const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_TRACE')));
Object.assign(gitEnv, { GIT_TRACE2: '0', GIT_TRACE2_EVENT: '0', GIT_TRACE2_PERF: '0' });
const gitBase = ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false'];
const gitInputBase = ['--no-optional-locks', '-c', 'core.fsmonitor=false'];
const readOptions = new Map();
function noFilterCommands(root) {
  if (!readOptions.has(root)) {
    const options = exec('git', [...gitBase, 'config', '--null', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|process|required)$'], { cwd: root, env: gitEnv })
      .then(({ stdout }) => {
        const drivers = new Set(stdout.split('\0').filter(Boolean).map(key => key.slice(0, key.lastIndexOf('.'))));
        return [...drivers].flatMap(key => ['-c', `${key}.clean=`, '-c', `${key}.process=`, '-c', `${key}.required=false`]);
      }, error => {
        if (error.code === 1 && !error.stderr) return [];
        readOptions.delete(root);
        throw error;
      });
    readOptions.set(root, options);
  }
  return readOptions.get(root);
}
export async function git(root, args, signal) {
  const overrides = args[0] === 'status' || args[0] === 'diff' ? await noFilterCommands(root) : [];
  return (await exec('git', [...gitBase, ...overrides, ...args], { cwd: root, env: gitEnv, maxBuffer: 2 << 20, signal })).stdout;
}

function gitInput(root, args, input, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...gitInputBase, ...args], { cwd: root, env: gitEnv, signal });
    const stdout = [], stderr = [];
    let size = 0;
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 2 << 20) { child.kill(); reject(new Error('git output exceeds 2 MiB')); }
      else stdout.push(chunk);
    });
    child.stderr.on('data', chunk => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) { resolve(Buffer.concat(stdout).toString()); return; }
      const error = new Error(Buffer.concat(stderr).toString().trim() || `git exited with code ${code}`);
      error.code = code;
      reject(error);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

export async function ignoredPaths(root, paths, signal) {
  const unique = [...new Set(paths)], ignored = new Set();
  for (let i = 0; i < unique.length; i += 500) {
    const input = `${unique.slice(i, i + 500).join('\0')}\0`;
    try {
      const output = await gitInput(root, ['check-ignore', '--no-index', '-z', '--stdin'], input, signal);
      for (const path of output.split('\0')) if (path) ignored.add(path);
    } catch (error) {
      if (error.code !== 1) throw error;
    }
  }
  // Ignore-rule matching must not fail on paths inside submodules. Filter tracked matches separately.
  if (ignored.size) {
    const tracked = await git(root, ['ls-files', '--cached', '--ignored', '--exclude-standard', '-z'], signal);
    for (const path of tracked.split('\0')) ignored.delete(path);
  }
  return ignored;
}

export async function diff(root, row, signal) {
  if (row.kind === 'new') return 'Untracked file — open it from the project tree to edit.';
  if (row.kind === 'ignored') return 'Ignored file — open it from the project tree to edit.';
  return (await git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', ...(row.kind === 'staged' ? ['--cached'] : row.kind === 'conflict' ? ['--ours'] : []), '--', ...(row.original ? [row.original] : []), row.path], signal)) || 'No changes in this view.';
}
