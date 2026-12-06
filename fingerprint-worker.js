// Makes the picture fingerprints used by "Do I already have it?" in a background thread, so the app
// stays smooth while thousands of pictures are prepared. It uses the same code as the page (match.js).
self.window = self; // the jsfeat library puts itself on `window`
importScripts('jsfeat.min.js');

const ready = import('./match.js');
// Tell the page whether this works here (it needs an off-screen canvas). If not, the page does the work itself.
ready.then(() => {
  if (!new OffscreenCanvas(8, 8).getContext('2d')) throw new Error('No off-screen canvas');
  postMessage({ ready: true });
}).catch(err => postMessage({ fatal: String(err?.message || err) }));

async function pictureFile(src) {
  if (typeof src !== 'string') return src; // already a file (or a decoded image)
  if (!src.startsWith('data:')) {
    // A cover from the internet that the app already keeps a copy of.
    const hit = await self.caches?.match(src).catch(() => null);
    if (hit) return hit.blob();
  }
  const res = await fetch(src, { mode: 'cors', credentials: 'omit' });
  if (!res.ok) throw new Error(`Picture not available (${res.status})`);
  return res.blob();
}

// A scan ("Do I already have it?") also runs here, reading the fingerprints itself, so comparing a photo
// with tens of thousands of pictures never freezes the app. scan.pics: one line "key<tab>picture
// signature" for each picture on your items now (older fingerprints are left out).
let dbReady;
async function scan(id, { query, pics }) {
  const [{ findMatches, FEATURE_VERSION }, db] = await Promise.all([ready, dbReady ||= import('./db.js')]);
  const now = new Map();
  for (const line of pics.split('\n')) { const t = line.indexOf('\t'); if (t > 0) now.set(line.slice(0, t), line.slice(t + 1)); }
  const found = await findMatches(query, {
    total: now.size,
    each: db.eachQuick,
    use: rec => !rec.failed && rec.v === FEATURE_VERSION && now.get(rec.key) === rec.sig,
    full: db.getFeatures,
  }, done => postMessage({ id, progress: done }));
  postMessage({ id, found });
}

// src: a picture (file, web address or data text), or an image already decoded (a photo just taken).
// kind: 'ref' for the pictures on your items, 'query' for a photo to look for.
onmessage = async ({ data: { id, src, kind, scan: job } }) => {
  try {
    if (job) return await scan(id, job);
    const { extractFeatures } = await ready;
    const file = await pictureFile(src);
    const bmp = file instanceof ImageBitmap ? file : await createImageBitmap(file);
    let f;
    try { f = await extractFeatures(bmp, kind || 'ref'); } finally { bmp.close?.(); }
    postMessage({ id, f }, [f.desc.buffer, f.pts.buffer, f.q.buffer]);
  } catch (err) {
    postMessage({ id, error: String(err?.message || err) });
  }
};
