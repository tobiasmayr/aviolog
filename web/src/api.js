// Client-side data layer. No backend: the PWA talks to GitHub directly with a
// fine-grained PAT (stored in localStorage). Mirrors the old Go-API surface
// (listFlights / getFlight / createFlight) so App.jsx barely changes.

import { loadFlights, createFlight as ghCreateFlight } from './lib/github.js'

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
  cache = null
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
// doesn't have to re-fetch everything.
let cache = null

export async function listFlights() {
  const { pat, repo } = requireConfig()
  const { flights, errors } = await loadFlights(repo, pat)
  cache = flights
  if (errors.length) {
    // Surface broken files as a warning rather than failing the whole load.
    console.warn(`aviolog: ${errors.length} flight file(s) skipped:`, errors)
  }
  return flights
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
  cache = null // force a reload so the new flight appears
  return created
}