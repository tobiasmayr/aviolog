// GitHub API client for the serverless (client-side) Aviolog variant.
// Talks straight to api.github.com with a fine-grained PAT — no backend.
// Read path mirrors the validated spike; write path uses the Contents API.
//
// The logbook repo stores flights as <year>/<file>.md (year dirs at root).

import {
  parseFlight,
  sortFlights,
  validateFlight,
  renderFrontmatter,
  flightPath,
} from './logbook.js'

const API = 'https://api.github.com'
const READ_BATCH = 8 // contents reads per batch — fast but rate-limit friendly

// ---- low-level request -----------------------------------------------------

function ghFail(status, message) {
  const e = new Error(message)
  e.status = status
  return e
}

async function gh(pat, method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + pat,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (res.status === 401) throw ghFail(401, 'PAT invalid or expired (401).')
  if (res.status === 404) throw ghFail(404, 'Not found (404) — check the repo name and PAT access.')
  if (res.status === 403) throw ghFail(403, 'Forbidden (403) — PAT lacks permission, or rate-limited.')
  if (res.status === 409) throw ghFail(409, 'Conflict (409) — the file changed on the server; reload and retry.')
  if (res.status === 422) {
    let detail = ''
    try {
      const b = await res.json()
      detail = b.errors?.map((e) => e.message).join('; ') || b.message || ''
    } catch {
      /* ignore */
    }
    throw ghFail(422, 'GitHub rejected the change (422)' + (detail ? ': ' + detail : '.'))
  }
  if (!res.ok) throw ghFail(res.status, 'GitHub API ' + res.status + ': ' + res.statusText)
  if (res.status === 204) return null
  return res.json()
}

// ---- base64 + UTF-8 (data has → and accents; atob/btoa alone would corrupt) -

export function b64ToUtf8(b64) {
  return new TextDecoder().decode(
    Uint8Array.from(atob(b64.replace(/\n/g, '')), (c) => c.charCodeAt(0)),
  )
}

export function utf8ToB64(str) {
  const bytes = new TextEncoder().encode(str)
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(bin)
}

// ---- read ------------------------------------------------------------------

// Full recursive tree listing of the flight files, with blob SHAs. A tree
// entry's SHA equals the SHA the Contents API returns for the same file, so
// unchanged files can be skipped on later loads (see diffFlightTree).
export async function listFlightTree(repo, pat) {
  let tree
  try {
    tree = await gh(pat, 'GET', `/repos/${repo}/git/trees/HEAD?recursive=1`)
  } catch (e) {
    if (e.status === 409) return [] // empty repo (no commits yet)
    throw e
  }
  return tree.tree
    .filter((e) => e.type === 'blob' && /^\d{4}\/.*\.md$/.test(e.path))
    .map((e) => ({ path: e.path, sha: e.sha }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

// The remote HEAD commit SHA (default branch) — the sync engine's compare-
// and-swap token: a push only proceeds when the HEAD is still the commit the
// working copy was synced from. null on an empty repo (no commits yet), the
// same case listFlightTree handles as an empty tree.
export async function getHeadCommit(repo, pat) {
  try {
    const commits = await gh(pat, 'GET', `/repos/${repo}/commits?per_page=1`)
    return commits[0]?.sha ?? null
  } catch (e) {
    if (e.status === 409) return null // empty repo
    throw e
  }
}

export async function listFlightPaths(repo, pat) {
  const entries = await listFlightTree(repo, pat)
  return entries.map((e) => e.path)
}

// Pure comparison of a fresh tree listing against the cached logbook: cached
// flights whose blob SHA is unchanged can be reused without a Contents
// request. Returns the reusable flights, the entries that still need
// fetching, and the full path→SHA map to persist.
export function diffFlightTree(entries, cached) {
  const byPath = new Map()
  for (const f of cached?.flights ?? []) byPath.set(f.path, f)
  const shas = {}
  const reuse = []
  const toFetch = []
  for (const { path, sha } of entries) {
    shas[path] = sha
    if (cached?.shas && cached.shas[path] === sha && byPath.has(path)) {
      reuse.push(byPath.get(path))
    } else {
      toFetch.push({ path, sha })
    }
  }
  return { reuse, toFetch, shas }
}

export async function readFlight(repo, path, pat) {
  const f = await gh(pat, 'GET', `/repos/${repo}/contents/${path}`)
  return { sha: f.sha, text: b64ToUtf8(f.content) }
}

// Load every flight, newest first. Mirrors the Go Store.LoadAll: files that
// fail to parse/validate are skipped (collected in `errors`) so one bad file
// cannot take the whole logbook offline.
//
// `cached` ({ flights, shas } from lib/cache.js) enables blob-SHA diffing:
// files whose SHA is unchanged are reused from the cache instead of being
// re-fetched, so an unchanged logbook costs a single tree request. The
// returned `shas` map should be persisted together with the flights.
export async function loadFlights(repo, pat, cached = null) {
  const entries = await listFlightTree(repo, pat)
  const { reuse, toFetch, shas } = diffFlightTree(entries, cached)
  const flights = [...reuse]
  const errors = []
  for (let i = 0; i < toFetch.length; i += READ_BATCH) {
    const batch = toFetch.slice(i, i + READ_BATCH)
    const done = await Promise.all(
      batch.map(async ({ path: p }) => {
        try {
          const { text } = await readFlight(repo, p, pat)
          const f = parseFlight(text, p)
          const errs = validateFlight(f)
          if (errs.length) errors.push({ path: p, errors: errs })
          return f
        } catch (e) {
          errors.push({ path: p, errors: [e.message] })
          return null
        }
      }),
    )
    for (const f of done) if (f) flights.push(f)
  }
  return { flights: sortFlights(flights), errors, shas }
}

// ---- write -----------------------------------------------------------------

// Pick the first path not already in the repo, appending -2, -3, … the way the
// Go Store.Save disambiguates identical filenames. Exported for testing.
export function availablePath(basePath, existing) {
  if (!existing.has(basePath)) return basePath
  const slash = basePath.lastIndexOf('/')
  const dir = basePath.slice(0, slash + 1)
  const stem = basePath.slice(slash + 1).replace(/\.md$/, '')
  for (let i = 2; ; i++) {
    const candidate = `${dir}${stem}-${i}.md`
    if (!existing.has(candidate)) return candidate
  }
}

// Commit message matching the Go server's format.
function commitMessage(f) {
  return `flight: ${f.date} ${f.departure}→${f.arrival} ${f.aircraft_type} ${f.registration} (${f.total}h)`
}

// Create a new flight: validate, disambiguate the path, render, and PUT.
// Returns the created flight (id/path set) plus the commit SHA.
export async function createFlight(repo, pat, flight) {
  const errs = validateFlight(flight)
  if (errs.length) throw new Error('invalid flight: ' + errs.join('; '))

  const existing = new Set(await listFlightPaths(repo, pat))
  const path = availablePath(flightPath(flight), existing)
  const content = renderFrontmatter(flight)

  const res = await gh(pat, 'PUT', `/repos/${repo}/contents/${path}`, {
    message: commitMessage(flight),
    content: utf8ToB64(content),
  })

  const id = path.split('/').pop().replace(/\.md$/, '')
  // blobSha lets the caller seed its cache with the new file's SHA (the PUT
  // response carries it), so the next load does not re-fetch the file it just
  // wrote.
  return { ...flight, id, path, commit: res.commit?.sha, blobSha: res.content?.sha }
}