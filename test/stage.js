// A dartboard in front of a simulated phone camera, played to the tracker picture by picture, with an arm that pulls the darts.
import { ORDER, findBoard, polar } from '../board.js';
import { Tracker } from '../tracker.js';
import { camera, randomDart, render, rng, setup } from './sim.js';

/** Middle of a field in mm, for example 'T20', '5', 'Bull'. For singles the large outer part. */
export function middle(l, rings){
  if (l === 'Miss') return polar(77, 195); if (l === 'Bull') return [1, 1]; if (l === '25') return [8, 7];
  return polar(ORDER.indexOf(+l.replace(/\D/g, '')) * 18, l[0] === 'T' ? (rings[0] + rings[1]) / 2 : l[0] === 'D' ? (rings[2] + 170) / 2 : 133);
}

/** What happened, as short texts to compare: 'dart moved' and 'T20 5'. */
export const types = e => e.map(q => q.type).join(' ');
export const fields = e => e.filter(q => q.type === 'dart').map(q => q.list[0].l).join(' ');

/** Camera next to the board: `side` 1 = right, −1 = left, angle in degrees from the throwing line, distance and height in mm. */
export function view({w = 1280, h = 720, side = 1, angle = 45, distance = 650, height = -40, roll = 1.5, shift = 0} = {}){
  const a = angle * Math.PI / 180, cam = [side * distance * Math.sin(a), height, distance * Math.cos(a)]; let f = 2.2, C;
  for (;;){                                                        // zoomed so that the board and the flights fit into the picture
    C = camera(w, h, {cam, aim: [side * 12 + shift, -shift * .8, 40], f, roll: roll + shift / 20});
    let m = 0; for (const [z, r] of [[0, 190], [120, 150]]) for (let q = 0; q < 360; q += 15){ const p = C.P([...polar(q, r), z]); m = Math.max(m, Math.abs(2 * p[0] / w - 1), Math.abs(2 * p[1] / h - 1)); }
    if (m < .97) return C; f *= .97;
  }
}

const GRAIN = 1 << 20, grain = new Float32Array(GRAIN); { const r = rng(4711); for (let i = 0; i < GRAIN; i++) grain[i] = (r() + r() + r() - 1.5) * 3.2; }
/** The picture as a camera would deliver it. `k` numbers the pictures, so that two in a row do not have the same noise. */
export function noisy(img, k = 0){
  const n = img.data.length, o = new Uint8ClampedArray(n), at = k * 333667; for (let i = 0; i < n; i++) o[i] = img.data[i] + grain[(i + at) & (GRAIN - 1)];
  for (let i = 3; i < n; i += 4) o[i] = 255;
  return {w: img.w, h: img.h, data: o};
}

/** A part of the picture scaled to W×H, like drawImage() does it in the app. */
function cut(f, r, W, H){
  const o = new Uint8ClampedArray(W * H * 4), d = f.data, n = Math.max(1, Math.min(4, Math.round(Math.max(r.w / W, r.h / H)))), m = 1 / (n * n);
  // where every column and every row of the small picture comes from: pixel and share of the next one
  const from = (start, size, count, limit, step) => { const at = new Int32Array(count * n), part = new Float32Array(count * n); for (let i = 0; i < count * n; i++){ const v = Math.min(limit - 1.001, Math.max(0, start + (i + .5) / n * size / count - .5)); at[i] = (v | 0) * step; part[i] = v - (v | 0); } return [at, part]; };
  const [xs, us] = from(r.x, r.w, W, f.w, 4), [ys, vs] = from(r.y, r.h, H, f.h, f.w * 4), next = f.w * 4;
  for (let y = 0, k = 0; y < H; y++) for (let x = 0; x < W; x++, k += 4){
    let a = 0, b = 0, c = 0;
    for (let j = y * n; j < y * n + n; j++) for (let i = x * n; i < x * n + n; i++){
      const p = ys[j] + xs[i], q = p + next, u = us[i], v = vs[j], w0 = (1 - u) * (1 - v), w1 = u * (1 - v), w2 = (1 - u) * v, w3 = u * v;
      a += d[p] * w0 + d[p + 4] * w1 + d[q] * w2 + d[q + 4] * w3; b += d[p + 1] * w0 + d[p + 5] * w1 + d[q + 1] * w2 + d[q + 5] * w3; c += d[p + 2] * w0 + d[p + 6] * w1 + d[q + 2] * w2 + d[q + 6] * w3;
    }
    o[k] = a * m; o[k + 1] = b * m; o[k + 2] = c * m; o[k + 3] = 255;
  }
  return {w: W, h: H, data: o};
}

export class Stage {
  constructor(seed, where){
    const r = this.rnd = rng(seed * 104729 + 7); r(); r();
    this.where = where; this.C = view(where); this.look = setup(r); this.sort = randomDart(r, [0, 0]); this.light = 1; this.now = 1000; this.shots = 0; this.events = [];
    this.tracker = new Tracker(e => this.events.push(e));
  }
  /** Finds the board like the app does and starts. */
  start(darts = []){ this.cal = findBoard(noisy(this.paint(darts), this.shots++)); this.tracker.start(this.cal, [this.C.w, this.C.h]); this.show(darts, 1); return this.take(); }
  /** One of three equal darts, stuck in the middle of a field, leaning a little differently every time. */
  dart(field){ const {point, barrel, shaft, flight, rb, rs, rf, cb, cs, cf, groove} = this.sort; return {...randomDart(this.rnd, middle(field, this.look.rings)), point, barrel, shaft, flight, rb, rs, rf, cb, cs, cf, groove}; }
  bump(shift){ this.C = view({...this.where, shift}); }
  paint(darts){ return render(this.C, this.look, darts, {ss: 1, noise: 0, blur: 1, light: this.light}); }
  /** Shows a scene for some time; `arm`: a forearm from the lower edge to the middle of the board, moving, or keeping still with arm = 'still'. */
  show(darts, secs, arm){
    const scene = this.paint(darts), list = [0, 1, 2, 3].map(k => noisy(arm ? this.arm(scene, arm === 'still' ? 0 : k) : scene, this.shots++));
    for (let k = 0; k < secs * 15; k++, this.now += 67) this.tracker.tick((r, w, h) => cut(list[k % 4], r, w, h), this.now);
  }
  arm(img, k){
    const o = new Uint8ClampedArray(img.data), a = this.C.P([20 + 22 * k, 60 - 14 * k, 100]), b = [a[0] - 160, img.h + 60];
    for (let i = 0; i <= 60; i++){
      const x = a[0] + (b[0] - a[0]) * i / 60, y = a[1] + (b[1] - a[1]) * i / 60, R = 62 + 36 * i / 60;
      for (let v = -R | 0; v <= R; v++) for (let u = -R | 0; u <= R; u++){
        const X = x + u | 0, Y = y + v | 0; if (u * u + v * v > R * R || X < 0 || Y < 0 || X >= img.w || Y >= img.h) continue;
        const p = (Y * img.w + X) * 4, s = (1 - .3 * Math.abs(u) / R) * this.light, c = i < 34 ? [205, 150, 120] : [60, 70, 110]; o[p] = c[0] * s; o[p + 1] = c[1] * s; o[p + 2] = c[2] * s;
      }
    }
    return {w: img.w, h: img.h, data: o};
  }
  /** The events since the last call, without the changes of the state. */
  take(){ const e = this.events.filter(q => q.type !== 'state'); this.events = []; return e; }
}
