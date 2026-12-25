// Client-side data layer. No backend: the PWA talks to the storage backend
// directly (Phase 0: GitHub with a fine-grained PAT in localStorage). Mirrors
// the old Go-API surface (listFlights / getFlight / createFlight) so App.jsx
// barely changes.
//
// The backing store is reached through a storage provider (lib/storage.js);
// everything below is provider-agnostic orchestration. Later providers (local
// device storage, cloud drives) plug into lib/storage.js without touching this
// file.
//
// Offline: every successful load persists the flight index (lib/cache.js);
// when the backend is unreachable the persisted copy is served instead, flagged
// via isStale() so the UI can say so.
//
// Reloads are fast two ways: readCachedFlights() hands App.jsx the persisted
// copy for an instant first paint (stale-while-revalidate), and the refresh
// skips files whose change token has not changed (provider-specific, e.g.
// GitHub blob SHAs).

import { githubProvider } from './lib/storage.js'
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
  cacheVersions = null
  stale = false
}

// Provider config. Phase 0 is GitHub-only, so this stays PAT + repo; later
// providers bring their own credentials (e.g. a Dropbox token) and this
// grows per-provider shapes.
function requireConfig() {
  const { pat, repo } = getConfig()
  if (!pat || !repo) {
    throw Object.assign(new Error('not configured'), { status: 401 })
  }
  return { pat, repo }
}

// ---- flights ----------------------------------------------------------------

// In-memory cache of the last loaded list, so getFlight(id) on a deep link
// doesn't have to re-fetch everything. `cacheVersions` is the provider's
// path→change-token map for the same list (lib/cache.js persists it under
// `shas`; GitHub uses blob SHAs). `stale` marks a load that was served from
// the persisted offline copy instead of the backend.
let cache = null
let cacheVersions = null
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
  const config = requireConfig()
  try {
    // The provider diffs against the persisted copy: unchanged files are
    // reused, only changed/new ones are fetched (GitHub: typically 1 tree
    // request, no contents).
    const { flights, errors, versions } = await githubProvider.load(
      config,
      readFlightCache(),
    )
    cache = flights
    cacheVersions = versions
    stale = false
    saveFlights(flights, versions)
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
        cacheVersions = cached.shas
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
  const config = requireConfig()
  const { flight: created, version } = await githubProvider.create(config, flight)
  // Update the local cache right away so the new flight is visible even if a
  // follow-up reload fails; App.jsx re-fetches the full list on save anyway.
  if (cache) {
    cache = sortFlights([...cache, created])
    if (version) {
      cacheVersions = { ...(cacheVersions || {}), [created.path]: version }
    }
    saveFlights(cache, cacheVersions)
  }
  return created
}