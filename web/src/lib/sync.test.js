// Tests for the sync engine's pure reconciliation logic (lib/sync.js). The
// push loop itself needs a provider and IndexedDB, so it's covered by the
// integration contract instead: identical flights dedupe, colliding flights
// re-path, nothing is overwritten.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sameFlight, mergeRepoIntoStore } from './sync.js'

// A parseFlight-shaped record: schema fields plus id/path. Repo records and
// normalised local records look exactly like this.
function flight(over = {}) {
  return {
    date: '2025-06-14',
    departure: 'EGLF',
    arrival: 'EGLL',
    aircraft_type: 'C172',
    registration: 'G-OABC',
    total: '1:30',
    pic: '1:30',
    copilot: '',
    dual: '',
    fi: '',
    night: '',
    instrument_actual: '',
    instrument_simulated: '',
    remarks: '',
    notes: '',
    departure_time: '09:00',
    arrival_time: '10:30',
    takeoffs: 2,
    landings: 2,
    instructor: '',
    id: '2025-06-14-c172-g-oabc-eglf-egll',
    path: '2025/2025-06-14-c172-g-oabc-eglf-egll.md',
    ...over,
  }
}

function localRecord(over = {}) {
  return { ...flight(over), local: true, version: null, markdown: '---\ndate: 2025-06-14\n---\n' }
}

test('sameFlight compares the schema fields, ignoring record metadata', () => {
  assert.equal(sameFlight(flight(), flight()), true)
  // Key order must not matter.
  const reordered = Object.fromEntries(Object.entries(flight()).reverse())
  assert.equal(sameFlight(flight(), reordered), true)
  // Different flight on the same canonical path (flown at another time).
  assert.equal(sameFlight(flight(), flight({ departure_time: '08:00' })), false)
  assert.equal(sameFlight(flight(), flight({ total: '2:00' })), false)
  // Extra metadata fields (id/path/local/markdown) are not schema fields.
  assert.equal(
    sameFlight({ ...flight(), local: true }, { ...flight(), id: 'other', path: 'x.md' }),
    true,
  )
})

test('mergeRepoIntoStore adds repo records and keeps unrelated locals', () => {
  const local = localRecord()
  const other = localRecord({
    id: '2025-06-15-c152-g-ptcb-eglf-eglf',
    path: '2025/2025-06-15-c152-g-ptcb-eglf-eglf.md',
    date: '2025-06-15',
    aircraft_type: 'C152',
    registration: 'G-PTCB',
    arrival: 'EGLF',
  })
  // A repo flight unrelated to either local (different id and path).
  const repo = flight({
    date: '2025-06-13',
    departure_time: '07:00',
    arrival_time: '08:30',
    id: '2025-06-13-c172-g-oabc-eglf-egll',
    path: '2025/2025-06-13-c172-g-oabc-eglf-egll.md',
  })
  const { records, dropped, repathed } = mergeRepoIntoStore(
    [repo],
    { [repo.path]: 'sha-repo' },
    [local, other],
  )
  assert.deepEqual(dropped, [])
  assert.deepEqual(repathed, [])
  assert.equal(records.length, 3)
  const repoRec = records.find((r) => r.id === repo.id)
  assert.equal(repoRec.local, false)
  assert.equal(repoRec.version, 'sha-repo')
  // Unrelated pending locals survive untouched.
  assert.equal(records.find((r) => r.id === local.id).local, true)
  assert.equal(records.find((r) => r.id === other.id).local, true)
})

test('mergeRepoIntoStore drops an identical local flight (repo copy stands)', () => {
  const local = localRecord()
  const repo = flight() // same fields, different departure_time would collide
  const { records, dropped, repathed } = mergeRepoIntoStore(
    [repo],
    { [repo.path]: 'sha-repo' },
    [local],
  )
  assert.deepEqual(dropped, [repo.id])
  assert.deepEqual(repathed, [])
  assert.equal(records.length, 1)
  assert.equal(records[0].local, false)
  assert.equal(records[0].version, 'sha-repo')
  // The device's original markdown is kept for export fidelity.
  assert.equal(records[0].markdown, local.markdown)
})

test('mergeRepoIntoStore re-paths a colliding but different local flight', () => {
  // Same canonical path and id, different flight (flown at another time).
  const local = localRecord()
  const repo = flight({ departure_time: '08:00', arrival_time: '09:30' })
  const { records, dropped, repathed } = mergeRepoIntoStore(
    [repo],
    { [repo.path]: 'sha-repo' },
    [local],
  )
  assert.deepEqual(dropped, [])
  assert.equal(repathed.length, 1)
  assert.equal(records.length, 2)
  const repoRec = records.find((r) => r.path === repo.path)
  assert.equal(repoRec.local, false)
  const moved = records.find((r) => r.id === repathed[0])
  assert.equal(moved.local, true) // still pending — pushed on top
  assert.equal(moved.conflict, true) // flagged for the UI's conflict stripe
  assert.equal(moved.path, '2025/2025-06-14-c172-g-oabc-eglf-egll-2.md')
  assert.equal(moved.version, null)
  assert.equal(moved.markdown, local.markdown)
  // The original pending record is gone (superseded by the re-pathed copy);
  // only the repo record carries the original id/path now.
  assert.equal(records.some((r) => r.local && r.id === local.id), false)
})

test('mergeRepoIntoStore re-path collisions stack (-2, -3, …)', () => {
  // Two locals collide with the same repo path; each gets its own new path.
  const l1 = localRecord()
  const l2 = localRecord({ departure_time: '08:00' })
  l2.id = '2025-06-14-c172-g-oabc-eglf-egll-2'
  l2.path = '2025/2025-06-14-c172-g-oabc-eglf-egll-2.md'
  const repo = flight({ departure_time: '07:00' })
  const { records, repathed } = mergeRepoIntoStore(
    [repo],
    { [repo.path]: 'sha-repo' },
    [l1, l2],
  )
  // Only l1 collided with the repo record; l2 never touched it and keeps
  // its own path. The re-path has to dodge l2's path too, landing on -3.
  assert.equal(repathed.length, 1)
  const moved = records.find((r) => r.id === repathed[0])
  assert.equal(moved.path, '2025/2025-06-14-c172-g-oabc-eglf-egll-3.md')
  const paths = records.filter((r) => r.local).map((r) => r.path).sort()
  assert.deepEqual(paths, [
    '2025/2025-06-14-c172-g-oabc-eglf-egll-2.md',
    '2025/2025-06-14-c172-g-oabc-eglf-egll-3.md',
  ])
  // Repo record plus two pending records, no id reuse.
  assert.equal(records.length, 3)
  assert.equal(new Set(records.map((r) => r.id)).size, 3)
})

test('mergeRepoIntoStore keeps remote-deleted records, flagging them stale on a clean pull', () => {
  // Deleted remotely: kept either way (deletion support comes later), so
  // the merge never silently loses data.
  const gone = { ...flight({ id: 'gone', path: '2025/gone.md' }), local: false, version: 'x' }
  // Incomplete pull (default): kept unflagged — a missing file may just be
  // a fetch error, not a deletion.
  const { records } = mergeRepoIntoStore([], {}, [gone])
  assert.equal(records.length, 1)
  assert.equal(records[0].id, 'gone')
  assert.equal(records[0].stale, undefined)
  // Complete pull: the record is genuinely gone from the repo — flagged
  // stale for the UI, still kept.
  const flagged = mergeRepoIntoStore([], {}, [gone], { clean: true })
  assert.equal(flagged.records.length, 1)
  assert.equal(flagged.records[0].stale, true)
})

test('mergeRepoIntoStore never flags pending locals stale', () => {
  // A pending record is the device's own unsynced work — never "stale",
  // even on a clean pull where it is (of course) absent from the repo.
  const local = localRecord()
  const { records } = mergeRepoIntoStore([], {}, [local], { clean: true })
  assert.equal(records.length, 1)
  assert.equal(records[0].local, true)
  assert.equal(records[0].stale, undefined)
})

test('mergeRepoIntoStore stamps arrivals and content changes, keeps unchanged stamps', () => {
  const repo = flight()
  // New arrival: stamped with `now`.
  const arrived = mergeRepoIntoStore([repo], { [repo.path]: 'sha-a' }, [], { now: 1000 })
  assert.equal(arrived.records[0].updatedAt, 1000)
  // Unchanged (same blob SHA): keeps its previous stamp — a pull must not
  // re-stamp everything it already knew about.
  const known = { ...flight(), local: false, version: 'sha-a', updatedAt: 500 }
  const same = mergeRepoIntoStore([repo], { [repo.path]: 'sha-a' }, [known], { now: 9999 })
  assert.equal(same.records[0].updatedAt, 500)
  // Content changed (blob SHA differs): re-stamped.
  const changed = mergeRepoIntoStore([repo], { [repo.path]: 'sha-b' }, [known], { now: 9999 })
  assert.equal(changed.records[0].updatedAt, 9999)
})

test('mergeRepoIntoStore keeps the push stamp when a pushed flight is pulled back', () => {
  // The push stamped updatedAt and recorded the blob SHA; the next pull sees
  // the same SHA — the original stamp stands (the record is unchanged).
  const pushed = { ...flight(), local: false, version: 'sha-a', updatedAt: 700 }
  const { records } = mergeRepoIntoStore(
    [flight()],
    { [flight().path]: 'sha-a' },
    [pushed],
    { now: 9999 },
  )
  assert.equal(records.length, 1)
  assert.equal(records[0].local, false)
  assert.equal(records[0].updatedAt, 700)
})

test('mergeRepoIntoStore clears the stale flag when the record returns to the repo', () => {
  // The repo record stands in its place — the stale remnant is superseded,
  // not merged, so the flag must not survive.
  const remnant = { ...flight(), local: false, version: 'old-sha', stale: true }
  const { records } = mergeRepoIntoStore(
    [flight()],
    { [flight().path]: 'new-sha' },
    [remnant],
    { clean: true },
  )
  assert.equal(records.length, 1)
  assert.equal(records[0].local, false)
  assert.equal(records[0].version, 'new-sha')
  assert.equal(records[0].stale, undefined)
})