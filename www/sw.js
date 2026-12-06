/* Casario — service worker : l'app et la carte fonctionnent sans réseau */
const SHELL = 'tournio-app-v63', DATA = 'casario-carte-v2'; // v2 : carte de toute la Belgique, découpée par province
const FILES = ['./', 'index.html', 'moteur.js', 'manifeste.js', 'nova.js', 'ocr/tesseract.min.js', 'ocr/worker.min.js', 'ocr/tesseract-core-simd-lstm.wasm.js', 'ocr/tesseract-core-lstm.wasm.js', 'ocr/zxing.min.js', 'manifest.webmanifest', 'data/radars.json', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
  'fonts/manrope-latin-500-normal.woff2', 'fonts/manrope-latin-600-normal.woff2', 'fonts/manrope-latin-700-normal.woff2', 'fonts/manrope-latin-800-normal.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== SHELL && n !== DATA).map(n => caches.delete(n)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.includes('/data/') && !u.pathname.endsWith('/radars.json')) { // carte : cache d'abord, réseau ensuite (et on garde)
    e.respondWith(caches.open(DATA).then(async c => {
      const hit = await c.match(e.request, { ignoreSearch: true }); if (hit) return hit;
      const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r;
    }));
    return;
  }
  e.respondWith(fetch(e.request).then(r => { if (r.ok) caches.open(SHELL).then(c => c.put(e.request, r.clone())); return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
