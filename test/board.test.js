// Finding the board in a picture, and the geometry behind it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ORDER, RINGS, cameraPose, findBoard, polar, project, refineBoard, rotateBoard, scoreAt } from '../board.js';
import { render, rng, setup } from './sim.js';
import { middle, noisy, view } from './stage.js';

const round = [0, 45, 90, 135, 180, 225, 270, 315];
/** Largest distance in mm between the true place of the double ring and the one that was found. */
const error = (C, H) => { const mm = Math.hypot(...project(C.H, 0, 0).map((v, i) => v - project(C.H, 0, 60)[i])) / 60; return Math.max(...round.map(a => { const p = project(C.H, ...polar(a, 166)), q = project(H, ...polar(a, 166)); return Math.hypot(p[0] - q[0], p[1] - q[1]) / mm; })); };

test('every field is worth what it says', () => {
  const l = (...p) => scoreAt(...p).l;
  for (const n of ORDER) for (const f of [`${n}`, `D${n}`, `T${n}`]) assert.equal(l(...middle(f, RINGS)), f);
  assert.equal(l(0, 0), 'Bull'); assert.equal(l(0, -10), '25'); assert.equal(l(0, 175), 'Miss'); assert.equal(l(...polar(9.5, 60)), '1'); assert.equal(l(...polar(8.5, 60)), '20');
});

for (const [name, seed, where] of [
  ['from the right', 1, {side: 1}], ['from the left, steep', 2, {side: -1, angle: 55}], ['phone upright', 3, {w: 720, h: 1280, side: 1, angle: 35, distance: 700}],
  ['from above, close', 4, {side: -1, height: -260, distance: 480}], ['from below, far away', 7, {side: 1, height: 240, distance: 1000, roll: -5}]
]) test(`finds the board: ${name}`, () => {
  const r = rng(seed * 7919 + 1); r(); const C = view(where), f = findBoard(noisy(render(C, setup(r), [], {ss: 1, noise: 0, blur: 1})));
  assert.ok(f, 'not found'); assert.ok(f.quality > .8, `quality ${f.quality}`); assert.ok(error(C, f.H) < 1.5, `${error(C, f.H)} mm`);
  const pose = cameraPose(f.H, [C.w, C.h]), far = Math.hypot(...C.cam); assert.ok(Math.abs(pose.angle - Math.acos(C.cam[2] / far) * 180 / Math.PI) < 8, `angle ${pose.angle}`);   // from far away it is only a rough guess
});

test('finds no board where there is none', () => {
  const r = rng(5), w = 640, h = 480, data = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) data[(y * w + x) * 4 + c] = 90 + 60 * Math.sin(x / 37 + c) + 40 * Math.cos(y / 23) + 20 * r();
  assert.equal(findBoard({w, h, data}), null);
});

test('goes on from a rough calibration', () => {
  const r = rng(77), C = view({side: 1}), img = noisy(render(C, setup(r), [], {ss: 1, noise: 0, blur: 1})), rough = C.H.map((v, i) => i === 2 ? v + 7 : i === 5 ? v - 5 : v);
  const f = refineBoard(img, rough, {ranges: [16, 13, 10, 8, 6, 4, 3, 3]}); assert.ok(error(C, f.H) < 1.2, `${error(C, f.H)} mm`);
});

test('the numbers can be turned by whole fields', () => {
  const C = view({side: 1}), H = rotateBoard(C.H, 2), p = project(C.H, ...polar(0, 100)), q = [18, 36, -36].map(a => project(H, ...polar(a, 100)));
  assert.ok(q.slice(1).some(v => Math.hypot(v[0] - p[0], v[1] - p[1]) < 1e-6)); assert.ok(Math.hypot(q[0][0] - p[0], q[0][1] - p[1]) > 5);
});
