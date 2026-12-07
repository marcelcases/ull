import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstatSync, readdirSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';

export const exec = promisify(execFile);
const excluded = new Set(['.git', 'node_modules', '.npm-cache', '.runtime', '.ull.mjs']);

export function projectPathLabel(root, home) {
  const path = relative(home, root);
  if (!path) return '~';
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`) ? `~/${path}` : root;
}

export function tree(root, expanded, dir = '', depth = 0) {
  let entries;
  try { entries = readdirSync(join(root, dir), { withFileTypes: true }); }
  catch { return []; }
  return entries.filter(e => !excluded.has(e.name) && (e.isDirectory() || e.isFile()))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .flatMap(e => {
      const path = join(dir, e.name), folder = e.isDirectory();
      return [{ path, name: e.name, depth, folder }, ...(folder && expanded.has(path) ? tree(root, expanded, path, depth + 1) : [])];
    });
}

function isTemporary(name) { return /^\.ull-.*\.tmp$/.test(name); }

export function scanProject(root, scope = '') {
  const files = new Map(), directories = new Set(), queue = [scope];
  if (isTemporary(basename(scope))) return { files, directories };
  while (queue.length) {
    const path = queue.pop(), absolute = join(root, path);
    let stat;
    try { stat = (path ? lstatSync : statSync)(absolute, { throwIfNoEntry: false }); }
    catch (error) { if (error.code === 'ENOTDIR') continue; throw error; }
    if (!stat) continue;
    if (stat.isDirectory()) {
      directories.add(path);
      let children;
      try { children = readdirSync(absolute, { withFileTypes: true }); }
      catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') continue; throw error; }
      for (const child of children) {
        if ((child.isDirectory() || child.isFile()) && !excluded.has(child.name) && !isTemporary(child.name)) queue.push(join(path, child.name));
      }
    } else if (stat.isFile()) {
      files.set(path, { stamp: `${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`, time: Math.max(stat.mtimeMs, stat.ctimeMs) });
    }
  }
  return { files, directories };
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

export async function diff(root, row, signal) {
  if (row.kind === 'new') return 'Untracked file — open it from the project tree to edit.';
  return (await git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', ...(row.kind === 'staged' ? ['--cached'] : row.kind === 'conflict' ? ['--ours'] : []), '--', ...(row.original ? [row.original] : []), row.path], signal)) || 'No changes in this view.';
}
