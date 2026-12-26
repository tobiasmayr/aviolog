// Tests for the offline flight-index cache. Run with: node --test web/src/lib/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { saveFlights, readFlightCache, clearFlightCache } from './cache.js'

function fakeStorage() {
  const m = new Map()
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  }
}

const sample = [
  {
    id: '2025-03-14-c172-g-abcd-eglf-egkk',
    path: '2025/2025-03-14-c172-g-abcd.md',
    date: '2025-03-14',
    departure: 'EGLF',
    arrival: 'EGKK',
    total: '1:12',
    pic: '1:12',
    remarks: 'Cross-country to Biggin Hill → good visibility.',
    notes: 'With Anna ✓ café stop — café ☕',
  },
]

const sampleShas = { '2025/2025-03-14-c172-g-abcd.md': 'abc123' }

test('round-trips flights and SHA map through storage', () => {
  const s = fakeStorage()
  saveFlights(sample, sampleShas, s)
  assert.deepEqual(readFlightCache(s), { flights: sample, shas: sampleShas })
})

test('unicode survives the round trip', () => {
  const s = fakeStorage()
  saveFlights(sample, sampleShas, s)
  const back = readFlightCache(s)
  assert.equal(back.flights[0].remarks.includes('→'), true)
  assert.equal(back.flights[0].notes.includes('Anna ✓'), true)
})

test('returns null when nothing was stored', () => {
  assert.equal(readFlightCache(fakeStorage()), null)
})

test('corrupt data is treated as no cache', () => {
  const s = fakeStorage()
  s.setItem('aviolog-flights', '{not json')
  assert.equal(readFlightCache(s), null)
  s.setItem('aviolog-flights', '{"not":"an array"}')
  assert.equal(readFlightCache(s), null)
})

test('legacy v1 cache (bare array) upgrades with no SHAs', () => {
  const s = fakeStorage()
  s.setItem('aviolog-flights', JSON.stringify(sample))
  assert.deepEqual(readFlightCache(s), { flights: sample, shas: null })
})

test('missing or malformed shas field is treated as no SHAs', () => {
  const s = fakeStorage()
  s.setItem('aviolog-flights', JSON.stringify({ v: 2, flights: sample }))
  assert.deepEqual(readFlightCache(s), { flights: sample, shas: null })
  s.setItem('aviolog-flights', JSON.stringify({ v: 2, flights: sample, shas: 'nope' }))
  assert.deepEqual(readFlightCache(s), { flights: sample, shas: null })
})

test('clear removes the cache', () => {
  const s = fakeStorage()
  saveFlights(sample, sampleShas, s)
  clearFlightCache(s)
  assert.equal(readFlightCache(s), null)
})

test('save does not throw when storage rejects (quota etc.)', () => {
  const hostile = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError')
    },
    removeItem: () => {},
  }
  const warn = console.warn
  let warned = false
  console.warn = () => {
    warned = true
  }
  try {
    saveFlights(sample, sampleShas, hostile) // must not throw
  } finally {
    console.warn = warn
  }
  assert.equal(warned, true)
})