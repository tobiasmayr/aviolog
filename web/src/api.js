// Client-side data layer. No backend: the PWA talks to the storage backend
// directly (GitHub with a fine-grained PAT in localStorage for now). Mirrors
// the old Go-API surface (listFlights / getFlight / createFlight) so App.jsx
// barely changes.
//
// Storage model (phase 1a):
// - The IndexedDB working store (lib/idb.js) is the app's local copy of the
//   logbook and its only local persistence. The old localStorage cache is
//   migrated once (see migrateLegacy) and retired.
// - With a provider configured (GitHub), it stays the source of truth:
//   listFlights() refreshes through the provider (lib/storage.js) and merges
//   into the store — repo records win on id, locally-created records are kept
//   until the sync engine (phase 1b) can push them. Offline loads are served
//   from the store, flagged via isStale().
// - Without a provider (local-only mode), the store is the logbook: adding
//   flights works offline, and export/import move the markdown files in and
//   out (zip or loose files).
//
// Reloads stay fast: readCachedFlights() hands App.jsx the store's copy for
// an instant first paint (stale-while-revalidate), and the provider refresh
// skips files whose change token has not changed (GitHub: blob SHAs).

import { githubProvider } from './lib/storage.js'
import {
  sortFlights,
  parseFlight,
  validateFlight,
  renderFrontmatter,
  flightPath,
} from './lib/logbook.js'
import { availablePath } from './lib/github.js'
import { readFlightCache, clearFlightCache } from './lib/cache.js'
import { zipStore } from './lib/zip.js'
import {
  allFlightRecords,
  getFlightRecord,
  putFlightRecords,
  clearAllFlightRecords,
  getMeta,
  setMeta,
} from './lib/idb.js'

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

// Drops the connection (token + repo) — never the working store: the local
// data belongs to the device. Erasing it is explicit (clearLocalStore).
export function clearConfig() {
  localStorage.removeItem(LS.pat)
  localStorage.removeItem(LS.repo)
  clearFlightCache() // legacy key, normally already retired by migration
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

// ---- working store -----------------------------------------------------------

let stale = false

export function isStale() {
  return stale
}

// One-time migration of the old localStorage flight cache (lib/cache.js,
// format { v: 2, flights, shas }) into the IndexedDB store. The legacy key is
// retired after the first run; failures are best-effort warnings (the marker
// stays unset so the next run retries).
let migrated = null

function ensureMigrated() {
  if (!migrated) migrated = migrateLegacy()
  return migrated
}

async function migrateLegacy() {
  try {
    if (await getMeta('legacyMigrated')) return
    const legacy = readFlightCache()
    if (legacy && legacy.flights.length) {
      await putFlightRecords(
        legacy.flights.map((f) => ({
          ...f,
          version: legacy.shas?.[f.path] ?? null,
          local: false,
        })),
      )
    }
    clearFlightCache()
    await setMeta('legacyMigrated', 1)
  } catch (e) {
    console.warn('aviolog: legacy cache migration failed:', e.message)
  }
}

async function readStore() {
  await ensureMigrated()
  try {
    return await allFlightRecords()
  } catch (e) {
    console.warn('aviolog: could not read the local store:', e.message)
    return []
  }
}

async function writeStore(records) {
  try {
    await putFlightRecords(records)
  } catch (e) {
    // Storage full/unavailable: the app keeps working from memory, the logbook
    // just won't survive a reload — same contract the old cache had.
    console.warn('aviolog: could not persist to the local store:', e.message)
  }
}

// List-state view of a record: everything the UI renders, without the heavy
// original markdown.
function stripRecord(r) {
  const { markdown, ...rest } = r
  return rest
}

// path → change-token map for the provider's diffing (GitHub: blob SHAs).
function versionsFromRecords(records) {
  const shas = {}
  for (const r of records) if (r.version != null) shas[r.path] = r.version
  return shas
}

// Read of the store for the instant first paint (stale-while-revalidate);
// null when there is nothing usable. listFlights() then refreshes in the
// background. Async since the store is IndexedDB.
export async function readCachedFlights() {
  const records = await readStore()
  return records.length ? sortFlights(records.map(stripRecord)) : null
}

export async function listFlights() {
  const config = requireConfig()
  const storeRecords = await readStore()
  try {
    // The provider diffs against the store: unchanged files are reused, only
    // changed/new ones are fetched (GitHub: typically 1 tree request, no
    // contents).
    const { flights, errors, versions } = await githubProvider.load(config, {
      flights: storeRecords,
      shas: versionsFromRecords(storeRecords),
    })
    // Merge into the store: repo records win on id; records created/imported
    // on this device (local: true) are kept until the sync engine (1b) can
    // push them to the repo.
    const repoIds = new Set(flights.map((f) => f.id))
    const keep = storeRecords.filter((r) => r.local && !repoIds.has(r.id))
    await writeStore([
      ...flights.map((f) => ({
        ...f,
        version: versions[f.path] ?? null,
        local: false,
      })),
      ...keep,
    ])
    stale = false
    if (errors.length) {
      // Surface broken files as a warning rather than failing the whole load.
      console.warn(`aviolog: ${errors.length} flight file(s) skipped:`, errors)
    }
    return sortFlights([...flights, ...keep.map(stripRecord)])
  } catch (e) {
    // Network-level failure or server error: serve the store so the logbook
    // stays browsable offline. Auth/config errors (401/403/404) pass through
    // so the user can see and fix the connection problem.
    if ((!e.status || e.status >= 500) && storeRecords.length) {
      stale = true
      return sortFlights(storeRecords.map(stripRecord))
    }
    throw e
  }
}

// Store-first lookup (works in local-only mode too); refreshes through the
// provider once when a repo is configured and the id is unknown.
export async function getFlight(id) {
  const rec = await getFlightRecordSafe(id)
  if (rec) return rec
  const { pat, repo } = getConfig()
  if (pat && repo) {
    await listFlights()
    const fresh = await getFlightRecordSafe(id)
    if (fresh) return fresh
  }
  throw Object.assign(new Error(`flight ${id} not found`), { status: 404 })
}

async function getFlightRecordSafe(id) {
  await ensureMigrated()
  try {
    return await getFlightRecord(id)
  } catch {
    return null
  }
}

// Create a flight through the configured provider (repo is the source of
// truth) and mirror it into the store right away, so the new flight is
// visible even if a follow-up reload fails; App.jsx re-fetches the full list
// on save anyway.
export async function createFlight(flight) {
  const config = requireConfig()
  const { flight: created, version } = await githubProvider.create(config, flight)
  await writeStore([{ ...created, version: version ?? null, local: false }])
  return created
}

// ---- local-only mode ----------------------------------------------------------

// Add a flight without a provider: it lands in the working store as a
// locally-created record (local: true) — the sync engine (1b) pushes such
// records once a provider is connected. Path disambiguation (-2, -3, …)
// works exactly like the repo does.
export async function addLocalFlight(flight) {
  const errs = validateFlight(flight)
  if (errs.length) throw new Error('invalid flight: ' + errs.join('; '))
  const records = await readStore()
  const existing = new Set(records.map((r) => r.path))
  const path = availablePath(flightPath(flight), existing)
  const id = path.split('/').pop().replace(/\.md$/, '')
  const full = { ...flight, id, path }
  await writeStore([
    {
      ...full,
      version: null,
      local: true,
      markdown: renderFrontmatter(full),
      updatedAt: Date.now(),
    },
  ])
  return full
}

// Import markdown files into the working store: merges by id — files already
// present are skipped, new flights get a disambiguated path. `files` is
// [{ name, text }]; name is the file name or an in-zip path. Returns a
// summary for the UI.
export async function importFlights(files) {
  const records = await readStore()
  const existingPaths = new Set(records.map((r) => r.path))
  const existingIds = new Set(records.map((r) => r.id))
  const toPut = []
  const errors = []
  let imported = 0
  let skipped = 0
  for (const { name, text } of files) {
    let f
    try {
      f = parseFlight(text, name)
    } catch (e) {
      errors.push({ name, errors: [e.message] })
      continue
    }
    const errs = validateFlight(f)
    if (errs.length) {
      errors.push({ name, errors: errs })
      continue
    }
    if (existingIds.has(f.id)) {
      skipped++
      continue
    }
    const path = availablePath(flightPath(f), existingPaths)
    const id = path.split('/').pop().replace(/\.md$/, '')
    const full = { ...f, id, path }
    existingPaths.add(path)
    existingIds.add(id)
    toPut.push({
      ...full,
      version: null,
      local: true,
      markdown: text,
      updatedAt: Date.now(),
    })
    imported++
  }
  if (toPut.length) await writeStore(toPut)
  return { imported, skipped, errors }
}

// Build the export zip: one markdown file per flight at its store path.
// Records without stored markdown (e.g. migrated from the old localStorage
// cache) are re-rendered from their fields.
export async function buildExportZip() {
  const records = await readStore()
  if (!records.length) throw new Error('no flights to export')
  const enc = new TextEncoder()
  return zipStore(
    records.map((r) => ({
      name: r.path,
      data: enc.encode(r.markdown || renderFrontmatter(r)),
    })),
  )
}

// Destructive: erase the working store (local-only mode's "erase local
// data"). A configured repo, if any, is untouched.
export async function clearLocalStore() {
  await clearAllFlightRecords()
  await setMeta('baseCommit', null) // sync baseline (phase 1b) resets with it
}