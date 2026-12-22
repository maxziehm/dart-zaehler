// Finds a dart by comparing two pictures of the board (before / after). No DOM access, so it also runs in Node tests.
//
// A dart is a straight line from its tip on the board towards the players. The camera pose tells which way that line
// may point in the picture, so shadows, moved wires and other changes can be told apart from a dart.
import { RAD, invert, project, homography, polar, scoreAt, median } from './board.js';

const D2R = Math.PI / 180;
const DART = 150, POINT = 20;                                      // typical length from the board to the end of the flight and of the visible steel point, mm

/* ---------- View: everything that stays the same until the camera moves ---------- */
/**
 * H = board→video frame, size = [w, h] of the frame. The view covers the board and the space in front of it,
 * scaled so that its longer side has at most `max` pixels.
 */
export function makeView(H, rings, pose, size, max = 720){
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (const [z, R] of [[0, 205], [120, 190]]) for (let a = 0; a < 360; a += 15){
    const p = pose.project3(...polar(a, R), z);
    x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]);
  }
  x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(size[0], Math.ceil(x1)); y1 = Math.min(size[1], Math.ceil(y1));
  const rect = {x: x0, y: y0, w: Math.max(16, x1 - x0), h: Math.max(16, y1 - y0)};
  const s = Math.min(1, max / Math.max(rect.w, rect.h)), w = Math.round(rect.w * s), h = Math.round(rect.h * s);
  const sx = w / rect.w, sy = h / rect.h;
  const V = {
    rect, w, h, rings, pose, size,
    H: [H[0] - x0 * H[6], H[1] - x0 * H[7], H[2] - x0 * H[8], H[3] - y0 * H[6], H[4] - y0 * H[7], H[5] - y0 * H[8], H[6], H[7], H[8]]
      .map((v, i) => i < 3 ? v * sx : i < 6 ? v * sy : v),
    p3: (x, y, z) => { const p = pose.project3(x, y, z); return [(p[0] - x0) * sx, (p[1] - y0) * sy]; },
    toFrame: p => [p[0] / sx + x0, p[1] / sy + y0]
  };
  V.Hi = invert(V.H);
  const c = project(V.H, 0, 0), a = project(V.H, 50, 0), b = project(V.H, 0, 50);
  V.mm = Math.sqrt(Math.abs((a[0] - c[0]) * (b[1] - c[1]) - (a[1] - c[1]) * (b[0] - c[0]))) / 50;   // pixels per mm
  // zone: 2 = board face, 1 = space in front of it where flights show up
  V.zone = new Uint8Array(w * h);
  const planes = [0, 40, 80, 120].map(z => { const q = [0, 90, 180, 270].map(t => polar(t, 170)); return invert(homography(q, q.map(p => V.p3(...p, z)))); });
  const list = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let k = 0; k < 4; k++){
    const p = project(planes[k], x + .5, y + .5), r = Math.hypot(p[0], p[1]);
    if (r < (k ? 190 : 205)){ const i = y * w + x; V.zone[i] = k ? 1 : 2; list.push(i); break; }
  }
  V.list = Int32Array.from(list);
  // areas of about one colour: the fields of the board, pieces of the black ring and of the wall. 0 = close to a wire
  V.field = new Uint16Array(w * h); V.fields = [];
  const limits = [RAD.ob, ...rings, RAD.do], tile = Math.max(8, Math.round(50 * V.mm)), cols = Math.ceil(w / tile);
  for (const i of V.list){
    const X = i % w, Y = i / w | 0, p = project(V.Hi, X + .5, Y + .5), r = Math.hypot(p[0], p[1]), t = (Math.atan2(p[0], -p[1]) / D2R + 369) % 360; let f;
    if (V.zone[i] !== 2) f = 100 + (Y / tile | 0) * cols + (X / tile | 0);
    else if (limits.some(v => Math.abs(v - r) < 2.2)) continue;
    else if (r > RAD.do) f = 82 + (t / 36 | 0);
    else if (r < RAD.ob) f = 81;
    else { if (r * Math.sin((9 - Math.abs(t % 18 - 9)) * D2R) < 2.2) continue; f = 1 + (limits.findIndex(v => r < v) - 1) * 20 + (t / 18 | 0); }
    V.field[i] = f; (V.fields[f] ??= []).push(i);
  }
  return V;
}

/* ---------- Difference picture ---------- */
/** 3×3 smoothing: a third of the noise, so dark barrels on black fields still show. Run once per picture. */
export function soften(img){
  const {w, h, data: d} = img, t = new Uint16Array(w * h * 4), o = new Uint8ClampedArray(w * h * 4), W = w * 4;
  for (let y = 0; y < h; y++) for (let k = y * W + 4, e = (y + 1) * W - 4; k < e; k++) t[k] = d[k - 4] + 2 * d[k] + d[k + 4];
  for (let y = 0; y < h; y++) for (let c = 0; c < 4; c++){ const k = y * W + c, e = (y + 1) * W - 4 + c; t[k] = 4 * d[k]; t[e] = 4 * d[e]; }
  for (let k = W, e = (h - 1) * W; k < e; k++) o[k] = (t[k - W] + 2 * t[k] + t[k + W] + 8) >> 4;
  for (let k = 0; k < W; k++){ o[k] = d[k]; o[(h - 1) * W + k] = d[(h - 1) * W + k]; }
  return {w, h, data: o};
}

const CLIP = 250;                                                  // from here on the camera may have cut off the true brightness
/** Difference between the colour a and the expected one b × g. If b was cut off, a may well be brighter than expected. */
const differs = (a, b, g) => { const d = a - Math.min(255, b * g); return d < 0 ? -d : b >= CLIP ? 0 : d; };
/** The share of light that is left if pixel k only became darker, by the same factor in all colours. 2 if it has another colour now. */
function lightLeft(A, B, k, gain, L, noise){
  let ab = 0, bb = 0, cut = 2; const b = [0, 1, 2].map(c => Math.min(255, B[k + c] * gain[c] * L));
  for (let c = 0; c < 3; c++) if (B[k + c] < CLIP){ ab += A[k + c] * b[c]; bb += b[c] * b[c]; } else cut = Math.min(cut, A[k + c] / b[c]);
  const f = bb ? ab / (bb + 1) : cut;
  for (let c = 0; c < 3; c++){
    const t = 4 + noise * 1.5 + .04 * A[k + c], d = A[k + c] - f * b[c];
    if (d < -t || d > t + (B[k + c] < CLIP ? 0 : .25 * f * b[c])) return 2;
  }
  return f;
}

/**
 * Strength of change per pixel after cancelling exposure drift and soft shadows of people. Expects softened pictures.
 * Returns {raw: strength, w: weight 0..1 of clear changes, c: certainty −1..1 for every pixel, v: strength without
 * shadows, T / low: thresholds, noise}. c = 0 unchanged, 0..1 changed, −1 evenly darker, which is probably a shadow.
 */
export function compare(V, before, after){
  const {w, h, list} = V, A = after.data, B = before.data, n = w * h, N = list.length;
  const gain = [1, 1, 1];
  for (let c = 0; c < 3; c++){
    const r = []; for (let j = c; j < N; j += 23){ const k = list[j] * 4 + c; if (B[k] > 12 && B[k] < CLIP && A[k] < CLIP) r.push((A[k] + 4) / (B[k] + 4)); }
    if (r.length > 50) gain[c] = median(r);
  }
  // brightness of coarse cells relative to that; the median of 3×3 cells ignores darts
  const cs = Math.max(12, Math.round(28 * V.mm)), gw = Math.ceil(w / cs), gh = Math.ceil(h / cs), cells = Array.from({length: gw * gh}, () => []);
  for (let j = 0; j < N; j += 11){
    const i = list[j], k = i * 4, b = B[k] * gain[0] + B[k + 1] * gain[1] + B[k + 2] * gain[2];
    if (b > 60 && b < 720 && B[k] < CLIP && B[k + 1] < CLIP && B[k + 2] < CLIP) cells[((i / w | 0) / cs | 0) * gw + ((i % w) / cs | 0)].push((A[k] + A[k + 1] + A[k + 2] + 12) / (b + 12));
  }
  const cm = cells.map(c => c.length > 8 ? median(c) : 1), cg = cm.map((_, i) => {
    const x = i % gw, y = i / gw | 0, v = [];
    for (let yy = Math.max(0, y - 1); yy <= Math.min(gh - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(gw - 1, x + 1); xx++) if (cells[yy * gw + xx].length > 8) v.push(cm[yy * gw + xx]);
    return v.length ? Math.min(1.5, Math.max(.6, median(v))) : 1;
  });
  const local = (x, y) => {
    const u = Math.min(gw - 1.001, Math.max(0, x / cs - .5)), v = Math.min(gh - 1.001, Math.max(0, y / cs - .5)), i = u | 0, j = v | 0, f = u - i, g = v - j, q = j * gw + i;
    const r = gw > 1 ? 1 : 0, d = gh > 1 ? gw : 0;
    return (cg[q] * (1 - f) + cg[q + r] * f) * (1 - g) + (cg[q + d] * (1 - f) + cg[q + d + r] * f) * g;
  };
  const raw = new Uint8Array(n), val = new Uint8Array(n), wt = new Float32Array(n), sure = new Float32Array(n), hist = new Uint32Array(256);
  let L = 1, lx = -99, ly = -1;
  for (let j = 0; j < N; j++){
    const i = list[j], k = i * 4, x = i % w, y = i / w | 0;
    if (y !== ly || x - lx >= 8 || x < lx){ L = local(x, y); lx = x; ly = y; }
    let m = 0;
    for (let c = 0; c < 3; c++){ const d = differs(A[k + c], B[k + c], gain[c] * L); if (d > m) m = d; }
    raw[i] = m + .5; hist[raw[i]]++;
  }
  let acc = 0, noise = 0; while (acc < N * .5) acc += hist[noise++];
  const T = Math.min(36, Math.max(10, noise * 5)), low = Math.min(T, Math.max(5, noise * 2.2 + 1)), deep = darkShadow(V, A, B, gain, raw, T, noise);
  for (let j = 0; j < N; j++){
    const i = list[j]; if (raw[i] < 5) continue;
    const x = i % w, y = i / w | 0, k = i * 4; if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1){ raw[i] = 0; continue; }
    L = local(x, y);
    // a camera that moved by a fraction of a pixel changes edges: allow half a pixel
    let m = 0;
    for (let c = 0; c < 3; c++){
      const d = differs(A[k + c], B[k + c], gain[c] * L), g = Math.max(Math.abs(B[k + 4 + c] - B[k - 4 + c]), Math.abs(B[k + w * 4 + c] - B[k - w * 4 + c])) * .5;
      m = Math.max(m, d - .5 * g);
    }
    raw[i] = val[i] = Math.max(0, m);
    if (m < low) continue;
    // shadow: the old colour times one common factor. Most keep more than half of the light, dark barrels do not
    const f = lightLeft(A, B, k, gain, L, noise), sh = f >= .96 ? 0 : deep && f < .54 && f > deep(x, y) ? 1 : Math.min(1, Math.max(0, (f - .4) / .14));
    sure[i] = sh > .5 ? -1 : Math.min(1, .25 + .75 * (m - low) / (T - low + 1)) * (1 - sh);
    val[i] = raw[i] * (1 - sh);
    if (m >= T) wt[i] = Math.min(1, .5 + (m - T) / (2 * T)) * (1 - .8 * sh);
  }
  // drop isolated pixels
  const out = new Float32Array(n);
  for (let j = 0; j < N; j++){
    const i = list[j]; if (!wt[i]) continue;
    let c = 0; for (const d of [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1]) if (wt[i + d]) c++;
    if (c >= 4) out[i] = wt[i];
  }
  return {raw, v: val, w: out, c: sure, T, low, noise, gain, b: B};
}

/**
 * A single hard lamp throws shadows as dark as a barrel. But the pattern of the board shows through a shadow: on both
 * sides of a wire the same share of the light is left, while a dart has its own colour. Starts at such places and
 * follows the shadow from there from cell to cell: it may get darker little by little, but not all of a sudden as where
 * a dark barrel begins. Returns null or a function (x, y) => share of the light from which on this is a shadow, 2 = never.
 */
function darkShadow({w, h, list, mm}, A, B, gain, raw, T, noise){
  const step = Math.max(2, Math.round(3.5 * mm)), cs = Math.max(4, Math.round(4 * mm)), gw = Math.ceil(w / cs), gh = Math.ceil(h / cs), size = gw * gh;
  const yes = new Float32Array(size), no = new Float32Array(size), votes = [], cell = (x, y) => (y / cs | 0) * gw + (x / cs | 0);
  for (let j = 0; j < list.length; j++){
    const i = list[j]; if (raw[i] < T) continue;
    const x = i % w, y = i / w | 0; if (x & 1 || y & 1) continue;
    for (let k = 0; k < 2; k++){
      const X = k ? x : x + step, Y = k ? y + step : y, o = Y * w + X; if (X >= w || Y >= h || raw[o] < T) continue;
      let most = 60, q = -1; for (let c = 0; c < 3; c++){ const d = Math.abs(B[i * 4 + c] - B[o * 4 + c]) * gain[c]; if (d > most){ most = d; q = c; } }
      if (q < 0) continue;                                         // the board has the same colour at both places
      const a = A[i * 4 + q], b = A[o * 4 + q], p = B[i * 4 + q] * gain[q], r = B[o * 4 + q] * gain[q], f = (a * p + b * r) / (p * p + r * r), g = cell((x + X) / 2, (y + Y) / 2);
      if (f < .95 && Math.abs((a - b) / (p - r) / Math.max(.03, f) - 1) < .3){ yes[g]++; votes.push([g, f]); } else no[g]++;
    }
  }
  if (votes.length < 5) return null;
  const near = (g, f) => { const x = g % gw, y = g / gw | 0; for (let b = Math.max(0, y - 1); b <= Math.min(gh - 1, y + 1); b++) for (let a = Math.max(0, x - 1); a <= Math.min(gw - 1, x + 1); a++) if (f(b * gw + a)) return true; return false; };
  const sure = Array.from({length: size}, (_, g) => { let y = 0, n = 0; near(g, c => { y += yes[c]; n += no[c]; }); return y > 5 * mm * mm && y > 3 * n; });
  if (!sure.includes(true)) return null;
  // how much looks like a shadow in every cell, and how dark is the darkest tenth of it?
  const all = new Float32Array(size), fit = new Float32Array(size), hist = new Uint16Array(size * 20), dark = new Float32Array(size).fill(1), least = new Float32Array(size).fill(1);
  for (let j = 0; j < list.length; j++){
    const i = list[j]; if (raw[i] < T) continue;
    const g = cell(i % w, i / w | 0), q = lightLeft(A, B, i * 4, gain, 1, noise); all[g]++; if (q < .97){ fit[g]++; hist[g * 20 + (q * 20 | 0)]++; }
  }
  for (let g = 0; g < size; g++) for (let k = 0, n = 0; k < 20 && fit[g]; k++){ n += hist[g * 20 + k]; if (n >= .1 * fit[g]){ dark[g] = k / 20; break; } }
  for (const [g, f] of votes) near(g, c => { least[c] = Math.min(least[c], f); });
  let limit = Float32Array.from(sure, (v, g) => v ? Math.max(dark[g], least[g] - .1) - .04 : 2);
  for (let again = 0; again < 12; again++) limit = limit.map((v, g) => {
    if (v < 2 || !all[g] || fit[g] < .8 * all[g]) return v;
    let m = 2; near(g, c => { m = Math.min(m, limit[c]); });
    return m < 2 && dark[g] > m - .08 ? dark[g] - .04 : 2;
  });
  return (x, y) => limit[cell(x, y)];
}

/* ---------- One dart in the difference picture ---------- */
/** How far (tangent of the angle) a dart from `tip` to `tail` leans away from sticking in straight. */
function lean(V, tip, tail){
  V.planes ??= [100, 120, 140].map(z => { const q = [0, 90, 180, 270].map(t => polar(t, 170)); return [z, invert(homography(q, q.map(p => V.p3(...p, z))))]; });
  const b = project(V.Hi, tip[0], tip[1]); let best = 9;
  if (Math.hypot(b[0], b[1]) > 300) return 9;
  for (const [z, Hz] of V.planes){ const t = project(Hz, tail[0], tail[1]), v = Math.hypot(t[0] - b[0], t[1] - b[1]) / z; if (v < best) best = v; }
  return best;
}

/**
 * Looks for the best dart in the change map D (from compare). `skip` marks pixels that are already explained by another
 * new dart, `block` pixels where older darts hide the board.
 *
 * A dart is a straight line: point, tube (barrel and shaft), flight. Step 1 collects lines that could be its axis,
 * step 2 lays a simple dart model on each of them and takes the one that explains the changes best, step 3 follows the
 * tube from the flight to the board and also uses faint traces. Positions are view pixels. Returns null or
 * {tip, tail, ux, uy: tip→tail, len, lean, score: explained change in mm², area: all of the change in mm², …}.
 */
export function findDart(V, D, {skip, block} = {}){
  const {w, h, list, mm} = V, W = D.w, cw = (w >> 1) + 1, ch = (h >> 1) + 1, cell = new Float32Array(cw * ch);
  let area = 0;
  for (let j = 0; j < list.length; j++){
    const i = list[j]; if (!W[i] || (skip && skip[i])) continue;
    const c = ((i / w | 0) >> 1) * cw + ((i % w) >> 1); if (W[i] > cell[c]) cell[c] = W[i]; area += W[i];
  }
  area /= mm * mm;
  if (area < 50) return null;
  // how long a dart can look in the picture
  const o = V.p3(0, 0, 0), far = Math.max(...[0, 45, 90, 135, 180, 225, 270, 315].map(a => { const t = V.p3(...polar(a, .45 * DART), DART); return Math.hypot(t[0] - o[0], t[1] - o[1]); }));
  const M = {V, D, skip, block, far, cell, cw, ch, half: Math.ceil(Math.max(far * 1.1, 110 * mm))};
  let best = null; const tried = [], off = (a, b, s) => Math.abs((a.ox + a.ux * s - b.ox) * b.uy - (a.oy + a.uy * s - b.oy) * b.ux);
  for (const l of [...longLines(M), ...starLines(M)]) for (const q of [l, alignThin(M, l)]){
    if (!q || (q !== l && tried.some(p => off(q, p, 60 * mm) < .5 * mm && off(q, p, -60 * mm) < .5 * mm))) continue;           // most of them end on the same axis
    if (q !== l) tried.push(q); const r = rate(M, q); if (r && (!best || r.score > best.score)) best = r;
  }
  if (!best) return null;
  const {ox, oy, ux, uy} = best.line, P = s => [ox + ux * s, oy + uy * s]; let tail = P(best.s3), t = null;
  if (best.len < 62 * mm){ t = fromBehind(M); if (t) tail = t.mid; }
  t ??= trace(M, ...P(best.s0 + best.dir * (best.b + 6 * mm)), -ux * best.dir, -uy * best.dir, Math.ceil(best.b + 6 * mm + Math.max(45 * mm, .35 * far)), [tail, DART]);
  const mid = t.sym ? t.mid : null, len = Math.hypot(tail[0] - t.tip[0], tail[1] - t.tip[1]) || 1;
  return {tip: t.tip, tail, mid, ux: (tail[0] - t.tip[0]) / len, uy: (tail[1] - t.tip[1]) / len, len, lean: lean(V, t.tip, tail), score: best.score, area, seen: t.seen, point: t.point, clear: t.clear, sym: t.sym, scale: t.scale};
}

/** Longest covered straight lines, at most 7 with clearly different directions. */
function longLines({V, far, half, cell, cw}){
  const mm = V.mm, px = [], py = [], pw = [];
  for (let c = 0; c < cell.length; c++) if (cell[c]){ px.push(c % cw); py.push(c / cw | 0); pw.push(cell[c]); }
  const n = px.length, mx = median(px), my = median(py), cand = [];
  let R = 0; for (let k = 0; k < n; k++) R = Math.max(R, Math.hypot(px[k] - mx, py[k] - my)); R = Math.ceil(R) + 3;
  const S = 2 * R + 1, grid = new Float32Array(S * S), used = new Uint8Array(S);
  const win = Math.max(12, Math.min(S, Math.round(Math.max(far * 1.15, 105 * mm) / 2)));
  for (let t = 0; t < 180; t += 2){
    const ux = Math.cos(t * D2R), uy = Math.sin(t * D2R);
    grid.fill(0); used.fill(0);
    for (let k = 0; k < n; k++){
      const x = px[k] - mx, y = py[k] - my, s = Math.round(x * ux + y * uy) + R, r = Math.round(y * ux - x * uy) + R, q = r * S + s;
      if (pw[k] > grid[q]) grid[q] = pw[k]; used[r] = 1;
    }
    let best = null;
    for (let r = 1; r < S - 1; r++){
      if (!used[r]) continue;
      const a = r * S; let sum = 0;
      const val = s => Math.max(grid[a + s], .8 * grid[a - S + s], .8 * grid[a + S + s]);
      for (let s = 0; s < S; s++){
        sum += val(s); if (s >= win) sum -= val(s - win);
        if (!best || sum > best.sum) best = {sum, r, s};
      }
    }
    if (best) cand.push({...best, ux, uy, t});
  }
  cand.sort((a, b) => b.sum - a.sum);
  const lines = [];
  for (const c of cand){
    if (lines.length >= 7 || c.sum < cand[0].sum * .35 || lines.some(p => Math.abs(((c.t - p.t + 270) % 180) - 90) < 9)) continue;
    const off = c.r - R, mid = c.s - R - win / 2;
    lines.push({t: c.t, ux: c.ux, uy: c.uy, ox: (mx + c.ux * mid - c.uy * off) * 2 + 1, oy: (my + c.uy * mid + c.ux * off) * 2 + 1});
  }
  return lines;
}

/** Thin things that stick out of the largest changed patch, which is nearly always the flight. */
function starLines({V, D, skip, cell, cw, ch, far}){
  const mm = V.mm, {w, h} = V, k = Math.max(2, Math.round(13 * mm / 2)), I = new Float64Array((cw + 1) * (ch + 1));
  for (let y = 0; y < ch; y++){ let r = 0; for (let x = 0; x < cw; x++){ r += cell[y * cw + x]; I[(y + 1) * (cw + 1) + x + 1] = I[y * (cw + 1) + x + 1] + r; } }
  let top = 0, cx = 0, cy = 0;
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++){
    const a = Math.max(0, x - k), b = Math.min(cw, x + k + 1), c = Math.max(0, y - k), d = Math.min(ch, y + k + 1);
    const v = I[d * (cw + 1) + b] - I[c * (cw + 1) + b] - I[d * (cw + 1) + a] + I[c * (cw + 1) + a]; if (v > top){ top = v; cx = x * 2 + 1; cy = y * 2 + 1; }
  }
  const at = (x, y) => { x |= 0; y |= 0; if (x < 0 || y < 0 || x >= w || y >= h) return 0; const i = y * w + x; return skip && skip[i] ? 0 : Math.max(0, D.c[i]); }, dirs = [];
  for (let t = 0; t < 360; t += 5){
    const ux = Math.cos(t * D2R), uy = Math.sin(t * D2R); let v = 0;
    for (let s = 6 * mm; s < Math.max(far * .9, 35 * mm); s++){
      const x = cx + ux * s, y = cy + uy * s, e = 6 * mm;
      v += Math.max(0, Math.max(at(x, y), at(x - uy * 1.6 * mm, y + ux * 1.6 * mm), at(x + uy * 1.6 * mm, y - ux * 1.6 * mm)) - .5 * (at(x - uy * e, y + ux * e) + at(x + uy * e, y - ux * e)));
    }
    dirs.push({t, v, ux, uy, ox: cx, oy: cy});
  }
  return dirs.filter((d, i) => d.v > 6 * mm && d.v >= dirs[(i + 1) % 72].v && d.v > dirs[(i + 71) % 72].v).sort((a, b) => b.v - a.v).slice(0, 4);
}

/** Robust straight line through everything thin near a first guess: barrel and shaft lie on the axis, flights need not. */
function alignThin({V, D, skip, half}, l){
  const {w, h, mm} = V, side = 14 * mm, buf = new Float32Array(Math.ceil(2 * side / .7) + 4);
  let {ox, oy, ux, uy} = l;
  for (let pass = 0; pass < 2; pass++){
    const rows = [];                                               // [position, offset, weight, tolerance]
    for (let s = -half; s <= half; s++){
      let n = 0, peak = 0;
      for (let r = -side; r <= side; r += .7){
        const x = ox + ux * s - uy * r | 0, y = oy + uy * s + ux * r | 0, i = y * w + x;
        const v = x < 0 || y < 0 || x >= w || y >= h || (skip && skip[i]) || !D.c[i] ? 0 : D.v[i];
        buf[n++] = v; if (Math.abs(r) <= [9, 4][pass] * mm && v > peak) peak = v;
      }
      if (peak < D.low) continue;
      const min = Math.max(D.low, .42 * peak), k = Math.min(1, .25 + .75 * (peak - D.low) / (D.T - D.low + 1)); let a = -1, b = 0;
      for (let i = 0; i < n + 3; i++){
        if (i < n && buf[i] >= min){ if (a < 0) a = i; b = i; }
        else if (a >= 0 && i - b > 2){ const r = -side + .7 * (a + b) / 2, wd = .7 * (b - a + 1); if (b - a > 1) rows.push(wd < 10.5 * mm ? [s, r, k * Math.min(1, wd / (2.5 * mm)), 1.2 * mm] : [s, r, .12 * k, .22 * wd]); a = -1; }
      }
    }
    const strong = rows.filter(q => q[2] >= .3); if (strong.length < 8) return null;
    let best = null, seed = 11; const rnd = n => { seed = (seed * 48271) % 2147483647; return seed % n; };
    for (let it = 0; it < (pass ? 100 : 200); it++){
      const p = strong[rnd(strong.length)], q = strong[rnd(strong.length)], ds = q[0] - p[0]; if (Math.abs(ds) < 12 * mm) continue;
      const b = (q[1] - p[1]) / ds, a = p[1] - b * p[0]; if (Math.abs(b) > (pass ? .12 : .45)) continue;
      let v = 0; for (const [s, r, k, t] of rows){ const d = (r - a - b * s) / t; if (d < 1 && d > -1) v += k * (1 - d * d); }
      if (!best || v > best.v) best = {v, a, b};
    }
    if (!best) return null;
    let {a, b} = best;
    for (let it = 0; it < 3; it++){
      let s0 = 0, s1 = 0, s2 = 0, t0 = 0, t1 = 0;
      for (const [s, r, q, t] of rows){ const d = (r - a - b * s) / t; if (Math.abs(d) >= 1) continue; const k = q * (1 - d * d) ** 2; s0 += k; s1 += k * s; s2 += k * s * s; t0 += k * r; t1 += k * r * s; }
      const det = s0 * s2 - s1 * s1; if (det < 1e-6) break;
      a = (t0 * s2 - t1 * s1) / det; b = (s0 * t1 - s1 * t0) / det;
    }
    const nx = ux - uy * b, ny = uy + ux * b, m = Math.hypot(nx, ny);
    ox += -uy * a; oy += ux * a; ux = nx / m; uy = ny / m;
  }
  return {ox, oy, ux, uy};
}

/** Best place of the dart model on one line, in both directions: explained changes minus covered unchanged pixels (mm²). */
function rate(M, line, min = 20){
  const {V, D, skip, block, half, far} = M, {w, h, mm} = V, {ox, oy, ux, uy} = line, n = 2 * half + 1;
  const pt = new Float32Array(n + 1), tu = new Float32Array(n + 1), fl = new Float32Array(n + 1);   // running sums of the gain per part
  const rows = Math.round(20 * mm), k = 1 / (mm * mm), C = D.c;
  // gain of a pixel at a distance from the axis: changed (times its certainty), shadow, hidden by another dart, unchanged
  const [tc, pc, ts, ps, tb, pb, tn, pn] = M.gain ??= [a => a < 3.7 ? 1 : a > 5 && a < 10 ? -.45 : 0, a => a < 1.4 ? 1.2 : a > 2.6 && a < 7 ? -.5 : 0, a => a < 3.7 ? .06 : 0, a => a < 1.4 ? .1 : 0,
    a => a < 3.7 ? -.04 : 0, a => a < 1.4 ? -.04 : 0, a => a < 3.3 ? -.35 : 0, a => a < 1.4 ? -.7 : 0].map(g => Float32Array.from({length: 2 * rows + 1}, (_, i) => g(Math.abs(i - rows) / mm)));
  let any = 0; const hop = mm > 1.15 ? 2 : 1;                       // every other row is enough in large pictures
  for (let i = 0; i < n; i += hop){
    const s = i - half + (hop - 1) / 2, cx = ox + ux * s + uy * rows, cy = oy + uy * s - ux * rows; let p = 0, t = 0, f = 0;
    for (let r = 0; r <= 2 * rows; r++){
      const x = cx - uy * r | 0, y = cy + ux * r | 0; if (x < 0 || y < 0 || x >= w || y >= h) continue;                            // unknown: neither for nor against
      const j = y * w + x, c = C[j]; if (skip !== undefined && skip !== null && skip[j]) continue;
      if (c > 0){ any += c; f += .8 * c; t += tc[r] * c; p += pc[r] * c; }
      else if (c < 0){ f -= .02; t += ts[r]; p += ps[r]; }
      else if (block !== undefined && block !== null && block[j]){ t += tb[r]; p += pb[r]; }
      else { f -= .2; t += tn[r]; p += pn[r]; }
    }
    for (let z = i; z < i + hop && z < n; z++){ pt[z + 1] = pt[z] + p * k; tu[z + 1] = tu[z] + t * k; fl[z + 1] = fl[z] + f * k; }
  }
  if (!any) return null;
  let best = null; const step = Math.max(1, Math.round(2 * mm));
  const at = s => [ox + ux * (s - half), oy + uy * (s - half)];
  M.lens ??= (() => {                                              // proportions for every apparent length
    const o = []; for (let len = Math.max(4, 8 * mm); len <= far * 1.05; len += step){
      // seen from the side the flight is long, from behind it is a disc around the axis
      const sin = Math.min(1, len / (DART * mm * 1.05)), c = len * .865, hz = (20 * sin + 14 * Math.sqrt(1 - sin * sin)) * mm, b = Math.round(Math.max(0, c - hz));
      o.push({len, b, e: Math.round(c + hz), tail: Math.round(len), pts: [.07, .14, .2].map(q => Math.round(q * len)).filter(q => q <= b)});
    }
    return o;
  })();
  const test = (dir, s0, z) => {                                   // returns false if it does not fit on the line
    const q = M.lens[z], s3 = s0 + dir * q.tail, sb = s0 + dir * q.b; if (s3 < 0 || s3 > n) return false;
    const se = Math.min(n, Math.max(0, s0 + dir * q.e)), flight = (fl[se] - fl[sb]) * dir, top = best ? best.score : min;
    let front = (tu[sb] - tu[s0]) * dir;
    for (const l of q.pts){ const sp = s0 + dir * l, v = (pt[sp] - pt[s0] + tu[sb] - tu[sp]) * dir; if (v > front) front = v; }
    if (front + flight <= top) return true;
    const l = lean(V, at(s0), at(s3)), score = front + flight - 100 * (Math.max(0, l - .45) / .2) ** 2;
    if (score > top) best = {score, s0: s0 - half, s3: s3 - half, dir, len: q.len, line, b: q.b, z};
    return true;
  };
  // rough search first, then the steps in between
  for (const dir of [1, -1]) for (let s0 = 0; s0 <= n; s0 += 2 * step) for (let z = 0; z < M.lens.length; z += 2) if (!test(dir, s0, z)) break;
  if (best) for (let again = 0, b = null; again < 3 && b !== best; again++){
    b = best; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++){ const s0 = b.s0 + half + i * step, z = b.z + j; if ((i || j) && s0 >= 0 && s0 <= n && z >= 0 && z < M.lens.length) test(b.dir, s0, z); }
  }
  return best;
}

/**
 * Follows the dart from (x0, y0) in the flight along (dx, dy) to the board and decides how far barrel and shaft (wide)
 * and the steel point (thin) reach. Every slice votes with its strength and width, also faint traces of a dark barrel on
 * a black field. Where nothing can be seen the usual proportions of a dart decide. `ref` = [point, mm]: a place on the
 * dart and its distance from the tip. `gone` marks pixels to leave out, `quick` skips the search for the shadow.
 */
function trace(M, x0, y0, dx, dy, n, ref, gone, quick){
  const {V, D, skip, block} = M, {w, h, mm} = V, hw = Math.ceil(12 * mm), m = 2 * hw + 1, N = n + 2;
  // straightened strips along the axis, summed up across so that means over any width are cheap
  const strip = map => {
    const I = new Float32Array(N * (m + 1));
    for (let t = 0; t < N; t++) for (let j = 0, acc = 0; j < m; j++){
      const q = j - hw, x = x0 + dx * (t - 1) - dy * q - .5, y = y0 + dy * (t - 1) + dx * q - .5;
      if (x >= 0 && y >= 0 && x < w - 1 && y < h - 1){
        const X = x | 0, Y = y | 0, f = x - X, g = y - Y, i = Y * w + X, z = Math.round(y) * w + Math.round(x);
        if (!(skip && skip[z]) && !(gone && gone[z])) acc += (map[i] * (1 - f) + map[i + 1] * f) * (1 - g) + (map[i + w] * (1 - f) + map[i + w + 1] * f) * g;
      }
      I[t * (m + 1) + j + 1] = acc;
    }
    return I;
  };
  const row = (I, t, a, b) => {                                    // sum of one row between the offsets a and b
    a = Math.max(0, a + hw + .5); b = Math.min(m, b + hw + .5); const o = (t + 1) * (m + 1), i = a | 0, j = Math.min(m - 1, b | 0);
    return b <= a ? 0 : I[o + j] + (I[o + j + 1] - I[o + j]) * (b - j) - I[o + i] - (I[o + i + 1] - I[o + i]) * (a - i);
  };
  const raw = strip(D.raw), val = strip(D.v), smooth = I => { const o = new Float32Array(I.length); for (let t = 1; t <= n; t++) for (let j = 0, k = t * (m + 1); j <= m; j++, k++) o[k] = (I[k - m - 1] + I[k] + I[k + m + 1]) / 3; return o; };
  const R = smooth(raw), S = smooth(val), mean = (I, t, a, b) => row(I, t, a, b) / (b - a);
  const hid = new Uint8Array(n), leans = new Float32Array(n), dist = new Float32Array(n), ray = quick ? leans : shadowLines(D, V, x0, y0, dx, dy, n);
  for (let t = 0; t < n; t++){
    const x = x0 + dx * t, y = y0 + dy * t, i = (y | 0) * w + (x | 0);
    hid[t] = x < 0 || y < 0 || x >= w || y >= h || (block && block[i]) ? 1 : 0;
    dist[t] = Math.hypot(x - ref[0][0], y - ref[0][1]); leans[t] = -.5 * (lean(V, [x, y], ref[0]) / .35) ** 2 + 3 * apex(D, V, x, y, dx, dy) + (quick ? 0 : 8 * ray[t]);
  }
  const m0 = D.noise * 1.5 + .5, core = Math.max(.9, 1.1 * mm), tube = new Float32Array(n + 1), pt = new Float32Array(n + 1), sum = new Float32Array(n + 1);
  let best = null;
  for (let o0 = -2.4; o0 <= 2.41; o0 += .6) for (let k = -.1; k <= .101; k += .02){
    for (let t = 0; t < n; t++){
      const o = o0 * mm + k * t, c = mean(R, t, o - core, o + core); let a = 0, b = 0, v = 0;
      if (c > m0){
        const e = Math.min(1, Math.max(0, (c - .5 * (mean(R, t, o - 6.6 * mm, o - 4.6 * mm) + mean(R, t, o + 4.6 * mm, o + 6.6 * mm))) / (.4 * c)));
        const wide = Math.min(1, Math.max(0, (Math.min(mean(R, t, o - 2.9 * mm, o - 1.7 * mm), mean(R, t, o + 1.7 * mm, o + 2.9 * mm)) / c - .3) / .3));
        v = Math.min(1, (c - m0) / (D.T - m0)) * e; const sh = Math.max(0, 1 - mean(S, t, o - core, o + core) / c);
        a = v * ((1 - sh) * (.5 + .5 * wide) - .2 * sh); b = v * ((1 - sh) * (1 - 1.3 * wide) + .08 * sh); v *= 1 - .8 * sh;
      } else if (!hid[t]){ a = -.06; b = -.25; }
      tube[t + 1] = tube[t] + a / mm; pt[t + 1] = pt[t] + b / mm; sum[t + 1] = sum[t] + v / mm;
    }
    for (let t = Math.ceil(6 * mm); t < n; t++){
      const s = dist[t] / ref[1], base = pt[t] + leans[t] - 6 * Math.abs(k) - .1 * Math.abs(o0);
      if (s <= 0) continue;
      for (let l = 0; l <= 40 * s; l++){
        const b = Math.max(0, t - l), q = l / s - POINT, e = base + tube[b] - pt[b] - (q < 0 ? Math.min(2, .5 * (q / 8) ** 2) : .5 * (q / 6) ** 2);
        if (!best || e > best.e) best = {e, t, l, s, k, o: o0 * mm, seen: sum[t], point: sum[t] - sum[b], end: sum[t] - sum[Math.max(0, Math.round(t - 3 * mm))]};
      }
    }
  }
  // smoothing makes the end look longer: the real end is where half of the strength before it is left
  const at = t => best.o + best.k * t, thin = Math.max(.7, .8 * mm), cut = t => t < 0 || t >= n ? 0 : mean(raw, t, at(t) - thin, at(t) + thin);
  let end = best.t - 1.6 * mm; const clear = best.end > 1;         // a faint end fades out later than it really is
  if (clear){
    end = Math.min(n - 1, best.t + 2); let full = 0, c = 0; for (let t = Math.round(best.t - 5 * mm); t < best.t - 1.5 * mm; t++){ full += cut(t); c++; }
    const half = Math.max(m0, .5 * full / Math.max(1, c)); while (end > best.t - 4 * mm && cut(end) < half) end--;
    end += .5;
  }
  return {tip: [x0 + dx * end - dy * at(end), y0 + dy * end + dx * at(end)], e: best.e, seen: best.seen, point: best.point, clear, scale: best.s};
}

/**
 * How well does a thin straight shadow start at the places 0..n on the axis? 0..1. It has to be thin (no shadow beside
 * it) and must not go on at the other side of the axis, because then it belongs to something else.
 */
function shadowLines(D, {w, h, mm}, x0, y0, dx, dy, n){
  const out = new Float32Array(n), all = [], C = D.c, f = 5 * mm, step = 1.5 * mm, k = 19;
  const dark = (x, y) => x >= 0 && y >= 0 && x < w && y < h && C[(y | 0) * w + (x | 0)] < 0 ? 1 : 0;
  // on black no shadow can be seen, which says nothing about the tip: such places are left out
  const black = (x, y) => { if (x < 0 || y < 0 || x >= w || y >= h) return true; const i = (y | 0) * w + (x | 0), j = i * 4; return C[i] >= 0 && Math.max(D.b[j], D.b[j + 1], D.b[j + 2]) < D.low / .35; };
  for (let a = 0; a < 360; a += 5){
    const v = new Float32Array(n), c = Math.cos(a * D2R), s = Math.sin(a * D2R), ex = dx * c - dy * s, ey = dy * c + dx * s; all.push(v);
    if (a > 150 && a < 210) continue;                              // that is where the dart itself is
    for (let t = 0; t < n; t++){
      let q = 0, m = 0;
      for (let i = 0; i < k; i++){
        const r = 3 * mm + i * step, X = x0 + dx * t + ex * r, Y = y0 + dy * t + ey * r; if (black(X, Y)) continue;
        m++; q += dark(X, Y) - .5 * (dark(X - ey * f, Y + ex * f) + dark(X + ey * f, Y - ex * f));
      }
      v[t] = m < 5 ? 0 : q / m * Math.min(1, m / 10);
    }
  }
  for (let i = 0; i < 72; i++) for (let t = 0; t < n; t++){ const v = all[i][t] - Math.max(0, all[(i + 36) % 72][t]); if (v > out[t]) out[t] = v; }
  return out;
}

/** The same in short, which also works when the shadow is wide or bent: 0..1, how clearly a thin shadow starts at (x, y), beside the axis (dx, dy). */
function apex(D, {w, h, mm}, x, y, dx, dy){
  const v = [];
  for (let a = 20; a <= 335; a += 15){
    if (a > 145 && a < 215) continue;                              // that is where the dart itself is
    const c = Math.cos(a * D2R), s = Math.sin(a * D2R), ex = dx * c - dy * s, ey = dy * c + dx * s; let n = 0;
    for (let r = 2; r <= 14; r += 1.5){ const X = x + ex * r * mm | 0, Y = y + ey * r * mm | 0; if (X >= 0 && Y >= 0 && X < w && Y < h && D.c[Y * w + X] < 0) n++; }
    v.push(n / 9);
  }
  return Math.max(...v) - median(v);
}

/** Seen from behind the flight is point-symmetric. Finds its centre and what is left over: barrel and point. */
function fromBehind(M){
  const {V, D, skip, far, half} = M, {w, h, mm, list} = V, n = w * h, on = new Uint8Array(n), px = [], py = [];
  let sx = 0, sy = 0, all = 0;
  for (let j = 0; j < list.length; j++){ const i = list[j]; if (D.c[i] > .3 && D.w[i] && !(skip && skip[i])){ on[i] = 1; all++; if (!(j % 3)){ px.push(i % w); py.push(i / w | 0); } } }
  if (px.length < 20) return null;
  const hit = (x, y) => { x = Math.round(x); y = Math.round(y); return x >= 0 && y >= 0 && x < w && y < h && on[y * w + x]; };
  const R = 21 * mm, share = (cx, cy) => { let v = 0; for (let k = 0; k < px.length; k++) if (Math.hypot(px[k] - cx, py[k] - cy) < R && hit(2 * cx - px[k], 2 * cy - py[k])) v++; return v; };
  for (let k = 0; k < px.length; k++){ sx += px[k]; sy += py[k]; }
  let c = {x: median(px), y: median(py), v: 0}; c.v = share(c.x, c.y);
  for (let st = 6 * mm; st > .4; st *= .5) for (let again = 0; again < 4; again++){
    let b = c; for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++){ const x = c.x + i * st, y = c.y + j * st, v = share(x, y); if (v > b.v) b = {x, y, v}; }
    if (b === c) break; c = b;
  }
  if (c.v < .5 * px.length) return null;
  // leave out everything that has a counterpart on the other side
  const gone = new Uint8Array(n), q = Math.max(1, Math.round(1.1 * mm)), r = Math.ceil(26 * mm), mid = [c.x + .5, c.y + .5];
  for (let y = Math.max(0, Math.floor(c.y - r)); y <= Math.min(h - 1, c.y + r); y++) for (let x = Math.max(0, Math.floor(c.x - r)); x <= Math.min(w - 1, c.x + r); x++)
    if (hit(2 * c.x - x, 2 * c.y - y) || hit(2 * c.x - x + q, 2 * c.y - y) || hit(2 * c.x - x - q, 2 * c.y - y) || hit(2 * c.x - x, 2 * c.y - y + q) || hit(2 * c.x - x, 2 * c.y - y - q)) gone[y * w + x] = 1;
  let best = null; const len = Math.ceil(Math.max(far * .9, 40 * mm)), ways = [];
  for (let t = 0; t < 360; t += 8){ const dx = Math.cos(t * D2R), dy = Math.sin(t * D2R); ways.push([trace(M, ...mid, dx, dy, len, [mid, 125], gone, true).e, dx, dy]); }
  for (const [, dx, dy] of ways.sort((a, b) => b[0] - a[0]).slice(0, 4)){ const g = trace(M, ...mid, dx, dy, len, [mid, 125], gone); if (!best || g.e > best.e) best = g; }
  if (best.seen < 4){                                     // tip hidden behind the flight: straight behind it is the best guess
    V.behind ??= (() => { const a = [0, 90, 180, 270].map(t => polar(t, 170)); return invert(homography(a, a.map(p => V.p3(...p, 120)))); })();
    return {tip: project(V.H, ...project(V.behind, ...mid)), mid, seen: 0, sym: c.v / px.length};
  }
  return {...best, mid, sym: c.v / px.length};
}

/** Changed pixels that belong to a found dart: near its axis, wider at the flight. */
export function dartPixels(V, D, d){
  const {w, mm, list} = V, out = [];
  for (let j = 0; j < list.length; j++){
    const i = list[j]; if (D.raw[i] < D.T) continue;
    const x = i % w + .5 - d.tip[0], y = (i / w | 0) + .5 - d.tip[1], s = x * d.ux + y * d.uy, r = Math.abs(y * d.ux - x * d.uy);
    if (s > -3 * mm && s < d.len + 26 * mm && r < (s > d.len * .45 ? 26 : 6) * mm) out.push(i);
  }
  return Int32Array.from(out);
}

/**
 * Which field was hit? The tip is known to about a millimetre across and one or two along the dart, sometimes worse.
 * Returns {xy: board position in mm, list: [{m, n, v, l, p}] with the most likely field first}.
 */
export function fieldOdds(V, d){
  const spread = d.clear ? 1.3 : d.seen > 3 ? 2.3 : 9, across = d.seen > 3 ? .95 : 6, mm = V.mm, sum = new Map(); let all = 0;
  const xy = project(V.Hi, ...d.tip);
  for (const [k, share] of [[1, .8], [3.2, .2]])                   // a few throws are far off, hence the wide second part
    for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++){
      const g = share * Math.exp(-(i * i + j * j) / 5.12), a = i * .625 * k * spread * mm, b = j * .625 * k * across * mm;
      const f = scoreAt(...project(V.Hi, d.tip[0] + d.ux * a - d.uy * b, d.tip[1] + d.uy * a + d.ux * b), V.rings);
      sum.set(f.l, {...f, p: (sum.get(f.l)?.p ?? 0) + g}); all += g;
    }
  return {xy, list: [...sum.values()].map(f => ({...f, p: f.p / all})).sort((a, b) => b.p - a.p)};
}

/** Changed area in mm², without lines thinner than about 2.5 mm: a board that has shifted a little only shows wires. */
export function solidArea(V, D, skip){
  const {w, list, mm} = V, W = D.w, r = Math.max(1, Math.round(1.25 * mm)), n = W.length; let a = 0;
  for (let j = 0; j < list.length; j++){
    const i = list[j]; if (!W[i] || (skip && skip[i]) || i < r * w || i >= n - r * w) continue;
    if (W[i - r] && W[i + r] && W[i - r * w] && W[i + r * w]) a += W[i];
  }
  return a / (mm * mm);
}

/**
 * Did something appear on the board or disappear? Compares the changed pixels with the colour the field has around
 * them: 1 = the new picture shows something foreign, −1 = the old one did, 0 = cannot tell.
 */
export function appears(V, D, before, after, px){
  const inside = new Uint8Array(V.w * V.h), by = new Map(); let a = 0, b = 0, n = 0;
  for (const i of px){ inside[i] = 1; const f = V.field[i]; if (f){ if (!by.has(f)) by.set(f, []); by.get(f).push(i); } }
  for (const [f, list] of by){
    const all = V.fields[f], step = Math.max(1, Math.floor(all.length / 300)), free = []; for (let j = 0; j < all.length; j += step) if (!inside[all[j]] && D.raw[all[j]] < D.T) free.push(all[j]);
    if (free.length < 12) continue;
    const m = [0, 1, 2].map(c => median(free.map(i => after.data[i * 4 + c])));
    for (const i of list){
      let p = 0, q = 0; for (let c = 0; c < 3; c++){ p = Math.max(p, Math.abs(after.data[i * 4 + c] - m[c])); q = Math.max(q, Math.abs(before.data[i * 4 + c] * D.gain[c] - m[c])); }
      a += p; b += q; n++;
    }
  }
  return n < 40 ? 0 : (a - b) / (a + b + 1);
}
