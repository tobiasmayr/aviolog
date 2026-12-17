// Client-side data layer. No backend: the PWA talks to GitHub directly with a
// fine-grained PAT (stored in localStorage). Mirrors the old Go-API surface
// (listFlights / getFlight / createFlight) so App.jsx barely changes.
//
// Offline: every successful load persists the flight index (lib/cache.js);
// when GitHub is unreachable the persisted copy is served instead, flagged
// via isStale() so the UI can say so.
//
// Reloads are fast two ways: readCachedFlights() hands App.jsx the persisted
// copy for an instant first paint (stale-while-revalidate), and the refresh
// skips files whose blob SHA has not changed (lib/github.js loadFlights).

import { loadFlights, createFlight as ghCreateFlight } from './lib/github.js'
import { sortFlights } from './lib/logbook.js'
import { saveFlights, readFlightCache, clearFlightCache } from './lib/cache.js'

const LS = { pat: 'aviolog-gh-pat', repo: 'aviolog-gh-repo' }

// ---- configuration (PAT + repo) --------------------------------------------

export function getConfig() {
  return {
    pat: localStorage.getItem(LS.pat) || '',
    repo: localStorage.getItem(LS.repo) || '',
  }
}

export function setConfig({ pat, repo }) {
  localStorage.setItem(LS.pat, pat)
  localStorage.setItem(LS.repo, repo)
}

export function clearConfig() {
  localStorage.removeItem(LS.pat)
  localStorage.removeItem(LS.repo)
  clearFlightCache()
  cache = null
  cacheShas = null
  stale = false
}

function requireConfig() {
  const { pat, repo } = getConfig()
  if (!pat || !repo) {
    throw Object.assign(new Error('not configured'), { status: 401 })
  }
  return { pat, repo }
}

// ---- flights ----------------------------------------------------------------

// In-memory cache of the last loaded list, so getFlight(id) on a deep link
// doesn't have to re-fetch everything. `cacheShas` is the path→blob-SHA map
// for the same list. `stale` marks a load that was served from the persisted
// offline copy instead of GitHub.
let cache = null
let cacheShas = null
let stale = false

export function isStale() {
  return stale
}

// Synchronous read of the persisted logbook for the instant first paint
// (stale-while-revalidate); null when there is nothing usable. listFlights()
// then refreshes in the background.
export function readCachedFlights() {
  const c = readFlightCache()
  return c ? c.flights : null
}

export async function listFlights() {
  const { pat, repo } = requireConfig()
  try {
    // Diff against the persisted copy: unchanged files are reused, only
    // changed/new ones are fetched (typically 1 tree request, no contents).
    const { flights, errors, shas } = await loadFlights(repo, pat, readFlightCache())
    cache = flights
    cacheShas = shas
    stale = false
    saveFlights(flights, shas)
    if (errors.length) {
      // Surface broken files as a warning rather than failing the whole load.
      console.warn(`aviolog: ${errors.length} flight file(s) skipped:`, errors)
    }
    return flights
  } catch (e) {
    // Network-level failure or server error: serve the persisted copy so the
    // logbook stays browsable offline. Auth/config errors (401/403/404) pass
    // through so the user can see and fix the connection problem.
    if (!e.status || e.status >= 500) {
      const cached = readFlightCache()
      if (cached) {
        cache = cached.flights
        cacheShas = cached.shas
        stale = true
        return cached.flights
      }
    }
    throw e
  }
}

export async function getFlight(id) {
  if (!cache) await listFlights()
  const f = cache.find((x) => x.id === id)
  if (!f) throw Object.assign(new Error(`flight ${id} not found`), { status: 404 })
  return f
}

export async function createFlight(flight) {
  const { pat, repo } = requireConfig()
  const created = await ghCreateFlight(repo, pat, flight)
  // Update the local cache right away so the new flight is visible even if a
  // follow-up reload fails; App.jsx re-fetches the full list on save anyway.
  if (cache) {
    cache = sortFlights([...cache, created])
    if (created.blobSha) {
      cacheShas = { ...(cacheShas || {}), [created.path]: created.blobSha }
    }
    saveFlights(cache, cacheShas)
  }
  return created
}