// IndexedDB working store: the app's local copy of the logbook. Since phase
// 1a this is the only local storage (it replaced the old localStorage cache);
// the configured repo stays the source of truth when one is connected, and
// the store is what keeps the logbook browsable — and in local-only mode,
// writable — without one.
//
// Stores:
//   flights  keyPath 'id' — one record per flight: the parsed frontmatter
//            fields plus path, version (the provider's change token for
//            diffing — GitHub: blob SHA), local (created/imported on this
//            device, i.e. not yet in the repo), markdown (the original file
//            text, when known — export writes it back verbatim) and
//            updatedAt.
//   meta     keyPath 'key' — { key, value } pairs: schema/migration markers
//            and baseCommit (the repo HEAD the working copy was synced from;
//            a push checks it is still the remote HEAD before committing —
//            enforced by the sync engine, phase 1b).
//
// Raw IndexedDB with small promise wrappers — no dependencies.

const DB_NAME = 'aviolog'
const DB_VERSION = 1

let dbPromise = null

function open() {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('flights')) {
        db.createObjectStore('flights', { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}

async function run(store, mode, fn) {
  const db = await open()
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode)
    const req = fn(t.objectStore(store))
    let result
    // The callback may queue operations without returning a request (the
    // multi-put case): completion and errors then come from the transaction
    // alone. A request error nobody handles still aborts the transaction,
    // so t.onerror/t.onabort report it either way.
    if (req) {
      req.onsuccess = () => {
        result = req.result
      }
      req.onerror = () => reject(req.error)
    }
    t.oncomplete = () => resolve(result)
    t.onerror = () => reject(t.error)
    t.onabort = () => reject(t.error)
  })
}

// ---- flights -----------------------------------------------------------------

export function allFlightRecords() {
  return run('flights', 'readonly', (s) => s.getAll())
}

export function getFlightRecord(id) {
  return run('flights', 'readonly', (s) => s.get(id))
}

export function putFlightRecords(records) {
  return run('flights', 'readwrite', (s) => {
    for (const r of records) s.put(r)
  })
}

// A pushed flight can come back with a different id than it went in with
// (the repo tree may have moved between pull and push, re-disambiguating
// its path) — the old key is removed once the new record is in.
export function deleteFlightRecord(id) {
  return run('flights', 'readwrite', (s) => s.delete(id))
}

export function clearAllFlightRecords() {
  return run('flights', 'readwrite', (s) => s.clear())
}

// ---- meta ----------------------------------------------------------------------

export function getMeta(key) {
  return run('meta', 'readonly', (s) => s.get(key)).then((row) => row?.value)
}

export function setMeta(key, value) {
  return run('meta', 'readwrite', (s) => s.put({ key, value }))
}