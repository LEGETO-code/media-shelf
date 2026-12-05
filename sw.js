// Offline support: keeps a copy of the app on the device so it opens without internet.
// Strategy: serve from the cache instantly, refresh the cache in the background when online.
const CACHE = 'media-shelf-v14';
const KEEP = [CACHE, 'media-shelf-ocr', 'media-shelf-images'];
const ASSETS = [
  './', './index.html', './styles.css', './app.js', './db.js', './sync.js', './config.js',
  './lookup.js', './scanner.js', './zxing.min.js', './match.js', './jsfeat.min.js',
  './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png', './apple-touch-icon.png',
];

self.addEventListener('install', event => {
  // Fetch fresh copies (not the browser's HTTP cache), one by one, so one missing file can't break offline mode.
  event.waitUntil(caches.open(CACHE)
    .then(c => Promise.all(ASSETS.map(a => c.add(new Request(a, { cache: 'reload' })).catch(err => console.warn('Not cached:', a, err)))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => !KEEP.includes(k)).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Cover pictures from the internet: keep a copy so they show offline too.
  if (url.origin !== self.location.origin) {
    if (req.destination !== 'image') return; // sync and look-ups go straight to the network
    event.respondWith((async () => {
      const cache = await caches.open('media-shelf-images');
      const hit = await cache.match(req);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
        return res;
      } catch { return new Response('', { status: 504 }); }
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await caches.match(req, { ignoreSearch: true }) ||
      (req.mode === 'navigate' ? await cache.match('./index.html') : undefined);
    const network = fetch(req).then(res => {
      if (res.ok) cache.put(req, res.clone());
      return res;
    }).catch(() => undefined);
    if (cached) { event.waitUntil(network); return cached; }
    return (await network) || new Response('Offline', { status: 503 });
  })());
});
