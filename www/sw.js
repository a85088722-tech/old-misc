/* Casario — service worker : l'app et la carte fonctionnent sans réseau */
const SHELL = 'tournio-app-v80', DATA = 'casario-carte-v2'; // v2 : carte de toute la Belgique, découpée par province
const FILES = ['./', 'index.html', 'moteur.js', 'manifeste.js', 'nova.js', 'voix/d50.mp3', 'voix/d100.mp3', 'voix/d150.mp3', 'voix/d200.mp3', 'voix/d400.mp3', 'voix/d500.mp3', 'voix/d600.mp3', 'voix/d700.mp3', 'voix/puis.mp3', 'voix/depart.mp3', 'voix/continue.mp3', 'voix/droite.mp3', 'voix/gauche.mp3', 'voix/slight-droite.mp3', 'voix/slight-gauche.mp3', 'voix/sharp-droite.mp3', 'voix/sharp-gauche.mp3', 'voix/uturn.mp3', 'voix/exit-droite.mp3', 'voix/exit-gauche.mp3', 'voix/ramp.mp3', 'voix/merge.mp3', 'voix/rb1.mp3', 'voix/rb2.mp3', 'voix/rb3.mp3', 'voix/rb4.mp3', 'voix/rb5.mp3', 'voix/rb6.mp3', 'voix/arr50.mp3', 'voix/arr100.mp3', 'voix/arr150.mp3', 'voix/side-droite.mp3', 'voix/side-gauche.mp3', 'voix/arrive.mp3', 'voix/apied.mp3', 'voix/retourdepot.mp3', 'voix/bienvenue.mp3', 'voix/reroute.mp3', 'voix/ferme.mp3', 'voix/bouchon.mp3', 'voix/plusrapide.mp3', 'voix/radar.mp3', 'voix/lim30.mp3', 'voix/lim50.mp3', 'voix/lim70.mp3', 'voix/lim90.mp3', 'voix/lim120.mp3', 'voix/trdebut.mp3', 'voix/trfin.mp3', 'voix/moyenne.mp3', 'voix/retard.mp3', 'voix/ordre.mp3', 'voix/place.mp3', 'voix/radarok.mp3', 'voix/evitee.mp3', 'voix/adresse.mp3', 'voix/point.mp3', 'voix/vitesse.mp3', 'voix/fait.mp3', 'voix/ecoute.mp3', 'voix/rien.mp3', 'voix/pascompris.mp3', 'voix/arrnotee.mp3', 'voix/livre.mp3', 'voix/echec.mp3', 'voix/atemps.mp3', 'voix/risque.mp3', 'voix/plusaucun.mp3', 'voix/premier.mp3', 'voix/micro.mp3', 'ocr/tesseract.min.js', 'ocr/worker.min.js', 'ocr/tesseract-core-simd-lstm.wasm.js', 'ocr/tesseract-core-lstm.wasm.js', 'ocr/zxing.min.js', 'manifest.webmanifest', 'data/radars.json', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
  'fonts/manrope-latin-500-normal.woff2', 'fonts/manrope-latin-600-normal.woff2', 'fonts/manrope-latin-700-normal.woff2', 'fonts/manrope-latin-800-normal.woff2', 'fonts/inter-latin-400-normal.woff2', 'fonts/inter-latin-500-normal.woff2', 'fonts/inter-latin-600-normal.woff2', 'fonts/inter-latin-700-normal.woff2', 'fonts/space-grotesk-latin-500-normal.woff2', 'fonts/space-grotesk-latin-600-normal.woff2', 'fonts/space-grotesk-latin-700-normal.woff2'];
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
