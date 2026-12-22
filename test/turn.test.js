// Whole turns at the board, seen through a simulated camera: three darts, pulling them, the next dart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Stage, fields, types } from './stage.js';

for (const [name, seed, where, throws] of [
  ['camera on the right', 3, {side: 1}, ['T20', '5', 'D18']],
  ['camera on the left', 8, {side: -1, angle: 40}, ['1', 'T19', '25']],
  ['phone upright', 5, {w: 720, h: 1280, side: 1, angle: 38, distance: 700}, ['20', 'Bull', 'T7']]
]) test(`three darts and pulling them: ${name}`, () => {
  const s = new Stage(seed, where), darts = []; assert.equal(types(s.start()), 'ready');
  for (const f of throws){ darts.push(s.dart(f)); s.show(darts, 1.1); const e = s.take(); assert.equal(types(e), 'dart', f); assert.equal(fields(e), f); assert.ok(e[0].list[0].p > .6, `${f}: ${e[0].list[0].p}`); }
  s.show(darts, .4, 'moving'); s.show([], .3, 'moving'); s.show([], 1.4); const e = s.take();
  assert.equal(types(e).replace(' moved', ''), 'cleared'); assert.equal(e[0].ids.length, 3);
  s.show([s.dart(throws[0])], 1.1); assert.equal(fields(s.take()), throws[0], 'first dart of the next turn');
});
