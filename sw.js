// Offline-first Service Worker for שָׁלֹשׁ בַּיּוֹם
const CACHE_NAME = 'shalosh-bayom-v14';
const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css?v=10',
  './vocab-data.js?v=8',
  './hebrew-match.js?v=4',
  './pronounce-match.js?v=1',
  './ai-decode.js?v=8',
  './sync.js?v=8',
  './app.js?v=10',
  './manifest.json',
  './icon.svg',
  './icon-180.png',
  './icon-512.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(CORE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) {
    // Never cache authenticated GitHub API requests; only cache cross-origin fonts
    if (url.hostname === 'api.github.com') return;
    if (url.hostname !== 'fonts.googleapis.com' && url.hostname !== 'fonts.gstatic.com') return;
    event.respondWith(
      fetch(event.request)
        .then(res => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(event.request, clone));
          return res;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // Network-first (revalidating HTTP cache) for core app files so updates appear right away,
  // with instant offline cache fallback.
  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then(res => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(event.request, clone));
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
