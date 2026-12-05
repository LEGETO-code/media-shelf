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
      req.onsuccess = () => { const db = req.result; db.onversionchange = () => db.close(); resolve(db); };
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function run(storeName, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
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
export const clearItems = () => run('items', 'readwrite', s => s.clear());

export async function putItems(items) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('items', 'readwrite');
    const store = tx.objectStore('items');
    items.forEach(i => store.put(i));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export const getMeta = key => run('meta', 'readonly', s => s.get(key));
export const setMeta = (key, value) => run('meta', 'readwrite', s => s.put(value, key));

// Picture fingerprints used by "Do I already have it?" (only kept on this device, never synced).
export const getFeature = key => run('features', 'readonly', s => s.get(key));
export const putFeature = f => run('features', 'readwrite', s => s.put(f));
export const allFeatureKeys = () => run('features', 'readonly', s => s.getAllKeys());
export const deleteFeature = key => run('features', 'readwrite', s => s.delete(key));
