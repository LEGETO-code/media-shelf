// Offline support: keeps a copy of the app on the device so it opens without internet.
// Strategy: serve from the cache instantly, refresh the cache in the background when online.
const CACHE = 'media-shelf-v4';
const ASSETS = [
  './', './index.html', './styles.css', './app.js', './db.js', './sync.js', './config.js',
  './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png',
  './apple-touch-icon.png',
];

self.addEventListener('install', event => {
  // Cache each file separately, so one missing file can't stop offline mode from working.
  event.waitUntil(caches.open(CACHE)
    .then(c => Promise.all(ASSETS.map(a => c.add(a).catch(err => console.warn('Not cached:', a, err)))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return; // sync traffic goes straight to the network
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req, { ignoreSearch: true }) ||
      (req.mode === 'navigate' ? await cache.match('./index.html') : undefined);
    const network = fetch(req).then(res => {
      if (res.ok) cache.put(req, res.clone());
      return res;
    }).catch(() => undefined);
    if (cached) { event.waitUntil(network); return cached; }
    return (await network) || new Response('Offline', { status: 503 });
  })());
});
