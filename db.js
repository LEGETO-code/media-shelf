// Local on-device storage (IndexedDB). Everything lives here first; sync is optional.
const DB_NAME = 'media-shelf';
const DB_VERSION = 2; // v2 adds the 'features' store (picture fingerprints for visual matching)
let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
        if (!db.objectStoreNames.contains('features')) db.createObjectStore('features', { keyPath: 'key' });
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
async function transaction(storeName, mode) {
  try {
    return (await open()).transaction(storeName, mode);
  } catch (err) {
    if (err?.name !== 'InvalidStateError') throw err;
    dbPromise = null;
    return (await open()).transaction(storeName, mode);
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

export const allItems = () => run('items', 'readonly', s => s.getAll());
export const getItem = id => run('items', 'readonly', s => s.get(id));
export const putItem = item => run('items', 'readwrite', s => s.put(item));
export const deleteItem = id => run('items', 'readwrite', s => s.delete(id));
export const clearItems = () => run('items', 'readwrite', s => s.clear());

export async function putItems(items) {
  if (!items.length) return;
  const tx = await transaction('items', 'readwrite');
  return new Promise((resolve, reject) => {
    const store = tx.objectStore('items');
    items.forEach(i => store.put(i));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Saving was interrupted. Please try again.'));
  });
}

export const getMeta = key => run('meta', 'readonly', s => s.get(key));
export const setMeta = (key, value) => run('meta', 'readwrite', s => s.put(value, key));

// Picture fingerprints used by "Do I already have it?" (only kept on this device, never synced).
export const getFeature = key => run('features', 'readonly', s => s.get(key));
export const putFeature = f => run('features', 'readwrite', s => s.put(f));
export const allFeatures = () => run('features', 'readonly', s => s.getAll());
export const allFeatureKeys = () => run('features', 'readonly', s => s.getAllKeys());
export const deleteFeature = key => run('features', 'readwrite', s => s.delete(key));
