export function groupChanges(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.path)) groups.set(row.path, { path: row.path, parts: [] });
    groups.get(row.path).parts.push(row);
  }
  return [...groups.values()];
}

export function mergeChanges(gitGroups, ignoredGroups) {
  const tracked = new Set(gitGroups.map(group => group.path));
  return [...gitGroups, ...ignoredGroups.filter(group => !tracked.has(group.path))];
}

export function sortChanges(groups, timestamps) {
  return groups.sort((a, b) => (timestamps.get(b.path)?.time ?? 0) - (timestamps.get(a.path)?.time ?? 0) || a.path.localeCompare(b.path));
}

export function changedSpan(a, b) {
  const left = Array.from(a), right = Array.from(b);
  let head = 0, tail = 0;
  while (head < Math.min(left.length, right.length) && left[head] === right[head]) head++;
  while (tail < Math.min(left.length, right.length) - head && left.at(-1 - tail) === right.at(-1 - tail)) tail++;
  const start = left.slice(0, head).join('').length;
  return [[start, a.length - left.slice(left.length - tail).join('').length], [start, b.length - right.slice(right.length - tail).join('').length]];
}

export function parsePatch(sections) {
  const rows = [];
  for (const section of sections) {
    const { kind, raw, added, jump } = section;
    if (sections.length > 1) rows.push({ type: 'section', text: { staged: 'Staged · HEAD → index', worktree: 'Unstaged · index → working tree' }[kind] ?? kind });
    if (added) {
      let line = 0;
      for (const text of raw.split('\n')) rows.push({ type: 'add', text, next: ++line, jump: line });
      continue;
    }
    let old, next, remainingOld = 0, remainingNext = 0;
    for (const text of raw.replace(/\n$/, '').split('\n')) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: (.*))?$/.exec(text);
      if (hunk) {
        old = Number(hunk[1]); next = Number(hunk[3]);
        remainingOld = Number(hunk[2] ?? 1); remainingNext = Number(hunk[4] ?? 1);
        rows.push({ type: 'hunk', text });
      } else if ((remainingOld || remainingNext) && text.startsWith(' ')) {
        rows.push({ type: 'context', text: text.slice(1), old: old++, next, jump: jump ? next : undefined }); next++;
        remainingOld--; remainingNext--;
      } else if (remainingOld && text.startsWith('-')) {
        rows.push({ type: 'del', text: text.slice(1), old: old++ }); remainingOld--;
      } else if (remainingNext && text.startsWith('+')) {
        rows.push({ type: 'add', text: text.slice(1), next, jump: jump ? next : undefined }); next++; remainingNext--;
      } else if (!/^(diff --git |index |--- |\+\+\+ )/.test(text)) rows.push({ type: 'meta', text });
    }
  }
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].type !== 'del') continue;
    let middle = i, end;
    while (rows[middle]?.type === 'del') middle++;
    end = middle;
    while (rows[end]?.type === 'add') end++;
    for (let j = 0; j < Math.min(middle - i, end - middle); j++) {
      const a = rows[i + j], b = rows[middle + j];
      [a.emphasis, b.emphasis] = changedSpan(a.text, b.text);
    }
    i = end - 1;
  }
  return rows;
}

export function visiblePatch(rows, expanded) {
  const visible = [];
  for (let i = 0; i < rows.length;) {
    let end = i;
    while (rows[end]?.type === 'context') end++;
    if (end - i > 4) {
      visible.push(rows[i], { type: 'fold', id: i, text: expanded.has(i) ? '− Hide unchanged lines' : `+ ${end - i - 2} unchanged lines` });
      if (expanded.has(i)) visible.push(...rows.slice(i + 1, end - 1));
      visible.push(rows[end - 1]);
      i = end;
    } else visible.push(rows[i++]);
  }
  return visible;
}

function nextUnreadEntry(entries, current, unread) {
  const index = entries.findIndex(entry => entry.path === current);
  for (let offset = 1; offset <= entries.length; offset++) {
    const entry = entries[(index + offset) % entries.length];
    if (entry.path !== current && unread(entry)) return entry;
  }
}

export function createLocalChanges(onChange) {
  let files = new Map(), directories = new Set(), started = false, ordered;
  const recent = new Map();
  return {
    update(scan, scope = '') {
      if (!started && !scope) {
        files = scan.files;
        directories = scan.directories;
        started = true;
        return false;
      }
      let changed = false;
      const skipped = [...(scan.skipped ?? [])];
      const inspected = path => !skipped.some(parent => !parent || path === parent || path.startsWith(`${parent}/`));
      const remove = path => {
        files.delete(path);
        if (recent.delete(path)) changed = true;
      };
      const subtree = !scope || directories.has(scope);
      if (subtree) {
        const inside = path => !scope || path === scope || path.startsWith(`${scope}/`);
        for (const path of directories) if (inside(path) && inspected(path)) directories.delete(path);
        for (const path of files.keys()) if (inside(path) && !scan.files.has(path) && inspected(path)) remove(path);
      } else if (!scan.files.has(scope) && inspected(scope)) remove(scope);
      for (const path of scan.directories) directories.add(path);
      for (const [path, entry] of scan.files) {
        const before = files.get(path);
        if (before?.stamp === entry.stamp) continue;
        files.set(path, entry);
        if (!started) continue;
        recent.set(path, { path, time: entry.time, unread: true });
        onChange?.(path);
        changed = true;
      }
      started = true;
      if (changed) ordered = undefined;
      return changed;
    },
    relocate(from, to, folder, stamp) {
      const inside = path => path === from || folder && path.startsWith(`${from}/`);
      const destination = path => to + path.slice(from.length);
      for (const [path, entry] of [...files]) if (inside(path)) {
        files.delete(path);
        files.set(destination(path), stamp && path === from ? { ...entry, stamp } : entry);
      }
      if (!folder && stamp && !files.has(to)) files.set(to, { stamp });
      for (const path of [...directories]) if (inside(path)) {
        directories.delete(path);
        directories.add(destination(path));
      }
      for (const [path, entry] of [...recent]) if (inside(path)) {
        recent.delete(path);
        recent.set(destination(path), { ...entry, path: destination(path) });
        ordered = undefined;
      }
    },
    get directories() { return directories; },
    stamp(path) { return files.get(path)?.stamp; },
    list() { return ordered ??= [...recent.values()].sort((a, b) => b.time - a.time || a.path.localeCompare(b.path)); },
    next(current, filter) { return nextUnreadEntry(filter ? this.list().filter(filter) : this.list(), current, entry => entry.unread); },
    acknowledge(entry) {
      if (recent.get(entry.path) !== entry || !entry.unread) return false;
      entry.unread = false;
      return true;
    },
  };
}

export function createInbox() {
  let versions;
  const unread = new Set();
  const version = (group, stamp) => JSON.stringify([group.parts, stamp ?? '']);
  return {
    update(groups, stamps, quietPaths = new Set()) {
      const next = new Map(groups.map(group => [group.path, version(group, stamps.get(group.path))]));
      if (versions) for (const [path, revised] of next) if (revised !== versions.get(path) && !quietPaths.has(path)) unread.add(path);
      for (const path of unread) if (!next.has(path)) unread.delete(path);
      versions = next;
    },
    isUnread: path => unread.has(path),
    acknowledge(group, stamp) {
      return versions?.get(group.path) === version(group, stamp) && unread.delete(group.path);
    },
    next(groups, current) {
      if (!unread.size) return;
      return nextUnreadEntry(groups, current, group => unread.has(group.path));
    },
  };
}