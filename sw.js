// Caches the app files so Pillpal works offline. User data lives in IndexedDB, not here.
// The text reader in /vendor is large, so it is cached the first time a prescription is scanned.
const CACHE = 'pillpal-v7';
const FILES = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'src/app.js', 'src/icons.js', 'src/db.js', 'src/schedule.js', 'src/rx-parse.js', 'src/ocr.js',
  'src/drug-names.js', 'src/ics.js', 'src/lock.js', 'src/report.js',
  'icons/icon.svg', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Network first so updates arrive, falling back to the cache when offline.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const data = e.notification.data || {};
  e.waitUntil((async () => {
    if (e.action === 'take' && data.medId) {
      const logged = await logDoseFromNotification(data.medId);
      const list = await self.clients.matchAll({ type: 'window' });
      for (const c of list) c.postMessage({ type: 'dose-logged', medId: data.medId });
      if (logged) await self.registration.showNotification('Dose logged', { body: 'Recorded just now in Pillpal.', tag: 'logged', icon: 'icons/icon-192.png' });
      return;
    }
    const list = await self.clients.matchAll({ type: 'window' });
    return list[0] ? list[0].focus() : self.clients.openWindow('./');
  })());
});

// "Taken now" from a notification: save the dose straight into the on-device database.
// Skipped if the prescription is completed, or a dose was already logged in the last half interval.
function idb(store, mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('pillpal');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    };
  });
}

async function logDoseFromNotification(medId) {
  const med = await idb('medications', 'readonly', (s) => s.get(medId));
  if (!med) return false;
  const rx = await idb('prescriptions', 'readonly', (s) => s.get(med.prescriptionId));
  if (!rx || rx.status === 'completed') return false;
  const doses = (await idb('doses', 'readonly', (s) => s.getAll())).filter((d) => d.medId === medId);
  const now = Date.now();
  if (doses.some((d) => now - d.takenAt < (med.intervalHours * 3600000) / 2)) return false;
  const id = `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  await idb('doses', 'readwrite', (s) => s.put({ id, medId, takenAt: now, source: 'notification' }));
  return true;
}
