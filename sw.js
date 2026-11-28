// Season Grid offline cache. Bump VERSION when files change.
const VERSION = 'sg-v36';
const IMG = 'sg-img'; // episode pictures; kept across app updates
const FILES = ['./', 'index.html', 'data.json', 'cast.json', 'emmy.json', 'tags.json', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
// Hand-picked intro pictures (no text), saved at install so the intro has them offline. Keep in step with INTRO_PICS in app.js.
const INTRO = ["https://static.tvmaze.com/uploads/images/original_untouched/222/556458.jpg", "https://static.tvmaze.com/uploads/images/original_untouched/254/635447.jpg", "https://static.tvmaze.com/uploads/images/original_untouched/404/1011869.jpg", "https://static.tvmaze.com/uploads/images/original_untouched/213/533549.jpg", "https://static.tvmaze.com/uploads/images/original_untouched/219/547788.jpg", "https://static.tvmaze.com/uploads/images/original_untouched/183/458073.jpg", "https://static.tvmaze.com/uploads/images/original_untouched/223/558110.jpg", "https://static.tvmaze.com/uploads/images/original_untouched/223/558001.jpg", "https://static.tvmaze.com/uploads/images/original_untouched/194/486526.jpg", "https://static.tvmaze.com/uploads/images/original_untouched/223/558634.jpg", "https://static.tvmaze.com/uploads/images/original_untouched/219/549382.jpg", "https://static.tvmaze.com/uploads/images/original_untouched/260/652279.jpg", "https://static.tvmaze.com/uploads/images/original_untouched/221/554785.jpg"];
const saveIntro = () => caches.open(IMG).then(c => Promise.all(INTRO.map(u => c.match(u).then(hit => hit || fetch(u, {mode: 'no-cors'}).then(r => c.put(u, r)).catch(() => {}))))).catch(() => {});
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(saveIntro).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== IMG).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // Episode pictures from TVmaze: cache first, so anything viewed or saved shows up offline.
  if (url.hostname === 'static.tvmaze.com' || url.hostname === 'image.tmdb.org') {
    e.respondWith(caches.open(IMG).then(c => c.match(e.request.url).then(hit => hit || fetch(e.request.url, {mode: 'no-cors'}).then(r => { c.put(e.request.url, r.clone()); return r; }))));
    return;
  }
  if (url.origin !== location.origin) return; // API calls go straight to the network
  // Network first so updates arrive when online; cache when offline.
  // version.json is never cached, so update checks always see the server.
  if (url.pathname.endsWith('/version.json')) return;
  // Skip the browser's HTTP cache (GitHub Pages lets it keep files 10 minutes) so updates show on the next open.
  e.respondWith(fetch(e.request.url, {cache: 'no-cache', credentials: 'same-origin'}).then(r => { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request, {ignoreSearch: true}).then(r => r || caches.match('index.html'))));
});
