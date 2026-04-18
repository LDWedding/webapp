/* ============================================================
   db.js — all local storage for PhotoGlobe PWA
   Uses IndexedDB for pin metadata and photo Blobs.
   Photos never leave the device.
   ============================================================ */

const DB_NAME    = 'photoglobe';
const DB_VERSION = 1;

let _db = null;

function open() {
  if (_db) return Promise.resolve(_db);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = ({ target: { result: db } }) => {
      if (!db.objectStoreNames.contains('pins')) {
        db.createObjectStore('pins', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('photos')) {
        const s = db.createObjectStore('photos', { keyPath: 'id', autoIncrement: true });
        s.createIndex('pin_id', 'pin_id');
      }
    };

    req.onsuccess = ({ target: { result } }) => { _db = result; resolve(_db); };
    req.onerror   = ({ target: { error } })  => reject(error);
  });
}

// Wrap an IDBRequest in a Promise
function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error);
  });
}

function store(name, mode = 'readonly') {
  return _db.transaction(name, mode).objectStore(name);
}

// ── Pins ─────────────────────────────────────────────────────────────────────

export async function getPins() {
  await open();
  return wrap(store('pins').getAll());
}

export async function savePin({ name, lat, lng }) {
  await open();
  const pin = { name, lat, lng, created_at: new Date().toISOString() };
  const id  = await wrap(store('pins', 'readwrite').add(pin));
  return { ...pin, id };
}

export async function updatePin({ id, name }) {
  await open();
  const pin = await wrap(store('pins').get(id));
  pin.name  = name;
  await wrap(store('pins', 'readwrite').put(pin));
  return pin;
}

export async function deletePin({ id }) {
  await open();
  // Delete all photo records for this pin
  const photos = await wrap(store('photos').index('pin_id').getAll(id));
  const ps     = store('photos', 'readwrite');
  for (const p of photos) await wrap(ps.delete(p.id));
  // Delete the pin itself
  await wrap(store('pins', 'readwrite').delete(id));
  return { success: true };
}

// ── Photos ────────────────────────────────────────────────────────────────────

// Returns photo metadata without the blob (keeps list calls lightweight)
export async function getPhotos({ pinId }) {
  await open();
  const all = await wrap(store('photos').index('pin_id').getAll(pinId));
  return all.map(({ blob: _blob, ...meta }) => meta);
}

// Accepts an array of File objects from <input type="file">
export async function addPhotos({ pinId, files }) {
  await open();
  const added = [];
  for (const file of files) {
    const record = {
      pin_id:        pinId,
      original_name: file.name,
      mime:          file.type || 'image/jpeg',
      created_at:    new Date().toISOString(),
      blob:          file,   // File extends Blob — stored directly in IndexedDB
    };
    const id = await wrap(store('photos', 'readwrite').add(record));
    const { blob: _blob, ...meta } = record;
    added.push({ ...meta, id });
  }
  return added;
}

export async function deletePhoto({ id }) {
  await open();
  await wrap(store('photos', 'readwrite').delete(id));
  return { success: true };
}

// Returns a Blob for display (used to create an object URL)
export async function getPhotoBlob(id) {
  await open();
  const record = await wrap(store('photos').get(id));
  if (!record) return null;
  return new Blob([record.blob], { type: record.mime });
}
