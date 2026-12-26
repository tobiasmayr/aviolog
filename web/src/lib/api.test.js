// Tests for api.js's working-store cleanup. Run with: node --test src/lib/
// (api.js is importable under node: every storage access is lazy or guarded.)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeFakeIndexedDB } from './fake-idb.js'

globalThis.indexedDB = makeFakeIndexedDB()

const { discardLegacyStoreRecords } = await import('../api.js')
const { putFlightRecords, allFlightRecords, getMeta } = await import('./idb.js')

// A record as the old (decimal-hours) app left it in the store: duration
// fields are numbers. Pending — it would block the push loop as-is.
const legacyPending = {
  id: '2025-06-14-c172-g-oabc-eglj-egss',
  path: '2025/2025-06-14-c172-g-oabc-eglj-egss.md',
  date: '2025-06-14',
  departure: 'EGLJ',
  arrival: 'EGSS',
  aircraft_type: 'C172',
  registration: 'G-OABC',
  total: 1.2,
  pic: 1.2,
  copilot: 0,
  dual: 0,
  fi: 0,
  night: 0.4,
  instrument_actual: 0,
  instrument_simulated: 0,
  departure_time: '10:15',
  arrival_time: '11:39',
  takeoffs: 1,
  landings: 1,
  remarks: 'Solo XC',
  notes: '',
  instructor: '',
  local: true,
  version: null,
  markdown: '---\ndate: 2025-06-14\ntotal: 1.2\n---\n',
  updatedAt: 1,
}

// A non-local remnant of the same era (pushed under the old schema, then
// deleted from the repo) — also removed; the repo copy, if it still existed,
// would come back in the new format on the next load.
const legacyRemnant = {
  ...legacyPending,
  id: '2025-07-03-pa28-g-abcd-egss-egnj',
  local: false,
}

// A record already on the H:MM schema — must survive.
const freshRecord = {
  ...legacyPending,
  id: '2026-12-20-c172-i-gili-lipb-lipb',
  total: '0:45',
  pic: '0:45',
  copilot: '',
  dual: '',
  fi: '',
  night: '',
  instrument_actual: '',
  instrument_simulated: '',
  markdown: '---\ndate: 2026-12-20\ntotal: "0:45"\n---\n',
}

test('discardLegacyStoreRecords removes old-format records once', async () => {
  await putFlightRecords([legacyPending, legacyRemnant, freshRecord])

  await discardLegacyStoreRecords()

  const records = await allFlightRecords()
  assert.deepEqual(records.map((r) => r.id), [freshRecord.id])
  // The survivor is untouched.
  assert.equal(records[0].total, '0:45')
  assert.equal(records[0].markdown, freshRecord.markdown)

  // Marker set; a second run is a no-op.
  assert.equal(await getMeta('legacyRecordsDiscarded'), 1)
  await discardLegacyStoreRecords()
  assert.deepEqual(
    (await allFlightRecords()).map((r) => r.id),
    [freshRecord.id],
  )
})