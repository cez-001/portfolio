// Local persistence (IndexedDB) so work survives the app being closed.
// Data never leaves the device.

const DB = 'camscan';
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('pages', { keyPath: 'id' });
        r.result.createObjectStore('meta');
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbp;
}

async function run(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req && req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const putPage = (p) => run('pages', 'readwrite', (s) => s.put(p));
export const deletePage = (id) => run('pages', 'readwrite', (s) => s.delete(id));
export const allPages = () => run('pages', 'readonly', (s) => s.getAll());
export const setMeta = (k, v) => run('meta', 'readwrite', (s) => s.put(v, k));
export const getMeta = (k) => run('meta', 'readonly', (s) => s.get(k));
