const palette = ['#82c6fc', '#9ddbaf', '#f5bc83', '#bc9df8', '#b5efde', '#f2a4a8'];
const separator = '#a0aab6';

// Keep offsets intact for cursor placement, selection and diff overlays.
export function csvColors(lines) {
  const rows = [];
  let column = 0, quoted = false;
  return index => {
    while (rows.length <= index) {
      const line = lines[rows.length];
      const spans = [];
      let start = 0;
      const field = end => {
        if (end > start) spans.push({ value: line.slice(start, end), fg: palette[column % palette.length] });
      };
      for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (quoted) {
          if (char === '"') {
            if (line[i + 1] === '"') i++;
            else quoted = false;
          }
        } else if (char === ',') {
          field(i);
          const first = i;
          while (line[i + 1] === ',') i++;
          spans.push({ value: line.slice(first, i + 1), fg: separator });
          column += i - first + 1;
          start = i + 1;
        } else if (char === '"' && i === start) quoted = true;
      }
      field(line.length);
      if (!quoted) column = 0;
      rows.push(spans);
    }
    return rows[index];
  };
}
