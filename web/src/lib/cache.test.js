// Tests for the offline flight-index cache. Run with: node --test web/src/lib/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { saveFlights, readFlights, clearFlightCache } from './cache.js'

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
    date: '2025-03-14',
    departure: 'EGLF',
    arrival: 'EGKK',
    total: 1.2,
    pic: 1.2,
    remarks: 'Cross-country to Biggin Hill → good visibility.',
    notes: 'With Anna ✓ café stop — café ☕',
  },
]

test('round-trips flights through storage', () => {
  const s = fakeStorage()
  saveFlights(sample, s)
  assert.deepEqual(readFlights(s), sample)
})

test('unicode survives the round trip', () => {
  const s = fakeStorage()
  saveFlights(sample, s)
  const back = readFlights(s)
  assert.equal(back[0].remarks.includes('→'), true)
  assert.equal(back[0].notes.includes('Anna ✓'), true)
})

test('returns null when nothing was stored', () => {
  assert.equal(readFlights(fakeStorage()), null)
})

test('corrupt data is treated as no cache', () => {
  const s = fakeStorage()
  s.setItem('aviolog-flights', '{not json')
  assert.equal(readFlights(s), null)
  s.setItem('aviolog-flights', '{"not":"an array"}')
  assert.equal(readFlights(s), null)
})

test('clear removes the cache', () => {
  const s = fakeStorage()
  saveFlights(sample, s)
  clearFlightCache(s)
  assert.equal(readFlights(s), null)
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
    saveFlights(sample, hostile) // must not throw
  } finally {
    console.warn = warn
  }
  assert.equal(warned, true)
})