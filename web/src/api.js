// Client-side data layer. No backend: the PWA talks to GitHub directly with a
// fine-grained PAT (stored in localStorage). Mirrors the old Go-API surface
// (listFlights / getFlight / createFlight) so App.jsx barely changes.
//
// Offline: every successful load persists the flight index (lib/cache.js);
// when GitHub is unreachable the persisted copy is served instead, flagged
// via isStale() so the UI can say so.

import { loadFlights, createFlight as ghCreateFlight } from './lib/github.js'
import { sortFlights } from './lib/logbook.js'
import { saveFlights, readFlights, clearFlightCache } from './lib/cache.js'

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
// doesn't have to re-fetch everything. `stale` marks a load that was served
// from the persisted offline copy instead of GitHub.
let cache = null
let stale = false

export function isStale() {
  return stale
}

export async function listFlights() {
  const { pat, repo } = requireConfig()
  try {
    const { flights, errors } = await loadFlights(repo, pat)
    cache = flights
    stale = false
    saveFlights(flights)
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
      const cached = readFlights()
      if (cached) {
        cache = cached
        stale = true
        return cached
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
    saveFlights(cache)
  }
  return created
}