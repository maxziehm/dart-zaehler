// X01 rules without any user interface. A game is a plain object, so it can be stored and compared as JSON.
import { ORDER, makeDart } from './board.js';

const player = name => ({name, rem: 0, legs: 0, pts: 0, darts: 0, high: 0, out: 0, max: 0, last: []});

/** legs = first to that many legs wins the match, 0 = endless. */
export function newGame({mode = 501, dOut = true, legs = 0, names}){
  return {mode, dOut, legs, cur: 0, starter: 0, over: -1, turn: [], turnStart: mode, used: 0, bust: false, win: false, done: false,
    players: names.map(n => ({...player(n), rem: mode}))};
}

/** Brings a stored game of this or the first version of the app into shape. Returns null if that is not possible. */
export function restore(g){
  if (!g || !Array.isArray(g.players) || !g.players.length || !g.players[g.cur] || !(g.mode > 1)) return null;
  const o = {...newGame({mode: g.mode, dOut: !!g.dOut, legs: g.legs || 0, names: ['']}), cur: g.cur, starter: g.starter || 0, over: g.over ?? -1, turnStart: g.turnStart};
  o.players = g.players.map(p => ({...player(String(p.name)), ...p, last: Array.isArray(p.last) ? p.last : []}));
  o.turn = (g.turn || []).slice(0, 3).map(d => ({...makeDart(d.m, d.n), sure: true}));       // numbers of darts in the board are gone
  if (!(o.turnStart > 0)) o.turnStart = o.players[o.cur].rem || o.mode;
  evaluate(o); return o;
}

/** Works out score, bust and win from the darts of this turn. Darts after a bust or the winning dart do not count. */
export function evaluate(g){
  const p = g.players[g.cur]; let rem = g.turnStart; g.bust = g.win = false; g.used = 0;
  for (const d of g.turn){
    const r = rem - d.v; g.used++;
    if (r < 0 || (g.dOut && (r === 1 || (r === 0 && d.m !== 2)))){ g.bust = true; break; }
    rem = r; if (!r){ g.win = true; break; }
  }
  p.rem = g.bust ? g.turnStart : rem;
  g.done = g.bust || g.win || g.turn.length > 2;
}

/** All three can be used at any time during a turn. A dart thrown after a bust is kept: a correction may make it count. */
export function addDart(g, d){ if (g.over >= 0 || g.turn.length > 2) return false; g.turn.push(d); evaluate(g); return true; }
export function setDart(g, i, d){ if (!g.turn[i]) return false; g.turn[i] = d; evaluate(g); return true; }
export function removeDart(g, i){ if (!g.turn[i]) return false; g.turn.splice(i, 1); evaluate(g); return true; }

/** Points of this turn so far, 0 after a bust. */
export const scored = g => g.turnStart - g.players[g.cur].rem;

/** The darts have been pulled: missing darts count as thrown past the board. Returns what happened: 'turn', 'leg' or 'match'. */
export function endTurn(g){
  if (g.over >= 0) return null;
  const p = g.players[g.cur], points = scored(g), thrown = g.win ? g.used : 3, won = g.win; let what = 'turn';
  p.darts += thrown; p.pts += points; p.high = Math.max(p.high, points); if (points === 180) p.max++;
  p.last = [g.bust ? 'Bust' : points, ...p.last].slice(0, 5);
  if (won){
    p.legs++; p.out = Math.max(p.out, points); what = 'leg';
    if (g.legs && p.legs >= g.legs){ g.over = g.cur; what = 'match'; }
    else { g.starter = (g.starter + 1) % g.players.length; g.cur = g.starter; g.players.forEach(q => { q.rem = g.mode; q.last = []; }); }
  } else g.cur = (g.cur + 1) % g.players.length;
  if (g.over < 0) Object.assign(g, {turn: [], turnStart: g.players[g.cur].rem, used: 0, bust: false, win: false, done: false});
  return what;
}

export const average = p => p.darts ? p.pts / p.darts * 3 : null;

/* ---------- Checkout suggestions ---------- */
// Lower is better: trebles and doubles that players like to aim at
const treble = n => ({20: 0, 19: .1, 18: .2, 17: .3, 16: .6, 15: .6, 14: .8, 13: .9, 12: .9, 11: 1, 10: 1}[n] ?? 1.5);
const double = n => ({20: 0, 16: 0, 12: .3, 18: .4, 10: .4, 8: .4, 14: .8, 6: .8, 4: .9, 2: 2, 1: 3}[n] ?? 1.3 + (20 - n) * .03);
const ANY = [], LAST = [];
for (let n = 20; n; n--){
  ANY.push([3 * n, 'T' + n, .5 + treble(n)], [n, '' + n, .1]);
  LAST.push([2 * n, 'D' + n, double(n)]);
}
ANY.push([50, 'Bull', 2.1], [25, '25', 1.6]); LAST.push([50, 'Bull', 2.4]);
const FREE = [...ANY, ...LAST.map(d => [d[0], d[1], d[2] + 1])];   // without double out any dart may be the last one
const memo = new Map();

/** A way to finish `rem` with at most n darts, e.g. ['T20', 'T20', 'Bull'], or null. */
export function checkout(rem, n, dOut = true){
  if (rem < 1 || rem > 180 || n < 1) return null;
  const key = rem * 8 + n * 2 + dOut; if (memo.has(key)) return memo.get(key);
  const last = dOut ? LAST : FREE; let best = null;
  const go = (left, k, cost, way) => {
    for (const [v, l, c] of last) if (v === left && (!best || cost + c < best.cost)) best = {cost: cost + c, way: [...way, l]};
    if (k > 1) for (const [v, l, c] of ANY) if (left > v && !(best && cost + c + 4 >= best.cost)) go(left - v, k - 1, cost + c + 4, [...way, l]);
  };
  go(rem, n, 0, []);
  // the highest first dart first, the way it is usually thrown
  const val = l => l === 'Bull' ? 50 : l[0] === 'T' ? 3 * l.slice(1) : +l, way = best && [...best.way.slice(0, -1).sort((a, b) => val(b) - val(a)), best.way.at(-1)];
  memo.set(key, way); return way;
}

/* ---------- Neighbours of a field, for quick corrections ---------- */
/** Likely fields first (from the camera), then what lies around the best guess: [{m, n, v, l}], at most `max`. */
export function choices(d, list = [], max = 6){
  const out = [], add = (m, n) => { const q = makeDart(m, n); if (!out.some(o => o.l === q.l)) out.push(q); };
  add(d.m, d.n); for (const q of list) if (q.p > .01) add(q.m, q.n);
  if (d.n === 25){ add(1, 25); add(2, 25); }
  else if (d.m){
    const i = ORDER.indexOf(d.n), side = [ORDER[(i + 1) % 20], ORDER[(i + 19) % 20]];
    add(1, d.n); if (d.m === 1){ add(3, d.n); add(2, d.n); } for (const n of side) add(d.m, n); if (d.m === 2) add(0, 0);
  }
  return out.slice(0, max);
}
