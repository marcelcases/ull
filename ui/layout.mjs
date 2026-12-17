import { clamp } from './theme.mjs';
import { lowerBound } from '../search.mjs';

export function scroll(index, top, rows) {
  return clamp(Math.max(index - Math.max(0, rows - 1), Math.min(index, top)), 0, index);
}

export const columnGap = 1;
export function layoutColumns(state, defaultWidth, terminalWidth, height, preview, splitLimit) {
  const budget = preview && state.splitWidth !== undefined ? Math.max(defaultWidth, Math.min(state.splitWidth, splitLimit)) : defaultWidth;
  const { columns, active } = state;
  const rows = Math.max(1, height - 1);
  const min = Math.min(17, budget - (preview ? 0 : columnGap));
  const max = Math.min(budget, Math.max(min, Math.floor(terminalWidth * .55)));
  const width = list => clamp(list.width ?? 23, min, max);
  const offsets = [0];
  for (const list of columns) offsets.push(offsets.at(-1) + width(list) + columnGap);
  const splitMin = width(columns.at(-1));
  const splitWidth = preview && state.splitWidth !== undefined ? clamp(state.splitWidth, splitMin, budget) : undefined;
  const extra = Math.max(0, (splitWidth ?? 0) - (offsets.at(-1) - columnGap));
  offsets[offsets.length - 1] += extra;
  const total = offsets.at(-1) - columnGap;
  const split = preview ? { minRail: splitMin, maxRail: splitLimit } : undefined;
  if (state.reveal) {
    state.scrollWidth = undefined;
    state.alignSplit = true;
    const target = active + Number(Boolean(columns[active + 1] && width(columns[active]) + width(columns[active + 1]) + columnGap <= budget));
    state.first = Math.min(state.first, active);
    for (let total = -columnGap, i = target; i >= state.first; i--) {
      total += width(columns[i]) + columnGap;
      if (total > budget) { state.first = i + 1; break; }
    }
    const list = columns[active];
    if (list.selected >= 0) list.top = scroll(list.selected, list.top, rows);
    state.reveal = false;
  }
  state.first = clamp(state.first, 0, columns.length - 1);
  const viewport = Math.min(splitWidth ?? state.scrollWidth ?? budget, budget, total);
  const maxLeft = total - viewport;
  if (splitWidth !== undefined && state.alignSplit) {
    state.left = maxLeft;
    state.scrollWidth = viewport;
    state.alignSplit = false;
  }
  const items = [];
  if (state.scrollWidth !== undefined) {
    state.left = clamp(state.left, 0, maxLeft);
    state.first = lowerBound(offsets, state.left + 1) - 1;
    for (let index = state.first; index < columns.length && offsets[index] - state.left < viewport; index++) {
      items.push({ index, offset: offsets[index] - state.left, rail: offsets[index + 1] - offsets[index] - columnGap, maxRail: max });
    }
    return { items, rows, min, offsets, maxLeft, width: preview ? viewport : budget, viewport, split };
  }
  let used = 0;
  for (let index = state.first; index < columns.length && budget - used >= min; index++) {
    const reserve = preview ? 0 : columnGap;
    const maxRail = Math.min(max, budget - used - reserve);
    const preferred = width(columns[index]);
    if (used && preferred > maxRail) break;
    const rail = Math.min(preferred, Math.max(min, maxRail));
    items.push({ index, offset: used, rail, maxRail });
    used += rail + columnGap;
  }
  if (!preview) return { items, rows, min, offsets, maxLeft, width: budget, viewport };
  const occupied = used - columnGap;
  for (const item of items) item.maxRail = Math.min(item.maxRail, item.rail + budget - occupied);
  return { items, rows, min, offsets, maxLeft: total - occupied, width: occupied, viewport: occupied, split };
}
