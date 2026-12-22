// Board geometry, camera model and automatic calibration. No DOM access, so it also runs in Node tests.
// Board coordinates are millimetres on the board face: origin = bull, x to the right (6), y down (3).
// Images are {w, h, data} with RGBA bytes.

export const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
export const RAD = {ib: 6.35, ob: 15.9, ti: 99, to: 107, di: 162, do: 170, edge: 225};
export const RINGS = [RAD.ti, RAD.to, RAD.di];
const D2R = Math.PI / 180;

/** Board point at clock angle `deg` (0 = middle of the 20) and radius `r`. */
export const polar = (deg, r) => [r * Math.sin(deg * D2R), -r * Math.cos(deg * D2R)];

/** The four points a calibration is stored as: outer double edge, middle of 20, 6, 3, 11. */
export const CALPTS = [0, 90, 180, 270].map(a => polar(a, RAD.do));

export function makeDart(m, n){
  if (!m || !n) return {m: 0, n: 0, v: 0, l: 'Miss'};
  if (n === 25) return m === 2 ? {m: 2, n: 25, v: 50, l: 'Bull'} : {m: 1, n: 25, v: 25, l: '25'};
  return {m, n, v: m * n, l: (m === 2 ? 'D' : m === 3 ? 'T' : '') + n};
}

/** `rings` = [treble inner, treble outer, double inner] as measured on this board (see refineBoard). */
export function scoreAt(x, y, rings = RINGS){
  const r = Math.hypot(x, y);
  if (r <= RAD.ib) return makeDart(2, 25);
  if (r <= RAD.ob) return makeDart(1, 25);
  if (r > RAD.do) return makeDart(0, 0);
  const a = Math.atan2(x, -y) / D2R;
  const n = ORDER[Math.floor(((a + 9 + 360) % 360) / 18)];
  return makeDart(r >= rings[2] ? 2 : r >= rings[0] && r <= rings[1] ? 3 : 1, n);
}

/* ---------- Linear algebra ---------- */
export function solve(A, b){
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++){
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++){
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}
export function mul(A, B){
  const C = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++)
    C[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[j + 3] + A[i * 3 + 2] * B[j + 6];
  return C;
}
export function invert(H){
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-18) return null;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map(v => v / det);
}
/** Homography that maps the 4 points `src` onto `dst`. */
export function homography(src, dst){
  const A = [], b = [];
  for (let i = 0; i < 4; i++){
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solve(A, b);
  return h ? [...h, 1] : null;
}
export function project(H, x, y){
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}
/** Scale image coordinates of a board→image homography. */
export const scaleH = (H, sx, sy = sx, ox = 0, oy = 0) => mul([sx, 0, ox, 0, sy, oy, 0, 0, 1], H);

/* ---------- Camera pose ---------- */
/**
 * Recovers where the camera stands relative to the board. `size` = [width, height] of the full video frame.
 * Returns project3(x, y, z) with z = distance in mm in front of the board face, plus viewing angle and distance.
 */
export function cameraPose(H, size){
  const cx = size[0] / 2, cy = size[1] / 2, W = Math.max(size[0], size[1]);
  const K = mul([1, 0, -cx, 0, 1, -cy, 0, 0, 1], H);          // principal point in the middle of the frame
  const [a, d, , b, e, , c, g] = K;
  // r1·r2 = 0 and |r1| = |r2| give the focal length; blended with a typical phone lens because the
  // equations say little when the camera looks at the board almost head-on.
  const A = [a * d + b * e, a * a + b * b - d * d - e * e].map(v => v / (W * W));
  const B = [-c * g, g * g - c * c];
  const s = (a * a + b * b + d * d + e * e) / (W * W);
  const w0 = 1 / (0.76 * 0.76), lam = 0.02 * s * s;
  let w = (A[0] * B[0] + A[1] * B[1] + lam * w0) / (A[0] * A[0] + A[1] * A[1] + lam);
  w = Math.min(1 / (0.5 * 0.5), Math.max(1 / (1.6 * 1.6), w));
  const f = W / Math.sqrt(w);
  let r1 = [K[0] / f, K[3] / f, K[6]], r2 = [K[1] / f, K[4] / f, K[7]], t = [K[2] / f, K[5] / f, K[8]];
  let k = 2 / (Math.hypot(...r1) + Math.hypot(...r2));
  if (t[2] < 0) k = -k;
  r1 = r1.map(v => v * k); r2 = r2.map(v => v * k); t = t.map(v => v * k);
  let n = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
  const nl = Math.hypot(...n); n = n.map(v => -v / nl);        // points from the board towards the players
  const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const cam = [-dot(r1, t), -dot(r2, t), -dot(n, t)];           // camera position in board coordinates
  return {
    f, cam, dist: Math.hypot(...t),
    angle: Math.atan2(Math.hypot(cam[0], cam[1]), cam[2]) / D2R, // 0 = straight on
    depth: (x, y, z = 0) => r1[2] * x + r2[2] * y + n[2] * z + t[2],
    project3(x, y, z){
      const X = r1[0] * x + r2[0] * y + n[0] * z + t[0], Y = r1[1] * x + r2[1] * y + n[1] * z + t[1], Z = r1[2] * x + r2[2] * y + n[2] * z + t[2];
      return [f * X / Z + cx, f * Y / Z + cy];
    }
  };
}

/* ---------- Edge based refinement ---------- */
// Every wire of the board separates two known colours. For each sample on a wire we look for the strongest
// matching colour change along its normal and move the whole model there (least squares, robust weights).
const COL = {k: [35, 35, 35], c: [215, 205, 180], r: [195, 60, 50], g: [30, 130, 75]};
const EDGES = (() => {
  const out = [];
  const add = (x, y, nx, ny, a, b, lim, ring) => {
    const d = [COL[b][0] - COL[a][0], COL[b][1] - COL[a][1], COL[b][2] - COL[a][2]], l = Math.hypot(...d);
    out.push({x, y, nx, ny, d: d.map(v => v / l), lim, ring});
  };
  for (let s = 0; s < 20; s++){
    const black = s % 2 === 0, S = black ? 'k' : 'c', R = black ? 'r' : 'g', S2 = black ? 'c' : 'k', R2 = black ? 'g' : 'r';
    // wire between segment s and s+1; normal points clockwise
    const a = s * 18 + 9, nx = Math.cos(a * D2R), ny = Math.sin(a * D2R);
    for (const r of [34, 44, 54, 64, 74, 84, 93, 113, 121, 129, 137, 145, 153]){ const [x, y] = polar(a, r); add(x, y, nx, ny, S, S2, r * 0.13, -1); }
    for (const r of [103, 166]){ const [x, y] = polar(a, r); add(x, y, nx, ny, R, R2, r * 0.13, -1); }
    // rings; normal points outwards
    for (const da of [-6, -3, 0, 3, 6]){
      const b = s * 18 + da, ox = Math.sin(b * D2R), oy = -Math.cos(b * D2R);
      // stored on the unit circle, scaled to the measured radius of their ring
      for (const [i, p, q] of [[0, S, R], [1, R, S], [2, S, R], [3, R, 'k']]) add(ox, oy, ox, oy, p, q, 7, i);
    }
  }
  return out;
})();

function sampler(img){
  const {w, h, data} = img;
  return (x, y, o, k) => {                                       // bilinear, writes rgb to o[k..k+2]
    x -= .5; y -= .5;
    if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) return false;
    const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = (y0 * w + x0) * 4, j = i + w * 4;
    const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, d = fx * fy;
    o[k] = a * data[i] + b * data[i + 4] + c * data[j] + d * data[j + 4];
    o[k + 1] = a * data[i + 1] + b * data[i + 5] + c * data[j + 1] + d * data[j + 5];
    o[k + 2] = a * data[i + 2] + b * data[i + 6] + c * data[j + 2] + d * data[j + 6];
    return true;
  };
}

/** For all wire samples: offset (mm) to the best matching colour edge within ±range and its strength. */
function measure(img, H, rings, range, out){
  const radii = [...rings, RAD.do], get = sampler(img), step = Math.max(.35, range / 16), gap = 2.2;
  const pad = Math.ceil(gap / step), m = Math.ceil(range / step), len = 2 * (m + pad) + 1;
  const prof = new Float32Array(len * 3);
  let n = 0;
  for (let e = 0; e < EDGES.length; e++){
    const E = EDGES[e], f = E.ring < 0 ? 1 : radii[E.ring];
    out.w[e] = 0;
    let ok = true;
    for (let i = 0; i < len && ok; i++){
      const s = (i - m - pad) * step, p = project(H, E.x * f + E.nx * s, E.y * f + E.ny * s);
      ok = get(p[0], p[1], prof, i * 3);
    }
    if (!ok) { out.w[e] = -1; continue; }
    n++;
    const lim = Math.min(m, Math.floor(E.lim / step));
    let best = -1e9, bi = 0;
    const val = i => {
      const p = (i + m + 2 * pad) * 3, q = (i + m) * 3;
      return (prof[p] - prof[q]) * E.d[0] + (prof[p + 1] - prof[q + 1]) * E.d[1] + (prof[p + 2] - prof[q + 2]) * E.d[2];
    };
    for (let i = -lim; i <= lim; i++){ const v = val(i) * (1 - .25 * Math.abs(i) / (lim + 1)); if (v > best){ best = v; bi = i; } }
    // centre of the plateau around the maximum (the wire itself is a couple of mm wide)
    let sw = 0, sx = 0;
    for (let i = Math.max(-lim, bi - pad); i <= Math.min(lim, bi + pad); i++){ const v = val(i) - best * .6; if (v > 0){ sw += v; sx += v * i; } }
    out.d[e] = (sw ? sx / sw : bi) * step;
    out.w[e] = Math.max(0, best);
  }
  return n;
}

/**
 * Aligns a rough board→image homography with the wires in the image and measures the ring widths of this board.
 * Returns {H, rings, quality 0..1, rms (mm), visible 0..1} – quality is the share of wire samples that match.
 */
export function refineBoard(img, H0, {ranges = [14, 11, 8, 6, 4.5, 3.5, 3, 3, 3], minContrast = 14, rings = RINGS} = {}){
  let H = H0.slice(); rings = rings.slice();
  const out = {d: new Float32Array(EDGES.length), w: new Float32Array(EDGES.length)};
  for (const range of ranges){
    measure(img, H, rings, range, out);
    const med = median(Array.from(out.w).filter(v => v > 0)) || 1;
    if (range <= 6) for (let i = 0; i < 3; i++){                  // ring radii differ by a few mm between makes
      const d = []; for (let e = 0; e < EDGES.length; e++) if (EDGES[e].ring === i && out.w[e] > minContrast) d.push(out.d[e]);
      if (d.length < 40) continue;
      const m = median(d), r = Math.max(RINGS[i] - 5, Math.min(RINGS[i] + 5, rings[i] + m)), used = r - rings[i];
      rings[i] = r; for (let e = 0; e < EDGES.length; e++) if (EDGES[e].ring === i) out.d[e] -= used;
    }
    const AtA = Array.from({length: 8}, () => new Float64Array(8)), Atb = new Float64Array(8);
    const abs = []; for (let e = 0; e < EDGES.length; e++) if (out.w[e] > minContrast) abs.push(Math.abs(out.d[e]));
    if (abs.length < 60) break;
    const c = Math.max(1.2, 3 * median(abs)), k = 1 / 170, radii = [...rings, RAD.do];
    for (let e = 0; e < EDGES.length; e++){
      const g = out.w[e]; if (g <= minContrast) continue;
      const E = EDGES[e], d = out.d[e], u = d / c, f = E.ring < 0 ? k : radii[E.ring] * k; if (Math.abs(u) >= 1) continue;
      const w = Math.min(1, g / med) * (1 - u * u) ** 2, x = E.x * f, y = E.y * f, q = E.nx * x + E.ny * y;
      const row = [E.nx * x, E.nx * y, E.nx, E.ny * x, E.ny * y, E.ny, -q * x, -q * y];
      for (let i = 0; i < 8; i++){ Atb[i] += w * row[i] * d * k; for (let j = i; j < 8; j++) AtA[i][j] += w * row[i] * row[j]; }
    }
    for (let i = 0; i < 8; i++){ AtA[i][i] += 1e-3; for (let j = 0; j < i; j++) AtA[i][j] = AtA[j][i]; }
    const p = solve(AtA.map(r => Array.from(r)), Array.from(Atb));
    if (!p) break;
    const N = [k, 0, 0, 0, k, 0, 0, 0, 1], Ni = [170, 0, 0, 0, 170, 0, 0, 0, 1];
    const G = mul(Ni, mul([1 + p[0], p[1], p[2], p[3], 1 + p[4], p[5], p[6], p[7], 1], N));
    H = mul(H, G); H = H.map(v => v / H[8]);
  }
  return {H, rings, ...boardQuality(img, H, rings, minContrast)};
}

/** How well the model sits on the image: share of wire samples with the right colour change within 2 mm. */
export function boardQuality(img, H, rings = RINGS, minContrast = 14){
  const out = {d: new Float32Array(EDGES.length), w: new Float32Array(EDGES.length)};
  const n = measure(img, H, rings, 4, out);
  if (n < EDGES.length * .35) return {quality: 0, rms: 99, visible: n / EDGES.length};
  const med = median(Array.from(out.w).filter(v => v > 0)) || 0, min = Math.max(minContrast, med * .3);
  let good = 0, ss = 0;
  for (let e = 0; e < EDGES.length; e++) if (out.w[e] > min && Math.abs(out.d[e]) < 2){ good++; ss += out.d[e] ** 2; }
  return {quality: good / n, rms: Math.sqrt(ss / Math.max(1, good)), visible: n / EDGES.length};
}

export function median(a){
  if (!a.length) return 0;
  const b = Float64Array.from(a).sort();
  return b[b.length >> 1];
}

/* ---------- Finding the board without help ---------- */
/**
 * Red/green fields of the double and treble rings as blobs. Works on the local colour contrast (red-green balance
 * minus its average in the neighbourhood), so tinted light and coloured walls cancel out.
 */
function ringFields(img, thr){
  const {w, h, data} = img, n = w * h, c = new Float32Array(n), I = new Float64Array((w + 1) * (h + 1));
  for (let i = 0, k = 0; i < n; i++, k += 4) c[i] = (data[k] - data[k + 1]) / (data[k] + data[k + 1] + 40);
  for (let y = 0; y < h; y++){ let s = 0; for (let x = 0; x < w; x++){ s += c[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + s; } }
  const R = Math.round(.045 * Math.max(w, h)), sign = new Int8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){
    const x0 = Math.max(0, x - R), x1 = Math.min(w, x + R + 1), y0 = Math.max(0, y - R), y1 = Math.min(h, y + R + 1), W = w + 1;
    const d = c[y * w + x] - (I[y1 * W + x1] - I[y0 * W + x1] - I[y1 * W + x0] + I[y0 * W + x0]) / ((x1 - x0) * (y1 - y0));
    sign[y * w + x] = d > thr ? 1 : d < -thr ? -1 : 0;
  }
  const seen = new Uint8Array(n), stack = [], out = [];
  for (let s = 0; s < n; s++){
    if (!sign[s] || seen[s]) continue;
    const col = sign[s]; let m = 0, sx = 0, sy = 0; seen[s] = 1; stack.push(s);
    while (stack.length){
      const i = stack.pop(), x = i % w, y = (i / w) | 0; m++; sx += x; sy += y;
      if (x && !seen[i - 1] && sign[i - 1] === col){ seen[i - 1] = 1; stack.push(i - 1); }
      if (x < w - 1 && !seen[i + 1] && sign[i + 1] === col){ seen[i + 1] = 1; stack.push(i + 1); }
      if (y && !seen[i - w] && sign[i - w] === col){ seen[i - w] = 1; stack.push(i - w); }
      if (y < h - 1 && !seen[i + w] && sign[i + w] === col){ seen[i + w] = 1; stack.push(i + w); }
    }
    if (m >= 7 && m < n * .012) out.push({x: sx / m + .5, y: sy / m + .5, m, col});
  }
  return out.sort((p, q) => q.m - p.m).slice(0, 220);
}
/** Least squares ellipse through points; returns conic [a,b,c,d,e,f] for ax²+bxy+cy²+dx+ey+f=0 or null. */
function fitEllipse(pts){
  const n = pts.length; if (n < 5) return null;
  let mx = 0, my = 0; for (const p of pts){ mx += p[0]; my += p[1]; } mx /= n; my /= n;
  let s = 0; for (const p of pts) s += Math.hypot(p[0] - mx, p[1] - my); s = n / s;
  const A = Array.from({length: 5}, () => new Array(5).fill(0)), B = new Array(5).fill(0);
  for (const p of pts){                                          // a + c = 1 keeps it an ellipse for ring-like data
    const x = (p[0] - mx) * s, y = (p[1] - my) * s, r = [x * x - y * y, x * y, x, y, 1], t = -y * y;
    for (let i = 0; i < 5; i++){ B[i] += r[i] * t; for (let j = 0; j < 5; j++) A[i][j] += r[i] * r[j]; }
  }
  const q = solve(A, B); if (!q) return null;
  const a = q[0], b = q[1], c = 1 - q[0], d = q[2], e = q[3], f = q[4];
  if (4 * a * c - b * b <= .02) return null;
  return ellipseParams(a, b, c, d, e, f, mx, my, s);
}
function ellipseParams(a, b, c, d, e, f, mx, my, s){
  const D = 4 * a * c - b * b, x0 = (b * e - 2 * c * d) / D, y0 = (b * d - 2 * a * e) / D;
  const F = a * x0 * x0 + b * x0 * y0 + c * y0 * y0 - f; if (F <= 0) return null;
  // matrix M maps offsets from the centre onto the unit circle: |L·p| = 1 with LᵀL = [[a,b/2],[b/2,c]]/F
  const p = a / F, q = b / 2 / F, r = c / F, l11 = Math.sqrt(p), l12 = q / l11, l22 = Math.sqrt(r - l12 * l12);
  if (!(l22 > 0)) return null;
  return {x: x0 / s + mx, y: y0 / s + my, L: [l11 * s, l12 * s, l22 * s], area: Math.PI / (l11 * l22 * s * s)};
}
const onEllipse = (E, x, y) => { x -= E.x; y -= E.y; return Math.hypot(E.L[0] * x + E.L[1] * y, E.L[2] * y); };

/** Colour pattern test: share of neighbouring fields that differ the way they should (red/green, black/white). */
export function patternScore(img, H){
  const get = sampler(img), v = new Float32Array(3); let ok = 0, n = 0;
  for (const [r, ring] of [[60, 0], [80, 0], [122, 0], [148, 0], [103, 1], [166, 1]]){
    const a = [];
    for (let s = 0; s < 20; s++){
      const p = project(H, ...polar(s * 18, r));
      if (!get(p[0], p[1], v, 0)) { a.push(null); continue; }
      a.push(ring ? (v[0] - v[1]) / (v[0] + v[1] + 20) : -(v[0] + v[1] + v[2]));
    }
    for (let s = 0; s < 20; s++){
      const p = a[s], q = a[(s + 1) % 20]; if (p === null || q === null) continue;
      n++; if ((s % 2 ? q - p : p - q) > (ring ? .1 : 25)) ok++; // rings need a real change from red to green
    }
  }
  return n < 60 ? 0 : ok / n;
}

/**
 * Finds the board in a full camera frame. `up` = direction of the 20 in degrees (0 = top of the image).
 * Returns {H, quality, rms} in coordinates of `img`, or null.
 */
export function findBoard(img, {up = 0} = {}){
  const small = shrink(img, Math.min(1, 560 / Math.max(img.w, img.h))), all = [];
  for (const thr of [.16, .1, .25]){
    for (const E of ringEllipses(ringFields(small, thr), small.w, small.h)) for (const R of [166, 103]){
      const c = bestPattern(small, E, R, up); if (c && c.score >= .68) all.push(c);
    }
    if (all.some(c => c.score > .9)) break;
  }
  // the treble ring taken for the double ring can show the same colours: the wires decide
  let best = null;
  for (const c of all.sort((a, b) => b.score - a.score).slice(0, 6)){
    const r = refineBoard(small, c.H, {ranges: [16, 13, 10, 8, 6, 5, 4]}), q = r.quality * patternScore(small, r.H);
    if (!best || q > best.q) best = {...r, q};
  }
  if (!best) return null;
  const fine = refineBoard(img, scaleH(best.H, img.w / small.w, img.h / small.h), {ranges: [7, 5, 4, 3, 3, 3, 3], rings: best.rings});
  return fine.quality > .5 && patternScore(img, fine.H) > .8 ? fine : null;
}

/** RANSAC: ellipses on which many red and green fields sit, alternating in colour. */
function ringEllipses(F, w, h){
  const n = F.length, out = [], used = new Uint8Array(n); if (n < 8) return out;
  let seed = 7; const rnd = m => { seed = (seed * 48271) % 2147483647; return seed % m; };
  const inliers = (E, tol) => {
    const bins = new Array(24).fill(0); let cnt = 0; const list = [];
    for (let i = 0; i < n; i++){
      const p = F[i]; if (used[i] || Math.abs(onEllipse(E, p.x, p.y) - 1) > tol) continue;
      const x = p.x - E.x, y = p.y - E.y, k = Math.floor((Math.atan2(E.L[2] * y, E.L[0] * x + E.L[1] * y) / (2 * Math.PI) + 1) * 24) % 24;
      if (!bins[k]) cnt++; bins[k] = p.col; list.push(i);
    }
    let alt = 0; for (let k = 0; k < 24; k++) if (bins[k] && (bins[k] === -bins[(k + 1) % 24] || bins[k] === -bins[(k + 2) % 24])) alt++;
    return {list, score: cnt + alt};
  };
  for (let round = 0; round < 3; round++){
    let best = null;
    for (let it = 0; it < 2500; it++){
      const a = rnd(n); if (used[a]) continue;
      const ids = [a]; let guard = 0;
      while (ids.length < 5 && guard++ < 40){ const j = rnd(n); if (!used[j] && !ids.includes(j) && F[j].m < 5 * F[a].m && F[a].m < 5 * F[j].m) ids.push(j); }
      if (ids.length < 5) continue;
      const E = fitEllipse(ids.map(i => [F[i].x, F[i].y])); if (!okEllipse(E, w, h)) continue;
      const r = inliers(E, .03); if (!best || r.score > best.score) best = {E, ...r};
    }
    if (!best || best.score < 14) break;
    for (let k = 0; k < 4; k++){
      const E = fitEllipse(best.list.map(i => [F[i].x, F[i].y])); if (!okEllipse(E, w, h)) break;
      const r = inliers(E, .025); if (r.score < best.score && k) break; best = {E, ...r};
    }
    out.push(best.E); best.list.forEach(i => used[i] = 1);
  }
  return out;
}
function okEllipse(E, w, h){
  if (!E || E.area < .006 * w * h || E.area > 1.6 * w * h) return false;
  const [a, b, c] = E.L, t = a * a + b * b + c * c, d = a * c, q = Math.sqrt(Math.max(0, t * t / 4 - d * d));
  return (t / 2 - q) / (t / 2 + q) > .05;                         // axis ratio above ~0.22
}

/** Tries all rotations and perspective shifts for "this ellipse is the circle with radius R". */
function bestPattern(img, E, R, up){
  const [l1, l2, l3] = E.L, A = [l1, l2, -l1 * E.x - l2 * E.y, 0, l3, -l3 * E.y, 0, 0, 1], Ai = invert(A); // image → unit circle
  let best = null;
  for (let ring = 0; ring <= 4; ring++) for (let k = 0; k < (ring ? 12 : 1); k++){
    const v = ring * .07, a = k * 30 * D2R, c = Math.cos(a), s = Math.sin(a), g = 1 / Math.sqrt(1 - v * v);
    // projective map that keeps the unit circle but moves its centre by v in direction a
    const B = [1 + (g - 1) * c * c, (g - 1) * c * s, g * v * c, (g - 1) * c * s, 1 + (g - 1) * s * s, g * v * s, g * v * c, g * v * s, g];
    const base = mul(Ai, mul(B, [1 / R, 0, 0, 0, 1 / R, 0, 0, 0, 1]));
    // which rotation puts the 20 towards `up`?
    const ctr = project(base, 0, 0);
    let a0 = 0, bd = 1e9;
    for (let t = 0; t < 360; t += 3){
      const p = project(base, ...polar(t, R)), dir = Math.atan2(p[0] - ctr[0], -(p[1] - ctr[1])) / D2R;
      const d = Math.abs(((dir - up + 540) % 360) - 180); if (d < bd){ bd = d; a0 = t; }
    }
    for (let t = a0 - 18; t < a0 + 18; t += 3){
      const cs = Math.cos(t * D2R), sn = Math.sin(t * D2R), H0 = mul(base, [cs, -sn, 0, sn, cs, 0, 0, 0, 1]), H = H0.map(q => q / H0[8]);
      const score = patternScore(img, H);
      if (!best || score > best.score) best = {H, score};
    }
  }
  return best;
}

/** Area averaged downscale. */
export function shrink(img, s){
  if (s >= 1) return img;
  const w = Math.max(1, Math.round(img.w * s)), h = Math.max(1, Math.round(img.h * s)), out = new Uint8ClampedArray(w * h * 4);
  const fx = img.w / w, fy = img.h / h, n = Math.max(1, Math.round(Math.max(fx, fy)));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++){
      const k = (Math.min(img.h - 1, (y + (j + .5) / n) * fy | 0) * img.w + Math.min(img.w - 1, (x + (i + .5) / n) * fx | 0)) * 4;
      r += img.data[k]; g += img.data[k + 1]; b += img.data[k + 2];
    }
    const o = (y * w + x) * 4, q = n * n; out[o] = r / q; out[o + 1] = g / q; out[o + 2] = b / q; out[o + 3] = 255;
  }
  return {w, h, data: out};
}

/** Turns the calibration by whole segments (if the 20 was assumed at the wrong place). */
export function rotateBoard(H, segments){
  const a = segments * 18 * D2R, c = Math.cos(a), s = Math.sin(a), R = mul(H, [c, -s, 0, s, c, 0, 0, 0, 1]);
  return R.map(v => v / R[8]);
}
