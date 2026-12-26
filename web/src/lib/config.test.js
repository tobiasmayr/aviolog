// Tests for the provider-agnostic storage config (lib/config.js): the
// unified shape, the migration off the legacy GitHub keys, provider
// selection, and the one-active-provider rule. Run with: node --test
// web/src/lib/
//
// The store is injectable, so these run without a DOM: a Map-backed fake
// stands in for localStorage.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CONFIG_KEY,
  CONFIG_VERSION,
  LEGACY_KEYS,
  normalizeConfig,
  readConfig,
  writeConfig,
  loadConfig,
  hasLegacyConnection,
  setProviderConfig,
  getProviderConfig,
  getActiveProviderId,
  activateProvider,
  disconnectProvider,
  clearConfig,
} from './config.js'

function fakeStore() {
  const map = new Map()
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
  }
}

function seedLegacy(store, { pat = 'ghp_secret', repo = 'owner/log' } = {}) {
  if (pat !== undefined) store.setItem(LEGACY_KEYS.pat, pat)
  if (repo !== undefined) store.setItem(LEGACY_KEYS.repo, repo)
}

// ---- round-trip -------------------------------------------------------------

test('writeConfig/readConfig round-trips the unified shape', () => {
  const store = fakeStore()
  writeConfig(
    {
      v: CONFIG_VERSION,
      provider: 'github',
      providers: { github: { pat: 'p', repo: 'o/r' } },
    },
    store,
  )
  assert.deepEqual(readConfig(store), {
    v: CONFIG_VERSION,
    provider: 'github',
    providers: { github: { pat: 'p', repo: 'o/r' } },
  })
})

test('a corrupt config value reads as no config', () => {
  const store = fakeStore()
  store.setItem(CONFIG_KEY, '{not json')
  assert.equal(readConfig(store), null)
})

test('normalizeConfig drops an active provider with no credentials', () => {
  assert.deepEqual(
    normalizeConfig({ v: 1, provider: 'dropbox', providers: {} }),
    { v: CONFIG_VERSION, provider: null, providers: {} },
  )
  assert.deepEqual(
    normalizeConfig({ v: 1, provider: 'github', providers: { github: { pat: 'p' } } }),
    { v: CONFIG_VERSION, provider: 'github', providers: { github: { pat: 'p' } } },
  )
  assert.equal(normalizeConfig(null), null)
})

// ---- migration off the legacy GitHub keys -----------------------------------

test('legacy keys migrate to the unified config with github active', () => {
  const store = fakeStore()
  seedLegacy(store)
  const config = loadConfig(store)
  assert.deepEqual(config, {
    v: CONFIG_VERSION,
    provider: 'github',
    providers: { github: { pat: 'ghp_secret', repo: 'owner/log' } },
  })
  // The legacy keys are retired — one source of truth from here on.
  assert.equal(store.getItem(LEGACY_KEYS.pat), null)
  assert.equal(store.getItem(LEGACY_KEYS.repo), null)
  assert.equal(hasLegacyConnection(store), false)
  // And it persists: a second load reads the unified config, not a re-migration.
  assert.deepEqual(loadConfig(store), config)
})

test('migration is idempotent', () => {
  const store = fakeStore()
  seedLegacy(store)
  const first = loadConfig(store)
  const second = loadConfig(store)
  assert.deepEqual(first, second)
})

test('a partial legacy connection migrates with empty fields', () => {
  const store = fakeStore()
  store.setItem(LEGACY_KEYS.pat, 'ghp_secret') // repo key missing
  const config = loadConfig(store)
  assert.equal(config.provider, 'github')
  assert.deepEqual(config.providers.github, { pat: 'ghp_secret', repo: '' })
})

test('the unified config wins over legacy leftovers, which get retired', () => {
  const store = fakeStore()
  writeConfig(
    {
      v: CONFIG_VERSION,
      provider: 'github',
      providers: { github: { pat: 'new', repo: 'o/new' } },
    },
    store,
  )
  seedLegacy(store, { pat: 'stale' }) // leftover from an older version
  const config = loadConfig(store)
  assert.deepEqual(config.providers.github, { pat: 'new', repo: 'o/new' })
  assert.equal(store.getItem(LEGACY_KEYS.pat), null)
})

test('no legacy keys and no config means no connection', () => {
  const store = fakeStore()
  assert.equal(loadConfig(store), null)
  assert.equal(hasLegacyConnection(store), false)
})

test('any accessor triggers the migration (first read connects the user)', () => {
  const store = fakeStore()
  seedLegacy(store)
  assert.equal(getActiveProviderId(store), 'github')
  assert.deepEqual(getProviderConfig('github', store), {
    pat: 'ghp_secret',
    repo: 'owner/log',
  })
})

// ---- provider selection + the one-active rule -------------------------------

test('storing credentials for a provider does not activate it', () => {
  const store = fakeStore()
  setProviderConfig('github', { pat: 'p', repo: 'o/r' }, store)
  assert.equal(getActiveProviderId(store), null) // stored, not active
  assert.deepEqual(getProviderConfig('github', store), { pat: 'p', repo: 'o/r' })
})

test('exactly one provider is active at a time — selecting switches', () => {
  const store = fakeStore()
  setProviderConfig('github', { pat: 'p', repo: 'o/r' }, store)
  setProviderConfig('dropbox', { token: 'd' }, store)

  activateProvider('github', store)
  assert.equal(getActiveProviderId(store), 'github')
  // Both providers' credentials survive the switch — no re-entry.
  assert.deepEqual(getProviderConfig('dropbox', store), { token: 'd' })

  activateProvider('dropbox', store)
  assert.equal(getActiveProviderId(store), 'dropbox') // one field: only one active
  assert.deepEqual(getProviderConfig('github', store), { pat: 'p', repo: 'o/r' })

  activateProvider('github', store)
  assert.equal(getActiveProviderId(store), 'github')
})

test('activating a provider without credentials throws', () => {
  const store = fakeStore()
  setProviderConfig('github', { pat: 'p', repo: 'o/r' }, store)
  assert.throws(() => activateProvider('dropbox', store), /not configured/)
  assert.equal(getActiveProviderId(store), null) // the failed activation changed nothing
})

test('disconnect drops the provider and its active slot, keeps the others', () => {
  const store = fakeStore()
  setProviderConfig('github', { pat: 'p', repo: 'o/r' }, store)
  setProviderConfig('dropbox', { token: 'd' }, store)
  activateProvider('github', store)

  disconnectProvider('github', store)
  assert.equal(getActiveProviderId(store), null) // nothing takes over silently
  assert.equal(getProviderConfig('github', store), null)
  assert.deepEqual(getProviderConfig('dropbox', store), { token: 'd' }) // still stored, selectable

  activateProvider('dropbox', store)
  assert.equal(getActiveProviderId(store), 'dropbox')
})

test('clearConfig wipes everything, including legacy keys', () => {
  const store = fakeStore()
  seedLegacy(store)
  loadConfig(store) // migrate
  setProviderConfig('dropbox', { token: 'd' }, store)

  clearConfig(store)
  assert.equal(readConfig(store), null)
  assert.equal(getActiveProviderId(store), null)
  assert.equal(hasLegacyConnection(store), false)
})

test('without a store (no DOM) the functions degrade to no connection', () => {
  // node --test has no localStorage: defaults must not throw.
  assert.equal(loadConfig(), null)
  assert.equal(getActiveProviderId(), null)
  assert.equal(hasLegacyConnection(), false)
})