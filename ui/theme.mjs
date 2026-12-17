export const scrollTrack = '#2c323b', scrollThumb = '#697482';
export const C = { bar: '#232323', canvas: '#191919', gap: '#111111', header: '#272727', chip: '#4b4b4b', active: '#333333', line: '#1d2126', selection: '#25434a', blueSelection: '#365d8a', ink: '#e1e6eb', muted: '#a0aab6', chevron: '#d3d9df', mint: '#a4ebd3', warm: '#f2be88', red: '#f2a4a8' };
export const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
export const box = (x, y, columns, rows) => ({ x, y, columns: Math.max(0, columns), rows: Math.max(0, rows) });
