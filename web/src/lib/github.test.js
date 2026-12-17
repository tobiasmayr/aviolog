// Tests for the pure helpers in github.js (API calls need a live PAT and are
// exercised end-to-end separately). Run with: node --test web/src/lib/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { b64ToUtf8, utf8ToB64, availablePath, diffFlightTree } from './github.js'

test('base64 round-trips UTF-8 (arrows, accents, emoji)', () => {
  for (const s of ['hello', 'LIRF → LIRF', 'Grüße, München', '30min hold @PBS1, 01 GRASS', '🛩 note']) {
    assert.equal(b64ToUtf8(utf8ToB64(s)), s)
  }
})

test('b64ToUtf8 tolerates the newlines GitHub embeds in content', () => {
  const encoded = utf8ToB64('LIRF → LIRF')
  assert.equal(b64ToUtf8(encoded.slice(0, 4) + '\n' + encoded.slice(4)), 'LIRF → LIRF')
})

test('availablePath keeps the base path when free', () => {
  assert.equal(availablePath('2025/a.md', new Set(['2025/other.md'])), '2025/a.md')
})

test('availablePath appends -2, -3 when the base is taken', () => {
  const existing = new Set(['2025/a.md', '2025/a-2.md'])
  assert.equal(availablePath('2025/a.md', existing), '2025/a-3.md')
})

test('availablePath does not collide with an existing -N suffix', () => {
  // a.md and a-3.md exist but a-2.md does not -> pick a-2
  const existing = new Set(['2025/a.md', '2025/a-3.md'])
  assert.equal(availablePath('2025/a.md', existing), '2025/a-2.md')
})

// ---- blob-SHA diffing (loadFlights cache reuse) -----------------------------

const flight = (path) => ({ id: path.split('/').pop().replace(/\.md$/, ''), path })

test('diffFlightTree fetches everything without a cache', () => {
  const entries = [
    { path: '2025/a.md', sha: 's1' },
    { path: '2025/b.md', sha: 's2' },
  ]
  const { reuse, toFetch, shas } = diffFlightTree(entries, null)
  assert.equal(reuse.length, 0)
  assert.deepEqual(toFetch, entries)
  assert.deepEqual(shas, { '2025/a.md': 's1', '2025/b.md': 's2' })
})

test('diffFlightTree reuses unchanged files and skips their fetch', () => {
  const entries = [
    { path: '2025/a.md', sha: 's1' },
    { path: '2025/b.md', sha: 's2' },
  ]
  const cached = { flights: [flight('2025/a.md')], shas: { '2025/a.md': 's1', '2025/b.md': 'old' } }
  const { reuse, toFetch, shas } = diffFlightTree(entries, cached)
  assert.deepEqual(reuse, [flight('2025/a.md')])
  assert.deepEqual(toFetch, [{ path: '2025/b.md', sha: 's2' }])
  assert.deepEqual(shas, { '2025/a.md': 's1', '2025/b.md': 's2' })
})

test('diffFlightTree drops files deleted from the repo', () => {
  const entries = [{ path: '2025/b.md', sha: 's2' }]
  const cached = {
    flights: [flight('2025/a.md'), flight('2025/b.md')],
    shas: { '2025/a.md': 's1', '2025/b.md': 's2' },
  }
  const { reuse, toFetch } = diffFlightTree(entries, cached)
  // b.md is unchanged and reused; a.md is gone from the listing entirely,
  // so it must not reappear in the result at all.
  assert.deepEqual(reuse, [flight('2025/b.md')])
  assert.deepEqual(toFetch, [])
})

test('diffFlightTree refetches when the SHA matches but the flight is missing', () => {
  // SHA map says unchanged, but the cached flight object is gone (e.g. cache
  // trimmed) -> fetch instead of silently returning nothing.
  const entries = [{ path: '2025/a.md', sha: 's1' }]
  const cached = { flights: [], shas: { '2025/a.md': 's1' } }
  const { reuse, toFetch } = diffFlightTree(entries, cached)
  assert.equal(reuse.length, 0)
  assert.deepEqual(toFetch, [{ path: '2025/a.md', sha: 's1' }])
})

test('diffFlightTree handles an empty repo', () => {
  const { reuse, toFetch, shas } = diffFlightTree([], { flights: [], shas: {} })
  assert.deepEqual(reuse, [])
  assert.deepEqual(toFetch, [])
  assert.deepEqual(shas, {})
})