// Sync engine (phase 1b): pushes locally-created records (local: true) to
// the configured provider and merges the provider's state into the working
// store. Create-only for now — edits/deletes come later — so "pending" means
// exactly the locally-created records.
//
// Safety model: the repo is the source of truth and local data is never
// overwritten.
//
// - Compare-and-swap: the store's meta keeps `baseCommit`, the repo HEAD the
//   working copy was last synced from. Before pushing, the remote HEAD is
//   fetched; if it moved (or was never recorded), the remote state is pulled
//   into the store first.
// - Pull, then stack: after a pull, pending records are reconciled against
//   the fresh repo state — an identical flight (same id and fields) is
//   dropped in favour of the repo copy, a different flight that collides on
//   id/path is re-pathed with the -2, -3, … rule and stays pending. Nothing
//   is ever overwritten or lost.
// - Idempotent: each pushed record is marked synced (local: false) as soon
//   as its write succeeds, and `baseCommit` only advances when the whole
//   pending set pushed cleanly — a failed sync re-pulls and re-stacks on the
//   next run.
//
// The pull side also runs on every listFlights() (api.js), so syncNow() is a
// no-op — without a single network request — when there is nothing pending.

import { githubProvider } from './storage.js'
import { getHeadCommit, availablePath } from './github.js'
import { FIELDS, flightPath } from './logbook.js'
import {
  allFlightRecords,
  putFlightRecords,
  deleteFlightRecord,
  getMeta,
  setMeta,
} from './idb.js'

// Canonical projection of a flight's schema fields — the basis for the "is
// this the same flight?" comparison during reconciliation. Store records are
// parseFlight-normalised (repo records and normalised local records alike),
// so two records of the same flight project identically no matter where they
// came from.
export function sameFlight(a, b) {
  for (const { key } of FIELDS) {
    if (String(a[key] ?? '') !== String(b[key] ?? '')) return false
  }
  return true
}

// path → change-token map for the provider's diffing (GitHub: blob SHAs).
function versionsFromRecords(records) {
  const shas = {}
  for (const r of records) if (r.version != null) shas[r.path] = r.version
  return shas
}

// Oldest first — repo history reads like the logbook was written in order.
function byDate(a, b) {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : 0
}

// Merge freshly-pulled repo flights into the store records. Pure — returns
// the next store state plus what changed:
//
// `clean` attests the pull was complete (the provider reported no file
// errors). Only then can a store record missing from the repo be concluded
// to be genuinely gone there: it is kept but flagged `stale` so the UI can
// show it. On an incomplete pull nothing is flagged — a missing file may
// just be a fetch error.
//
// `now` stamps the "synced" time (default Date.now(), injectable for tests)
// on records that just arrived from the repo — a new id, or an unchanged id
// whose blob SHA changed. Unchanged records keep their previous stamp, so
// the UI's recently-synced stripe covers pushed *and* pulled-in flights
// without re-stamping everything on every pull.
//
//   records   the merged store records
//   dropped   local records whose flight already exists in the repo (identical
//             id and fields — the repo copy stands, nothing is lost)
//   repathed  new ids of local records re-pathed because a *different* flight
//             now occupies their id/path in the repo (kept pending, pushed
//             on top with a -2, -3, … path, flagged `conflict`)
//
// Repo records win on id. A local record whose id matches a repo record is
// either dropped (identical) or re-pathed (different flight) — never kept
// under the same id. A non-local store record missing from the repo (deleted
// elsewhere) is kept; on a clean pull it is additionally flagged `stale`.
// Deletion (dropping the record outright) still comes with the edit/delete
// phase — flagging only makes the state visible.
export function mergeRepoIntoStore(
  repoFlights,
  versions,
  storeRecords,
  { clean = false, now = Date.now() } = {},
) {
  const repoById = new Map(repoFlights.map((f) => [f.id, f]))
  // Paths that must not be handed out again: the repo's, plus every path any
  // store record holds (kept locals and kept non-locals included — a re-
  // pathed record must not land on a path another record still occupies).
  const taken = new Set([
    ...repoFlights.map((f) => f.path),
    ...storeRecords.map((r) => r.path),
  ])
  const records = []
  const dropped = []
  const repathed = []

  for (const f of repoFlights) {
    const existing = storeRecords.find((r) => r.id === f.id)
    const version = versions[f.path] ?? null
    // "Synced now" for the recently-synced stripe: a record that just
    // arrived (new id) or whose content changed (blob SHA differs) is
    // stamped with `now`; an unchanged record keeps its previous stamp —
    // its push time if this device pushed it, its arrival time otherwise —
    // instead of being re-stamped on every pull.
    const fresh = !existing || existing.version !== version
    const record = { ...f, version, local: false }
    const syncedAt = fresh ? now : existing.updatedAt
    if (syncedAt != null) record.updatedAt = syncedAt
    if (existing?.local && !sameFlight(existing, f)) {
      // Id collision, different flight (same canonical path — e.g. flown at
      // a different time): the repo record stands, the local one is re-pathed
      // and kept pending. Pushed on top, never overwritten.
      const path = availablePath(flightPath(existing), taken)
      taken.add(path)
      const id = path.split('/').pop().replace(/\.md$/, '')
      records.push(record)
      records.push({ ...existing, path, id, local: true, conflict: true })
      repathed.push(id)
      continue
    }
    if (existing?.local) {
      // Identical flight: the repo copy stands. Keep the device's original
      // markdown when we have it — export fidelity.
      dropped.push(f.id)
      records.push({ ...record, markdown: existing.markdown })
      continue
    }
    records.push(record)
  }

  for (const r of storeRecords) {
    if (repoById.has(r.id)) continue // emitted above (repo record, dedupe, or re-path)
    // Pending local record, or a record deleted remotely: kept — never
    // overwritten. On a complete pull a non-local record missing here is
    // genuinely gone from the repo: flag it stale (the UI shows the state;
    // nothing is deleted). Pending locals are never stale — they are the
    // device's own, unsynced work.
    records.push(clean && !r.local ? { ...r, stale: true } : r)
  }

  return { records, dropped, repathed }
}

// Sync the working store with the configured provider. Returns
// { pushed, pending, dropped, repathed, error }:
//
//   pushed    records written to the provider this run
//   pending   locally-created records still waiting (0 when fully synced)
//   error     message when a push failed (the rest stays pending; the next
//             run re-pulls and re-stacks) — null on success
//
// Throws only for configuration problems (not configured) and for the initial
// HEAD fetch (auth/network), which App.jsx surfaces as a sync error.
//
// Concurrent callers join the running sync instead of starting a second one
// (load, reconnect and a manual tap can all trigger it at once — two parallel
// push loops would double-commit).
let inFlight = null

export function syncNow(config) {
  if (inFlight) return inFlight
  inFlight = runSync(config).finally(() => {
    inFlight = null
  })
  return inFlight
}

async function runSync(config) {
  if (!config?.pat || !config?.repo) {
    throw Object.assign(new Error('not configured'), { status: 401 })
  }
  let records
  try {
    records = await allFlightRecords()
  } catch {
    records = []
  }
  const pending = records.filter((r) => r.local)
  if (!pending.length) return { pushed: 0, pending: 0, dropped: 0, repathed: 0, error: null }

  // Compare-and-swap: is the remote HEAD still the commit this working copy
  // was synced from? If it moved (or was never recorded), pull the repo truth
  // in first — pull, then stack, never overwrite.
  const head = await getHeadCommit(config.repo, config.pat)
  const base = await getMeta('baseCommit')
  let merged = null
  if (head !== base) {
    const { flights, errors, versions } = await githubProvider.load(config, {
      flights: records,
      shas: versionsFromRecords(records),
    })
    merged = mergeRepoIntoStore(flights, versions, records, {
      clean: !errors.length,
    })
    records = merged.records
    await putFlightRecords(records)
  }

  // Push pending records, oldest first. Each success marks the record synced
  // right away, so a failure mid-way is idempotent. Fail fast on the first
  // error: the next run re-pulls (our own pushes moved the remote HEAD) and
  // re-stacks whatever is left.
  let pushed = 0
  let lastRevision = null
  let error = null
  for (const rec of records.filter((r) => r.local).sort(byDate)) {
    try {
      const { flight: created, version, revision } = await githubProvider.create(
        config,
        rec,
      )
      // The write is authoritative for id/path (the tree may have moved
      // between the pull and the push): adopt what the provider returned and
      // drop the old key so the record doesn't linger under it.
      if (created.id !== rec.id) await deleteFlightRecord(rec.id)
      // A pushed record is synced: drop any conflict flag (the re-pathed
      // flight now stands in the repo under its own path) and stamp the
      // sync time the UI's "recently synced" stripe reads.
      const { conflict: _resolved, ...synced } = rec
      await putFlightRecords([
        {
          ...synced,
          id: created.id,
          path: created.path,
          version: version ?? null,
          local: false,
          updatedAt: Date.now(),
        },
      ])
      pushed++
      lastRevision = revision ?? lastRevision
    } catch (e) {
      error = e.message
      break
    }
  }

  // Advance the baseline only when the whole pending set pushed cleanly; a
  // partial push leaves the baseline alone so the next sync re-pulls.
  if (!error) await setMeta('baseCommit', lastRevision ?? head)

  let remaining = 0
  try {
    remaining = (await allFlightRecords()).filter((r) => r.local).length
  } catch {
    remaining = pending.length - pushed
  }
  return {
    pushed,
    pending: remaining,
    dropped: merged?.dropped.length ?? 0,
    repathed: merged?.repathed.length ?? 0,
    error,
  }
}