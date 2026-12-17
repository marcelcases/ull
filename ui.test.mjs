import test from 'node:test';
import assert from 'node:assert/strict';
import { wheelMotion } from './ui/motion.mjs';
import { layoutColumns } from './ui/layout.mjs';

test('column layout keeps the selected item visible at different heights', () => {
  for (const height of [12, 25, 50]) {
    const state = { active: 2, first: 0, reveal: true, columns: [0, 1, 2].map(() => ({ selected: 60, top: 0 })) };
    const page = layoutColumns(state, 47, 120, height, true, 94);
    assert.equal(page.rows, height - 1);
    assert.equal(state.columns[2].top + page.rows, 61);
    assert.equal(page.items.at(-1).index, 2);
  }
});

test('viewer wheel advances one line at a time and reverses without overshoot', async () => {
  const surface = { top: 10 }, frames = [];
  const done = Promise.withResolvers();
  const wheel = wheelMotion(() => {
    frames.push(surface.top);
    if (surface.top === 8) done.resolve();
  });
  wheel.move(surface, 'top', 3, () => 100);
  wheel.move(surface, 'top', -3, () => 100);
  await done.promise;
  assert.deepEqual(frames, [11, 10, 9, 8]);
});
