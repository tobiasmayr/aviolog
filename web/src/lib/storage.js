// Storage providers: the seam between the app-level logbook logic (api.js —
// caching, staleness, connect/error handling) and the backing store that
// actually holds the markdown flight files. Phase 0 wires the GitHub repo;
// later providers (local device storage, cloud drives) plug in here without
// api.js or App.jsx changing.
//
// Interface every provider implements:
//
//   id   unique name ('github'; later 'local', 'dropbox', …)
//
//   load(config, cached) → { flights, errors, versions }
//     config    provider credentials (GitHub: { pat, repo })
//     cached    previously persisted index from lib/cache.js
//               ({ flights, shas }) or null — used for change detection
//     flights   parsed flights, newest first (sortFlights)
//     errors    [{ path, errors }] — files that failed to load/parse, skipped
//     versions  path → opaque change token (GitHub: blob SHA) for diffing
//
//   create(config, flight) → { flight, version, revision }
//     Writes one new flight file. `version` seeds the cache so the next load
//     does not re-fetch what was just written; `revision` is the provider-
//     level revision the write produced (GitHub: the commit SHA) — the sync
//     engine advances its compare-and-swap baseline with it (null when the
//     provider has no such concept).
//
// Errors: providers attach `.status` when the backend speaks HTTP. api.js
// treats status-bearing errors as connection problems (401/403/404 → connect
// screen) and serves the cached copy on network-level failures.

import { loadFlights, createFlight as ghCreateFlight } from './github.js'

export const githubProvider = {
  id: 'github',
  label: 'GitHub repo',

  async load(config, cached) {
    const { flights, errors, shas } = await loadFlights(config.repo, config.pat, cached)
    return { flights, errors, versions: shas }
  },

  async create(config, flight) {
    const created = await ghCreateFlight(config.repo, config.pat, flight)
    // blobSha is GitHub's change token for the file just written; commit is
    // the repo HEAD the write produced (the sync engine's CAS baseline).
    // The flight itself keeps no GitHub-specific metadata.
    const { blobSha, commit, ...rest } = created
    return { flight: rest, version: blobSha, revision: commit ?? null }
  },
}

// Registry of the providers this build knows — the connect flow lists these
// and the config layer (lib/config.js) stores their credentials
// provider-agnostically. Adding a provider (issues #5–#8: Dropbox, OneDrive,
// Google Drive, WebDAV) is a one-line addition here: its credentials go
// under `providers.<id>` in the config, its id becomes selectable, and its
// label shows up in the connect flow — nothing GitHub-specific is assumed.
export const providers = {
  github: githubProvider,
}

export function getProvider(id) {
  return providers[id] ?? null
}

export function providerIds() {
  return Object.keys(providers)
}