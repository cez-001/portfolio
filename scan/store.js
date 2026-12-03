// Local persistence (IndexedDB) so work survives the app being closed.
// Data never leaves the device.
//   pages: one record per page (scans, card sides, PDF pages)
//   files: original PDF files added with "Juntar" (stored once, shared by their pages)
//   meta:  page order, current screen

const DB = 'camscan';
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB, 2);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('pages')) d.createObjectStore('pages', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files');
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
export const putFile = (id, blob) => run('files', 'readwrite', (s) => s.put(blob, id));
export const getFile = (id) => run('files', 'readonly', (s) => s.get(id));
export const deleteFile = (id) => run('files', 'readwrite', (s) => s.delete(id));
