// Test helper — a minimal in-memory stand-in for IndexedDB, covering just
// the API surface lib/idb.js uses (open, transaction/objectStore, the request
// kinds the wrappers issue, and their events). Not a test file: node --test
// only picks up *.test.js, and the vite build never imports this.
//
// Events fire on macrotasks (setTimeout 0), like the real thing: callers
// assign handlers synchronously and the events land once control returns to
// the event loop. Requests complete before the transaction does.
export function makeFakeIndexedDB() {
  const databases = new Map()

  function makeDb() {
    const stores = new Map()
    return {
      objectStoreNames: { contains: (name) => stores.has(name) },
      createObjectStore(name) {
        stores.set(name, new Map())
      },
      transaction(name) {
        const rows = stores.get(name)
        const tx = { oncomplete: null, onerror: null, onabort: null }
        const ops = []
        const request = (compute) => {
          const req = { result: undefined, error: null, onsuccess: null, onerror: null }
          ops.push(() => {
            req.result = compute()
            if (req.onsuccess) req.onsuccess()
          })
          return req
        }
        tx.objectStore = () => ({
          getAll: () => request(() => [...rows.values()]),
          get: (key) => request(() => rows.get(key)),
          put: (value) =>
            request(() => {
              rows.set(value.id ?? value.key, value)
            }),
          delete: (key) =>
            request(() => {
              rows.delete(key)
            }),
          clear: () =>
            request(() => {
              rows.clear()
            }),
        })
        // Drain once control returns to the event loop — by then the caller
        // (lib/idb.js run()) has issued its requests and assigned handlers.
        setTimeout(() => {
          for (const op of ops) op()
          if (tx.oncomplete) tx.oncomplete()
        }, 0)
        return tx
      },
    }
  }

  return {
    open(name) {
      const req = {
        result: null,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
      }
      setTimeout(() => {
        let db = databases.get(name)
        const created = !db
        if (created) {
          db = makeDb()
          databases.set(name, db)
        }
        // req.result is the database inside onupgradeneeded (like the real API).
        req.result = db
        if (created && req.onupgradeneeded) req.onupgradeneeded()
        if (req.onsuccess) req.onsuccess()
      }, 0)
      return req
    },
  }
}