// Tests for the ported logbook logic (the Go original has been removed).
// Run with: node --test web/src/lib/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseFlight,
  validateFlight,
  renderFrontmatter,
  flightFilename,
  flightPath,
  sortFlights,
  parseDuration,
  normalizeDuration,
  formatDuration,
} from './logbook.js'

const validFlightMD = `---
date: 2025-03-14
departure: EGLF
arrival: EGLL
aircraft_type: C172
registration: G-ABCD
total: "1:12"
dual: "1:00"
pic: "0:12"
night: "0:18"
remarks: Refresher circuit practice.
notes: Private note about the weather.
---

Longer free-text notes go here.
`

const mustParse = (md, path = 'test.md') => parseFlight(md, path)

test('parse valid flight', () => {
  const f = mustParse(validFlightMD)
  assert.equal(f.id, 'test')
  assert.equal(f.date, '2025-03-14')
  assert.equal(f.total, '1:12')
  assert.equal(f.dual, '1:00')
  assert.equal(f.night, '0:18')
  assert.equal(f.remarks, 'Refresher circuit practice.')
  assert.equal(f.notes, 'Private note about the weather.')
})

test('parse quoted date and time (yaml.v3 style)', () => {
  const md = `---
date: "2024-09-19"
departure: LIRF
arrival: LIRF
aircraft_type: C152
registration: I-ABCD
total: "1:00"
dual: "1:00"
departure_time: "06:25"
arrival_time: "07:25"
takeoffs: 2
landings: 2
instructor: SMITH
---
`
  const f = mustParse(md, '2024/2024-09-19-c152-i-abcd-lirf-lirf.md')
  assert.equal(f.date, '2024-09-19')
  assert.equal(f.departure_time, '06:25')
  assert.equal(f.takeoffs, 2)
  assert.equal(f.landings, 2)
  assert.equal(f.instructor, 'SMITH')
  assert.equal(f.id, '2024-09-19-c152-i-abcd-lirf-lirf')
})

test('parse missing frontmatter throws', () => {
  assert.throws(() => mustParse('# just markdown\n'), /missing frontmatter/)
})

test('parse unterminated frontmatter throws', () => {
  assert.throws(() => mustParse('---\ndate: 2025-01-01\n'), /unterminated frontmatter/)
})

test('parse ignores free-text left in the body (legacy quirk removed)', () => {
  const md = `---
date: 2025-01-01
departure: EGLF
arrival: EGLL
aircraft_type: C172
registration: G-ABCD
total: "1:00"
---

notes: legacy body note
remarks: "legacy body remark"
`
  const f = mustParse(md)
  assert.equal(f.notes, '')
  assert.equal(f.remarks, '')
})

test('validate required fields', () => {
  const errs = validateFlight({})
  for (const want of ['date', 'departure', 'arrival', 'aircraft_type', 'registration', 'total']) {
    assert.ok(errs.some((e) => e.includes(want)), `missing ${want}: ${errs}`)
  }
})

test('validate future date', () => {
  const d = new Date()
  d.setDate(d.getDate() + 30)
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const errs = validateFlight({
    date: ymd, departure: 'EGLF', arrival: 'EGLL',
    aircraft_type: 'C172', registration: 'G-ABCD', total: 1.0,
  })
  assert.ok(errs.some((e) => e.includes('future')), errs.join('; '))
})

test('validate breakdown consistency', () => {
  const yesterday = (() => {
    const d = new Date()
    d.setDate(d.getDate() - 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })()
  const base = () => ({
    date: yesterday, departure: 'EGLF', arrival: 'EGLL',
    departure_time: '06:25', arrival_time: '07:25',
    aircraft_type: 'C172', registration: 'G-ABCD', total: '1:00',
  })
  const cases = [
    ['dual over total', (f) => (f.dual = '1:30'), 'dual', false],
    ['pic over total', (f) => (f.pic = '1:30'), 'pic', false],
    ['copilot over total', (f) => (f.copilot = '1:30'), 'copilot', false],
    ['fi over total', (f) => (f.fi = '1:30'), 'fi', false],
    ['breakdown over total', (f) => { f.pic = '0:36'; f.dual = '0:36' }, 'pic+copilot+dual+fi', false],
    ['night over total', (f) => (f.night = '1:12'), 'night', false],
    ['negative total', (f) => (f.total = '-1:00'), 'total', false],
    ['zero total', (f) => (f.total = '0:00'), 'total must be > 0', false],
    ['total over cap', (f) => (f.total = '30:00'), 'cap', false],
    ['decimal total not a duration', (f) => (f.total = 1.2), 'total', false],
    ['zero breakdown ok', () => {}, '', true],
  ]
  for (const [name, mut, want, noErr] of cases) {
    const f = base()
    mut(f)
    const errs = validateFlight(f)
    if (noErr) {
      assert.deepEqual(errs, [], name)
    } else {
      assert.ok(errs.length > 0, `${name}: expected error`)
      if (want) assert.ok(errs.some((e) => e.includes(want)), `${name}: ${errs}`)
    }
  }
})

test('validate lowercase place warning', () => {
  const yesterday = (() => {
    const d = new Date()
    d.setDate(d.getDate() - 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })()
  const errs = validateFlight({
    date: yesterday, departure: 'eglf', arrival: 'EGLL',
    departure_time: '06:25', arrival_time: '07:25',
    aircraft_type: 'C172', registration: 'G-ABCD', total: '1:00',
  })
  assert.ok(errs.some((e) => e.includes('uppercase')), errs.join('; '))
})

test('validate requires departure/arrival times in HH:MM', () => {
  const yesterday = (() => {
    const d = new Date()
    d.setDate(d.getDate() - 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })()
  const base = () => ({
    date: yesterday, departure: 'EGLF', arrival: 'EGLL',
    aircraft_type: 'C172', registration: 'G-ABCD', total: '1:00',
  })
  // Missing times are errors, not warnings.
  const missing = validateFlight(base())
  assert.ok(missing.some((e) => e.includes('departure_time is required')), missing.join('; '))
  assert.ok(missing.some((e) => e.includes('arrival_time is required')), missing.join('; '))
  // Well-formed times validate clean.
  const f = base()
  f.departure_time = '06:25'
  f.arrival_time = '07:25'
  assert.deepEqual(validateFlight(f), [])
  // Not zero-padded / out of range: reported, not silently accepted.
  f.departure_time = '6:25'
  assert.ok(validateFlight(f).some((e) => e.includes('HH:MM')))
  f.departure_time = '25:00'
  assert.ok(validateFlight(f).some((e) => e.includes('HH:MM')))
})

test('parseDuration converts H:MM to exact minutes', () => {
  assert.equal(parseDuration('1:12'), 72)
  assert.equal(parseDuration('0:30'), 30)
  assert.equal(parseDuration('2:00'), 120)
  assert.equal(parseDuration('3:45'), 225)
  assert.equal(parseDuration(' 0:45 '), 45)
  assert.equal(parseDuration('1:5'), 65) // single-digit minutes ok
})

test('parseDuration rejects anything that is not a duration', () => {
  for (const s of ['', '1.5', 'abc', '1:60', '12:05:05', '-1:00', null, undefined]) {
    assert.equal(parseDuration(s), null, String(s))
  }
})

test('normalizeDuration canonicalises H:MM', () => {
  assert.equal(normalizeDuration('1:5'), '1:05')
  assert.equal(normalizeDuration('10:30'), '10:30')
  assert.equal(normalizeDuration('01:30'), '1:30') // hours unpadded
  assert.equal(normalizeDuration(' 1:12 '), '1:12')
  assert.equal(normalizeDuration(''), '')
  // Not a duration: trimmed but unchanged — validateFlight reports it.
  assert.equal(normalizeDuration('1.5'), '1.5')
  assert.equal(normalizeDuration('1:60'), '1:60')
})

test('formatDuration renders minutes as H:MM', () => {
  assert.equal(formatDuration(72), '1:12')
  assert.equal(formatDuration(5), '0:05')
  assert.equal(formatDuration(0), '0:00')
  assert.equal(formatDuration(1440), '24:00')
  // Round-trips through parseDuration.
  for (const m of [0, 1, 59, 60, 95, 1439]) {
    assert.equal(parseDuration(formatDuration(m)), m)
  }
})

test('durations render quoted (unquoted 1:12 is a YAML sexagesimal)', () => {
  const f = {
    date: '2025-03-14', departure: 'EGLF', arrival: 'EGLL',
    aircraft_type: 'C172', registration: 'G-ABCD', total: '1:12', pic: '1:12',
  }
  const md = renderFrontmatter(f)
  assert.ok(md.includes('total: "1:12"'), md)
  assert.ok(md.includes('pic: "1:12"'), md)
  assert.ok(!/^total: 1:12$/m.test(md), 'unquoted duration must not leak out')
  const f2 = mustParse(md)
  assert.equal(f2.total, '1:12')
  assert.equal(f2.pic, '1:12')
})

test('parseFlight normalises durations on read', () => {
  const md = `---
date: 2025-03-14
departure: EGLF
arrival: EGLL
aircraft_type: C172
registration: G-ABCD
total: "1:5"
---
`
  assert.equal(mustParse(md).total, '1:05')
})

test('render omits zero durations', () => {
  const f = {
    date: '2025-03-14', departure: 'EGLF', arrival: 'EGLL',
    aircraft_type: 'C172', registration: 'G-ABCD', total: '1:00',
    night: '0:00', pic: '',
  }
  const md = renderFrontmatter(f)
  assert.ok(!md.includes('night:'), 'zero night should be omitted')
  assert.ok(!md.includes('pic:'), 'empty pic should be omitted')
  assert.ok(md.includes('total: "1:00"'), md)
})

test('marshal round-trip', () => {
  const f = mustParse(validFlightMD)
  const data = renderFrontmatter(f)
  const f2 = mustParse(data, 'roundtrip.md')
  assert.equal(f2.total, f.total)
  assert.equal(f2.date, f.date)
  assert.equal(f2.notes, f.notes)
  assert.equal(f2.remarks, f.remarks)
})

test('render omits zero-valued optional fields, quotes date', () => {
  const f = {
    date: '2025-03-14', departure: 'EGLF', arrival: 'EGLL',
    aircraft_type: 'C172', registration: 'G-ABCD', total: '1:12',
  }
  const md = renderFrontmatter(f)
  assert.ok(md.startsWith('---\n'))
  assert.ok(md.endsWith('---\n'))
  assert.ok(md.includes('date: "2025-03-14"'), md)
  assert.ok(!md.includes('pic:'), 'zero pic should be omitted')
  assert.ok(!md.includes('notes:'), 'empty notes should be omitted')
})

test('flight filename', () => {
  const f = {
    date: '2025-03-14', aircraft_type: 'C172',
    registration: 'G-ABCD', departure: 'EGLF', arrival: 'EGLL',
  }
  assert.equal(flightFilename(f), '2025-03-14-c172-g-abcd-eglf-egll.md')
  assert.equal(flightPath(f), '2025/2025-03-14-c172-g-abcd-eglf-egll.md')
})

test('sortFlights newest first, same day ascending id', () => {
  const flights = [
    { id: 'old', date: '2024-01-01' },
    { id: 'new', date: '2025-06-01' },
    { id: 'mid', date: '2024-12-31' },
    { id: 'day2-2', date: '2024-05-05' },
    { id: 'day2-1', date: '2024-05-05' },
  ]
  const sorted = sortFlights(flights)
  assert.deepEqual(sorted.map((f) => f.id), ['new', 'mid', 'day2-1', 'day2-2', 'old'])
})

test('sortFlights does not mutate input', () => {
  const flights = [{ id: 'b', date: '2024-01-01' }, { id: 'a', date: '2025-01-01' }]
  sortFlights(flights)
  assert.deepEqual(flights.map((f) => f.id), ['b', 'a'])
})

test('render quotes free-text remarks and notes', () => {
  const f = {
    date: '2025-03-14', departure: 'EGLF', arrival: 'EGLL',
    aircraft_type: 'C172', registration: 'G-ABCD', total: '1:12',
    remarks: 'Circuit practice', notes: 'Passenger briefing',
  }
  const md = renderFrontmatter(f)
  assert.ok(md.includes('remarks: "Circuit practice"'), md)
  assert.ok(md.includes('notes: "Passenger briefing"'), md)
  // identifiers stay plain
  assert.ok(md.includes('departure: EGLF'), md)
})

test('free-text with special chars and newlines round-trips', () => {
  const f = {
    date: '2025-03-14', departure: 'EGLF', arrival: 'EGLL',
    aircraft_type: 'C172', registration: 'G-ABCD', total: '1:12',
    remarks: 'hold @PBS1, 01 GRASS; "brief"',
    notes: 'line1\nline2\ttabbed',
  }
  const md = renderFrontmatter(f)
  const f2 = mustParse(md)
  assert.equal(f2.remarks, f.remarks)
  assert.equal(f2.notes, f.notes)
})