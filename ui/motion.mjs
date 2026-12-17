// One clock for both wheel axes. Move at most once per frame, even when a
// trackpad sends a burst of reports. Reversing never pays off old momentum.
export function wheelMotion(redraw, output = process.stdout, now = () => performance.now()) {
  const axes = new Map();
  const interval = 1000 / 60;
  let timer, deadline;
  function tick() {
    timer = undefined;
    if (!output.writableNeedDrain) {
      let changed = false;
      for (const [axis, state] of axes) {
        const { surface, limit } = state;
        const max = limit();
        if (max < 0) { axes.delete(axis); continue; }
        const at = surface[axis] ?? 0;
        const remaining = Math.min(max, state.target) - at;
        const step = Math.sign(remaining) * Math.ceil(Math.abs(remaining) / 5);
        if (step) { surface[axis] = at + step; changed = true; }
        if (step === remaining) axes.delete(axis);
      }
      if (changed) redraw();
    }
    if (axes.size) {
      deadline = Math.max(deadline + interval, now() + 1);
      timer = setTimeout(tick, Math.max(1, Math.round(deadline - now())));
    }
  }
  return {
    move(surface, axis, delta, limit) {
      const at = surface[axis] ?? 0, prior = axes.get(axis);
      const same = prior?.surface === surface && Math.sign(prior.target - at) === Math.sign(delta);
      const max = limit();
      if (max < 0) return;
      const distance = Math.min(15, Math.abs(delta) + (same ? Math.abs(prior.target - at) : 0));
      const target = Math.max(0, Math.min(max, at + Math.sign(delta) * distance));
      axes.set(axis, { surface, target, limit });
      if (!timer) { deadline = now(); tick(); }
    },
    stop(axis) {
      if (axis) axes.delete(axis); else axes.clear();
      if (!axes.size) { clearTimeout(timer); timer = undefined; }
    },
  };
}
