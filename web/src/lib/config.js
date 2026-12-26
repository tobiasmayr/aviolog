// Provider-agnostic storage configuration.
//
// Shape (localStorage key `aviolog-config`, JSON):
//
//   {
//     v: 1,
//     provider: 'github' | null,   // the ONE active provider
//     providers: {                 // per-provider credentials, keyed by
//       github: { pat, repo },     // provider id. Credentials are kept
//       dropbox: { … }             // whether or not their provider is
//     }                            // active — switching back needs no
//   }                              // re-entry.
//
// Hard rule: exactly one provider is active at a time — `provider` names it
// and activateProvider() is the only way to change it, so two providers can
// never run concurrently. Storing credentials for an inactive provider
// (setProviderConfig) does not switch anything; a later provider issue
// (#5–#8: Dropbox, OneDrive, Google Drive, WebDAV) only has to plug its
// provider into lib/storage.js and use these primitives — no GitHub-specific
// assumptions live here.
//
// Migration: connections made before this module existed lived under the
// GitHub-specific keys `aviolog-gh-pat` / `aviolog-gh-repo`. loadConfig()
// migrates them once into the shape above (github active) and retires the
// legacy keys — an already-connected user is never disconnected by the
// upgrade. If a unified config already exists it always wins; any legacy
// keys still around are stale leftovers and get retired.
//
// Storage is injectable for tests (node --test runs without a DOM): every
// function takes a { getItem, setItem, removeItem } store, defaulting to
// localStorage when available.

export const CONFIG_KEY = 'aviolog-config'
export const CONFIG_VERSION = 1
export const LEGACY_KEYS = { pat: 'aviolog-gh-pat', repo: 'aviolog-gh-repo' }

function defaultStore() {
  return typeof localStorage === 'undefined' ? null : localStorage
}

function emptyConfig() {
  return { v: CONFIG_VERSION, provider: null, providers: {} }
}

// Defensive normalisation of whatever is on disk: the config must never
// claim an active provider it holds no credentials for — that state means
// "nothing connected".
export function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object') return null
  const providers =
    raw.providers && typeof raw.providers === 'object' ? raw.providers : {}
  const provider =
    typeof raw.provider === 'string' && providers[raw.provider]
      ? raw.provider
      : null
  return { v: CONFIG_VERSION, provider, providers }
}

export function readConfig(store = defaultStore()) {
  if (!store) return null
  let raw
  try {
    raw = JSON.parse(store.getItem(CONFIG_KEY))
  } catch {
    return null // corrupt value: treat as no config
  }
  return normalizeConfig(raw)
}

export function writeConfig(config, store = defaultStore()) {
  store.setItem(CONFIG_KEY, JSON.stringify(config))
}

function retireLegacyKeys(store) {
  store.removeItem(LEGACY_KEYS.pat)
  store.removeItem(LEGACY_KEYS.repo)
}

export function hasLegacyConnection(store = defaultStore()) {
  if (!store) return false
  return (
    store.getItem(LEGACY_KEYS.pat) != null ||
    store.getItem(LEGACY_KEYS.repo) != null
  )
}

// The entry point every caller uses: migrate the legacy GitHub keys when
// there is nothing unified yet, retire stale legacy keys either way, then
// read the config. Returns null when no connection is stored.
export function loadConfig(store = defaultStore()) {
  if (!store) return null
  const existing = readConfig(store)
  if (!existing) {
    if (!hasLegacyConnection(store)) return null
    const migrated = {
      ...emptyConfig(),
      provider: 'github',
      providers: {
        github: {
          pat: store.getItem(LEGACY_KEYS.pat) || '',
          repo: store.getItem(LEGACY_KEYS.repo) || '',
        },
      },
    }
    writeConfig(migrated, store)
    retireLegacyKeys(store)
    return migrated
  }
  // Unified config present: any legacy keys are leftovers of the old format
  // (or of a downgraded app) — retire them so the two sources can't drift.
  if (hasLegacyConnection(store)) retireLegacyKeys(store)
  return existing
}

// Store credentials for one provider without changing which provider is
// active — a second provider can be set up while the first keeps running.
export function setProviderConfig(id, config, store = defaultStore()) {
  const current = loadConfig(store) || emptyConfig()
  current.providers = { ...current.providers, [id]: config }
  writeConfig(current, store)
  return current
}

// Credentials stored for one provider, or null — active or not.
export function getProviderConfig(id, store = defaultStore()) {
  const config = loadConfig(store)
  return config?.providers?.[id] ?? null
}

// The id of the one active provider, or null.
export function getActiveProviderId(store = defaultStore()) {
  return loadConfig(store)?.provider ?? null
}

// Make `id` the one active provider. Exactly one at a time is enforced
// structurally: `provider` is a single field, so selecting another switches
// away from the current one (its credentials stay stored). Throws when the
// provider has no stored credentials — only what is actually connected can
// be activated.
export function activateProvider(id, store = defaultStore()) {
  const current = loadConfig(store) || emptyConfig()
  const creds = current.providers?.[id]
  if (!creds || typeof creds !== 'object') {
    throw Object.assign(
      new Error(`provider ${id} is not configured`),
      { status: 400 },
    )
  }
  current.provider = id
  writeConfig(current, store)
  return current
}

// Drop one provider's credentials. If it was the active provider, nothing
// takes over silently — `provider` goes null and the user picks the next
// one (or stays local-only). Other providers' credentials are untouched.
export function disconnectProvider(id, store = defaultStore()) {
  const current = loadConfig(store)
  if (!current) return
  const { [id]: _dropped, ...rest } = current.providers || {}
  current.providers = rest
  if (current.provider === id) current.provider = null
  writeConfig(current, store)
}

// Wipe the whole connection state (all providers + the legacy keys). The
// working store is never touched — local data belongs to the device.
export function clearConfig(store = defaultStore()) {
  if (!store) return
  store.removeItem(CONFIG_KEY)
  retireLegacyKeys(store)
}