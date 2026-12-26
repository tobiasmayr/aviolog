// Client-side data layer. No backend: the PWA talks to the storage backend
// directly. Which backend is provider-agnostic: the connection state lives
// in lib/config.js (per-provider credentials, exactly one active provider),
// the providers themselves in lib/storage.js. Mirrors the old Go-API surface
// (listFlights / getFlight) so App.jsx barely changes.
//
// Storage model (phases 1a + 1b):
// - The IndexedDB working store (lib/idb.js) is the app's local copy of the
//   logbook and its only local persistence. The old localStorage cache is
//   migrated once (see migrateLegacy) and retired.
// - With a provider configured (GitHub), the repo stays the source of truth:
//   listFlights() refreshes through the provider (lib/storage.js) and merges
//   into the store via lib/sync.js — repo records win on id, identical local
//   flights dedupe, colliding-but-different locals are re-pathed and kept
//   pending. Offline loads are served from the store, flagged via isStale().
// - Adding a flight always lands in the working store first
//   (addLocalFlight); the sync engine (lib/sync.js syncNow) pushes such
//   records to the repo — immediately when online, otherwise they stay
//   pending and sync later. Nothing writes to the repo directly from the UI.
// - Without a provider (local-only mode), the store is the logbook: adding
//   flights works offline, and export/import move the markdown files in and
//   out (zip or loose files).
//
// Reloads stay fast: readCachedFlights() hands App.jsx the store's copy for
// an instant first paint (stale-while-revalidate), and the provider refresh
// skips files whose change token has not changed (GitHub: blob SHAs).

import { getProvider, providerIds } from './lib/storage.js'
import {
  loadConfig,
  setProviderConfig,
  activateProvider,
  getProviderConfig,
  disconnectProvider as dropProviderCredentials,
  clearConfig as wipeConfigStore,
} from './lib/config.js'
import { mergeRepoIntoStore } from './lib/sync.js'
import {
  sortFlights,
  parseFlight,
  validateFlight,
  renderFrontmatter,
  flightPath,
  FIELDS,
} from './lib/logbook.js'
import { availablePath } from './lib/github.js'
import { readFlightCache, clearFlightCache } from './lib/cache.js'
import { zipStore } from './lib/zip.js'
import {
  allFlightRecords,
  getFlightRecord,
  deleteFlightRecord,
  putFlightRecords,
  clearAllFlightRecords,
  getMeta,
  setMeta,
} from './lib/idb.js'

// ---- configuration (provider-agnostic) -------------------------------------
//
// The connection state lives in lib/config.js: per-provider credentials with
// exactly one active provider (the one-provider-at-a-time rule is enforced
// there, including the migration off the legacy GitHub keys). This module
// adds the app-level view on top: the active connection resolved against the
// provider registry (lib/storage.js), and the connect/disconnect operations
// the UI drives.

// The one active connection: { id, provider, config } or null when nothing
// is connected. `provider` is the registered provider object, `config` its
// stored credentials. A stored config for a provider this build doesn't know
// (e.g. after a downgrade) reads as no connection.
export function getActiveConnection() {
  const config = loadConfig()
  if (!config?.provider) return null
  const provider = getProvider(config.provider)
  if (!provider) return null
  const creds = config.providers[config.provider]
  if (!creds) return null
  return { id: config.provider, provider, config: creds }
}

// Provider ids this build can connect — the connect flow's choices.
export function listProviders() {
  return providerIds()
}

export function getProviderLabel(id) {
  return getProvider(id)?.label ?? id
}

// Stored credentials for one provider (null when it has none), active or not.
export function getProviderCredentials(id) {
  return getProviderConfig(id)
}

// Store credentials for one provider — does not change which provider is
// active. Use selectProvider() for that.
export function setProviderCredentials(id, config) {
  setProviderConfig(id, config)
}

// Make a provider with stored credentials the one active provider (throws
// when it has none). Exactly one at a time: the config has a single
// active-provider field.
export function selectProvider(id) {
  activateProvider(id)
}

// Drop one provider's credentials — never the working store: the local data
// belongs to the device. If the dropped provider was active, nothing takes
// over silently — the user picks the next one or stays local-only.
export function disconnectProvider(id) {
  dropProviderCredentials(id)
  stale = false
}

// Wipe all connection state (every provider plus the legacy GitHub keys).
// The working store is untouched — erasing it is explicit (clearLocalStore).
export function clearConfig() {
  wipeConfigStore()
  clearFlightCache() // legacy key, normally already retired by migration
  stale = false
}

function requireConnection() {
  const conn = getActiveConnection()
  if (!conn) {
    throw Object.assign(new Error('not configured'), { status: 401 })
  }
  return conn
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
  // Legacy cache first (it moves old-format records into the store), then
  // the store is cleaned of anything the current schema can't handle.
  if (!migrated) migrated = migrateLegacy().then(discardLegacyStoreRecords)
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

// One-time cleanup of records left over from the decimal-hours schema: any
// store record with numeric duration fields is removed. Pending ones would
// fail validation on push (the schema requires H:MM) and the fail-fast push
// loop would block the whole sync; unsynced old-format flights are discarded
// rather than migrated (the owner's call — they are happy to lose them).
// Non-local ones are store remnants: a repo record of the same id comes back
// in the new format on the next load. Records already on the H:MM schema are
// kept and pushed normally. Exported for testing.
const DURATION_KEYS = FIELDS.filter((f) => f.type === 'duration').map((f) => f.key)

export async function discardLegacyStoreRecords() {
  try {
    if (await getMeta('legacyRecordsDiscarded')) return
    const records = await allFlightRecords()
    const stale = records.filter((r) =>
      DURATION_KEYS.some((k) => typeof r[k] === 'number'),
    )
    for (const r of stale) await deleteFlightRecord(r.id)
    await setMeta('legacyRecordsDiscarded', 1)
  } catch (e) {
    console.warn('aviolog: legacy store cleanup failed:', e.message)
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
  const { provider, config } = requireConnection()
  const storeRecords = await readStore()
  try {
    // The provider diffs against the store: unchanged files are reused, only
    // changed/new ones are fetched (GitHub: typically 1 tree request, no
    // contents).
    const { flights, errors, versions } = await provider.load(config, {
      flights: storeRecords,
      shas: versionsFromRecords(storeRecords),
    })
    // Merge into the store (lib/sync.js): repo records win on id, identical
    // local flights dedupe, colliding-but-different locals are re-pathed
    // (flagged conflict) and kept pending for the sync engine to push. On a
    // complete pull (no file errors), records missing from the repo are
    // flagged stale — kept, never deleted.
    const merged = mergeRepoIntoStore(flights, versions, storeRecords, {
      clean: errors.length === 0,
    })
    await writeStore(merged.records)
    stale = false
    if (errors.length) {
      // Surface broken files as a warning rather than failing the whole load.
      console.warn(`aviolog: ${errors.length} flight file(s) skipped:`, errors)
    }
    return sortFlights(merged.records.map(stripRecord))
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
  if (getActiveConnection()) {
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

// ---- adding flights ----------------------------------------------------------

// Add a flight: it lands in the working store as a locally-created record
// (local: true) — the sync engine pushes such records to the configured
// provider (immediately when online; App.jsx triggers it after saving), or
// keeps them pending in local-only mode. Path disambiguation (-2, -3, …)
// works exactly like the repo does.
export async function addLocalFlight(flight) {
  const errs = validateFlight(flight)
  if (errs.length) throw new Error('invalid flight: ' + errs.join('; '))
  const records = await readStore()
  const existing = new Set(records.map((r) => r.path))
  const path = availablePath(flightPath(flight), existing)
  const markdown = renderFrontmatter(flight)
  // Store the parseFlight-normalised fields — the same shape repo records
  // have — so the sync engine's same-flight comparison is exact. The
  // rendered markdown is kept for export fidelity.
  const full = parseFlight(markdown, path)
  await writeStore([
    { ...full, version: null, local: true, markdown, updatedAt: Date.now() },
  ])
  return full
}

// Remove a stale flight — one a complete pull found gone from the repo
// (flagged `stale` by lib/sync.js, e.g. deleted remotely or lost to a
// history rewrite). Local-only: the record is already gone from the repo,
// so there is nothing to push — the flight just leaves this device's
// store. The UI confirms before calling this; sync itself never deletes.
// General edit/delete support for repo flights is issue #10.
//
// Refreshes through the provider first when connected, so a flight that
// has come back in the repo (the pull clears the flag) is not removed.
export async function removeStaleFlight(id) {
  if (getActiveConnection()) {
    await listFlights().catch(() => {}) // best-effort refresh of the flags
  }
  const rec = await getFlightRecordSafe(id)
  if (!rec) throw Object.assign(new Error(`flight ${id} not found`), { status: 404 })
  if (rec.local || !rec.stale) {
    // Pending work is never removed this way (it is the device's own), and
    // neither is a record the last complete pull still finds in the repo.
    throw Object.assign(
      new Error('this flight is not flagged as removed from your repo'),
      { status: 409 },
    )
  }
  await deleteFlightRecord(id)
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