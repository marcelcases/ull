export function lowerBound(values, target) {
  let lo = 0, hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Scan from the cursor, then wrap. Each batch bounds both scanning and allocation.
export function literalSearch(source, query, origin) {
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), /[\p{Lu}\p{Lt}]/u.test(query) ? 'gu' : 'giu');
  const after = [], before = [];
  let at = origin, limit = source.length, matches = after;
  return {
    groups: [after, before], length: query.length,
    batch(size = 32768) {
      if (!query) return true;
      if (at >= limit && matches === after) { at = 0; limit = origin; matches = before; }
      if (at >= limit) return true;
      const end = Math.min(at + size, limit);
      // Include the preceding code unit so a batch cannot invent a lone low surrogate.
      const start = Math.max(0, at - 1);
      const chunk = source.slice(start, end + query.length);
      pattern.lastIndex = at - start;
      for (let match; (match = pattern.exec(chunk)) && start + match.index < end;) {
        const index = start + match.index;
        if (index >= at) matches.push(index);
        pattern.lastIndex = match.index + (chunk.codePointAt(match.index) > 0xffff ? 2 : 1);
      }
      at = end;
      return matches === before ? at >= limit : at >= limit && !origin;
    },
  };
}
