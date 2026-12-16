// On-device storage using IndexedDB. Nothing here talks to a network.

const DB_NAME = 'pillpal';
const DB_VERSION = 1;
export const STORES = ['medications', 'doses', 'prescriptions'];

let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of STORES) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function run(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const result = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
    tx.onerror = () => reject(tx.error);
  });
}

// Prescription files are stored as plain bytes, not Blobs: Safari on iPhone has a history of
// failing to save Blobs in IndexedDB, while ArrayBuffers work everywhere.
const fromStored = (v) => {
  if (v?.fileData) {
    const { fileData, ...rest } = v;
    return { ...rest, blob: new Blob([fileData], { type: v.type || '' }) };
  }
  return v;
};

export const getAll = async (store) => (await run(store, 'readonly', (s) => s.getAll())).map(fromStored);
export const get = async (store, id) => fromStored(await run(store, 'readonly', (s) => s.get(id)));
export async function put(store, value) {
  if (value?.blob instanceof Blob) {
    const { blob, ...rest } = value;
    value = { ...rest, type: value.type || blob.type, fileData: await blob.arrayBuffer() };
  }
  return run(store, 'readwrite', (s) => s.put(value));
}
export const remove = (store, id) => run(store, 'readwrite', (s) => s.delete(id));
export const clear = (store) => run(store, 'readwrite', (s) => s.clear());

export function newId() {
  return crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
}

/** Ask the browser not to evict our data when storage is low. */
export async function requestPersistence() {
  if (navigator.storage?.persist) {
    try { return await navigator.storage.persist(); } catch { return false; }
  }
  return false;
}

/** Backup file the user saves themselves. Prescription images are embedded as data URLs. */
export async function exportBackup() {
  const [medications, doses, prescriptions] = await Promise.all(STORES.map(getAll));
  const pres = await Promise.all(prescriptions.map(async (p) => ({ ...p, blob: undefined, dataUrl: await blobToDataUrl(p.blob) })));
  return { app: 'pillpal', version: 1, exportedAt: Date.now(), medications, doses, prescriptions: pres };
}

export async function importBackup(data) {
  if (data?.app !== 'pillpal') throw new Error('This is not a Pillpal backup file.');
  for (const s of STORES) await clear(s);
  for (const m of data.medications || []) await put('medications', m);
  for (const d of data.doses || []) await put('doses', d);
  for (const p of data.prescriptions || []) {
    const { dataUrl, ...rest } = p;
    await put('prescriptions', { ...rest, blob: dataUrl ? await (await fetch(dataUrl)).blob() : null });
  }
}

function blobToDataUrl(blob) {
  if (!blob) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}
