// The game on screen: score, corrections, menus. The rules are in game.js, everything about the camera is in camera.js.
import { RAD, invert, makeDart, polar, project, scoreAt } from './board.js';
import { addDart, average, checkout, choices, endTurn, evaluate, newGame, removeDart, restore, scored, setDart } from './game.js';
import * as cam from './camera.js';
import { $, S, esc, saveSettings, say, store, toast } from './util.js';

const SURE = .75, DOUBT = .6;                                      // below SURE a dart gets a question mark, below DOUBT it is also said
let G = restore(store.get('game')), past = [];
let reopened = 0;                                                  // 1 = the last turn was opened again with undo, 2 = and changed since
let spare = [];                                                    // darts seen after the third one: they move up if one is deleted
let typing = false, late = false;                                  // a dart is being corrected or typed in · the darts were pulled meanwhile
const pics = new Map();                                            // pictures of the last darts, for corrections
const first = !G; G ??= newGame({names: ['Spieler 1', 'Spieler 2']});

const label = d => d.m ? d.l : 'Daneben';
const spoken = d => !d.m ? 'daneben' : d.n === 25 ? (d.m === 2 ? 'Bull' : '25') : ['', 'Doppel ', 'Triple '][d.m - 1] + d.n;
const comma = v => v == null ? '–' : v.toFixed(1).replace('.', ',');

/* ---------- Changing the game ---------- */
/** Every change goes through here, so that it can be taken back. `run` returns false if nothing has changed. */
function change(run, end = false){
  const old = JSON.stringify(G); if (run() === false) return false;
  past.push({g: old, end}); if (past.length > 80) past.shift();
  store.set('game', G); render(); return true;
}
/** Changes made by hand. */
function edit(run){ const ok = change(run); if (ok && reopened) reopened = 2; return ok; }

function takeBack(){
  const u = past.pop(); if (!u) return;
  const was = G; G = JSON.parse(u.g); spare = []; if (u.end) reopened = 1;
  for (const d of was.turn) if (d.id && !G.turn.some(q => q.id === d.id)) cam.forget(d.id);
  if (u.end) toast(`Die Aufnahme von ${G.players[G.cur].name} ist wieder offen. Zum Ändern einen Dart antippen.`);
  store.set('game', G); render();
}

/** The turn is over: the darts have been pulled (auto), or somebody pressed the button. */
function finish(auto){
  const n = G.turn.length, missing = auto && !G.done; let what;
  if (!change(() => { what = endTurn(G); return !!what; }, true)) return;
  reopened = 0; spare = []; late = false;
  const p = G.players[G.cur];
  if (what === 'match'){ say(`${p.name} gewinnt das Spiel`); return matchSheet(); }
  say(what === 'leg' ? `${p.name} beginnt` : G.players.length > 1 ? `${p.name}, ${p.rem}` : `${p.rem}`);
  if (missing) toast(n === 1 ? 'Nur einen Dart gesehen, die anderen zählen als daneben.' : 'Nur zwei Darts gesehen, der dritte zählt als daneben.', 'Ändern', () => { takeBack(); dartSheet(); }, 9000);
}

function drop(d){
  const i = G.turn.indexOf(d); if (i < 0) return;
  edit(() => { removeDart(G, i); if (spare.length) addDart(G, spare.shift()); }); cam.forget(d.id);
}

function announce(d, p = 1){
  const each = S.voice === 'dart' ? spoken(d) + (p < DOUBT ? ', unsicher' : '') : '';
  if (G.win) say(`Game shot! ${G.players[G.cur].name}`);
  else if (G.bust) say('Überworfen');
  else if (G.done) say(each ? `${each}. ${scored(G)}` : `${scored(G)}`);
  else if (each) say(each);
}

/* ---------- What the camera sees ---------- */
const on = {
  dart(e){
    if (late) sheet.close(), typed();
    if (G.over >= 0) return;
    if (reopened && (G.done || reopened > 1)) finish(false);       // the correction of the last turn is done, play goes on
    const b = e.list[0], d = {...makeDart(b.m, b.n), id: e.id, sure: b.p >= SURE, xy: e.xy.map(v => Math.round(v * 10) / 10), list: e.list.slice(0, 5).map(({m, n, p}) => ({m, n, p: Math.round(p * 100) / 100}))};
    pics.set(e.id, {at: e.at, mm: e.mm, Hi: e.Hi, rings: e.rings, size: e.size}); while (pics.size > 9) pics.delete(pics.keys().next().value);
    if (G.turn.length > 2){ spare.push(d); return toast(`Vierter Dart (${label(d)}) gesehen, er zählt nicht.`); }
    change(() => addDart(G, d)); announce(d, b.p);
  },
  pictures(e){ const p = pics.get(e.id); if (p) Object.assign(p, {before: e.before, after: e.after}); },
  cleared(){ if (!G.turn.length || G.over >= 0) return; if (typing) late = true; else finish(true); },
  lost({ids}){
    const gone = G.turn.filter(d => ids.includes(d.id)); if (!gone.length || G.over >= 0) return;
    const all = JSON.stringify(G.turn); change(() => { for (const d of gone) removeDart(G, G.turn.indexOf(d)); }); say('Dart herausgefallen');
    toast(`${gone.map(label).join(' und ')} steckt nicht mehr und zählt nicht.`, 'Zählt doch', () => edit(() => { G.turn = JSON.parse(all); evaluate(G); }), 10000);
  },
  unclear(){ if (G.done || G.over >= 0) return; say('nicht erkannt'); toast('Da hat sich etwas verändert, das ich nicht als Dart erkenne.', 'Eintippen', () => dartSheet(), 10000); },
  state(){ status(); }, ready(){ status(); }, tap(){ cameraSheet(); }
};
cam.listen(e => on[e.type]?.(e));
/** The sheet for typing in a dart is closed. If the darts were pulled in the meantime, the turn ends now. */
function typed(){ typing = false; if (late && G.turn.length && G.over < 0) finish(true); late = false; }

function status(){
  const s = cam.doing(), set = (cls, text) => { $('status').className = cls; $('status').lastElementChild.textContent = text; };
  $('bNext').classList.toggle('wait', !G.done && G.over < 0 && cam.running() && s !== 'paused');   // the camera goes on by itself
  if (s === 'off') set('off', 'Kamera aus');
  else if (s === 'start') set('busy', 'Kamera startet …');
  else if (s === 'paused') set('off', 'Automatik pausiert');
  else if (s === 'nowhere') set('err', 'Board nicht zu sehen');
  else if (G.over >= 0) set('off', 'Spiel beendet');
  else if (s === 'pulling') set('busy', 'Darts werden gezogen …');
  else if (G.done) set('go', 'Darts ziehen');
  else if (s === 'still') set('ok', `Bereit für Dart ${G.turn.length + 1}`);
  else set('busy', s === 'moving' || s === 'covered' ? 'Moment …' : 'Board wird geprüft …');
}

/* ---------- Main screen ---------- */
function render(){
  const p = G.players[G.cur], many = G.players.length > 1, left = 3 - G.turn.length;
  $('name').textContent = p.name;
  $('facts').textContent = [many || p.legs || G.legs ? `${p.legs}${G.legs ? '/' + G.legs : ''} ${p.legs === 1 && !G.legs ? 'Leg' : 'Legs'}` : '', `Ø ${comma(average(p))}`].filter(Boolean).join(' · ');
  $('rem').textContent = p.rem; $('game').className = G.win ? 'win' : G.bust ? 'bust' : '';
  $('hint').textContent = G.over >= 0 ? `${p.name} gewinnt` : G.win ? 'Game shot!' : G.bust ? 'Überworfen' : G.done ? '' : checkout(p.rem, left, G.dOut)?.join('  ') ?? '';
  for (let i = 0; i < 3; i++){
    const b = $('d' + i), d = G.turn[i];
    b.textContent = d ? label(d) : ''; b.className = 'dart' + (d ? (d.sure ? '' : ' unsure') + (d.m ? '' : ' miss') + (i >= G.used ? ' void' : '') : i === G.turn.length && !G.done ? ' next' : '');
    b.setAttribute('aria-label', d ? `Dart ${i + 1}: ${label(d)}${d.sure ? '' : ', unsicher'}, ändern` : `Dart ${i + 1} eintippen`); b.disabled = !d && G.done;
  }
  $('sum').textContent = G.bust ? 'Bust' : scored(G);
  $('others').innerHTML = many ? G.players.map((q, i) => i === G.cur ? '' : `<div><b>${q.rem}</b><span>${esc(q.name)}</span><small>${q.legs} L${q.last.length ? ` · ${q.last[0]}` : ''}</small></div>`).join('') : '';
  $('bUndo').disabled = !past.length; $('bType').disabled = G.done; $('bNext').textContent = G.over >= 0 ? 'Neues Spiel' : 'Weiter';
  cam.mark(G.turn); status();
}
/** The remaining score as large as its box allows, always sized for three digits so that it does not jump. */
function size(){
  const box = $('remBox'), el = $('rem'), text = el.textContent; if (!box.clientWidth || !box.clientHeight) return;
  el.style.fontSize = '100px'; el.textContent = '000'; const k = Math.min(box.clientWidth / el.offsetWidth, box.clientHeight / el.offsetHeight, 6); el.textContent = text; el.style.fontSize = Math.floor(100 * k) + 'px';
}
new ResizeObserver(size).observe($('remBox')); document.fonts?.ready.then(size);

for (let i = 0; i < 3; i++) $('d' + i).onclick = () => dartSheet(i);
$('bUndo').onclick = takeBack; $('bType').onclick = () => dartSheet(); $('bMenu').onclick = menu; $('bCam').onclick = startCamera;
$('bNext').onclick = () => G.over >= 0 ? gameSheet() : finish(false);
function startCamera(){ if (S.seen) cam.start(); else help(true); }

/* ---------- Sheets ---------- */
const sheet = $('sheet'); sheet.onclose = () => { if (!sheet.open) typed(); };
/** Fills the sheet. `buttons` maps data-do values to functions; the sheet closes afterwards unless the function returns true. */
function open(html, buttons = {}){
  typing = false; sheet.innerHTML = html; sheet.onclick = e => {
    const r = sheet.getBoundingClientRect(); if (e.target === sheet && (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right)) return sheet.close();
    const b = e.target.closest('[data-do]'), run = b && buttons[b.dataset.do]; if (run && run(b.dataset.v, b) !== true) sheet.close();
  };
  $('toast').hidden = true; if (!sheet.open) sheet.showModal(); sheet.focus(); sheet.scrollTop = 0;
}
const button = (act, text, cls = '', v = '') => `<button type="button" data-do="${act}" data-v="${v}" class="${cls}">${text}</button>`;
const seg = (act, options, value) => `<div class="seg" role="group">${options.map(([v, t]) => `<button type="button" data-do="${act}" data-v="${v}" aria-pressed="${v == value}">${t}</button>`).join('')}</div>`;
const press = b => { for (const q of b.parentNode.children) q.setAttribute('aria-pressed', q === b); return true; };
function list(title, items){
  items = items.filter(Boolean); open(`<h2>${title}</h2><div class="list">${items.map(([t, , sub], i) => button('go', t + (sub ? `<small class="mute"><br>${sub}</small>` : ''), '', i)).join('')}</div>`, {go: i => { sheet.close(); items[i][1](); return true; }});
}

function menu(){
  const run = cam.running(), full = document.fullscreenElement;
  list('Menü', [['Neues Spiel', gameSheet], ['Statistik', () => stats()], run ? ['Kamera', cameraSheet] : ['Kamera starten', startCamera], ['Einstellungen', settings], ['Hilfe', () => help()],
    document.documentElement.requestFullscreen && [full ? 'Vollbild verlassen' : 'Vollbild', () => { (full ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}); }]]);
}
function cameraSheet(){
  list('Kamera', [['Neu einmessen', cam.setup, 'Wenn Board oder Handy anders stehen'], cam.isPaused() ? ['Automatik fortsetzen', () => cam.pause(false)] : ['Automatik pausieren', () => cam.pause(true)],
    ['Board ist leer', cam.restart, 'Falls die Kamera durcheinander ist: Darts ziehen, dann hier tippen'], ['Kamera ausschalten', cam.stop]]);
}

/* one dart: type it in, or correct it with the picture, the likely fields or the keys */
function dartSheet(i = G.turn.length){
  if (G.over >= 0) return matchSheet();
  let d = G.turn[i], m = 1; const old = d, pic = d && pics.get(d.id), who = G.players[G.cur].name;
  if (!d && G.done) return open(`<h2>${G.win ? 'Game shot!' : G.bust ? 'Überworfen' : `${scored(G)} Punkte`}</h2><p>${esc(who)}: ${G.turn.map(label).join(', ')}. Rest ${G.players[G.cur].rem}.</p><div class="row">${button('undo', 'Rückgängig')}${button('next', 'Weiter', 'pri')}</div>`,
    {undo: () => { takeBack(); dartSheet(); return true; }, next: () => { finish(false); if (G.over < 0) dartSheet(); return true; }});
  const title = () => sheet.querySelector('h2').textContent = d ? `Dart ${G.turn.indexOf(d) + 1}: ${label(d)}` : `${who}, Dart ${G.turn.length + 1}`;
  const put = (q, stay) => {
    if (!d){ edit(() => addDart(G, {...q, sure: true})); return cam.running() && !cam.isPaused() ? sheet.close() : dartSheet(); }   // the camera sees the next one itself
    const k = G.turn.indexOf(d), n = {...q, id: d.id, sure: true, xy: q.xy ?? (q.l === old.l ? old.xy : null), list: d.list};
    if (k < 0){ sheet.close(); return toast('Dieser Dart zählt inzwischen nicht mehr.'); }
    edit(() => setDart(G, k, n)); d = n; if (stay) title(); else sheet.close();
  };
  const near = d ? choices(d, d.list, pic?.after ? 4 : 6) : [], fields = near.length > 1 ? `<div class="likely">${near.map((q, k) => `<button type="button" data-do="likely" data-v="${k}" class="${q.m ? '' : 'miss'}" aria-pressed="${q.l === d.l}">${label(q)}</button>`).join('')}</div>` : '';
  const keys = Array.from({length: 20}, (_, k) => button('key', k + 1, '', k + 1)).join('') + button('key', '25', '', 25) + button('bull', 'Bull', 'wide') + button('miss', 'Daneben', 'wide last');
  open(`<div class="head"><h2></h2>${pic?.after ? button('share', 'Bilder sichern') : ''}</div><div class="cols${pic?.after ? ' pic' : ''}">
    ${pic?.after ? `<div class="fix"><canvas width="560" height="560" aria-label="Bild vom Einstich"></canvas><div>${fields}<p class="mute">Im Bild auf die Spitze tippen oder ein Feld wählen.</p></div></div>` : fields && `<div class="flat">${fields}</div>`}
    <div>${seg('mult', [[1, 'Single'], [2, 'Double'], [3, 'Triple']], 1)}<div class="keys">${keys}</div>
    <div class="row">${d ? button('drop', 'Kein Dart, löschen') : ''}${button('close', 'Fertig', 'pri')}</div></div></div>`, {
    likely: k => { put(near[k]); return true; }, mult: (v, b) => { m = +v; sheet.querySelectorAll('[data-v="25"]').forEach(q => q.disabled = m === 3); return press(b); },
    key: n => { put(makeDart(m, +n)); return true; }, bull: () => { put(makeDart(2, 25)); return true; }, miss: () => { put(makeDart(0, 0)); return true; },
    drop: () => drop(d), share: () => { share(old, pic, d); return true; }, close: () => {}
  });
  typing = true; title(); if (pic?.after) closeUp(sheet.querySelector('canvas'), pic, q => put(q, true), title);
}

/** Close-up of a dart with the wires as the app sees them. Tapping sets the tip. */
async function closeUp(cv, pic, put, title){
  const img = await createImageBitmap(pic.after), c = cv.getContext('2d'), W = cv.width, r = 32 * pic.mm, k = W / (2 * r), x0 = pic.at[0] - r, y0 = pic.at[1] - r, H = invert(pic.Hi); let at = pic.at;
  const px = (x, y) => { const p = project(H, x, y); return [(p[0] - x0) * k, (p[1] - y0) * k]; }, board = p => project(pic.Hi, ...p), radii = [RAD.ib, RAD.ob, ...pic.rings, RAD.do];
  const draw = () => {
    c.fillStyle = '#000'; c.fillRect(0, 0, W, W); c.drawImage(img, x0, y0, 2 * r, 2 * r, 0, 0, W, W); c.strokeStyle = '#ffe650b0'; c.lineWidth = 2.5; c.beginPath();
    for (const q of radii) for (let a = 0; a <= 360; a += 3) c[a ? 'lineTo' : 'moveTo'](...px(...polar(a, q)));
    for (let a = 9; a < 360; a += 18){ c.moveTo(...px(...polar(a, RAD.ob))); c.lineTo(...px(...polar(a, RAD.do))); } c.stroke();
    c.font = '700 34px Barlow, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineWidth = 7; c.strokeStyle = '#000'; c.fillStyle = '#ffe650';
    for (let a = 0; a < 360; a += 18) for (const q of [55, (pic.rings[0] + pic.rings[1]) / 2, 134, (pic.rings[2] + RAD.do) / 2]){ const p = polar(a, q), [x, y] = px(...p); if (x > 24 && y > 20 && x < W - 24 && y < W - 20){ const l = scoreAt(...p, pic.rings).l; c.strokeText(l, x, y); c.fillText(l, x, y); } }
    const x = (at[0] - x0) * k, y = (at[1] - y0) * k; for (const [s, w] of [['#000', 9], ['#fff', 4]]){ c.strokeStyle = s; c.lineWidth = w; c.beginPath(); c.arc(x, y, 15, 0, 7); c.moveTo(x - 34, y); c.lineTo(x - 15, y); c.moveTo(x + 15, y); c.lineTo(x + 34, y); c.moveTo(x, y - 34); c.lineTo(x, y - 15); c.moveTo(x, y + 15); c.lineTo(x, y + 34); c.stroke(); }
  };
  const move = e => { const b = cv.getBoundingClientRect(); at = [x0 + (e.clientX - b.left) / b.width * 2 * r, y0 + (e.clientY - b.top) / b.height * 2 * r]; sheet.querySelector('h2').textContent = label(scoreAt(...board(at), pic.rings)); draw(); };
  let down = false; cv.onpointerdown = e => { down = true; cv.setPointerCapture(e.pointerId); move(e); }; cv.onpointermove = e => down && move(e);
  cv.onpointerup = () => { if (!down) return; down = false; const p = board(at); put({...scoreAt(...p, pic.rings), xy: p.map(v => Math.round(v * 10) / 10)}); sheet.querySelectorAll('.likely button').forEach(b => b.setAttribute('aria-pressed', b.textContent === label(scoreAt(...p, pic.rings)))); };
  cv.onpointercancel = () => { down = false; at = pic.at; title(); draw(); }; draw();
}

/** Saves the pictures before and after a throw: they show why something was not recognised. */
async function share(d, pic, now){
  const info = {seen: d.l, right: now?.l, list: d.list, at: pic.at, mm: pic.mm, Hi: pic.Hi, rings: pic.rings, size: pic.size}, files = [new File([pic.before], 'dart-vorher.jpg', {type: 'image/jpeg'}), new File([pic.after], 'dart-nachher.jpg', {type: 'image/jpeg'}), new File([JSON.stringify(info)], 'dart-daten.txt', {type: 'text/plain'})];
  try { if (navigator.canShare?.({files})) return await navigator.share({files, title: 'Dart-Zähler'}); } catch (e){ if (e.name === 'AbortError') return; }
  for (const f of files){ const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 20000); }
}

function gameSheet(){
  let {mode, legs, dOut} = G, names = G.players.map(p => p.name);
  const read = () => names = [...sheet.querySelectorAll('input[type=text]')].map(q => q.value.trim());
  const show = () => open(`<h2>Neues Spiel</h2><div class="cols two"><div>
    <div class="field"><span>Punkte</span>${seg('mode', [[301, 301], [501, 501], [701, 701]], mode)}</div>
    <div class="field"><span>Legs zum Sieg</span>${seg('legs', [[1, 1], [2, 2], [3, 3], [5, 5], [0, 'offen']], legs)}</div>
    <label class="field">Letzter Dart muss ein Double sein<input type="checkbox" ${dOut ? 'checked' : ''}></label></div><div>
    ${names.map((n, i) => `<div class="field"><input type="text" maxlength="16" autocomplete="off" aria-label="Name von Spieler ${i + 1}" placeholder="Spieler ${i + 1}" value="${esc(n)}">${names.length > 1 ? button('less', 'Entfernen', '', i) : ''}</div>`).join('')}</div></div>
    <div class="row">${names.length < 4 ? button('more', 'Spieler hinzufügen') : ''}${button('start', 'Spiel starten', 'pri')}</div>`, {
    mode: (v, b) => { mode = +v; return press(b); }, legs: (v, b) => { legs = +v; return press(b); }, more: () => { read(); dOut = sheet.querySelector('[type=checkbox]').checked; names.push(''); show(); return true; },
    less: i => { read(); dOut = sheet.querySelector('[type=checkbox]').checked; names.splice(i, 1); show(); return true; },
    start: () => { read(); start({mode, legs, dOut: sheet.querySelector('[type=checkbox]').checked, names: names.map((n, i) => n || `Spieler ${i + 1}`)}); }
  });
  show();
}
function start(o){ change(() => { G = newGame(o); }); reopened = 0; spare = []; say(G.players.length > 1 ? `${G.players[0].name} beginnt` : `${G.mode}`); }

const table = () => { const best = Math.max(...G.players.map(p => p.legs)); return `<table><thead><tr><th></th><th>Legs</th><th>Ø</th><th>Beste</th><th>180er</th><th>Finish</th></tr></thead><tbody>${G.players.map(p => `<tr><th>${best && p.legs === best ? '<b>' : ''}${esc(p.name)}</th><td>${p.legs}</td><td>${comma(average(p))}</td><td>${p.high || '–'}</td><td>${p.max}</td><td>${p.out || '–'}</td></tr>`).join('')}</tbody></table>`; };
function stats(){ open(`<h2>Statistik</h2>${table()}<p class="mute">Ø = Punkte mit drei Darts. Beste = höchste Aufnahme. Finish = höchster Rest, der mit einer Aufnahme beendet wurde.</p><div class="row">${button('close', 'Fertig', 'pri')}</div>`, {close: () => {}}); }
function matchSheet(){
  open(`<h2>${esc(G.players[G.over].name)} gewinnt!</h2>${table()}<div class="row">${button('undo', 'Rückgängig')}${button('new', 'Neues Spiel')}${button('again', 'Revanche', 'pri')}</div>`, {
    undo: takeBack, new: () => { gameSheet(); return true; }, again: () => { const n = G.players.map(p => p.name); start({mode: G.mode, legs: G.legs, dOut: G.dOut, names: [...n.slice(1), n[0]]}); }
  });
}

async function settings(){
  const cams = cam.running() ? await cam.cameras() : [], cur = S.camera || cam.currentCamera();
  open(`<h2>Einstellungen</h2><div class="field"><span>Ansage</span>${seg('voice', [['off', 'Aus'], ['turn', 'Summe'], ['dart', 'Jeder Dart']], S.voice)}</div>
    ${cams.length > 1 ? `<div class="field"><span>Kamera</span>${seg('cam', cams.map((c, i) => [c.deviceId, i + 1]), cur)}</div><p class="mute">Nimm die Kamera, die das Board am schärfsten zeigt.</p>` : ''}<div class="row">${button('close', 'Fertig', 'pri')}</div>`, {
    voice: (v, b) => { S.voice = v; saveSettings(); say(v === 'dart' ? 'Triple 20' : '60'); return press(b); }, cam: v => { S.camera = v; S.zoom = 0; saveSettings(); cam.start(); }, close: () => {}
  });
}

function help(go){
  open(`<h2>So zählt die Kamera am besten</h2><div class="cols two help">
    <svg class="plan" viewBox="0 0 340 190" role="img" aria-label="Von oben gesehen: Das Handy steht 40 bis 80 Zentimeter entfernt schräg neben dem Board."><path d="M10 14H330" stroke="#a9b2ac" stroke-width="5"/><rect x="92" y="17" width="112" height="11" rx="3" fill="#efe6cc"/><path d="M148 28L148 178" stroke="#a9b2ac" stroke-width="2" stroke-dasharray="5 6"/><path d="M148 30L240 122" stroke="#f0b429" stroke-width="3"/><path d="M148 92A62 62 0 0 0 192 74" fill="none" stroke="#f0b429" stroke-width="2"/><g transform="translate(246 128) rotate(-45)"><rect x="-26" y="-5" width="52" height="10" rx="4" fill="#1f9d55"/></g>
      <g fill="#f2efe6" font-family="Barlow,sans-serif" font-size="15"><text x="212" y="32">Board</text><text x="268" y="150">Handy</text><text x="206" y="76">40–80 cm</text><text x="156" y="108">45°</text><text x="58" y="176">Wurflinie</text></g></svg>
    <ol class="steps"><li>Stell das Handy fest und schräg neben das Board, etwa auf Höhe der Mitte. Kein Dart soll es treffen können.</li><li>Das ganze Board muss im Bild sein, mit etwas Platz für die Flights.</li><li>Viel Licht von oben, keine harten Schatten.</li>
      <li>Das Board wird von selbst gefunden. Du prüfst nur, ob das Gitter passt.</li><li>Wirf wie immer. Wenn du die Darts ziehst, ist der Nächste dran. Steckt gar keiner, tippe auf „Weiter“.</li><li>Ein Dart mit Fragezeichen ist unsicher. Antippen und richtigstellen.</li></ol></div>
    <div class="row">${button('go', go ? 'Kamera starten' : 'Fertig', 'pri')}</div>`, {go: () => { S.seen = true; saveSettings(); if (go) cam.start(); }});
}

render(); size();
if (first) gameSheet();
if ('serviceWorker' in navigator && location.protocol === 'https:'){
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', () => toast('Es gibt eine neue Version dieser App.', 'Laden', () => location.reload(), 15000));
}
