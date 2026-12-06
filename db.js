// Local on-device storage (IndexedDB). Everything lives here first; sync is optional.
import { isDataURL, dataURLToBlob } from './pics.js';

const DB_NAME = 'media-shelf';
// v2 added 'features' (picture fingerprints for "Do I already have it?").
// v3 added 'quick' (a small part of each fingerprint, plus its notes), so a scan needn't read them all in full.
const DB_VERSION = 3;
let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = e => {
        const db = req.result;
        if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
        if (!db.objectStoreNames.contains('features')) db.createObjectStore('features', { keyPath: 'key' });
        if (!db.objectStoreNames.contains('quick')) db.createObjectStore('quick', { keyPath: 'key' });
        // Fingerprints are made a new way since v3: the old ones are made again (in the background).
        if (e.oldVersion >= 2 && e.oldVersion < 3) req.transaction.objectStore('features').clear();
      };
      req.onsuccess = () => {
        const db = req.result;
        // If the browser closes the connection (newer version in another tab, or the phone
        // suspended the app), open a fresh one next time instead of failing.
        db.onversionchange = () => { db.close(); dbPromise = null; };
        db.onclose = () => { dbPromise = null; };
        resolve(db);
      };
      req.onerror = () => { dbPromise = null; reject(req.error); };
      req.onblocked = () => console.warn('Storage upgrade is waiting for another open tab to close');
    });
  }
  return dbPromise;
}

// Start a transaction; if the connection was lost meanwhile, reconnect once and try again.
async function transaction(storeNames, mode) {
  try {
    return (await open()).transaction(storeNames, mode);
  } catch (err) {
    if (err?.name !== 'InvalidStateError') throw err;
    dbPromise = null;
    return (await open()).transaction(storeNames, mode);
  }
}

async function run(storeName, mode, fn) {
  const tx = await transaction(storeName, mode);
  return new Promise((resolve, reject) => {
    const store = tx.objectStore(storeName);
    let result;
    const req = fn(store);
    if (req) req.onsuccess = () => { result = req.result; };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const done = tx => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error || new Error('Saving was interrupted. Please try again.'));
});

export const getMeta = key => run('meta', 'readonly', s => s.get(key));
export const setMeta = (key, value) => run('meta', 'readwrite', s => s.put(value, key));

// ---------- pictures as files ----------
// Pictures are only kept as files once this device has shown that it reads such files back
// correctly after the app was closed and opened again (checked with a tiny test file).
let blobCheck, useBlobs = false;
export function blobsOK() {
  return blobCheck ||= (async () => {
    if (typeof Blob === 'undefined') return false;
    try {
      const probe = await getMeta('blobProbe');
      if (probe instanceof Blob) {
        const b = new Uint8Array(await probe.arrayBuffer());
        return (useBlobs = b.length === 3 && b[0] === 7 && b[1] === 42 && b[2] === 99);
      }
      await setMeta('blobProbe', new Blob([new Uint8Array([7, 42, 99])], { type: 'application/octet-stream' }));
    } catch (err) { console.warn('Pictures stay as text on this device', err); }
    return false;
  })();
}

// The item as it is stored: pictures as files (when this device can), and without the old extra copy
// of the first photo ("photo"; sync still sends one).
function storable(item) {
  let out = item;
  const copy = () => (out === item ? (out = { ...item }) : out);
  if ('photo' in item) {
    const o = copy();
    if (!o.photos?.length && o.photo) o.photos = [o.photo]; // a very old item with only that copy
    delete o.photo;
  }
  if (useBlobs) {
    const photos = out.photos, cover = out.cover;
    if (photos?.some(isDataURL)) copy().photos = photos.map(p => (isDataURL(p) ? dataURLToBlob(p) : p));
    if (isDataURL(cover)) copy().cover = dataURLToBlob(cover);
  }
  return out;
}

// ---------- items ----------
// Read in parts of a few thousand: reading tens of thousands at once froze the page for half a second
// or more (longer on a phone), and between the parts the page can carry on.
export async function allItems(size = 3000) {
  const all = [];
  let after = null;
  for (;;) {
    const part = await run('items', 'readonly', s => s.getAll(after == null ? null : IDBKeyRange.lowerBound(after, true), size));
    for (const i of part) all.push(i);
    if (part.length < size) return all;
    after = part[part.length - 1].id;
  }
}
export const getItem = id => run('items', 'readonly', s => s.get(id));
export const deleteItem = id => run('items', 'readwrite', s => s.delete(id));
export const clearItems = () => run('items', 'readwrite', s => s.clear());

export async function putItem(item) {
  await blobsOK();
  return run('items', 'readwrite', s => s.put(storable(item)));
}

export async function putItems(items) {
  if (!items.length) return;
  await blobsOK();
  const tx = await transaction('items', 'readwrite');
  const store = tx.objectStore('items');
  items.forEach(i => store.put(storable(i)));
  return done(tx);
}

/**
 * Moves pictures still kept as text into files, a few items at a time (each record is changed inside
 * its own read and write, so an edit made meanwhile is never undone). Starts after the item id `after`.
 * Returns { changed: [ids], next } (next: where to go on from, or null when the end was reached),
 * or null when this device keeps pictures as text.
 */
export async function movePicturesToFiles(after = null, limit = 15) {
  if (!(await blobsOK())) return null;
  const tx = await transaction('items', 'readwrite');
  const changed = [];
  let next = null, looked = 0;
  const req = tx.objectStore('items').openCursor(after == null ? null : IDBKeyRange.lowerBound(after, true));
  req.onsuccess = () => {
    const c = req.result;
    if (!c) { next = null; return; }
    next = c.key;
    const v = c.value, s = storable(v);
    if (s !== v) { c.update(s); changed.push(v.id); }
    if (changed.length < limit && ++looked < 2000) c.continue();
  };
  await done(tx);
  return { changed, next };
}

// ---------- picture fingerprints (for "Do I already have it?") ----------
// Only kept on this device, never synced. 'features' has each full fingerprint; 'quick' has its notes
// (which picture it was made from) and a small part used to pick out the likely covers quickly.
const FP = ['features', 'quick'];

export async function putFeature(rec) {
  const tx = await transaction(FP, 'readwrite');
  const { q, ...full } = rec;
  if (rec.failed || !rec.n) tx.objectStore('features').delete(rec.key); else tx.objectStore('features').put(full);
  tx.objectStore('quick').put({ key: rec.key, item: rec.item, sig: rec.sig, v: rec.v, failed: rec.failed || 0, q: q || new Uint8Array(0) });
  return done(tx);
}

// (Many at once: one by one, thousands took minutes.)
export async function deleteFeatures(keys) {
  if (!keys.length) return;
  const tx = await transaction(FP, 'readwrite');
  for (const s of FP) { const store = tx.objectStore(s); keys.forEach(k => store.delete(k)); }
  return done(tx);
}

/** Full fingerprints for some keys: Map key -> fingerprint. */
export async function getFeatures(keys) {
  const out = new Map();
  if (!keys.length) return out;
  const tx = await transaction('features', 'readonly');
  const store = tx.objectStore('features');
  keys.forEach(k => { const r = store.get(k); r.onsuccess = () => { if (r.result) out.set(k, r.result); }; });
  await done(tx);
  return out;
}

/**
 * Goes through the 'quick' records a few hundred at a time (so they are never all in memory at once).
 * The next part is already being read while fn works on this one.
 */
export async function eachQuick(fn, size = 400) {
  const read = after => run('quick', 'readonly', s => s.getAll(after == null ? null : IDBKeyRange.lowerBound(after, true), size));
  let recs = await read(null);
  while (recs.length) {
    const more = recs.length < size ? null : read(recs[recs.length - 1].key);
    more?.catch(() => {}); // (if fn fails first, that error is the one reported)
    await fn(recs);
    if (!more) return;
    recs = await more;
  }
}
