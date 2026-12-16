// Client-side persistence of the flight index, so the logbook stays browsable
// offline (the plan's offline requirement) without the service worker having
// to cache authenticated GitHub API responses.
//
// Storage is injectable for tests; defaults to the browser's localStorage.

const KEY = 'aviolog-flights'

function defaultStorage() {
  if (typeof localStorage === 'undefined') {
    throw new Error('no localStorage available')
  }
  return localStorage
}

// Persist the flight list. Fails silently (with a console warning) when the
// storage is full or unavailable — the app must keep working without a cache.
export function saveFlights(flights, storage = defaultStorage()) {
  try {
    storage.setItem(KEY, JSON.stringify(flights))
  } catch (e) {
    console.warn('aviolog: could not persist flight cache:', e.message)
  }
}

// Read the persisted flight list; null when absent or corrupt.
export function readFlights(storage = defaultStorage()) {
  try {
    const raw = storage.getItem(KEY)
    if (!raw) return null
    const flights = JSON.parse(raw)
    return Array.isArray(flights) ? flights : null
  } catch {
    return null // corrupt cache is treated as no cache
  }
}

export function clearFlightCache(storage = defaultStorage()) {
  storage.removeItem(KEY)
}