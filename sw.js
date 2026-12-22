// Starts the app at once, with a bad connection or none at all: everything comes from the cache.
// After every start it looks for changed files. They are stored together, so that old and new ones never mix, and are used from the next start on.
const CACHE = 'dart-zaehler-3';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'camera.js', 'util.js', 'game.js', 'board.js', 'detect.js', 'tracker.js', 'worker.js', 'manifest.webmanifest',
  'fonts/barlow-500.woff2', 'fonts/barlow-700.woff2', 'fonts/barlow-condensed-700.woff2', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];
const ask = f => new Request(f, {cache: 'no-cache'});

self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(ask))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const q = e.request; if (q.method !== 'GET' || !q.url.startsWith(self.registration.scope)) return;
  e.respondWith(caches.open(CACHE).then(c => c.match(q, {ignoreSearch: true})).then(r => r ?? fetch(q)));
  if (q.mode === 'navigate') e.waitUntil(update().catch(() => { /* no internet: next time */ }));
});

async function update(){
  await new Promise(ok => setTimeout(ok, 4000));                    // the page that is just starting reads all of its files first
  const c = await caches.open(CACHE), fresh = await Promise.all(FILES.map(f => fetch(ask(f)))); if (!fresh.every(r => r.ok)) return;
  const bytes = async r => r ? new Uint8Array(await r.clone().arrayBuffer()) : new Uint8Array();
  const changed = await Promise.all(FILES.map(async (f, i) => { const a = await bytes(await c.match(f)), b = await bytes(fresh[i]); return a.length !== b.length || a.some((v, k) => v !== b[k]); }));
  if (!changed.includes(true)) return;
  await Promise.all(FILES.map((f, i) => changed[i] && c.put(f, fresh[i])));
  for (const page of await self.clients.matchAll({type: 'window'})) page.postMessage('new version');
}
