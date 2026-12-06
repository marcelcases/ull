const minute = 60_000, day = 24 * 60 * minute;
const relative = new Intl.RelativeTimeFormat('en', { style: 'narrow' });
const duration = new Intl.DurationFormat('en', { style: 'narrow' });
const dateOptions = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
const date = new Intl.DateTimeFormat('en-GB', dateOptions);
const dateWithYear = new Intl.DateTimeFormat('en-GB', { ...dateOptions, year: 'numeric' });

export function lastEdited(mtime, now = Date.now()) {
  if (!Number.isFinite(mtime)) return;
  const elapsed = Math.max(0, now - mtime);
  if (elapsed < minute) return { text: 'just now', next: mtime + minute };
  if (elapsed < day) {
    const minutes = Math.floor(elapsed / minute), hours = Math.floor(minutes / 60);
    const text = `${duration.format({ hours, minutes: minutes % 60 })} ago`;
    return { text, compact: hours ? relative.format(-hours, 'hour') : text, next: mtime + (minutes + 1) * minute };
  }
  if (elapsed < 30 * day) {
    const days = Math.floor(elapsed / day);
    return { text: relative.format(-days, 'day'), next: mtime + (days + 1) * day };
  }
  const sameYear = new Date(mtime).getFullYear() === new Date(now).getFullYear();
  return { text: (sameYear ? date : dateWithYear).format(mtime) };
}
