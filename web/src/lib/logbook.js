// Logbook schema + frontmatter logic, ported from the (now-removed) Go
// `logbook` package. Pure ESM, no dependencies — runs in the browser
// (client-side variant) and under `node --test` alike.
//
// Durations are stored as quoted "H:MM" strings (exact integer minutes — no
// binary floating point). Pilot-function breakdown follows EASA AMC1 FCL.050.

const FRONTMATTER_DELIMITER = '---'
const MAX_FLIGHT_MINUTES = 24 * 60 // a single flight never exceeds 24 h

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const CLOCK_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/

// Field schema in declaration order (mirrors the Go Flight struct). `always`
// fields render even when empty; the rest use yaml omitempty semantics.
// type: 'date' | 'time' | 'str' | 'int' | 'duration'
// The schema, in render order. Exported for the sync engine, which compares
// flights field-by-field (sameFlight) to tell "the same flight" from "a
// different flight that happens to collide on path".
export const FIELDS = [
  { key: 'date', type: 'date', always: true },
  { key: 'departure', type: 'str', always: true },
  { key: 'arrival', type: 'str', always: true },
  { key: 'aircraft_type', type: 'str', always: true },
  { key: 'registration', type: 'str', always: true },
  { key: 'total', type: 'duration', always: true },
  { key: 'pic', type: 'duration' },
  { key: 'copilot', type: 'duration' },
  { key: 'dual', type: 'duration' },
  { key: 'fi', type: 'duration' },
  { key: 'night', type: 'duration' },
  { key: 'instrument_actual', type: 'duration' },
  { key: 'instrument_simulated', type: 'duration' },
  { key: 'remarks', type: 'str', freeText: true },
  { key: 'notes', type: 'str', freeText: true },
  { key: 'departure_time', type: 'time' },
  { key: 'arrival_time', type: 'time' },
  { key: 'takeoffs', type: 'int' },
  { key: 'landings', type: 'int' },
  { key: 'instructor', type: 'str' },
]

// ---- frontmatter split ------------------------------------------------------

// Split a markdown file at the --- delimiters into the YAML block and body.
// Throws on missing/unterminated frontmatter (matches Go splitFrontmatter).
export function splitFrontmatter(text) {
  const lines = text.split('\n')
  if (lines.length < 2 || lines[0].trim() !== FRONTMATTER_DELIMITER) {
    throw new Error('missing frontmatter (file must start with ---)')
  }
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === FRONTMATTER_DELIMITER) {
      return {
        yaml: lines.slice(1, i).join('\n'),
        body: lines.slice(i + 1).join('\n'),
      }
    }
  }
  throw new Error('unterminated frontmatter (missing closing ---)')
}

// Unescape a double-quoted YAML scalar (\n \t \r \" \\ etc.).
function unescapeDoubleQuoted(s) {
  return s.replace(/\\(.)/g, (_, c) => {
    switch (c) {
      case 'n': return '\n'
      case 't': return '\t'
      case 'r': return '\r'
      default: return c // covers \" and \\ and anything else literal
    }
  })
}

// Strip surrounding YAML quotes and unescape. Handles the plain/quoted scalars
// found in the logbook (dates & times quoted, identifiers plain, free text quoted).
function unquoteYaml(raw) {
  const s = raw.trim()
  if (s === '') return ''
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return unescapeDoubleQuoted(s.slice(1, -1))
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'")
  }
  return s
}

// Parse a flat `key: value` YAML block into a raw object (values as strings).
// The schema is flat, so a line-based scan is sufficient here.
function parseYamlBlock(yaml) {
  const out = {}
  for (const line of yaml.split('\n')) {
    if (line.trim() === '' || line.trim().startsWith('#')) continue
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/)
    if (m) out[m[1]] = unquoteYaml(m[2])
  }
  return out
}

// ---- parse -----------------------------------------------------------------

// Parse a flight markdown file into a Flight object. Lenient about values
// (no validation here — call validateFlight separately); throws only on
// structurally broken frontmatter. `path` is the repo-relative file path and
// supplies the derived ID (filename without extension).
export function parseFlight(text, path) {
  const { yaml } = splitFrontmatter(text)
  const raw = parseYamlBlock(yaml)
  const f = {}
  for (const field of FIELDS) {
    const v = raw[field.key] ?? ''
    if (field.type === 'int') f[field.key] = v === '' ? 0 : parseInt(v, 10)
    else if (field.type === 'duration') f[field.key] = normalizeDuration(v)
    else f[field.key] = v
  }
  f.id = path.split('/').pop().replace(/\.md$/, '')
  f.path = path
  return f
}

// ---- validate --------------------------------------------------------------

function formatYMD(d) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

// True when the date is more than one day ahead (mirrors Go's
// date.After(now.AddDate(0,0,1)) — logging tomorrow is allowed).
function isFutureDate(dateStr) {
  const cutoff = new Date()
  cutoff.setDate(cutoff.getDate() + 1)
  return dateStr > formatYMD(cutoff)
}

// Validate a flight, returning a list of human-readable problems (empty when
// valid). Mirrors Go Flight.Validate; messages are kept close to the original.
export function validateFlight(f) {
  const errs = []
  const add = (msg) => errs.push(msg)

  if (!f.date) {
    add('date is required')
  } else if (!DATE_RE.test(f.date)) {
    add(`invalid date "${f.date}" (want YYYY-MM-DD)`)
  } else if (isFutureDate(f.date)) {
    add('date is in the future')
  }

  const checkPlace = (name, v) => {
    if (!v) {
      add(`${name} is required`)
      return
    }
    if (v.length < 2 || v.length > 10) {
      add(`${name} "${v}" must be 2-10 characters`)
      return
    }
    if (v !== v.toUpperCase()) add(`${name} "${v}" should be uppercase (ICAO)`)
  }
  checkPlace('departure', f.departure)
  checkPlace('arrival', f.arrival)

  if (!f.aircraft_type) add('aircraft_type is required')
  if (!f.registration) add('registration is required')

  // Durations are "H:MM" strings; every numeric check parses them to exact
  // integer minutes — no rounding slack, the breakdown sum is exact. A value
  // that is not a duration is reported once, here, and skipped afterwards.
  // Non-negativity is structural: H:MM cannot express negative time.
  const durMin = (key) => {
    const v = f[key]
    if (v == null || v === '') return 0
    const m = parseDuration(v)
    if (m === null) {
      add(`${key} "${v}" must be H:MM (e.g. 1:12)`)
      return null
    }
    return m
  }

  const totalMin = durMin('total')
  if (totalMin !== null) {
    if (!(totalMin > 0)) add('total must be > 0')
    else if (totalMin > MAX_FLIGHT_MINUTES)
      add(`total "${f.total}" exceeds the ${MAX_FLIGHT_MINUTES / 60} h cap`)
  }

  const checkNotOverTotal = (name, vMin) => {
    if (totalMin > 0 && vMin > totalMin) {
      add(`${name} "${f[name]}" exceeds total "${f.total}"`)
    }
  }
  const picMin = durMin('pic')
  const copilotMin = durMin('copilot')
  const dualMin = durMin('dual')
  const fiMin = durMin('fi')
  if (picMin !== null) checkNotOverTotal('pic', picMin)
  if (copilotMin !== null) checkNotOverTotal('copilot', copilotMin)
  if (dualMin !== null) checkNotOverTotal('dual', dualMin)
  if (fiMin !== null) checkNotOverTotal('fi', fiMin)

  if (totalMin !== null && totalMin > 0 && [picMin, copilotMin, dualMin, fiMin].every((m) => m !== null)) {
    const sum = picMin + copilotMin + dualMin + fiMin
    if (sum > totalMin) {
      add(`pic+copilot+dual+fi "${formatDuration(sum)}" exceeds total "${f.total}"`)
    }
  }

  const nightMin = durMin('night')
  if (nightMin !== null) checkNotOverTotal('night', nightMin)
  const imActualMin = durMin('instrument_actual')
  if (imActualMin !== null) checkNotOverTotal('instrument_actual', imActualMin)
  const imSimMin = durMin('instrument_simulated')
  if (imSimMin !== null) checkNotOverTotal('instrument_simulated', imSimMin)

  // Departure/arrival times are mandatory (HH:MM, 24h zulu). Legacy files
  // without them still load — parseFlight does not validate — but additions
  // and imports are held to them.
  const checkRequiredClock = (name, v) => {
    if (v == null || v === '') {
      add(`${name} is required`)
      return
    }
    if (!CLOCK_RE.test(v)) add(`${name} "${v}" must be HH:MM (24h, zulu)`)
  }
  checkRequiredClock('departure_time', f.departure_time)
  checkRequiredClock('arrival_time', f.arrival_time)

  if (f.takeoffs < 0) add('takeoffs must not be negative')
  if (f.landings < 0) add('landings must not be negative')

  return errs
}

// ---- durations (H:MM) -------------------------------------------------------

const DURATION_RE = /^(\d{1,2}):(\d{1,2})$/

// Parse a duration in H:MM / HH:MM notation into total minutes — the unit
// every numeric check and running total is computed in (integer, exact).
// Single-digit minutes are tolerated: "1:5" is 1 h 5 min. Returns null when
// the value is not a duration ("1.5", "1:60", "" and friends are all
// invalid; empty means "no time" to the caller).
export function parseDuration(s) {
  const m = String(s ?? '').trim().match(DURATION_RE)
  if (!m) return null
  const min = Number(m[2])
  if (min > 59) return null
  return Number(m[1]) * 60 + min
}

// Canonical "H:MM" spelling of a duration string ("1:5" -> "1:05",
// "01:30" -> "1:30"). Input that is not a duration comes back trimmed but
// unchanged — parseFlight is lenient; validateFlight reports the problem.
export function normalizeDuration(s) {
  const t = String(s ?? '').trim()
  if (parseDuration(t) === null) return t
  const m = t.match(DURATION_RE)
  return `${Number(m[1])}:${m[2].padStart(2, '0')}`
}

// Total minutes -> "H:MM" (inverse of parseDuration; 135 -> "2:15").
export function formatDuration(minutes) {
  const m = Math.round(minutes)
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`
}

// ---- render ----------------------------------------------------------------

// Quote a string as a YAML double-quoted scalar, escaping \\, ", and control
// chars so multi-line free text round-trips.
function doubleQuote(s) {
  return (
    '"' +
    s
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t') +
    '"'
  )
}

// Whether a plain (unquoted) scalar would be ambiguous or invalid in YAML.
function needsQuoting(s) {
  if (s === '') return true
  if (DATE_RE.test(s) || CLOCK_RE.test(s)) return true // looks like date/time
  if (/^-?(\.?\d)/.test(s)) return true // looks like a number
  if (/^(true|false|null|~|yes|no|on|off)$/i.test(s)) return true
  if (/^\s|\s$/.test(s)) return true // leading/trailing space
  if (/^[-?:,\[\]{}#&*!|>'"%@`]/.test(s)) return true // leading indicator
  if (/[:#]/.test(s)) return true // inline comment / mapping separator
  return false
}

function renderValue(field, value) {
  switch (field.type) {
    case 'duration':
      // Quoted always: an unquoted 1:12 is a YAML 1.1 sexagesimal literal
      // that many parsers read as 72.
      return doubleQuote(String(value))
    case 'int':
      return String(value)
    case 'date':
    case 'time':
      return doubleQuote(String(value))
    default: {
      const s = String(value ?? '')
      // Free-text fields (remarks/notes) are always quoted, matching the
      // logbook's existing convention; other strings quote only when YAML needs it.
      if (field.freeText || needsQuoting(s)) return doubleQuote(s)
      return s
    }
  }
}

function isEmpty(field, value) {
  if (field.type === 'duration') {
    // Zero duration = omitted (omitempty semantics, as with the old decimal
    // format); a malformed value is not empty — it renders quoted and gets
    // reported by validateFlight.
    return value == null || value === '' || parseDuration(value) === 0
  }
  if (field.type === 'int') {
    return value == null || Number.isNaN(value) || value === 0
  }
  return value == null || value === ''
}

// Render a flight as markdown with YAML frontmatter (matches Go
// MarshalFrontmatter: `---\n<fields>---\n`, omitempty on optional fields).
export function renderFrontmatter(f) {
  const lines = [FRONTMATTER_DELIMITER]
  for (const field of FIELDS) {
    const value = f[field.key]
    if (!field.always && isEmpty(field, value)) continue
    lines.push(`${field.key}: ${renderValue(field, value)}`)
  }
  lines.push(FRONTMATTER_DELIMITER)
  return lines.join('\n') + '\n'
}

// Conventional filename: <date>-<type>-<registration>-<dep>-<arr>.md
function slug(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/ /g, '-')
    .replace(/[^a-z0-9-]/g, '')
}

export function flightFilename(f) {
  return `${f.date}-${slug(f.aircraft_type)}-${slug(f.registration)}-${slug(f.departure)}-${slug(f.arrival)}.md`
}

// Repo-relative path for a flight: <year>/<filename>.
export function flightPath(f) {
  return `${String(f.date).slice(0, 4)}/${flightFilename(f)}`
}

// ---- ordering --------------------------------------------------------------

// Newest first; same day keeps the original order via ascending ID (so a -2
// suffix sorts after the first leg). Returns a new array.
export function sortFlights(flights) {
  return [...flights].sort((a, b) => {
    if (a.date !== b.date) return a.date > b.date ? -1 : 1
    if (a.id < b.id) return -1
    if (a.id > b.id) return 1
    return 0
  })
}