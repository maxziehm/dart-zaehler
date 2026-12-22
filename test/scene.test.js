// Light that changes, a camera that is knocked, darts that were already there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Stage, fields, types } from './stage.js';

test('darker light is not a dart, and the next dart still counts', () => {
  const s = new Stage(12, {side: 1}); s.start(); s.light = .72; s.show([], 2.6); assert.equal(fields(s.take()), '');
  s.show([s.dart('T17')], 1.3); assert.equal(fields(s.take()), 'T17');
});

test('a camera that is knocked finds the board again', () => {
  const s = new Stage(11, {side: 1}); s.start(); const a = s.dart('6'); s.show([a], 1.1); assert.equal(fields(s.take()), '6');
  s.bump(9); s.show([a], 5); assert.equal(types(s.take()), 'moved');
  s.show([a, s.dart('T12')], 1.3); assert.equal(fields(s.take()), 'T12');
});

test('darts that are stuck before the start do not count, neither does pulling them', () => {
  const s = new Stage(14, {side: -1}), a = s.dart('2'), b = s.dart('18'); assert.equal(types(s.start([a, b])), 'ready');
  s.show([a, b], .3, 'moving'); s.show([], .3, 'moving'); s.show([], 1.6); assert.equal(fields(s.take()), '');
  s.show([s.dart('T3')], 1.1); assert.equal(fields(s.take()), 'T3');
});
