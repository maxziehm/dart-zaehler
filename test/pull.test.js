// Arms in front of the board, darts that are pulled one after the other or fall out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Stage, fields, types } from './stage.js';

test('an arm is not a dart, and darts pulled behind it are noticed', () => {
  const s = new Stage(4, {side: 1}); s.start(); const darts = [s.dart('3')]; s.show(darts, 1.1); darts.push(s.dart('D11')); s.show(darts, 1.1); assert.equal(fields(s.take()), '3 D11');
  s.show(darts, 1.5, 'still'); assert.equal(types(s.take()), '', 'arm keeps still in front of the board');
  s.show(darts, 1.2); assert.equal(types(s.take()), '', 'arm is gone, the darts are still there');
  s.show(darts, .4, 'moving'); s.show([], 1.2, 'still'); assert.ok(!/dart/.test(types(s.take()))); s.show([], 1.4); assert.match(types(s.events), /cleared/);
});

test('pulled one after the other: the turn is over only when the board is empty', () => {
  const s = new Stage(6, {side: -1}); s.start(); const a = s.dart('16'), b = s.dart('4'); s.show([a], 1.1); s.show([a, b], 1.1); assert.equal(fields(s.take()), '16 4');
  s.show([a, b], .3, 'moving'); s.show([a], .3, 'moving'); s.show([a], 1.5); assert.equal(types(s.take()), '');
  s.show([a], .3, 'moving'); s.show([], .3, 'moving'); s.show([], 1.5); assert.match(types(s.take()), /^cleared( moved)?$/);
});

test('a dart that falls out is taken back', () => {
  const s = new Stage(9, {side: 1}); s.start(); const a = s.dart('10'), b = s.dart('9'); s.show([a], 1.1); s.show([a, b], 1.1); const [, second] = s.take();
  s.show([a], 1.3); const e = s.take(); assert.equal(types(e), 'lost'); assert.deepEqual(e[0].ids, [second.id]);
});
