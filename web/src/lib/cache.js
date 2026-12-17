// Client-side persistence of the flight index, so the logbook stays browsable
// offline (the plan's offline requirement) without the service worker having
// to cache authenticated GitHub API responses.
//
// Storage is injectable for tests; defaults to the browser's localStorage.
//
// Format (v2): { v: 2, flights: [...], shas: { path: blobSha } }. The SHA map
// lets the next load skip files whose contents did not change (see
// lib/github.js diffFlightTree). A bare array (legacy v1, pre-SHA cache) is
// still readable and is replaced on the first successful save.

const KEY = 'aviolog-flights'

function defaultStorage() {
  if (typeof localStorage === 'undefined') {
    throw new Error('no localStorage available')
  }
  return localStorage
}

// Persist the flight list plus its path→blob-SHA map. Fails silently (with a
// console warning) when the storage is full or unavailable — the app must
// keep working without a cache.
export function saveFlights(flights, shas, storage = defaultStorage()) {
  try {
    storage.setItem(KEY, JSON.stringify({ v: 2, flights, shas: shas || {} }))
  } catch (e) {
    console.warn('aviolog: could not persist flight cache:', e.message)
  }
}

// Read the persisted cache: { flights, shas } or null when absent or corrupt.
// `shas` is null for legacy (v1) caches, which forces a full re-fetch once.
export function readFlightCache(storage = defaultStorage()) {
  try {
    const raw = storage.getItem(KEY)
    if (!raw) return null
    const data = JSON.parse(raw)
    if (Array.isArray(data)) return { flights: data, shas: null } // legacy v1
    if (data && Array.isArray(data.flights)) {
      const shas =
        data.shas && typeof data.shas === 'object' && !Array.isArray(data.shas)
          ? data.shas
          : null
      return { flights: data.flights, shas }
    }
    return null
  } catch {
    return null // corrupt cache is treated as no cache
  }
}

export function clearFlightCache(storage = defaultStorage()) {
  storage.removeItem(KEY)
}