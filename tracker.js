// Follows what happens at the board: tells thrown darts from pulled ones, hands, light changes and a moved camera.
// No DOM access, so it also runs in Node tests.
//
// The app calls tick(grab, now) for camera pictures; grab(rect, w, h) returns that part of the camera picture scaled
// to w×h as {w, h, data} (RGBA). It has to deliver the small picture (V.rect as sw×sh) every time, the others only when
// they were asked for in the tick before (null otherwise). The tracker compares still pictures only: movement → wait →
// compare with the last still picture. Events:
//   ready    reference picture taken, darts can be thrown
//   dart     {id, list: likely fields, best first, xy: mm, tip, tail: frame px, shot: picture of the view, at: tip in it,
//             mm: its scale, Hi: picture → board, rings}
//   lost     {ids} darts disappeared without a hand near the board: fell out, or never were darts
//   cleared  {ids} all darts have been pulled; ids can be empty if they were never recognised
//   unclear  {shot} something new is there, but it does not look like a dart
//   moved    {H, rings, quality} the camera or the board has moved, this is the new calibration
//   state    {state: 'moving' | 'still' | 'covered' | 'pulling' | 'nowhere'}
import { boardQuality, cameraPose, findBoard, median, mul, patternScore, project, polar, refineBoard, scaleH } from './board.js';
import { appears, compare, dartPixels, fieldOdds, findDart, makeView, soften, solidArea } from './detect.js';

const SMALL = 200;                                                 // px, longer side of the picture used to notice movement
const STILL = 220;                                                 // ms without movement before a picture counts
const SHOTS = 3;                                                   // pictures averaged to reduce noise (two if they come slowly)
const NOTHING = 90, TOO_MUCH = 7500;                               // mm² of changed area
const HAND = .1;                                                   // share of the board that changes when somebody reaches in front of it

export class Tracker {
  constructor(emit){ this.emit = emit; this.V = null; this.nextId = 1; }

  /** Starts with a calibration {H, rings, quality} for camera pictures of `size` = [w, h]. */
  start(cal, size){ this.view(cal, size); this.forgetAll(); this.state = ''; }
  stop(){ this.V = null; }

  /** The app says that the board is empty now: take the next still picture as the new reference. */
  restart(){ if (this.V) this.forgetAll(); }

  /** The app does not count this dart (it was none): forget it, whatever it was belongs to the empty board. */
  forget(id){
    const d = this.V && this.darts.find(q => q.id === id); if (!d) return;
    this.darts = this.darts.filter(q => q !== d); if (this.ref && this.empty) copy(this.ref, this.empty, d.px); this.mask();
  }
  get stuck(){ return this.V ? this.darts.map(d => d.id) : []; }

  /** Returns true if the next picture should follow as soon as possible. */
  tick(grab, now){
    const V = this.V; if (!V) return false;
    const pic = grab(V.rect, this.sw, this.sh), old = this.last; this.last = pic;
    if (!old){ this.movedAt = this.bigAt = now; this.dirty = true; return false; }
    const c = this.changed(old, pic);
    if (c > .0012){
      this.movedAt = now; this.shots = []; if (c > .012) this.bigAt = now;
      this.dirty = true; this.wait = this.since = 0; if (this.refSmall) this.burst = Math.max(this.burst, this.changed(this.refSmall, pic));
      // something small that never stops moving, a reflection for example, must not block everything
      if (now - this.bigAt < 1500 || now - this.lookedAt < 1500){ this.say(this.state === 'pulling' ? 'pulling' : 'moving'); return false; }
    } else if (now - this.movedAt < STILL) return false;
    // a dark dart on a black field can land unnoticed: compare with the last still picture too, which allows a finer limit
    if (!this.dirty && this.refSmall && now - this.lookedAt > 600 && this.changed(this.refSmall, pic, 12) > .0008) this.dirty = true;
    if (now < this.wait || (!this.dirty && now - this.lookedAt < 4000)) return false;
    const full = grab(V.rect, V.w, V.h); if (!full) return true;
    if (!this.shots.length) this.shotAt = now;
    this.shots.push(full);
    if (this.shots.length < 2 || (this.shots.length < SHOTS && now - this.shotAt < 150)) return true;
    const shots = this.shots, shot = average(shots); this.shots = []; this.dirty = false; this.lookedAt = now;
    this.look(shot, shots, grab, now);
    return false;
  }

  /* ---------- Inside ---------- */
  say(state){ if (state !== this.state){ this.state = state; this.emit({type: 'state', state}); } }

  forgetAll(){ this.taking = false; this.darts = []; this.ref = this.empty = this.refSmall = this.block = null; this.oldIds = []; this.dirty = true; this.odd = this.since = this.burst = this.flicker = 0; }

  view(cal, size){
    const V = this.V = makeView(cal.H, cal.rings, cameraPose(cal.H, size), size), s = Math.min(1, SMALL / Math.max(V.w, V.h));
    this.sw = Math.max(8, Math.round(V.w * s)); this.sh = Math.max(8, Math.round(V.h * s)); this.face = [];
    for (let y = 0; y < this.sh; y++) for (let x = 0; x < this.sw; x++) if (V.zone[Math.floor((y + .5) / this.sh * V.h) * V.w + Math.floor((x + .5) / this.sw * V.w)] === 2) this.face.push(y * this.sw + x);
    this.last = this.refSmall = null; this.shots = []; this.dirty = true; this.block = null; this.quality = cal.quality ?? 0;
    this.movedAt = this.bigAt = this.lookedAt = this.searchedAt = this.wait = this.odd = this.since = this.burst = this.flicker = 0;
  }

  /** Share of the board that differs between two small pictures. Brightness steps of the whole picture do not count. */
  changed(a, b, min = 18){
    const z = this.face, n = z.length; let p = 0, q = 0, c = 0;
    for (let j = 0; j < n; j += 3){ const k = z[j] * 4; p += a.data[k] + a.data[k + 1] + a.data[k + 2]; q += b.data[k] + b.data[k + 1] + b.data[k + 2]; }
    const g = Math.min(1.6, Math.max(.6, (q + 1) / (p + 1))), hist = new Uint32Array(256), d = new Uint8Array(n);
    for (let j = 0; j < n; j++){
      const k = z[j] * 4; let m = 0; for (let i = 0; i < 3; i++){ const v = Math.abs(b.data[k + i] - Math.min(255, a.data[k + i] * g)); if (v > m) m = v; }
      d[j] = m; hist[d[j]]++;
    }
    let acc = 0, mid = 0; while (acc < n / 2) acc += hist[mid++];
    const lim = Math.min(40, Math.max(min, mid * 5)); for (let j = 0; j < n; j++) if (d[j] > lim) c++;
    return c < 12 ? 0 : c / n;
  }

  /** `pic` is dealt with: everything from now on is compared with it. */
  settle(pic, state = 'still'){
    this.ref = pic; if (!this.darts.length) this.empty = pic;
    this.refSmall = this.last; this.guess = null; this.odd = this.since = this.burst = 0; this.mask(); this.say(state);
  }
  again(now, ms){ this.wait = now + ms; this.dirty = true; }
  /** Something is strange. True for about a second: look again, maybe it goes away. */
  patience(now){ if (!this.odd++) this.oddAt = now; if (this.odd > 2 && now - this.oddAt > 850) return false; this.again(now, 170); return true; }

  look(shot, shots, grab, now){
    const V = this.V, pic = soften(shot);
    if (!this.ref){
      const q = boardQuality(shot, V.H, V.rings).quality; if (q < .75 * this.quality) return this.covered(shot, pic, grab, now, 0);
      this.quality = q; this.settle(pic); this.emit({type: 'ready'}); return;
    }
    const D = compare(V, this.ref, pic), area = solidArea(V, D);
    const change = area > 40 ? V.list.filter(i => D.raw[i] >= D.T) : [];
    if (change.length && this.flicker < 5 && fleeting(this.ref, shot, shots, change)){ this.flicker++; return this.again(now, 60); }  // a dart in flight
    this.flicker = 0;
    if (area < NOTHING) return this.settle(pic, this.state === 'pulling' && this.darts.length ? 'pulling' : 'still');   // follows slow changes of the light
    if (this.darts.length && this.pulled(D, pic, shot, grab, now)) return;
    const foreign = appears(V, D, this.ref, pic, change);
    if (foreign < -.3){                                          // something unknown was taken off the board
      copy(pic, this.empty, change); this.settle(pic);
      if (!this.darts.length){ const ids = this.oldIds; this.oldIds = []; this.emit({type: 'cleared', ids}); }
      return;
    }
    if (area > TOO_MUCH) return this.covered(shot, pic, grab, now, foreign);

    const found = this.newDarts(D, this.ref, pic, area), tip = found[0]?.d.tip, last = this.guess; this.guess = tip;
    if (!found.length || (found[0].sure < 2 && !(last && Math.hypot(tip[0] - last[0], tip[1] - last[1]) < 4 * V.mm))){
      // no dart, or only a faint one: look a few more times, then accept the new look
      if (this.patience(now)) return this.say('covered');
      if (!found.length){ copy(pic, this.empty, change); this.settle(pic); this.emit({type: 'unclear', shot}); return; }
    }
    this.report(found, pic, shot, now);
  }

  report(found, pic, shot, now){
    const V = this.V, list = found.map(f => ({id: this.nextId++, px: f.px, at: now, d: f.d})); this.before = this.ref;
    this.darts.push(...list.map(({id, px, at}) => ({id, px, at}))); this.settle(pic); this.taking = false;
    for (const {id, d} of list){ const odds = fieldOdds(V, d); this.emit({type: 'dart', id, list: odds.list, xy: odds.xy, tip: V.toFrame(d.tip), tail: V.toFrame(d.tail), shot, at: d.tip, mm: V.mm, Hi: V.Hi, rings: V.rings}); }
  }

  /** Up to two new darts in one change (thrown quickly one after the other). `done` marks pixels that are explained already. */
  newDarts(D, before, pic, area, done){
    const V = this.V, skip = done ?? new Uint8Array(V.w * V.h), look = again => {
      const d = findDart(V, D, {skip: again || done ? skip : null, block: this.block}), sure = d ? dartness(d, area) : 0; if (!sure) return null;
      const px = dartPixels(V, D, d), side = appears(V, D, before, pic, px); return side < -.2 ? null : {d, px, sure, side};
    };
    const a = look(); if (!a) return [];
    grow(V, a.px, skip); const rest = solidArea(V, D, skip); if (rest < 260) return [a];
    // what is left is nearly always the shadow or a piece of the flight: only accept a second dart that is beyond doubt
    const b = look(true), p = b && project(V.Hi, ...a.d.tip), q = b && project(V.Hi, ...b.d.tip);
    return b && b.d.lean < (b.d.seen > 30 ? .95 : .5) && b.d.seen > 14 && b.d.score > Math.max(250, .3 * rest, .2 * a.d.score) && (b.side > .5 || Math.hypot(...q) > 160) && Math.hypot(p[0] - q[0], p[1] - q[1]) > 12 ? [a, b] : [a];
  }

  /** Which darts are no longer there? E compares the empty board with now. */
  missing(E){ return this.darts.filter(d => { let n = 0; for (const i of d.px) if (E.raw[i] < E.T) n++; return n > .62 * d.px.length; }); }

  /** Handles darts that are no longer there. Returns true if the picture is dealt with. */
  pulled(D, pic, shot, grab, now){
    const V = this.V, E = compare(V, this.empty, pic), gone = this.missing(E); if (!gone.length) return false;
    const all = gone.length === this.darts.length, left = solidArea(V, E), hand = this.burst > HAND || this.taking || gone.length > 1;
    const foreign = appears(V, E, this.empty, pic, V.list.filter(i => E.raw[i] >= E.T));
    if (left > TOO_MUCH){ this.say('pulling'); this.covered(shot, pic, grab, now, foreign); return true; }
    if (all && left > 900 && foreign > -.3 && this.patience(now)){ this.say(hand ? 'pulling' : 'covered'); return true; }   // a hand – or the next dart is already stuck
    // what else is new? A dart that hits another one can throw it out
    const mask = new Uint8Array(V.w * V.h); grow(V, V.list.filter(i => D.raw[i] >= D.low && E.raw[i] < E.T), mask);
    const rest = solidArea(V, D, mask), found = rest > 260 ? this.newDarts(D, this.ref, pic, rest, mask).filter(f => f.sure > 1) : [];
    if (all) this.finish(pic, hand && now - Math.min(...gone.map(d => d.at)) > 2000, found.length ? this.empty : pic);
    else {
      this.darts = this.darts.filter(d => !gone.includes(d)); this.settle(pic, hand ? 'pulling' : 'still'); this.taking = hand;
      if (!hand) this.emit({type: 'lost', ids: gone.map(d => d.id)});
    }
    if (found.length){ const empty = this.empty; this.report(found, pic, shot, now); this.empty = empty; } else if (all) this.align(shot);
    return true;
  }

  /** No dart is left. */
  finish(pic, byHand, empty = pic){
    const ids = [...this.oldIds, ...this.darts.map(d => d.id)]; this.darts = []; this.oldIds = []; this.taking = false;
    this.settle(pic); this.empty = empty; this.emit({type: byHand ? 'cleared' : 'lost', ids});
  }

  /** Something large in front of the board, other light, or the camera has moved. `foreign` = result of appears(). */
  covered(shot, pic, grab, now, foreign){
    const V = this.V; this.since ||= now; this.again(now, 220); this.say(this.state === 'pulling' ? 'pulling' : 'covered');
    if (foreign >= .35) this.burst = 1;                            // that is a hand
    const t = now - this.since; if (t < 1300) return;
    // clearly visible where it was: only the light is different. An arm that keeps still is not, but whatever stays for 10 s is accepted
    if ((foreign < .35 || t > 10000) && boardQuality(shot, V.H, V.rings).quality > .85 * this.quality && patternScore(shot, V.H) > .9){
      this.dirty = false; if (!this.ref){ this.settle(pic); this.emit({type: 'ready'}); return; }
      if (this.darts.length && this.missing(compare(V, this.empty, pic)).length === this.darts.length) return this.finish(pic, true);
      return this.settle(pic);
    }
    const r = refineBoard(shot, V.H, {ranges: [14, 11, 8, 6, 4, 3, 3], rings: V.rings}); let cal = null;
    if (r.quality > Math.max(.5, .8 * this.quality) && patternScore(shot, r.H) > .85) cal = {H: this.toFrame(r.H), rings: r.rings, quality: r.quality};
    else if (t < 2500 || now - this.searchedAt < 1500) return;
    else {
      const [w, h] = V.size, s = Math.min(1, 1280 / Math.max(w, h)), full = grab({x: 0, y: 0, w, h}, Math.round(w * s), Math.round(h * s)), f = findBoard(full);
      this.searchedAt = now; if (f) cal = {H: scaleH(f.H, w / full.w, h / full.h), rings: f.rings, quality: f.quality};
    }
    if (cal && (!this.ref || this.shift(cal.H) > 1)) return this.relocate(cal, grab);
    this.say(cal ? 'covered' : 'nowhere');
  }

  toFrame(H){ const {rect: r, w, h} = this.V, G = scaleH(H, r.w / w, r.h / h, r.x, r.y); return G.map(v => v / G[8]); }

  /** How far (mm) the board is away from where it was, for a new calibration in camera pixels. */
  shift(H){
    const V = this.V; return median([0, 60, 120, 180, 240, 300].map(a => { const p = project(H, ...polar(a, 140)), q = V.toFrame(project(V.H, ...polar(a, 140))); return Math.hypot(p[0] - q[0], p[1] - q[1]) * V.w / V.rect.w / V.mm; }));
  }

  /** Pulling darts often moves the board a little: follow it. */
  align(shot){
    const V = this.V, r = refineBoard(shot, V.H, {ranges: [5, 4, 3, 3], rings: V.rings}); if (r.quality < .9 * this.quality) return;
    const cal = {H: this.toFrame(r.H), rings: r.rings, quality: r.quality}; if (this.shift(cal.H) < .6) return;
    this.view(cal, V.size); this.forgetAll(); this.emit({type: 'moved', ...cal, small: true});
  }

  /** New calibration while the game goes on. Darts in the board stay known if possible: the old empty picture is moved along. */
  relocate(cal, grab){
    const old = this.V, {empty, darts, oldIds} = this, first = !this.ref;
    this.view(cal, old.size); const V = this.V, pic = soften(grab(V.rect, V.w, V.h));
    this.darts = []; this.dirty = false; this.settle(pic); this.emit({type: 'moved', ...cal});
    if (first) this.emit({type: 'ready'});
    if (!darts.length) return;
    const A = mul(old.H, V.Hi), e = {w: V.w, h: V.h, data: new Uint8ClampedArray(pic.data)}, owner = new Uint8Array(old.w * old.h), px = darts.map(() => []), W = old.w * 4;
    darts.forEach((d, k) => { for (const i of d.px) owner[i] = k + 1; });
    for (const i of V.list){
      const q = project(A, i % V.w + .5, (i / V.w | 0) + .5), X = q[0] - .5, Y = q[1] - .5, x = X | 0, y = Y | 0;
      if (X < 0 || Y < 0 || x >= old.w - 1 || y >= old.h - 1) continue;
      for (let c = 0, k = (y * old.w + x) * 4; c < 3; c++, k++) e.data[i * 4 + c] = (empty.data[k] * (1 - X + x) + empty.data[k + 4] * (X - x)) * (1 - Y + y) + (empty.data[k + W] * (1 - X + x) + empty.data[k + W + 4] * (X - x)) * (Y - y);
      const o = owner[Math.round(Y) * old.w + Math.round(X)]; if (o) px[o - 1].push(i);
    }
    const E = compare(V, e, pic), mask = new Uint8Array(V.w * V.h), all = solidArea(V, E); for (const p of px) grow(V, p, mask);
    this.darts = darts.map((d, k) => ({...d, px: px[k]})); const gone = this.missing(E); this.oldIds = oldIds;
    if (gone.length === darts.length && all < 900) return this.finish(pic, true);
    // too different, seen from somewhere else: what is stuck now belongs to the picture, and the next thing that goes is a pulled dart
    const rest = solidArea(V, E, mask); if (rest > Math.max(1500, 1.2 * (all - rest)) || px.some(p => p.length < 40)){ this.oldIds = [...oldIds, ...darts.map(d => d.id)]; this.darts = []; return this.settle(pic); }
    this.empty = e; this.mask();
  }

  mask(){
    this.block = null; if (!this.darts.length) return;
    this.block = new Uint8Array(this.V.w * this.V.h); for (const d of this.darts) for (const i of d.px) this.block[i] = 1;
  }
}

/**
 * How much a change looks like a dart: 2 = certainly, 1 = maybe, 0 = no. On real footage darts lean by up to 0.7;
 * seen from the front they explain only a small area, and the tip can hide behind the flight.
 */
function dartness(d, area){
  if (d.lean > 1 || d.score < 80 || d.score < .12 * area || (d.seen < 6 && !(d.sym > .6))) return 0;
  return d.score > 260 && d.score > .22 * area && d.seen > (d.lean > .7 ? 30 : 12) ? 2 : d.lean < .75 ? 1 : 0;
}

/** True if the change `px` between `ref` and the average `shot` is not equally strong in all the pictures behind that average. */
function fleeting(ref, shot, shots, px){
  if (shots.length < 2) return false;
  const p = shots.map(() => 0); let n = 0;
  for (const i of px) for (let k = i * 4, c = 0; c < 3; c++, k++){ const d = shot.data[k] - ref.data[k]; n += d * d; for (let j = 0; j < shots.length; j++) p[j] += (shots[j].data[k] - ref.data[k]) * d; }
  return n > 0 && Math.min(...p) < .6 * n;
}

function copy(from, to, px){ if (from !== to) for (const i of px){ const k = i * 4; to.data[k] = from.data[k]; to.data[k + 1] = from.data[k + 1]; to.data[k + 2] = from.data[k + 2]; } }

/** Marks the pixels and two more around them. */
function grow(V, px, mask){ const w = V.w, n = mask.length; for (const i of px) for (const o of [0, 1, -1, 2, -2, w, -w, 2 * w, -2 * w, w + 1, w - 1, 1 - w, -w - 1]) if (i + o >= 0 && i + o < n) mask[i + o] = 1; }

function average(list){
  if (list.length === 1) return list[0];
  const {w, h} = list[0], n = list.length, o = new Uint8ClampedArray(w * h * 4);
  for (let k = 0; k < o.length; k++){ let v = 0; for (let i = 0; i < n; i++) v += list[i].data[k]; o[k] = v / n + .5; }
  return {w, h, data: o};
}
