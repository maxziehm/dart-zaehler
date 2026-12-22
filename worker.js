// Runs the picture analysis next to the user interface, so that scoring, speech and buttons never wait for it.
// Where a worker cannot do that, app.js calls createHandler() itself and everything runs on the page.
//
// Messages in: {cmd: 'start', cal, size} · {cmd: 'stop'} · {cmd: 'restart'} · {cmd: 'forget', id}
//              {cmd: 'frame', now, small, rect, src, w, h}   one camera picture for the tracker: the part `rect` of it
//                                               scaled down, and the whole one (src) if it was asked for
//              {cmd: 'find', src, w, h, near, up}  look for the board (near = last known calibration)
//              {cmd: 'fit', src, w, h, cal}     improve a rough calibration
// Messages out: every tracker event · {type: 'done', soon, full, view: {rect, w, h}} after each frame: how soon and as what
//              the next one should come · {type: 'found', cal, light} ·
//              {type: 'pictures', id, before, after} JPEGs of a dart, for checking it later
import { boardQuality, findBoard, patternScore, project, polar, refineBoard, scaleH } from './board.js';
import { Tracker } from './tracker.js';

const surface = (w, h) => typeof OffscreenCanvas === 'undefined' ? Object.assign(document.createElement('canvas'), {width: w, height: h}) : new OffscreenCanvas(w, h);

export function createHandler(post){
  const pads = new Map(), late = [];
  // reads a part of the source at a given size; one canvas per size is kept
  const read = (src, r, w, h) => {
    const key = w + 'x' + h; let c = pads.get(key);
    if (!c){
      if (pads.size > 5) pads.delete(pads.keys().next().value);
      c = surface(w, h).getContext('2d', {willReadFrequently: true}); c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'medium'; pads.set(key, c);
    }
    c.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, w, h);
    return {w, h, data: c.getImageData(0, 0, w, h).data};
  };
  const tracker = new Tracker(e => {
    if (e.type === 'dart'){ const {shot, ...rest} = e; post({...rest, size: [shot.w, shot.h]}); late.push([e.id, tracker.before, shot]); }
    else { const {shot, ...rest} = e; post(rest); }
  });

  const run = {
    start({cal, size}){ tracker.start(cal, size); }, stop(){ tracker.stop(); }, restart(){ tracker.restart(); }, forget({id}){ tracker.forget(id); },
    frame({src, small, rect, now}){
      let soon = false, full = false; const V = tracker.V, same = small && V && ['x', 'y', 'w', 'h'].every(k => rect[k] === V.rect[k]) && small.width === tracker.sw && small.height === tracker.sh;
      try {
        if (V && (same || !small)) soon = tracker.tick((r, w, h) => small && r === V.rect && w === small.width && h === small.height ? read(small, {x: 0, y: 0, w, h}, w, h) : src ? read(src, r, w, h) : (full = true, null), now);
      } finally { src?.close?.(); small?.close(); post({type: 'done', soon, full, view: tracker.V && {rect: tracker.V.rect, w: tracker.sw, h: tracker.sh}}); }
      for (const [id, before, after] of late.splice(0)) Promise.all([jpeg(before), jpeg(after)]).then(([before, after]) => post({type: 'pictures', id, before, after}), () => {});
    },
    find({src, w, h, near, up}){
      const s = Math.min(1, 1280 / Math.max(w, h)), W = Math.round(w * s), H = Math.round(h * s), img = read(src, {x: 0, y: 0, w, h}, W, H); src.close?.();
      const back = f => ({H: scaleH(f.H, w / W, h / H), rings: f.rings, quality: f.quality, size: [w, h]}); let cal = null;
      if (near && near.size[0] === w && near.size[1] === h){                                 // still where it was a moment ago?
        const r = refineBoard(img, scaleH(near.H, W / w, H / h), {ranges: [11, 8, 6, 4, 3, 3], rings: near.rings}); if (r.quality > .6 && patternScore(img, r.H) > .85) cal = back(r);
      }
      if (!cal){ const f = findBoard(img, {up}); if (f) cal = back(f); }
      post({type: 'found', cal, light: cal ? brightness(img, scaleH(cal.H, W / w, H / h)) : null});
    },
    fit({src, w, h, cal}){
      const s = Math.min(1, 1280 / Math.max(w, h)), W = Math.round(w * s), H = Math.round(h * s), img = read(src, {x: 0, y: 0, w, h}, W, H); src.close?.();
      const from = scaleH(cal.H, W / w, H / h), r = refineBoard(img, from, {ranges: [16, 13, 10, 8, 6, 4, 3, 3]}), better = r.quality > Math.max(.45, boardQuality(img, from).quality);
      post({type: 'found', fitted: better, cal: better ? {H: scaleH(r.H, w / W, h / H), rings: r.rings, quality: r.quality, size: [w, h]} : cal, light: brightness(img, from)});
    }
  };
  return m => run[m.cmd](m);
}

/** Brightness of the light fields, 0–255. */
function brightness(img, H){
  const v = []; for (let k = 0; k < 20; k++) for (const r of [60, 135]){ const [x, y] = project(H, ...polar(k * 18, r)), i = ((y | 0) * img.w + (x | 0)) * 4; if (x >= 0 && y >= 0 && x < img.w && y < img.h) v.push(Math.max(img.data[i], img.data[i + 1], img.data[i + 2])); }
  return v.length ? v.sort((a, b) => a - b)[Math.floor(v.length * .75)] : 0;
}

async function jpeg(img){
  if (!img) return null;
  const c = surface(img.w, img.h); c.getContext('2d').putImageData(new ImageData(img.data, img.w, img.h), 0, 0);
  return c.convertToBlob ? c.convertToBlob({type: 'image/jpeg', quality: .92}) : new Promise(ok => c.toBlob(ok, 'image/jpeg', .92));
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope){
  const handle = createHandler(m => postMessage(m));
  onmessage = e => handle(e.data);
  postMessage({type: 'hello'});
}
