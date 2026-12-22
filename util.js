// Small helpers shared by app.js and camera.js
export const $ = id => document.getElementById(id);
export const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

export const store = {
  get(k, d){ try { const v = localStorage.getItem('dz_' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v){ try { localStorage.setItem('dz_' + k, JSON.stringify(v)); } catch { /* private mode or full: the app works without */ } }
};

/** voice: 'dart' = every dart, 'turn' = only the sum, 'off'. up = direction of the 20 in the picture in degrees. */
const saved = store.get('settings', {});
export const S = {voice: saved.speak === false ? 'off' : 'dart', camera: '', zoom: 0, torch: false, up: 0, seen: false, ...saved};
export const saveSettings = () => store.set('settings', S);

export function say(text){
  if (S.voice === 'off' || !('speechSynthesis' in window)) return;
  try { if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = 'de-DE'; u.rate = 1.05; speechSynthesis.speak(u); } catch { /* no voice installed */ }
}

let timer = 0;
/** Short message; with a button if `action` is given. */
export function toast(text, action, run, ms = 5000){
  const t = $('toast'), b = t.lastElementChild; clearTimeout(timer);
  t.firstElementChild.textContent = text; b.hidden = !action; b.textContent = action ?? ''; b.onclick = () => { t.hidden = true; run(); };
  t.hidden = false; timer = setTimeout(() => t.hidden = true, ms);
}
