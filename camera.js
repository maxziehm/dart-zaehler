// Camera, the screen for setting it up, and the connection to the picture analysis in worker.js.
import { ORDER, RAD, RINGS, cameraPose, homography, median, polar, project, rotateBoard, scaleH } from './board.js';
import { $, S, saveSettings, store, toast } from './util.js';

const vid = $('vid'), marks = $('marks'), box = $('cam'), g = marks.getContext('2d'), panel = $('setup');
let listener = () => {}, stream = null, track = null, lock = null;
let mode = 'off';                                                  // off · start · check (is the saved calibration still right?) · setup · hand · track
let cal = store.get('board', null);                                // {H: board → camera pixels, rings, quality, size: [w, h]}
let state = '', paused = false, darts = [], view = {k: 1, x: 0, y: 0};
let found = null, light = 255, steady = 0, tries = 0, points = [], drag = -1, fitted = true, near = false;   // near: board shown large
let stale = false;                                                 // the answer that is on its way belongs to a question from before

export const listen = f => listener = f;
/** What the camera is doing: one of the modes above, 'paused', or the state of the tracker while playing. */
export const doing = () => mode !== 'track' ? mode : paused ? 'paused' : state;
export const running = () => mode !== 'off';
export const isPaused = () => paused;
export function pause(on){ paused = on; if (!on && mode === 'track') tell({cmd: 'restart'}); listener({type: 'state'}); step(); }
export const forget = id => { if (id != null) tell({cmd: 'forget', id}); };
/** The board is empty now, whatever the tracker thinks. */
export function restart(){ tell({cmd: 'restart'}); toast('Neuer Anfang: Das Board gilt jetzt als leer.'); }
/** Darts to be marked in the picture: [{xy: board mm, l, sure}] */
export function mark(list){ darts = list; draw(); }

/* ---------- Picture analysis ---------- */
let engine = null, waiting = 0, turn = 0, part = null, whole = true;   // part, whole: which pictures the tracker wants to have
(() => {
  // in a worker if possible, otherwise right here
  const direct = async () => { const {createHandler} = await import('./worker.js'), run = createHandler(m => receive(m)); engine = {send: run, worker: false}; };
  if (typeof OffscreenCanvas === 'undefined' || typeof Worker === 'undefined') return direct();
  try {
    const w = new Worker(new URL('./worker.js', import.meta.url), {type: 'module'}); let up = false;
    const giveUp = () => { if (!up){ up = true; w.terminate(); direct(); } }, late = setTimeout(giveUp, 6000);
    w.onerror = giveUp;
    w.onmessage = e => { if (e.data.type !== 'hello') return receive(e.data); if (up) return; up = true; clearTimeout(late); engine = {send: (m, move) => w.postMessage(m, move ?? []), worker: true}; };
  } catch { direct(); }
})();
const tell = m => engine?.send(m);

/** Part of the current camera picture, scaled, ready to be handed over to the worker. */
const pads = {};
function picture(name, r, w, h){
  let c = pads[name]; if (!c || c.canvas.width !== w || c.canvas.height !== h){ c = pads[name] = new OffscreenCanvas(w, h).getContext('2d', {alpha: false}); c.imageSmoothingQuality = 'medium'; }
  c.drawImage(vid, r.x, r.y, r.w, r.h, 0, 0, w, h); return c.canvas.transferToImageBitmap();
}
/** Sends the current camera picture along with a command. Most of the time a small one is enough, that keeps the phone cool. */
function ask(cmd, extra){
  const w = vid.videoWidth, h = vid.videoHeight, m = {cmd, w, h, ...extra}, move = [];
  if (!engine.worker) m.src = vid;
  else {
    if (cmd === 'frame' && part){ m.rect = part.rect; m.small = picture('small', part.rect, part.w, part.h); move.push(m.small); }
    if (cmd !== 'frame' || !part || whole){ m.src = picture('whole', {x: 0, y: 0, w, h}, w, h); move.push(m.src); }
  }
  waiting = performance.now(); engine.send(m, move);
}
/** Goes on after `ms` with the first camera picture that is new by then. */
function next(ms){
  const t = ++turn, go = () => { if (t === turn) step(); };
  setTimeout(() => { if (t !== turn) return; if (vid.requestVideoFrameCallback){ vid.requestVideoFrameCallback(go); setTimeout(go, 400); } else go(); }, ms);
}
function step(){
  turn++;
  if (mode === 'off' || mode === 'start') return;
  const now = performance.now();
  if (document.hidden || !engine || vid.readyState < 2 || !vid.videoWidth || (waiting && now - waiting < 8000)) return next(150);
  const turned = cal && (cal.size[0] !== vid.videoWidth || cal.size[1] !== vid.videoHeight);
  if (mode === 'track'){
    if (turned) return setup();                                    // the phone was turned
    if (paused) return;
    ask('frame', {now});
  } else if (mode === 'check') ask('find', {near: cal, up: S.up});
  else if (mode === 'setup') ask('find', {near: found, up: S.up});
}
function receive(m){
  if (m.type === 'done'){ waiting = 0; part = m.view; whole = m.full || (m.soon && whole); next(m.soon ? 0 : 65); }
  else if (m.type === 'found'){ waiting = 0; if (stale){ stale = false; next(0); } else onFound(m); }
  else if (m.type === 'state'){ state = m.state; listener(m); }
  else if (m.type === 'moved'){
    keep({H: m.H, rings: m.rings, quality: m.quality, size: cal.size}); place();
    if (!m.small) toast('Die Kamera hat sich bewegt. Das Board ist neu eingemessen.');
  } else listener(m);
}
function keep(c){ cal = c; store.set('board', cal); const a = project(c.H, 0, 0), b = project(c.H, ...polar(0, 160)); S.up = Math.round(Math.atan2(b[0] - a[0], a[1] - b[1]) * 180 / Math.PI); saveSettings(); }

/* ---------- Starting and stopping ---------- */
function fail(text){ stop(); $('camText').textContent = text; }
export function stop(){
  mode = 'off'; turn++; waiting = 0; tell({cmd: 'stop'}); track = null; stream?.getTracks().forEach(t => { t.onended = null; t.stop(); }); stream = null; vid.srcObject = null;
  $('camOff').hidden = false; $('bCam').textContent = 'Kamera starten'; $('bCam').disabled = false; lock?.release?.().catch(() => {}); lock = null; close(); listener({type: 'state'});
}
export async function start(){
  if (mode === 'start') return;
  if (!navigator.mediaDevices?.getUserMedia) return fail('Dieser Browser gibt die Kamera nur über eine sichere Adresse (https) frei.');
  stop(); mode = 'start'; paused = false; $('bCam').disabled = true; $('bCam').textContent = 'Kamera startet …'; listener({type: 'state'});
  const video = {width: {ideal: 1920}, height: {ideal: 1080}, frameRate: {ideal: 30}};
  const open = v => navigator.mediaDevices.getUserMedia({audio: false, video: {...video, ...v}});
  try {
    try { stream = await open(S.camera ? {deviceId: {exact: S.camera}} : {facingMode: {ideal: 'environment'}}); }
    catch (e){ if (!S.camera || e.name === 'NotAllowedError') throw e; S.camera = ''; stream = await open({facingMode: {ideal: 'environment'}}); }
  } catch (e){
    return fail({NotAllowedError: 'Die Kamera ist nicht freigegeben. Bitte im Browser erlauben (Symbol links neben der Adresse) und noch einmal starten.', NotFoundError: 'Es wurde keine Kamera gefunden.',
      NotReadableError: 'Die Kamera wird gerade von einer anderen App benutzt.'}[e.name] ?? 'Die Kamera lässt sich nicht starten.');
  }
  track = stream.getVideoTracks()[0]; track.onended = () => fail('Die Kamera wurde unterbrochen.');
  vid.srcObject = stream; await vid.play().catch(() => {});
  if (!vid.videoWidth) await new Promise(ok => vid.addEventListener('loadedmetadata', ok, {once: true}));
  if (mode !== 'start') return;                                    // stopped meanwhile
  const caps = track.getCapabilities?.() ?? {}, z = caps.zoom, set = {};
  $('suZoom').hidden = !(z && z.max > z.min);
  if (!$('suZoom').hidden){
    const el = $('zoom'); el.min = z.min; el.max = Math.min(z.max, 6 * (z.min || 1)); el.step = z.step || .1; el.value = S.zoom || track.getSettings?.().zoom || z.min; if (S.zoom) set.zoom = +el.value;
  }
  if (S.torch && caps.torch) set.torch = true;
  if (Object.keys(set).length) track.applyConstraints({advanced: [set]}).catch(() => {});
  $('camOff').hidden = true; keepAwake();
  const w = vid.videoWidth, h = vid.videoHeight;
  if (cal && Math.abs(cal.size[0] / cal.size[1] - w / h) < .01){   // same picture, perhaps another resolution
    cal = {...cal, H: scaleH(cal.H, w / cal.size[0], h / cal.size[1]), size: [w, h]}; tries = 0; mode = 'check'; place(); listener({type: 'state'}); step();
  } else setup();
}
async function keepAwake(){ try { lock = await navigator.wakeLock?.request('screen'); } catch { /* battery saver */ } }
document.addEventListener('visibilitychange', () => {
  if (document.hidden || mode === 'off') return;
  if (track?.readyState === 'ended') start(); else { keepAwake(); vid.play().catch(() => {}); step(); }
});
export async function cameras(){
  try { return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput' && !/front|vorder|user/i.test(d.label)); } catch { return []; }
}
export const currentCamera = () => track?.getSettings?.().deviceId ?? '';

/** Hands the calibration over and starts counting. */
function play(){
  mode = 'track'; state = ''; part = null; close(); tell({cmd: 'start', cal: {H: cal.H, rings: cal.rings, quality: cal.quality}, size: cal.size}); place(); listener({type: 'state'}); step();
}

/* ---------- Setting up ---------- */
const apart = (a, b) => median([0, 60, 120, 180, 240, 300].map(d => { const p = project(a.H, ...polar(d, 140)), q = project(b.H, ...polar(d, 140)); return Math.hypot(p[0] - q[0], p[1] - q[1]) / scale(a); }));
const scale = c => { const p = project(c.H, 0, 0), a = project(c.H, 60, 0), b = project(c.H, 0, 60); return Math.sqrt(Math.abs((a[0] - p[0]) * (b[1] - p[1]) - (a[1] - p[1]) * (b[0] - p[0]))) / 60; };   // px per mm

export function setup(){
  if (!stream) return start();
  tell({cmd: 'stop'}); mode = 'setup'; stale = waiting > 0; found = null; near = false; steady = tries = 0; points = []; document.body.classList.add('setup'); panel.hidden = false; $('loupe').hidden = true;
  show(); place(); listener({type: 'state'}); step();
}
function close(){ document.body.classList.remove('setup'); panel.hidden = true; $('loupe').hidden = true; drag = -1; place(); }

function onFound(m){
  if (mode === 'check'){                                           // after starting the camera: go straight on if everything is where it was
    if (m.cal && apart(cal, m.cal) < 5){ keep(m.cal); play(); }
    else if (m.cal || ++tries > 3) setup(); else next(200);
    return;
  }
  if (mode === 'hand'){ if (points.length === 4){ found = m.cal; light = m.light ?? 255; fitted = m.fitted; show(); draw(); } return; }
  if (mode !== 'setup') return;
  tries++;
  if (m.cal){ steady = found && apart(found, m.cal) < 3 ? steady + 1 : 0; found = m.cal; light = m.light; }
  else if (steady > 0) steady = 0; else found = null;
  const was = near; near = !!found && (steady > 1 || (near && steady > 0)) && !advice(found);
  show(); if (near || was) place(); else draw(); next(found ? 450 : 120);
}

/** The most important thing that could be better about the position of the camera. */
function advice(c){
  const [w, h] = c.size, pose = cameraPose(c.H, c.size), inside = p => p[0] > 2 && p[1] > 2 && p[0] < w - 2 && p[1] < h - 2, round = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
  if (!round.every(a => inside(project(c.H, ...polar(a, 172))))) return 'Das Board ist abgeschnitten. Dreh das Handy so, dass es ganz im Bild ist.';
  if (scale(c) < 1.25) return 'Das Board ist klein im Bild. Geh näher heran oder zoome, dann wird genauer gezählt.';
  if (pose.angle > 62) return 'Die Kamera schaut sehr schräg. Besser sind 30 bis 50 Grad von der Seite.';
  if (light < 75) return 'Es ist recht dunkel. Mehr Licht auf dem Board hilft.';
  if (round.filter(a => !inside(pose.project3(...polar(a, 165), 140))).length > 2) return 'Lass etwas mehr Platz um das Board, damit auch die Flights im Bild sind.';
  return '';
}

function show(){
  const title = $('suTitle'), text = $('suText'), row = $('suButtons'), list = [], old = cal && cal.size[0] === vid.videoWidth && cal.size[1] === vid.videoHeight;
  const caps = track?.getCapabilities?.() ?? {}, extra = [];
  if (old) extra.push(['Abbrechen', play]);
  if (caps.torch) extra.push([S.torch ? 'Handylicht aus' : 'Handylicht an', () => { S.torch = !S.torch; saveSettings(); track.applyConstraints({advanced: [{torch: S.torch}]}).catch(() => {}); show(); }]);
  const ok = ['Passt', () => { keep(found); play(); }, 'pri'], hand = ['Von Hand', byHand], turn = ['Zahlen drehen', () => { stale = waiting > 0; found = {...found, H: rotateBoard(found.H, 2)}; const a = project(found.H, 0, 0), b = project(found.H, ...polar(0, 160)); S.up = Math.round(Math.atan2(b[0] - a[0], a[1] - b[1]) * 180 / Math.PI); draw(); }];
  if (mode === 'hand'){
    const names = ['20 und 1', '6 und 10', '3 und 19', '11 und 14'], n = points.length;
    if (n < 4){ title.textContent = `Punkt ${n + 1} von 4`; text.textContent = `Tippe auf die Stelle, wo der Draht zwischen ${names[n]} außen am Doppelring endet. Ungefähr genügt.`; }
    else if (!found){ title.textContent = 'Lege das Gitter an …'; text.textContent = ''; }
    else { title.textContent = fitted ? 'Eingemessen' : 'Noch nicht genau'; text.textContent = fitted ? 'Liegt das Gitter auf den Drähten?' : 'Die Drähte waren nicht sicher zu erkennen. Zieh die vier Punkte genau an ihre Stelle.'; list.push(ok); }
    if (n) list.push(['Neu setzen', byHand]); list.push(['Automatisch', setup]);
  } else if (found){
    title.textContent = 'Board gefunden'; text.textContent = ['Liegt das Gitter auf den Drähten, und stimmen die Zahlen?', advice(found)].filter(Boolean).join(' '); list.push(ok, turn, hand);
  } else {
    title.textContent = tries < 8 ? 'Suche das Board …' : 'Board noch nicht gefunden';
    text.textContent = tries < 8 ? 'Stell das Handy seitlich vor das Board, sodass es ganz im Bild ist.' : 'Ist das ganze Board im Bild? Oft hilft mehr Licht, näher heran oder weniger schräg.'; if (tries > 3) list.push(hand);
  }
  // buttons are only replaced when they change, so that a tap never hits a vanishing one
  const all = [...list, ...extra], key = all.map(b => b[0]).join(); if (row.dataset.key === key) { [...row.children].forEach((b, i) => b.onclick = all[i][1]); return; }
  row.dataset.key = key; row.replaceChildren(...all.map(([label, run, cls]) => { const b = document.createElement('button'); b.textContent = label; b.onclick = run; if (cls) b.className = cls; return b; })); place();
}
let zoomTimer = 0;
$('zoom').oninput = e => { S.zoom = +e.target.value; clearTimeout(zoomTimer); zoomTimer = setTimeout(() => { saveSettings(); track?.applyConstraints({advanced: [{zoom: S.zoom}]}).catch(() => {}); }, 80); };

/* by hand: four wire ends on the double ring, then the wires do the rest */
const CORNERS = [9, 99, 189, 279].map(a => polar(a, RAD.do));
function byHand(){ mode = 'hand'; points = []; found = null; near = false; fitted = true; show(); place(); }
function fit(){ const H = homography(CORNERS, points); if (!H) return byHand(); found = null; show(); ask('fit', {cal: {H, rings: RINGS, quality: .5, size: [vid.videoWidth, vid.videoHeight]}}); }
const spot = e => { const r = marks.getBoundingClientRect(); return [(e.clientX - r.left - view.x) / view.k, (e.clientY - r.top - view.y) / view.k]; };
marks.addEventListener('pointerdown', e => {
  if (mode !== 'hand') return;
  const p = spot(e); drag = -1; points.forEach((q, i) => { if (Math.hypot(q[0] - p[0], q[1] - p[1]) * view.k < 34) drag = i; });
  if (drag < 0){ if (points.length > 3) return; points.push(p); drag = points.length - 1; }
  marks.setPointerCapture(e.pointerId); loupe(p); draw();
});
marks.addEventListener('pointermove', e => { if (drag < 0) return; points[drag] = spot(e); loupe(points[drag]); draw(); });
const release = () => { if (drag < 0) return; drag = -1; $('loupe').hidden = true; if (points.length === 4) fit(); else show(); draw(); };
marks.addEventListener('pointerup', release); marks.addEventListener('pointercancel', release);
marks.addEventListener('click', () => { if (mode === 'track') listener({type: 'tap'}); });
function loupe(p){
  const l = $('loupe'), c = l.getContext('2d'), s = 34 / view.k; l.hidden = false; l.classList.toggle('right', p[0] * view.k + view.x < marks.clientWidth / 2);
  c.fillStyle = '#000'; c.fillRect(0, 0, 280, 280); c.drawImage(vid, p[0] - s, p[1] - s, 2 * s, 2 * s, 0, 0, 280, 280);
  c.strokeStyle = '#ffe650'; c.lineWidth = 3; c.beginPath(); c.moveTo(140, 100); c.lineTo(140, 180); c.moveTo(100, 140); c.lineTo(180, 140); c.stroke();
}

/* ---------- Picture and markings ---------- */
/** Puts the camera view in its place and shows the whole picture (setting up) or just the board (playing). */
export function place(){
  const wide = matchMedia('(orientation:landscape) and (min-width:560px)').matches, on = !panel.hidden;
  const r = on ? (wide ? {left: 0, top: 0, width: innerWidth - panel.offsetWidth, height: innerHeight} : {left: 0, top: 0, width: innerWidth, height: innerHeight - panel.offsetHeight}) : $('camSlot').getBoundingClientRect();
  Object.assign(box.style, {left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', borderRadius: on ? '0' : ''});
  const w = vid.videoWidth, h = vid.videoHeight, dpr = devicePixelRatio || 1;
  if (w && stream){
    let x0 = 0, y0 = 0, x1 = w, y1 = h;
    const c = on ? near && found : mode === 'track' && cal;
    if (c){
      const pose = cameraPose(c.H, c.size), p = [0, 45, 90, 135, 180, 225, 270, 315].flatMap(a => [project(c.H, ...polar(a, on ? 212 : 195)), pose.project3(...polar(a, 165), on ? 0 : 110)]);
      x0 = Math.max(0, Math.min(...p.map(q => q[0]))); x1 = Math.min(w, Math.max(...p.map(q => q[0]))); y0 = Math.max(0, Math.min(...p.map(q => q[1]))); y1 = Math.min(h, Math.max(...p.map(q => q[1])));
    }
    const k = Math.min(r.width / (x1 - x0), r.height / (y1 - y0)); view = {k, x: (r.width - (x1 - x0) * k) / 2 - x0 * k, y: (r.height - (y1 - y0) * k) / 2 - y0 * k};
    Object.assign(vid.style, {width: w * k + 'px', height: h * k + 'px', left: view.x + 'px', top: view.y + 'px'});
  }
  marks.width = Math.round(r.width * dpr); marks.height = Math.round(r.height * dpr); draw();
}
function draw(){
  const dpr = devicePixelRatio || 1; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, marks.width, marks.height); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const at = p => [p[0] * view.k + view.x, p[1] * view.k + view.y]; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
  if (mode === 'setup' || mode === 'hand'){
    if (found){
      const line = (from, to, n) => { g.beginPath(); for (let i = 0; i <= n; i++){ const a = from[0] + (to[0] - from[0]) * i / n, r = from[1] + (to[1] - from[1]) * i / n; g.lineTo(...at(project(found.H, ...polar(a, r)))); } g.stroke(); };
      for (const [c, w] of [['#000a', 4], ['#ffe650', 1.6]]){ g.strokeStyle = c; g.lineWidth = w; for (const r of [RAD.ib, RAD.ob, ...found.rings, RAD.do]) line([0, r], [360, r], 90); for (let i = 0; i < 20; i++) line([i * 18 + 9, RAD.ob], [i * 18 + 9, RAD.do], 1); }
      g.font = '700 17px Barlow, sans-serif'; g.lineWidth = 4; g.strokeStyle = '#000'; g.fillStyle = '#ffe650';
      ORDER.forEach((n, i) => { const p = at(project(found.H, ...polar(i * 18, 190))); g.strokeText(n, ...p); g.fillText(n, ...p); });
    }
    points.forEach((q, i) => {
      const [x, y] = at(q); g.lineWidth = 2.5; g.strokeStyle = i === drag ? '#fff' : '#ffe650';
      g.beginPath(); g.arc(x, y, 13, 0, 7); g.moveTo(x - 20, y); g.lineTo(x - 5, y); g.moveTo(x + 5, y); g.lineTo(x + 20, y); g.moveTo(x, y - 20); g.lineTo(x, y - 5); g.moveTo(x, y + 5); g.lineTo(x, y + 20); g.stroke();
    });
  } else if (mode === 'track'){
    const seen = darts.filter(d => d.xy).map(d => ({d, p: at(project(cal.H, ...d.xy))})), taken = seen.map(({p}) => [...p, 6]); g.font = '700 18px Barlow, sans-serif'; g.strokeStyle = '#000';
    seen.forEach(({d, p: [x, y]}, i) => {
      g.fillStyle = d.sure ? '#ffe650' : '#f0b429'; g.lineWidth = 2.5; g.beginPath(); g.arc(x, y, 5, 0, 7); g.stroke(); g.fill();
      const label = d.l === 'Miss' ? '0' : d.l, w = g.measureText(label).width / 2 + 3;   // below the tip, or wherever it covers no other dart
      const spots = [[x, y + 18], [x, y - 18], [x + w + 8, y], [x - w - 8, y]], [u, v] = spots.find(s => taken.every((t, k) => k === i || Math.abs(t[0] - s[0]) > t[2] + w || Math.abs(t[1] - s[1]) > 15)) ?? spots[0];
      taken.push([u, v, w]); g.lineWidth = 4; g.strokeText(label, u, v); g.fillText(label, u, v);
    });
  }
}
new ResizeObserver(place).observe($('camSlot')); new ResizeObserver(() => { if (!panel.hidden) place(); }).observe(panel); addEventListener('resize', place);
