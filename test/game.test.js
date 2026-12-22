import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDart, scoreAt } from '../board.js';
import { addDart, average, checkout, choices, endTurn, newGame, removeDart, restore, scored, setDart } from '../game.js';

const D = l => l === 'Miss' ? makeDart(0, 0) : l === 'Bull' ? makeDart(2, 25) : l === '25' ? makeDart(1, 25) : makeDart({T: 3, D: 2}[l[0]] ?? 1, +l.replace(/\D/, ''));
const value = l => D(l).v;
const game = (rem, o = {}) => { const g = newGame({names: ['A', 'B'], ...o}); g.players[0].rem = g.turnStart = rem; return g; };
const turn = (g, ...l) => { l.forEach(q => addDart(g, D(q))); return g; };

test('a normal turn', () => {
  const g = turn(game(501), 'T20', 'T20', 'T20');
  assert.equal(g.players[0].rem, 321); assert.equal(scored(g), 180); assert.ok(g.done && !g.bust && !g.win);
  assert.equal(addDart(g, D('1')), false);                         // a fourth dart is ignored
  assert.equal(endTurn(g), 'turn'); assert.equal(g.cur, 1); assert.equal(g.turnStart, 501); assert.equal(g.players[0].max, 1);
  assert.equal(average(g.players[0]), 180);
});

test('darts that missed the board count as thrown', () => {
  const g = turn(game(501), '20'); endTurn(g);
  assert.equal(g.players[0].darts, 3); assert.equal(g.players[0].pts, 20);
  endTurn(g); assert.equal(g.players[1].darts, 3); assert.equal(g.cur, 0); assert.equal(g.turnStart, 481);
});

test('bust', () => {
  for (const [rem, ...l] of [[40, '20', '19'], [40, 'T20'], [40, '20', '20'], [2, '1'], [50, '25', '25']]){
    const g = turn(game(rem), ...l); assert.ok(g.bust && g.done && !g.win, l.join()); assert.equal(g.players[0].rem, rem);
    endTurn(g); assert.equal(g.players[0].rem, rem); assert.equal(g.players[0].darts, 3); assert.equal(g.players[0].last[0], 'Bust');
  }
});

test('finishing', () => {
  for (const [rem, ...l] of [[40, 'D20'], [50, 'Bull'], [170, 'T20', 'T20', 'Bull'], [2, 'Miss', 'D1']]){
    const g = turn(game(rem), ...l); assert.ok(g.win && !g.bust, l.join());
    assert.equal(endTurn(g), 'leg'); assert.equal(g.players[0].legs, 1); assert.equal(g.players[0].darts, l.length); assert.equal(g.players[0].out, rem);
    assert.equal(g.cur, 1); assert.deepEqual(g.players.map(p => p.rem), [501, 501]);          // the other player starts the next leg
  }
  assert.ok(turn(game(20, {dOut: false}), '20').win); assert.ok(turn(game(21, {dOut: false}), '20').players[0].rem === 1);
});

test('corrections', () => {
  const g = turn(game(60), 'T5', '5', '1'); assert.equal(g.players[0].rem, 39);
  setDart(g, 1, D('5')); setDart(g, 0, D('20')); setDart(g, 1, D('D20'));                    // the second dart wins, the third no longer counts
  assert.ok(g.win); assert.equal(g.used, 2); endTurn(g); assert.equal(g.players[0].darts, 2);
  const h = turn(game(60), 'T20'); assert.ok(h.bust); assert.ok(addDart(h, D('D20')));       // recognised wrongly: the next dart is kept …
  setDart(h, 0, D('20')); assert.ok(h.win);                                                  // … and counts after the correction
  const k = turn(game(501), '20', '5'); removeDart(k, 0); assert.equal(k.players[0].rem, 496); assert.equal(k.turn.length, 1); assert.ok(!k.done);
});

test('match over', () => {
  const g = game(40, {legs: 1}); turn(g, 'D20'); assert.equal(endTurn(g), 'match'); assert.equal(g.over, 0);
  assert.equal(addDart(g, D('1')), false); assert.equal(endTurn(g), null);
});

test('stored games', () => {
  const old = {mode: 501, dOut: true, cur: 1, starter: 0, turn: [{m: 3, n: 20, v: 60, l: 'T20', auto: true, p: [.4, .3]}], turnStart: 441, bust: false, win: false, done: false, sel: -1,
    players: [{name: 'Max', rem: 401, legs: 1, pts: 100, darts: 3, last: [100]}, {name: 'Anna', rem: 381, legs: 0, pts: 60, darts: 3, last: [60]}]};
  const g = restore(old); assert.equal(g.players[1].rem, 381); assert.equal(g.players[0].name, 'Max'); assert.equal(g.legs, 0); assert.equal(g.over, -1);
  addDart(g, D('20')); assert.equal(g.players[1].rem, 361); assert.deepEqual(restore(JSON.parse(JSON.stringify(g))).players, g.players);
  for (const bad of [null, {}, {players: []}, {players: [{name: 'x'}], cur: 3, mode: 501}, 'x']) assert.equal(restore(bad), null);
});

test('checkout suggestions are always correct', () => {
  const none = [169, 168, 166, 165, 163, 162, 159];
  for (let r = 1; r <= 180; r++) for (const n of [1, 2, 3]){
    const c = checkout(r, n); if (n === 3) assert.equal(!!c, r > 1 && r <= 170 && !none.includes(r), `${r}`);
    if (!c) continue;
    assert.ok(c.length <= n); assert.equal(c.reduce((s, l) => s + value(l), 0), r); assert.ok(/^D|Bull/.test(c.at(-1)), `${r}: ${c}`);
    const free = checkout(r, n, false); assert.equal(free.reduce((s, l) => s + value(l), 0), r);
  }
  const is = (r, n, s) => assert.equal(checkout(r, n)?.join(' '), s);
  is(170, 3, 'T20 T20 Bull'); is(40, 3, 'D20'); is(32, 1, 'D16'); is(61, 2, 'T15 D8'); is(100, 2, 'T20 D20'); is(50, 1, 'Bull'); is(81, 3, 'T19 D12'); is(3, 1, undefined);
  assert.deepEqual(checkout(180, 3, false), ['T20', 'T20', 'T20']);
});

test('choices for corrections', () => {
  const l = (d, ...q) => choices(D(d), q.map(([f, p]) => ({...D(f), p}))).map(q => q.l);
  assert.deepEqual(l('20', ['20', .6], ['T20', .3], ['5', .1]).slice(0, 3), ['20', 'T20', '5']);
  assert.ok(l('T20').includes('20') && l('T20').includes('T1') && l('T20').includes('T5')); assert.ok(l('D16').includes('Miss')); assert.deepEqual(l('Miss'), ['Miss']);
  assert.ok(l('Bull').includes('25'));
});

test('fields of the board', () => {
  const at = (deg, r) => scoreAt(r * Math.sin(deg * Math.PI / 180), -r * Math.cos(deg * Math.PI / 180)).l;
  assert.equal(at(0, 130), '20'); assert.equal(at(0, 103), 'T20'); assert.equal(at(90, 166), 'D6'); assert.equal(at(180, 50), '3'); assert.equal(at(270, 103), 'T11');
  assert.equal(at(0, 3), 'Bull'); assert.equal(at(77, 12), '25'); assert.equal(at(0, 171), 'Miss'); assert.equal(at(10, 130), '1'); assert.equal(at(351.5, 130), '20'); assert.equal(at(350.5, 130), '5');
});
