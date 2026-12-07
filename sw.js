// Offline support: keeps a copy of the app on the device so it opens without internet.
// Strategy: serve from the cache instantly, refresh the cache in the background when online.
const CACHE = 'media-shelf-v39';
const IMAGES = 'media-shelf-images-v2';
const KEEP = [CACHE, 'media-shelf-ocr', IMAGES];
const ASSETS = [
  './', './index.html', './styles.css', './app.js', './db.js', './sync.js', './config.js',
  './lookup.js', './scanner.js', './zxing.min.js', './match.js', './editor.js', './prefs.js', './customize.js', './jsfeat.min.js',
  './pics.js', './fingerprint-worker.js', './xlsx.js',
  './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png', './apple-touch-icon.png',
];
// The app's own files, without any "?v=…" on the end, so each is stored once.
const ASSET_URLS = new Set(ASSETS.map(a => new URL(a, self.registration.scope).href));
const INDEX = new URL('./index.html', self.registration.scope).href;

self.addEventListener('install', event => {
  // Fetch fresh copies (not the browser's HTTP cache), one by one, so one missing file can't break offline mode.
  event.waitUntil(caches.open(CACHE)
    .then(c => Promise.all(ASSETS.map(a => c.add(new Request(a, { cache: 'reload' })).catch(err => console.warn('Not cached:', a, err)))))
    .then(() => self.skipWaiting()));
});

// Older versions kept unreadable ("opaque") copies of covers, which browsers count as ~7 MB each.
// Move the good copies across and drop the rest.
async function moveOldImages() {
  if (!(await caches.has('media-shelf-images'))) return;
  const [from, to] = await Promise.all([caches.open('media-shelf-images'), caches.open(IMAGES)]);
  for (const req of await from.keys()) {
    const res = await from.match(req);
    if (res && res.type !== 'opaque' && res.ok) await to.put(req.url, res);
  }
}

self.addEventListener('activate', event => {
  event.waitUntil(
    moveOldImages().catch(() => {})
      .then(() => caches.keys())
      .then(keys => Promise.all(keys.filter(k => !KEEP.includes(k)).map(k => caches.delete(k))))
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
      const cache = await caches.open(IMAGES);
      const hit = await cache.match(req.url);
      if (hit) return hit;
      try {
        // Ask for a readable copy: it is stored at its real size and can also be used for "Do I have it?".
        const res = await fetch(req.url, { mode: 'cors', credentials: 'omit' });
        if (res.ok) event.waitUntil(cache.put(req.url, res.clone()).catch(() => {}));
        return res;
      } catch {
        // The site doesn't allow that: show the picture anyway, without keeping a copy.
        try { return await fetch(req); } catch { return new Response('', { status: 504 }); }
      }
    })());
    return;
  }

  const key = url.origin + url.pathname;
  const isAsset = ASSET_URLS.has(key);
  event.respondWith((async () => {
    const cached = await caches.match(isAsset ? key : req, { ignoreSearch: true }) ||
      (req.mode === 'navigate' ? await caches.match(INDEX) : undefined);
    // Other saved files (the text reader) never change, so there's nothing to refresh.
    if (cached && !isAsset && req.mode !== 'navigate') return cached;
    const network = fetch(req).then(async res => {
      if (res.ok && isAsset) await (await caches.open(CACHE)).put(key, res.clone());
      return res;
    }).catch(() => undefined);
    if (cached) { event.waitUntil(network); return cached; }
    return (await network) || new Response('Offline', { status: 503 });
  })());
});
