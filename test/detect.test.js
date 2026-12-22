// One dart in a pair of pictures: is the right field read, also with shadows that look like a part of the dart?
import test from 'node:test';
import assert from 'node:assert/strict';
import { cameraPose, findBoard, project } from '../board.js';
import { compare, fieldOdds, findDart, makeView, soften } from '../detect.js';
import { render, setup, rng, randomDart } from './sim.js';
import { middle, noisy, view } from './stage.js';

/** Throws one dart and returns what was read. `look` changes the scene (lamp, shadow), `dart` the dart. */
function read(seed, where, field, look = {}, dart = {}){
  const r = rng(seed * 7919 + 3); r(); const C = view(where), S = Object.assign(setup(r), look), d = {...randomDart(r, middle(field, S.rings)), ...dart};
  const before = noisy(render(C, S, [], {ss: 1, noise: 0, blur: 1}), 0), after = noisy(render(C, S, [d], {ss: 1, noise: 0, blur: 1}), 1), cal = findBoard(before);
  const V = makeView(cal.H, cal.rings, cameraPose(cal.H, [C.w, C.h]), [C.w, C.h], 1280), cut = p => { const o = new Uint8ClampedArray(V.w * V.h * 4); for (let y = 0; y < V.h; y++) o.set(p.data.subarray(((y + V.rect.y) * p.w + V.rect.x) * 4, ((y + V.rect.y) * p.w + V.rect.x + V.w) * 4), y * V.w * 4); return soften({w: V.w, h: V.h, data: o}); };
  const f = findDart(V, compare(V, cut(before), cut(after))), xy = project(V.Hi, ...f.tip), list = fieldOdds(V, f).list;
  return {field: list[0].l, p: list[0].p, off: Math.hypot(xy[0] - d.tip[0], xy[1] - d.tip[1])};
}
const steel = {cb: [165, 165, 165], cs: [30, 30, 32], cf: [200, 40, 45], point: 20, barrel: 48, shaft: 40};

test('reads darts all over the board', () => {
  for (const [seed, side, field] of [[1, 1, '20'], [2, -1, 'T19'], [3, 1, '3'], [4, -1, 'D16'], [5, 1, 'Bull']]){
    const x = read(seed, {side}, field, {shade: .35}, steel); assert.equal(x.field, field, `${field}: ${JSON.stringify(x)}`); assert.ok(x.off < 5, `${field}: ${x.off} mm`);
  }
});

test('a dark shadow that goes on in line with the dart is not a part of it', () => {
  // camera and lamp on opposite sides: the shadow begins where the dart ends
  for (const [seed, where, field, lamp, dir] of [
    [5, {w: 720, h: 1280, side: 1, angle: 38, distance: 700}, '20', [-761, -1155, 635], [.05, -.47, .88]],
    [6, {side: 1}, '14', [900, -300, 800], [-.1, -.1, .98]],
    [7, {side: -1}, '4', [-900, -250, 800], [.1, -.05, .98]]
  ]){ const x = read(seed, where, field, {lamp, shade: .7, soft: 8}, {...steel, dir}); assert.equal(x.field, field, `${field}: ${JSON.stringify(x)}`); }
});
