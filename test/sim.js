// Draws a dartboard with darts in 3D for the tests: known tip positions, any camera position, shadows, blur and noise.
import { ORDER, RAD, polar, invert, project, homography } from '../board.js';

const D2R = Math.PI / 180;
export function rng(seed){ let s = seed >>> 0 || 1; const f = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; f.gauss = () => Math.sqrt(-2 * Math.log(1 - f())) * Math.cos(2 * Math.PI * f()); return f; }
const sub = (a, b) => a.map((v, i) => v - b[i]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = a => { const l = Math.hypot(...a); return a.map(v => v / l); };

/** Camera at `cam` (mm; x right, y down, z in front of the board) looking at `aim`; f in units of the image width. */
export function camera(w, h, {cam, aim = [0, 0, 0], f = .78, roll = 0}){
  const z = unit(sub(aim, cam)), c = Math.cos(roll * D2R), s = Math.sin(roll * D2R);
  let x = unit(cross(z, [0, 1, 0])), y = cross(x, z);              // the board axes are left-handed (z towards the players)
  [x, y] = [x.map((v, i) => v * c + y[i] * s), y.map((v, i) => v * c - x[i] * s)];
  const F = f * Math.max(w, h);
  const P = p => { const d = sub(p, cam), q = dot(d, z); return [F * dot(d, x) / q + w / 2, F * dot(d, y) / q + h / 2, q]; };
  const q = [0, 90, 180, 270].map(a => polar(a, 170));
  return {w, h, F, cam, P, H: homography(q, q.map(p => P([...p, 0]).slice(0, 2)))};
}

/** Colour of the board (or wall) at a point of the board plane; rings = [ti, to, di]. */
function boardColour(x, y, B){
  const r = Math.hypot(x, y), a = (Math.atan2(x, -y) / D2R + 369) % 360, s = Math.floor(a / 18), da = (a % 18) - 9, black = s % 2 === 0;
  const R = [B.red, B.green], wire = 1.1, off = (9 - Math.abs(da)) * D2R * r;
  const near = v => Math.abs(r - v) < wire * .75;
  if (r > RAD.edge) return B.wall(x, y);
  if (r < 171.5 && (near(RAD.ib) || near(RAD.ob) || near(B.rings[0]) || near(B.rings[1]) || near(B.rings[2]) || near(RAD.do) || (r > RAD.ob && off < wire * .6))) return B.wire;
  if (r < RAD.ib) return B.red;
  if (r < RAD.ob) return B.green;
  if (r > RAD.do){                                                 // number ring
    if (r > 186 && r < 206){ const t = da * D2R * r, u = r - 196, n = ORDER[s], m = String(n).length === 2 ? 1 : 0; for (const o of m ? [-6, 6] : [0]) if (Math.hypot((t - o) / 4.5, u / 9) < 1 && Math.hypot((t - o) / 2.2, u / 6) > 1) return B.num; }
    return B.black;
  }
  if ((r > B.rings[0] && r < B.rings[1]) || r > B.rings[2]) return R[black ? 0 : 1];
  return black ? B.black : B.cream;
}

/** A look: colours, lamp and texture of one setup. */
export function setup(rnd){
  const j = (c, d) => c.map(v => v + (rnd() - .5) * d), wall = j([120 + 90 * rnd(), 120 + 80 * rnd(), 110 + 80 * rnd()], 30);
  const tex = Array.from({length: 64 * 64}, () => rnd.gauss());
  return {
    black: j([38, 38, 40], 14), cream: j([205, 192, 165], 30), red: j([180, 48, 46], 24), green: j([34, 120, 72], 24), wire: j([150, 150, 150], 60), num: j([200, 200, 200], 40),
    rings: [99 - 4 * rnd(), 107 + rnd(), 162 - 4 * rnd()], wall: (x, y) => wall, tex,
    lamp: [(rnd() - .5) * 1600, -500 - 1100 * rnd(), 500 + 900 * rnd()], soft: 4 + 26 * rnd(), shade: .3 + .45 * rnd(),
    tint: [1 + (rnd() - .5) * .3, 1, 1 + (rnd() - .5) * .4], gain: .7 + .6 * rnd()
  };
}

/** Random dart: tip on the board, lean, and the look of its parts. */
export function randomDart(rnd, tip){
  const pal = [[25, 25, 28], [235, 235, 230], [200, 40, 45], [40, 70, 190], [230, 190, 40], [40, 150, 80], [150, 150, 155]];
  const pick = () => pal[Math.floor(rnd() * pal.length)], steel = 120 + 80 * rnd();
  return {
    tip, dir: unit([.17 * rnd.gauss(), -.08 + .38 * rnd.gauss(), 1]),        // flights point up or down, on real footage by up to 0.8
    point: 9 + 17 * rnd(), barrel: 42 + 12 * rnd(), shaft: 28 + 22 * rnd(), flight: 34 + 9 * rnd(),
    rb: 3 + .8 * rnd(), rs: 2 + 1 * rnd(), rf: 16 + 5 * rnd(), spin: rnd() * 90,
    cb: rnd() < .7 ? [steel, steel, steel] : pick(), cs: pick(), cf: pick(), groove: 1.5 + 3 * rnd()
  };
}

/** Renders the scene. `darts` = list of darts, S = setup, C = camera. Returns {w,h,data}. */
export function render(C, S, darts, {ss = 2, noise = 3, rnd = rng(1), blur = 0, shift = [0, 0], light = 1} = {}){
  const w = C.w * ss, h = C.h * ss, n = w * h, buf = new Float32Array(n * 3), Hi = invert(C.H), sx = shift[0], sy = shift[1];
  const key = S.key ??= new Map(), id = `${w}x${h}|${C.H}|${shift}`;
  let base = key.get(id);
  if (!base){                                                      // the empty board, kept because it is slow
    base = new Float32Array(n * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){
      const p = project(Hi, (x + .5) / ss - sx, (y + .5) / ss - sy), c = boardColour(p[0], p[1], S), k = (y * w + x) * 3;
      const u = ((p[0] * .6 | 0) & 63) * 64 + ((p[1] * .6 | 0) & 63), t = 1 + .035 * S.tex[u];
      const d = Math.hypot(p[0] - S.lamp[0], p[1] - S.lamp[1], S.lamp[2]), l = 1.15 * (S.lamp[2] / d) ** .6;
      base[k] = c[0] * t * l; base[k + 1] = c[1] * t * l; base[k + 2] = c[2] * t * l;
    }
    key.clear(); key.set(id, base);
  }
  buf.set(base);
  const P = p => { const q = C.P(p); return [(q[0] + sx) * ss, (q[1] + sy) * ss, q[2]]; };
  const parts = darts.map(d => {
    const at = t => d.tip.map((v, i) => v + d.dir[i] * t).concat(d.dir[2] * t).slice(0, 2).concat(d.dir[2] * t), out = [];
    let t = 0;
    const seg = (len, r0, r1, col, type) => { out.push({a: at(t), b: at(t + len), r0, r1, col, type, d, t0: t, len}); t += len; };
    seg(d.point, .9, 1.15, [150, 150, 152], 'tube'); seg(4, 1.6, d.rb, d.cb, 'tube'); seg(d.barrel - 4, d.rb, d.rb, d.cb, 'barrel'); seg(d.shaft, d.rs, d.rs, d.cs, 'tube');
    const e1 = unit(cross(d.dir, [0, 1, 0])), e2 = cross(d.dir, e1), base = t - 6;
    for (let k = 0; k < 4; k++){
      const a = (d.spin + 90 * k) * D2R, v = e1.map((q, i) => q * Math.cos(a) + e2[i] * Math.sin(a)), g = (s, r) => at(base + s).map((q, i) => q + v[i] * r);
      out.push({type: 'flight', col: d.cf, pts: [g(0, 0), g(8, d.rf * .8), g(18, d.rf), g(d.flight, d.rf * .85), g(d.flight, 0)], v, d});
    }
    return out;
  });
  // shadows: every part is thrown from the lamp onto the board plane
  if (darts.length){
    const L = S.lamp, sh = p => { const k = L[2] / Math.max(1, L[2] - p[2]); return [L[0] + (p[0] - L[0]) * k, L[1] + (p[1] - L[1]) * k, 0]; }, mask = new Float32Array(n);
    const layers = 4;
    for (let q = 0; q < layers; q++){                               // several lamp points make the shadow soft far away from the tip
      const jx = (q % 2 - .5) * S.soft * 8, jy = ((q >> 1) - .5) * S.soft * 8, LL = [L[0] + jx, L[1] + jy, L[2]], shq = p => { const k = LL[2] / Math.max(1, LL[2] - p[2]); return [LL[0] + (p[0] - LL[0]) * k, LL[1] + (p[1] - LL[1]) * k, 0]; };
      const one = new Uint8Array(n);
      for (const list of parts) for (const o of list){
        if (o.type === 'flight') fill(o.pts.map(p => P(shq(p))), w, h, i => { one[i] = 1; });
        else strip(P(shq(o.a)), P(shq(o.b)), o.r0 * scale(C, o.a) * ss, o.r1 * scale(C, o.b) * ss, w, h, i => { one[i] = 1; });
      }
      for (let i = 0; i < n; i++) mask[i] += one[i] / layers;
    }
    for (let i = 0; i < n; i++) if (mask[i]){ const g = 1 - S.shade * mask[i]; buf[i * 3] *= g; buf[i * 3 + 1] *= g; buf[i * 3 + 2] *= g; }
  }
  // darts from far to near
  const all = parts.flat().map(o => ({o, z: o.pts ? P(o.pts[2])[2] : (P(o.a)[2] + P(o.b)[2]) / 2})).sort((p, q) => q.z - p.z);
  for (const {o} of all){
    const put = (i, k) => { buf[i * 3] = o.col[0] * k; buf[i * 3 + 1] = o.col[1] * k; buf[i * 3 + 2] = o.col[2] * k; };
    if (o.type === 'flight'){
      const nrm = unit(cross(o.v, o.d.dir)), l = unit(sub(S.lamp, o.pts[2])), k = .55 + .5 * Math.abs(dot(nrm, l));
      fill(o.pts.map(P), w, h, i => put(i, k));
    } else {
      const lat = unit(cross(o.d.dir, sub(C.cam, o.a))), l = unit(sub(S.lamp, o.a)), view = unit(sub(C.cam, o.a)), up = unit(cross(lat, o.d.dir));
      const face = dot(up, view) < 0 ? up.map(v => -v) : up;
      strip(P(o.a), P(o.b), o.r0 * scale(C, o.a) * ss, o.r1 * scale(C, o.b) * ss, w, h, (i, u, v) => {
        const nn = lat.map((q, j) => q * v + face[j] * Math.sqrt(Math.max(0, 1 - v * v))), dl = Math.max(0, dot(nn, l));
        let k = .35 + .75 * dl + .9 * Math.max(0, dl) ** 24;
        if (o.type === 'barrel' && (u * o.len / o.d.groove) % 1 < .35) k *= .55;
        put(i, k);
      }, P([o.a[0] + lat[0], o.a[1] + lat[1], o.a[2] + lat[2]]));
    }
  }
  // camera: average, blur, exposure, noise
  let img = new Float32Array(C.w * C.h * 3);
  for (let y = 0; y < C.h; y++) for (let x = 0; x < C.w; x++) for (let c = 0; c < 3; c++){ let v = 0; for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) v += buf[((y * ss + j) * w + x * ss + i) * 3 + c]; img[(y * C.w + x) * 3 + c] = v / (ss * ss); }
  for (let k = 0; k < blur; k++) img = box(img, C.w, C.h);
  const data = new Uint8ClampedArray(C.w * C.h * 4);
  for (let i = 0; i < C.w * C.h; i++){ for (let c = 0; c < 3; c++){ const v = img[i * 3 + c] * S.tint[c] * S.gain * light; data[i * 4 + c] = noise ? v + noise * (.6 + .8 * Math.sqrt(Math.max(0, v) / 255)) * rnd.gauss() : v; } data[i * 4 + 3] = 255; }
  return {w: C.w, h: C.h, data};
}
const scale = (C, p) => C.F / C.P(p)[2];
function box(a, w, h){
  const t = new Float32Array(a.length), o = new Float32Array(a.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++){ const k = (y * w + x) * 3 + c; t[k] = (a[x ? k - 3 : k] + 2 * a[k] + a[x < w - 1 ? k + 3 : k]) / 4; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++){ const k = (y * w + x) * 3 + c; o[k] = (t[y ? k - w * 3 : k] + 2 * t[k] + t[y < h - 1 ? k + w * 3 : k]) / 4; }
  return o;
}
function fill(p, w, h, f){
  let y0 = 1e9, y1 = -1e9; for (const q of p){ y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(h - 1, Math.ceil(y1)); y++){
    const xs = []; for (let i = 0; i < p.length; i++){ const a = p[i], b = p[(i + 1) % p.length], Y = y + .5; if ((a[1] <= Y) !== (b[1] <= Y)) xs.push(a[0] + (Y - a[1]) / (b[1] - a[1]) * (b[0] - a[0])); }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.max(0, Math.ceil(xs[k] - .5)); x <= Math.min(w - 1, Math.floor(xs[k + 1] - .5)); x++) f(y * w + x);
  }
}
/** Tube from a to b with radii in pixels; f(index, position 0..1, side −1..1). */
function strip(a, b, r0, r1, w, h, f, side){
  const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy || 1e-9, l = Math.sqrt(L), R = Math.max(r0, r1) + 1;
  const sg = side ? Math.sign(-dy * (side[0] - a[0]) + dx * (side[1] - a[1])) || 1 : 1;
  for (let y = Math.max(0, Math.floor(Math.min(a[1], b[1]) - R)); y <= Math.min(h - 1, Math.max(a[1], b[1]) + R); y++) for (let x = Math.max(0, Math.floor(Math.min(a[0], b[0]) - R)); x <= Math.min(w - 1, Math.max(a[0], b[0]) + R); x++){
    const px = x + .5 - a[0], py = y + .5 - a[1], u = (px * dx + py * dy) / L; if (u < 0 || u > 1) continue;
    const d = (-px * dy + py * dx) / l, r = Math.max(.5, r0 + (r1 - r0) * u); if (Math.abs(d) <= r) f(y * w + x, u, sg * d / r);
  }
}
