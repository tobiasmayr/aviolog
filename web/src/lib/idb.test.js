// Tests for the IndexedDB promise wrappers (lib/idb.js). Run with:
// node --test src/lib/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeFakeIndexedDB } from './fake-idb.js'

globalThis.indexedDB = makeFakeIndexedDB()

const {
  putFlightRecords,
  allFlightRecords,
  getFlightRecord,
  deleteFlightRecord,
  setMeta,
  getMeta,
} = await import('./idb.js')

// Regression: putFlightRecords queues its puts from a callback that returns
// no request — run() must not touch req.onsuccess on undefined. (Before the
// fix this rejected with "Cannot set properties of undefined (setting
// 'onsuccess')" on every store write, surfacing as a sync failure.)
test('putFlightRecords persists records and resolves (void-callback regression)', async () => {
  await putFlightRecords([
    { id: 'a', date: '2025-01-01', local: true },
    { id: 'b', date: '2025-01-02' },
  ])
  const records = await allFlightRecords()
  assert.deepEqual(records.map((r) => r.id), ['a', 'b'])
  const a = await getFlightRecord('a')
  assert.equal(a.date, '2025-01-01')
  assert.equal(a.local, true)
})

test('putFlightRecords with an empty list resolves', async () => {
  await putFlightRecords([])
  const records = await allFlightRecords()
  assert.equal(records.length, 2) // unchanged
})

test('deleteFlightRecord removes exactly one record', async () => {
  await deleteFlightRecord('a')
  const records = await allFlightRecords()
  assert.deepEqual(records.map((r) => r.id), ['b'])
  assert.equal(await getFlightRecord('a'), undefined)
})

test('meta round-trips', async () => {
  await setMeta('k', 'v')
  assert.equal(await getMeta('k'), 'v')
  await setMeta('k', 'v2')
  assert.equal(await getMeta('k'), 'v2')
})