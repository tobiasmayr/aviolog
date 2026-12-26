import { h } from 'preact'
import { useState, useEffect, useCallback, useRef } from 'preact/hooks'
import {
  listFlights,
  getFlight,
  addLocalFlight,
  removeStaleFlight,
  importFlights,
  buildExportZip,
  clearLocalStore,
  getActiveConnection,
  listProviders,
  getProviderLabel,
  getProviderCredentials,
  setProviderCredentials,
  selectProvider,
  disconnectProvider,
  clearConfig,
  isStale,
  readCachedFlights,
} from './api.js'
import { syncNow } from './lib/sync.js'
import { parseDuration, formatDuration, normalizeDuration } from './lib/logbook.js'
import { unzipStore } from './lib/zip.js'
import { SAMPLE_FLIGHTS } from './lib/samples.js'

// Build identifier injected at build time (the `define` in vite.config.js):
// the short git hash of the commit this bundle was built from. Compared
// against the id recorded in localStorage on load — when they differ, the
// service worker just delivered a new version (registerType: autoUpdate).
const BUILD_ID = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'unknown'
const BUILD_KEY = 'aviolog-build-id'

// ---- helpers ---------------------------------------------------------------

function useHashRoute() {
  const [route, setRoute] = useState(window.location.hash || '#/')
  useEffect(() => {
    const onChange = () => setRoute(window.location.hash || '#/')
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  return route
}

function useOnline() {
  const [online, setOnline] = useState(navigator.onLine)
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])
  return online
}

// Display helper: "H:MM" duration -> H:MM (logbook convention). Durations
// are stored as quoted "H:MM" strings; parse defensively so an odd value in
// the store shows as "–" rather than leaking through.
function fmtHM(x) {
  if (x == null || x === '') return '–'
  const m = parseDuration(x)
  return m === null ? '–' : formatDuration(m)
}

// ---- views -----------------------------------------------------------------

// Sync-state stripe on the left edge of a flight row (list cards and table
// rows alike). Precedence: conflict/stale (red) over pending (yellow) over
// recently synced (blue); no stripe when nothing applies.
//
//   conflict  re-pathed collision with a repo flight — kept locally, still
//             pending (set by mergeRepoIntoStore, cleared once pushed)
//   stale     no longer in the repo (deleted remotely) — kept on this device
//             (set on a complete pull; the record is never dropped here)
//   local     pending push — not yet synced
//   updatedAt synced within the last RECENT_SYNC_MS window. Stamped by the
//             push loop for flights pushed from here, and by the merge for
//             flights that arrive from the repo (new id, or a changed blob
//             SHA) — so pulled-in flights show the stripe too, while
//             unchanged records keep their original stamp.
const RECENT_SYNC_MS = 15 * 60 * 1000

function flightState(f) {
  if (f.conflict)
    return {
      cls: 'state-conflict',
      label: 'Sync conflict',
      title:
        'Sync conflict: a different flight in your repo uses this flight’s identity — kept locally, syncs under a new path',
    }
  if (f.stale)
    return {
      cls: 'state-stale',
      label: 'Not in your repo',
      title: 'No longer in your repo (deleted remotely) — kept on this device',
    }
  if (f.local)
    return {
      cls: 'state-pending',
      label: 'Not yet synced',
      title: 'Not yet synced — waiting to push to your repo',
    }
  if (f.updatedAt && Date.now() - f.updatedAt <= RECENT_SYNC_MS)
    return { cls: 'state-synced', label: 'Synced recently', title: 'Synced recently' }
  return null
}

// One flight's two-line row, shared by the clickable list and the read-only
// sample preview on the connect screen.
function FlightRow({ f }) {
  return (
    <>
      <div class="flight-row-main">
        <span class="flight-date">{f.date}</span>
        <span class="flight-route">
          {f.departure} → {f.arrival}
        </span>
        <span class="flight-hours">{fmtHM(f.total)}</span>
      </div>
      <div class="flight-row-sub">
        <span>
          {f.aircraft_type} {f.registration}
        </span>
        {parseDuration(f.night) > 0 && <span class="badge">night {fmtHM(f.night)}</span>}
        {parseDuration(f.pic) > 0 && <span class="badge">PIC</span>}
        {f.departure !== f.arrival && <span class="badge badge-xc">XC</span>}
      </div>
    </>
  )
}

// readOnly renders the rows without navigation (used for the cached logbook
// on the connect screen, where a detail fetch would 401 anyway).
function FlightList({ flights, readOnly = false }) {
  return (
    <div class="summary-wrap">
      {flights.length === 0 && <p class="empty">No flights found.</p>}
      <ul class="flight-list">
        {flights.map((f) => {
          const state = flightState(f)
          const cls = state ? ` ${state.cls}` : ''
          return (
            <li key={f.id}>
              {readOnly ? (
                <div class={`flight-row-static${cls}`} title={state?.title}>
                  <FlightRow f={f} />
                </div>
              ) : (
                <a href={`#/flight/${f.id}`} class={cls.trim() || undefined} title={state?.title}>
                  <FlightRow f={f} />
                </a>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

// Classic paper-logbook table view: one row per flight, many columns,
// alternating grey/white stripes. Wide screens only (by default).
function FlightTable({ flights, readOnly = false }) {
  const cell = (x) => (x ? fmtHM(x) : '')
  // Columns whose values are empty for every flight shown are hidden.
  const cols = [
    { h: 'Date', get: (f) => f.date },
    { h: 'Dep', get: (f) => f.departure },
    { h: 'T', get: (f) => f.departure_time },
    { h: 'Arr', get: (f) => f.arrival },
    { h: 'T', get: (f) => f.arrival_time },
    { h: 'Aircraft', get: (f) => f.aircraft_type },
    { h: 'Reg', get: (f) => f.registration },
    { h: 'Total', get: (f) => f.total, num: true, strong: true },
    { h: 'PIC', get: (f) => f.pic, num: true, picName: true },
    { h: 'CP', get: (f) => f.copilot, num: true },
    { h: 'Dual', get: (f) => f.dual, num: true },
    { h: 'FI', get: (f) => f.fi, num: true },
    { h: 'Night', get: (f) => f.night, num: true },
    { h: 'IM', num: true, get: (f) => {
        const m = (parseDuration(f.instrument_actual) || 0) + (parseDuration(f.instrument_simulated) || 0)
        return m > 0 ? formatDuration(m) : ''
      } },
    { h: 'T/O', get: (f) => f.takeoffs, count: true },
    { h: 'LND', get: (f) => f.landings, count: true },
    { h: 'Remarks', get: (f) => f.remarks },
    { h: 'Notes', get: (f) => f.notes },
  ].filter((c) => flights.some((f) => (c.picName ? (f.pic || f.instructor) : c.get(f))))

  const cellFor = (c, f) => {
    if (c.count) return c.get(f) || ''
    // PIC column: show the time for PIC flights, else the PIC's name
    // (the instructor) for dual flights.
    if (c.picName) return f.pic ? cell(f.pic) : (f.instructor || '')
    return c.num ? cell(c.get(f)) : c.get(f) || ''
  }

  return (
    <div class="summary-wrap">
      <table class="detail flight-table">
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c.h} class={c.num || c.count ? 'num' : ''}>{c.h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {flights.map((f) => {
            const xc = f.departure !== f.arrival
            const state = flightState(f)
            return (
              <tr
                key={f.id}
                class={`flight-row${state ? ' ' + state.cls : ''}`}
                title={state?.title}
                onClick={readOnly ? undefined : () => (window.location.hash = `#/flight/${f.id}`)}
              >
                {cols.map((c) => (
                  <td
                    key={c.h}
                    class={[
                      c.num || c.count ? 'num' : '',
                      c.strong ? 'strong' : '',
                      c.h === 'Remarks' ? 'remarks' : '',
                      c.h === 'Notes' ? 'notes-cell' : '',
                      ((c.h === 'Dep' || c.h === 'Arr') && xc) ? 'strong' : '',
                    ].filter(Boolean).join(' ')}
                    title={c.h === 'Remarks' || c.h === 'Notes' ? cellFor(c, f) : undefined}
                  >
                    {cellFor(c, f)}
                  </td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

// samples: optional sample flights (demo mode). When provided, a matching
// id resolves locally from the samples without any network call, so sample
// rows are browsable before a repo is connected. onRemoved: called after a
// stale flight is removed from the device (App reloads the list).
function FlightDetail({ id, samples, onRemoved }) {
  const [flight, setFlight] = useState(null)
  const [error, setError] = useState(null)
  const [removing, setRemoving] = useState(false)
  const [removeError, setRemoveError] = useState(null)

  useEffect(() => {
    const sample = samples && samples.find((f) => f.id === id)
    if (sample) {
      setFlight(sample)
      setError(null)
      return
    }
    if (samples) {
      // Demo mode, id not among the samples: don't touch the network (there
      // is no repo connected anyway) — report it like a real miss.
      setFlight(null)
      setError(`flight ${id} not found`)
      return
    }
    setFlight(null)
    setError(null)
    getFlight(id)
      .then(setFlight)
      .catch((e) => setError(e.message))
  }, [id, samples])

  if (error) return <p class="error">{error}</p>
  if (!flight) return <p class="loading">Loading…</p>

  // Rows with no value (undefined/null/'' or 0 hours) are hidden; total and
  // the always-present basics are never dropped.
  const rows = [
    ['Date', flight.date],
    ['Departure', flight.departure],
    ['Arrival', flight.arrival],
    ['Aircraft', `${flight.aircraft_type} ${flight.registration}`],
    ['Total', `${fmtHM(flight.total)}`],
    ['PIC', fmtHM(flight.pic)],
    ['Co-pilot', fmtHM(flight.copilot)],
    ['Dual', fmtHM(flight.dual)],
    ['FI', fmtHM(flight.fi)],
    ['Night', fmtHM(flight.night)],
    ['Instrument (actual)', fmtHM(flight.instrument_actual)],
    ['Instrument (simulated)', fmtHM(flight.instrument_simulated)],
    ['Takeoffs', flight.takeoffs],
    ['Landings', flight.landings],
    ['Departure time', flight.departure_time],
    ['Arrival time', flight.arrival_time],
    ['Instructor', flight.instructor],
  // A zero duration ("0:00") is hidden like the old decimal 0 was.
  ].filter(([k, v]) => k === 'Total' || (v !== undefined && v !== null && v !== '' && v !== 0 && v !== '–' && parseDuration(v) !== 0))

  const fromSamples = !!(samples && flight && samples.some((f) => f.id === flight.id))
  const state = flightState(flight)

  return (
    <div>
      <a class="back" href="#/">← All flights</a>
      <h2>
        {flight.departure} → {flight.arrival}
      </h2>
      {state && (
        <div class={`flight-state-banner ${state.cls}`} title={state.title}>
          {state.label}
        </div>
      )}
      {flight.stale && !flight.local && (
        // Stale flight (gone from the repo on a complete pull — sync flags,
        // never deletes): offer the user's way out, a confirmed local-only
        // removal. See removeStaleFlight in api.js and the README's Sync
        // section for the resolution.
        <div class="stale-actions">
          <p class="muted">
            This flight is no longer in your repo — it was deleted there, or
            the repo moved to an older history. It stays on this device (and
            in exports) until you remove it; removing it does not change
            your repo.
          </p>
          {removeError && <p class="error">{removeError}</p>}
          <button
            type="button"
            class="danger"
            disabled={removing}
            onClick={async () => {
              if (
                !window.confirm(
                  `Remove ${flight.date} ${flight.departure}→${flight.arrival} from this device? It is no longer in your repo — removing it does not change your repo.`,
                )
              )
                return
              setRemoving(true)
              setRemoveError(null)
              try {
                await removeStaleFlight(flight.id)
                onRemoved?.()
                window.location.hash = '#/'
              } catch (e) {
                setRemoveError(e.message)
              } finally {
                setRemoving(false)
              }
            }}
          >
            {removing ? 'Removing…' : 'Remove from this device'}
          </button>
        </div>
      )}
      {fromSamples && (
        <p class="muted">Sample flight — demo data, not from your logbook.</p>
      )}
      <table class="detail">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <th>{k}</th>
              <td>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {flight.remarks && <p class="remarks">{flight.remarks}</p>}
      {flight.notes && (
        <p class="notes">
          <span class="notes-label">Notes (private)</span>
          {flight.notes}
        </p>
      )}
    </div>
  )
}

function Summary({ flights, demo }) {
  const byType = {}
  for (const f of flights) {
    const t = (byType[f.aircraft_type] ??= {
      count: 0,
      total: 0,
      pic: 0,
      copilot: 0,
      dual: 0,
      fi: 0,
      night: 0,
      im: 0,
      ims: 0,
      landings: 0,
    })
    // Durations sum as exact integer minutes ("H:MM" -> minutes).
    t.count++
    t.total += parseDuration(f.total) || 0
    t.pic += parseDuration(f.pic) || 0
    t.copilot += parseDuration(f.copilot) || 0
    t.dual += parseDuration(f.dual) || 0
    t.fi += parseDuration(f.fi) || 0
    t.night += parseDuration(f.night) || 0
    t.im += parseDuration(f.instrument_actual) || 0
    t.ims += parseDuration(f.instrument_simulated) || 0
    t.landings += f.landings || 0
  }
  // Totals across all types, for the footer row.
  const grand = { count: 0, total: 0, pic: 0, copilot: 0, dual: 0, fi: 0, night: 0, im: 0, ims: 0, landings: 0 }
  for (const t of Object.values(byType)) {
    grand.count += t.count
    grand.total += t.total
    grand.pic += t.pic
    grand.copilot += t.copilot
    grand.dual += t.dual
    grand.fi += t.fi
    grand.night += t.night
    grand.im += t.im
    grand.ims += t.ims
    grand.landings += t.landings
  }
  const types = Object.keys(byType).sort()

  return (
    <div class="summary-view">
      <h2>Summary by aircraft type</h2>
      <p class="muted">
        {flights.length} flights · logbook totals per AMC1 FCL.050 summary
      </p>
      {demo && (
        <p class="muted">Demo data — sample flights, not from your logbook.</p>
      )}
      <div class="summary-wrap">
        <table class="detail summary-table">
          <thead>
            <tr>
              <th class="sticky-col">Type</th>
              <th>Flights</th>
              <th>Total</th>
              <th>PIC</th>
              <th>CP</th>
              <th>Dual</th>
              <th>FI</th>
              <th>Night</th>
              <th>IM</th>
              <th>LND</th>
            </tr>
        </thead>
        <tbody>
            {types.map((t) => {
              const s = byType[t]
              return (
                <tr key={t}>
                  <th class="sticky-col">{t}</th>
                  <td>{s.count}</td>
                  <td>{formatDuration(s.total)}</td>
                  <td>{formatDuration(s.pic)}</td>
                  <td>{formatDuration(s.copilot)}</td>
                  <td>{formatDuration(s.dual)}</td>
                  <td>{formatDuration(s.fi)}</td>
                  <td>{formatDuration(s.night)}</td>
                  <td>{formatDuration(s.im)}</td>
                  <td>{s.landings || ''}</td>
                </tr>
              )
            })}
            <tr class="total-row">
              <th class="sticky-col">Total</th>
              <td>{grand.count}</td>
              <td>{formatDuration(grand.total)}</td>
              <td>{formatDuration(grand.pic)}</td>
              <td>{formatDuration(grand.copilot)}</td>
              <td>{formatDuration(grand.dual)}</td>
              <td>{formatDuration(grand.fi)}</td>
              <td>{formatDuration(grand.night)}</td>
              <td>{formatDuration(grand.im)}</td>
              <td>{grand.landings || ''}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ---- local data: export / import (zip or loose markdown files) --------------

// Download the whole logbook as one zip (one markdown file per flight).
async function downloadLogbookZip() {
  const bytes = await buildExportZip()
  const blob = new Blob([bytes], { type: 'application/zip' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `aviolog-${new Date().toISOString().slice(0, 10)}.zip`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// Read picked files into [{ name, text }] for importFlights(): zip entries
// keep their in-zip paths, loose .md files use their file names. Returns how
// many files were skipped because they are not .md/.zip (or unreadable).
async function readImportFiles(fileList) {
  const files = []
  let skipped = 0
  for (const file of fileList) {
    if (/\.zip$/i.test(file.name)) {
      let entries
      try {
        entries = unzipStore(new Uint8Array(await file.arrayBuffer()))
      } catch {
        skipped++
        continue
      }
      for (const entry of entries) {
        if (entry.name.endsWith('/') || !/\.md$/i.test(entry.name)) continue
        files.push({ name: entry.name, text: new TextDecoder().decode(entry.data) })
      }
    } else if (/\.md$/i.test(file.name)) {
      files.push({ name: file.name, text: await file.text() })
    } else {
      skipped++
    }
  }
  return { files, skipped }
}

// Thin strip under the header (phase 1b): visible only when the sync engine
// has something to report — pending pushes or a failed sync. Nothing pending
// and no error means nothing to show: synced is the quiet state.
function SyncBar({ state, online, onSync }) {
  if (!state) return null
  const busy = state.phase === 'syncing'
  return (
    <div class="sync-bar" role="status">
      {state.phase === 'error' ? (
        <span class="sync-error">Sync failed: {state.message}</span>
      ) : busy ? (
        <span>Syncing…</span>
      ) : (
        <span>
          {state.n} flight{state.n === 1 ? '' : 's'} to sync
          {online ? '' : ' (offline)'}
        </span>
      )}
      {!busy && (
        <button type="button" onClick={onSync} disabled={!online}>
          {state.phase === 'error' ? 'Retry' : 'Sync now'}
        </button>
      )}
    </div>
  )
}

// Local-only mode's data panel: export/import, connect a provider later,
// erase (confirmed — the only destructive action in the app).
function LocalPanel({ onConnect, onErase }) {
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)

  const doExport = async () => {
    setBusy(true)
    setStatus(null)
    try {
      await downloadLogbookZip()
      setStatus('Export ready — check your downloads.')
    } catch (e) {
      setStatus(e.message)
    } finally {
      setBusy(false)
    }
  }

  const onPick = async (e) => {
    const picked = Array.from(e.target.files || [])
    e.target.value = '' // allow re-picking the same file
    if (!picked.length) return
    setBusy(true)
    setStatus(null)
    try {
      const { files, skipped } = await readImportFiles(picked)
      if (!files.length) {
        setStatus(
          skipped
            ? `Nothing to import (${skipped} unsupported file(s)).`
            : 'Nothing to import.',
        )
        return
      }
      const res = await importFlights(files)
      const bits = [`${res.imported} imported`, `${res.skipped} already present`]
      if (skipped) bits.push(`${skipped} unsupported file(s) skipped`)
      if (res.errors.length) bits.push(`${res.errors.length} with problems`)
      setStatus(bits.join(', ') + '.')
    } catch (err) {
      setStatus(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section class="add-form repo-panel">
      <h2>This device</h2>
      <p class="muted">
        Flights are stored only on this device — no provider connected. Export
        a backup now and then: browser data can be cleared.
      </p>
      {status && <p class="muted">{status}</p>}
      <div class="row">
        <button type="button" onClick={doExport} disabled={busy}>
          Export .zip
        </button>
        <label class="file-btn">
          Import .md / .zip
          <input type="file" accept=".md,.zip" multiple onChange={onPick} />
        </label>
      </div>
      <button type="button" class="ghost" onClick={onConnect}>
        Connect a provider (backup &amp; sync)
      </button>
      <button type="button" class="danger" onClick={onErase}>
        Erase local data…
      </button>
    </section>
  )
}

// Connection settings shown under the summary table: which provider the
// logbook comes from, a field to swap the token, export, and disconnect
// (drops the active provider's credentials — never the local data).
function RepoPanel({ onUpdated, onDisconnect }) {
  const conn = getActiveConnection()
  const [pat, setPat] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [updated, setUpdated] = useState(false)
  const [exportMsg, setExportMsg] = useState(null)

  const doExport = async () => {
    setExportMsg(null)
    try {
      await downloadLogbookZip()
      setExportMsg('Export ready — check your downloads.')
    } catch (e) {
      setExportMsg(e.message)
    }
  }

  const submit = async (e) => {
    e.preventDefault()
    const next = pat.trim()
    if (!next || busy) return
    setBusy(true)
    setError(null)
    setUpdated(false)
    // Swap the token and validate it by loading the logbook. It is only
    // kept if it works: an auth error puts the previous token back.
    const prev = getProviderCredentials(conn.id)
    setProviderCredentials(conn.id, { ...prev, pat: next })
    try {
      await listFlights()
      setPat('')
      setUpdated(true)
      onUpdated()
    } catch (err) {
      setProviderCredentials(conn.id, prev)
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  if (!conn) return null

  return (
    <form class="add-form repo-panel" onSubmit={submit}>
      <h2>Connection</h2>
      <p class="muted">
        {conn.provider.label} · repo <code>{conn.config.repo || '—'}</code> ·
        token stored only in this browser
      </p>
      {exportMsg && <p class="muted">{exportMsg}</p>}
      {error && <p class="error">{error}</p>}
      {updated && !error && <p class="muted">Token updated.</p>}
      <label>
        Replace token
        <input
          type="password"
          value={pat}
          onInput={(e) => setPat(e.target.value)}
          placeholder="github_pat_…"
          autocomplete="off"
        />
      </label>
      <button type="button" class="ghost" onClick={doExport}>
        Export .zip
      </button>
      <div class="row">
        <button type="submit" disabled={busy || !pat.trim()}>
          {busy ? 'Updating…' : 'Update token'}
        </button>
        <button type="button" class="danger" onClick={onDisconnect}>
          Disconnect
        </button>
      </div>
    </form>
  )
}

const emptyForm = {
  date: new Date().toISOString().slice(0, 10),
  departure: '',
  arrival: '',
  departure_time: '',
  arrival_time: '',
  aircraft_type: '',
  registration: '',
  pic: '',
  copilot: '',
  dual: '',
  fi: '',
  night: '',
  instrument_actual: '',
  instrument_simulated: '',
  remarks: '',
  notes: '',
}

// Duration fields: entered and stored as H:MM (the schema format).
// `label` is used in parse-error messages.
const DURATION_FIELDS = [
  ['pic', 'PIC'],
  ['copilot', 'Co-pilot'],
  ['dual', 'Dual'],
  ['fi', 'FI'],
  ['night', 'Night'],
  ['instrument_actual', 'IM actual'],
  ['instrument_simulated', 'IM simulated'],
]

// "6:25" -> "06:25" (zero-pad so the clock validation accepts it); anything
// that doesn't look like a clock passes through and gets reported.
function padClock(s) {
  const m = s.match(/^(\d{1,2}):(\d{1,2})$/)
  return m ? `${m[1].padStart(2, '0')}:${m[2].padStart(2, '0')}` : s
}

// Normalise a loosely typed time when the field loses focus: insert/pad the
// colon so "625" -> "06:25" (clock, padHours) or "6:25" (duration), and
// "1:5" -> "1:05". Anything else is left for validation to report.
function normalizeTime(s, padHours) {
  const t = s.trim()
  if (!t) return s
  let h
  let min
  const colon = t.match(/^(\d{1,2}):(\d{1,2})$/)
  if (colon) {
    h = colon[1]
    min = colon[2]
  } else {
    const digits = t.match(/^(\d{1,4})$/)
    if (!digits) return s
    const d = digits[1]
    min = d.length > 2 ? d.slice(-2) : d.padStart(2, '0')
    h = d.length > 2 ? d.slice(0, -2) : ''
  }
  if (padHours) h = h.padStart(2, '0')
  return `${h || '0'}:${min.padStart(2, '0')}`
}

function AddFlight({ onSaved, local }) {
  const [form, setForm] = useState(emptyForm)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const online = useOnline()

  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value })
  // Airports are forced to upper case as you type (ICAO); submit upper-cases
  // them again so a paste can never sneak through lower-case.
  const setUpper = (key) => (e) =>
    setForm({ ...form, [key]: e.target.value.toUpperCase() })
  // On blur, normalise loosely typed times to canonical H:MM / HH:MM
  // ("625" -> "06:25", "1:5" -> "1:05"); submit normalises again as a fallback.
  const setNormalized = (key, padHours) => (e) =>
    setForm({ ...form, [key]: normalizeTime(e.target.value, padHours) })

  // The total is computed, never entered — the schema's breakdown identity,
  // total = pic + copilot + dual + fi, summed as exact integer minutes.
  // Invalid durations read as 0 for the live display; submit refuses them.
  const durMin = (key) => {
    const v = form[key].trim()
    return v === '' ? 0 : parseDuration(v) ?? 0
  }
  const total = formatDuration(durMin('pic') + durMin('copilot') + durMin('dual') + durMin('fi'))

  const submit = async (e) => {
    e.preventDefault()
    setError(null)
    for (const [key, label] of DURATION_FIELDS) {
      const v = form[key].trim()
      if (v !== '' && parseDuration(v) === null) {
        setError(`${label} must be H:MM (e.g. 1:12)`)
        return
      }
    }
    setBusy(true)
    const dur = (key) => {
      const v = form[key].trim()
      return v === '' ? '' : normalizeDuration(v)
    }
    const flight = {
      date: form.date,
      departure: form.departure.trim().toUpperCase(),
      arrival: form.arrival.trim().toUpperCase(),
      aircraft_type: form.aircraft_type.trim().toUpperCase(),
      registration: form.registration.trim().toUpperCase(),
      total,
      pic: dur('pic'),
      copilot: dur('copilot'),
      dual: dur('dual'),
      fi: dur('fi'),
      night: dur('night'),
      instrument_actual: dur('instrument_actual'),
      instrument_simulated: dur('instrument_simulated'),
      departure_time: padClock(form.departure_time.trim()),
      arrival_time: padClock(form.arrival_time.trim()),
      remarks: form.remarks.trim(),
      notes: form.notes.trim(),
    }
    try {
      // Always local-first: the record lands in the working store and the
      // sync engine pushes it to the repo — immediately when online,
      // otherwise it stays pending and syncs later. The form never writes
      // to the repo directly.
      await addLocalFlight(flight)
      onSaved()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const field = (label, key, props = {}) => (
    <label>
      {label}
      <input value={form[key]} onInput={set(key)} {...props} />
    </label>
  )

  const durationField = (label, key) =>
    field(label, key, {
      placeholder: 'H:MM',
      onBlur: setNormalized(key, false),
    })

  return (
    <form class="add-form" onSubmit={submit}>
      <h2>Add flight</h2>
      {local ? (
        <p class="offline-note">
          Stored on this device only — export a backup now and then, or connect
          a provider later to sync.
        </p>
      ) : (
        !online && (
          <p class="offline-note">
            Offline — saved on this device; it syncs to your repo when
            you're back online.
          </p>
        )
      )}
      {error && <p class="error">{error}</p>}

      {field('Date', 'date', { type: 'date', required: true })}
      <div class="row">
        {field('Departure', 'departure', {
          required: true,
          placeholder: 'EGLF',
          maxlength: 10,
          onInput: setUpper('departure'),
        })}
        {field('Arrival', 'arrival', {
          required: true,
          placeholder: 'EGLL',
          maxlength: 10,
          onInput: setUpper('arrival'),
        })}
      </div>
      <div class="row">
        {field('Departure time (zulu)', 'departure_time', {
          required: true,
          placeholder: '06:25',
          onBlur: setNormalized('departure_time', true),
        })}
        {field('Arrival time (zulu)', 'arrival_time', {
          required: true,
          placeholder: '07:25',
          onBlur: setNormalized('arrival_time', true),
        })}
      </div>
      <div class="row">
        {field('Aircraft type', 'aircraft_type', {
          required: true,
          placeholder: 'C172',
          onInput: setUpper('aircraft_type'),
        })}
        {field('Registration', 'registration', {
          required: true,
          placeholder: 'G-ABCD',
          maxlength: 10,
          onInput: setUpper('registration'),
        })}
      </div>
      <div class="row">
        {durationField('PIC (h)', 'pic')}
        {durationField('Co-pilot (h)', 'copilot')}
      </div>
      <div class="row">
        {durationField('Dual (h)', 'dual')}
        {durationField('FI (h)', 'fi')}
      </div>
      <p class="computed-total">
        Total <strong>{total}</strong>
        <span class="muted"> — computed from PIC + co-pilot + dual + FI</span>
      </p>
      <div class="row">
        {durationField('Night (h)', 'night')}
        {durationField('IM actual (h)', 'instrument_actual')}
      </div>
      {durationField('IM simulated (h)', 'instrument_simulated')}
      <label>
        Remarks
        <textarea value={form.remarks} onInput={set('remarks')} rows="3" />
      </label>
      <label>
        Notes (private)
        <textarea value={form.notes} onInput={set('notes')} rows="3" />
      </label>

      <button type="submit" disabled={busy}>
        {busy ? 'Saving…' : 'Save flight'}
      </button>
    </form>
  )
}

// Connect screen with provider selection: which backend to use (exactly one
// provider is active at a time — selecting another switches away from the
// current one, whose credentials stay stored and selectable), then that
// provider's credentials. GitHub's fields are the only set so far; later
// providers (issues #5–#8) add their own branch here and register in
// lib/storage.js — the config layer needs no changes.
function ConnectProvider({ onDone, onCancel }) {
  const ids = listProviders()
  const [providerId, setProviderId] = useState(ids[0] ?? '')
  const [pat, setPat] = useState('')
  const [repo, setRepo] = useState('')
  const [showPat, setShowPat] = useState(false)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      setProviderCredentials(providerId, { pat: pat.trim(), repo: repo.trim() })
      selectProvider(providerId) // the one active provider
      await listFlights() // validate the credentials by loading the logbook
      onDone()
    } catch (err) {
      // Drop the failed provider's credentials. Other stored providers stay
      // stored and selectable; nothing takes over silently.
      disconnectProvider(providerId)
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const github = providerId === 'github'

  return (
    <form class="add-form" onSubmit={submit}>
      <h2>Connect a provider</h2>
      <label>
        Provider
        <select value={providerId} onInput={(e) => setProviderId(e.target.value)}>
          {ids.map((id) => (
            <option key={id} value={id}>
              {getProviderLabel(id)}
            </option>
          ))}
        </select>
      </label>
      {github && (
        <>
          <p class="muted">
            Serverless logbook — this app talks to GitHub directly, no backend. Paste a
            fine-grained PAT scoped to your logbook repo (Contents: Read &amp; write)
            and the repo as <code>owner/repo</code>. Stored only in this browser.
          </p>
          <label>
            Fine-grained PAT
            <input
              type={showPat ? 'text' : 'password'}
              value={pat}
              onInput={(e) => setPat(e.target.value)}
              placeholder="github_pat_…"
              autocomplete="off"
              autofocus
            />
          </label>
          <label class="check">
            <input type="checkbox" checked={showPat} onInput={(e) => setShowPat(e.target.checked)} />{' '}
            show token
          </label>
          <label>
            Logbook repo
            <input
              type="text"
              value={repo}
              onInput={(e) => setRepo(e.target.value)}
              placeholder="owner/my-flight-log"
              autocomplete="off"
            />
          </label>
        </>
      )}
      {error && <p class="error">{error}</p>}
      <div class="row">
        <button
          type="submit"
          disabled={busy || (github && (!pat.trim() || !repo.trim()))}
        >
          {busy ? 'Connecting…' : 'Connect'}
        </button>
        {onCancel && (
          <button type="button" class="ghost" onClick={onCancel}>
            Back
          </button>
        )}
      </div>
    </form>
  )
}

// ---- app -------------------------------------------------------------------

export function App() {
  const route = useHashRoute()
  const online = useOnline()
  const [flights, setFlights] = useState(null)
  const [error, setError] = useState(null)
  const [query, setQuery] = useState('')
  const [needsLogin, setNeedsLogin] = useState(false)
  // True when the list was served from the persisted offline copy.
  const [stale, setStale] = useState(false)
  // Local-only mode: opted in from the connect screen ("use on this device").
  const [localFlag, setLocalFlag] = useState(
    () => localStorage.getItem('aviolog-local') === '1',
  )
  // Connect screen opened from local-only mode (connect a provider later).
  const [showConnect, setShowConnect] = useState(false)
  // Sync engine state (phase 1b): null = synced/quiet; otherwise
  // { phase: 'syncing' | 'pending' | 'error', n?, message? }. The strip
  // under the header only appears when there is something to report.
  const [syncState, setSyncState] = useState(null)
  // Table view: default on wide screens, cards on small; user toggle wins
  // (persisted in localStorage).
  const [tableMode, setTableMode] = useState(() => {
    const saved = localStorage.getItem('aviolog-table')
    if (saved !== null) return saved === '1'
    return window.matchMedia('(min-width: 1024px)').matches
  })
  const toggleTable = () =>
    setTableMode((v) => {
      localStorage.setItem('aviolog-table', v ? '0' : '1')
      return !v
    })

  // "New version" toast: when this load runs a different build than the one
  // recorded locally, the app was just reloaded onto a new version — confirm
  // it briefly. A missing record (first run on this device) counts as a
  // change too, so builds from before this feature existed get notified on
  // their first update as well.
  const [buildToast, setBuildToast] = useState(false)
  useEffect(() => {
    let prev
    try {
      prev = localStorage.getItem(BUILD_KEY)
      localStorage.setItem(BUILD_KEY, BUILD_ID)
    } catch {
      return // storage unavailable: nothing to compare against
    }
    if (prev === BUILD_ID) return
    setBuildToast(true)
    const t = setTimeout(() => setBuildToast(false), 4000)
    return () => clearTimeout(t)
  }, [])

  // Sync engine (phase 1b): push locally-created records to the configured
  // provider. No-op without pending records — listFlights() already keeps
  // the store pulled — and offline it just reports the pending count until
  // the connection is back.
  const runSync = useCallback(async () => {
    const conn = getActiveConnection()
    // The sync engine is the git compare-and-swap engine (GitHub for now);
    // other providers bring their own conflict model (issues #5–#8).
    if (!conn || conn.id !== 'github') return
    const { pat, repo } = conn.config
    if (!pat || !repo) return
    const cached = await readCachedFlights().catch(() => null)
    const pendingN = (cached || []).filter((f) => f.local).length
    if (!pendingN) {
      setSyncState(null)
      return
    }
    if (!navigator.onLine) {
      setSyncState({ phase: 'pending', n: pendingN })
      return
    }
    setSyncState({ phase: 'syncing' })
    try {
      const res = await syncNow({ pat, repo })
      if (res.error) setSyncState({ phase: 'error', message: res.error })
      else if (res.pending > 0) setSyncState({ phase: 'pending', n: res.pending })
      else setSyncState(null)
      // Repaint from the store: pushed records are no longer pending.
      const fs = await readCachedFlights().catch(() => null)
      if (fs) setFlights(fs)
    } catch (e) {
      setSyncState({ phase: 'error', message: e.message })
    }
  }, [])

  const load = useCallback(() => {
    const conn = getActiveConnection()
    const localOnly =
      !conn && localStorage.getItem('aviolog-local') === '1'
    if (localOnly) {
      // Local-only mode: the working store is the logbook — no repo calls.
      setNeedsLogin(false)
      setError(null)
      setStale(false)
      readCachedFlights()
        .then((fs) => setFlights(fs || []))
        .catch((e) => setError(e.message))
      return
    }
    // Stale-while-revalidate: paint the store's copy immediately (flagged
    // stale) and refresh from the provider in the background. The refresh
    // skips files whose change token has not changed, so an unchanged
    // logbook costs a single tree request.
    readCachedFlights()
      .then((cached) => {
        if (cached && cached.length) {
          setFlights(cached)
          setStale(true)
          setError(null)
        }
      })
      .catch(() => {})
    listFlights()
      .then((fs) => {
        setFlights(fs)
        setError(null)
        setNeedsLogin(false)
        setStale(isStale())
        runSync() // fire-and-forget: push anything pending (no-op if none)
      })
      .catch((e) => {
        setStale(false)
        if (e.status === 401) setNeedsLogin(true)
        else setError(e.message)
      })
  }, [runSync])

  useEffect(load, [load])

  // Re-sync when the connection comes back: flights queued while offline
  // push themselves once online (no-op when nothing is pending). Gated to the
  // actual offline→online transition so it doesn't double up with load()'s
  // own sync on mount.
  const wasOnline = useRef(online)
  useEffect(() => {
    if (online && !wasOnline.current) runSync()
    wasOnline.current = online
  }, [online, runSync])

  // Disconnect drops the active provider's credentials — the working store
  // stays, and any other stored provider stays stored and selectable: local-
  // only users land back in local mode, everyone else sees the connect screen
  // with the cached flights read-only.
  const disconnect = () => {
    const conn = getActiveConnection()
    if (conn) disconnectProvider(conn.id)
    setError(null)
    setQuery('')
    setStale(false)
    if (localStorage.getItem('aviolog-local') === '1') {
      load()
    } else {
      setNeedsLogin(true)
    }
  }

  // Opt into local-only mode from the connect screen. This screen only
  // appears when there is no working connection (never configured, or an
  // expired/invalid PAT — the 401 case), so a broken config is dropped here;
  // the working store (and any cached flights) stays.
  const useLocally = () => {
    clearConfig()
    localStorage.setItem('aviolog-local', '1')
    setLocalFlag(true)
    load()
  }

  // Erase the working store (local-only mode's destructive action).
  const eraseLocal = async () => {
    if (
      !window.confirm(
        'Erase all flights stored on this device? Export a backup first if you might need them.',
      )
    )
      return
    await clearLocalStore().catch(() => {})
    load()
  }

  // Local-only mode: opted in and no provider configured. The store is the
  // logbook; the connect screen is one click away (summary page).
  const configured = !!getActiveConnection()
  const localMode = localFlag && !configured && !showConnect

  // Demo mode: not connected and the offline cache holds no real flights —
  // the sample logbook is the data source. #/flight/:id and #/summary render
  // from SAMPLE_FLIGHTS without network calls. Gated strictly on needsLogin
  // plus an empty cache, so real flights are never shadowed.
  const demo = needsLogin && (!flights || flights.length === 0)
  // Cached flights exist but the connection is broken (e.g. expired PAT):
  // the connect screen shows them read-only instead of the samples.
  const hasCached = !!flights && flights.length > 0

  let view
  if (showConnect && !configured) {
    // Connect screen opened from local-only mode.
    view = (
      <div class="connect-view">
        <ConnectProvider
          onDone={() => {
            setShowConnect(false)
            load()
          }}
          onCancel={() => setShowConnect(false)}
        />
      </div>
    )
  } else if (demo && route.startsWith('#/flight/')) {
    view = <FlightDetail id={route.slice('#/flight/'.length)} samples={SAMPLE_FLIGHTS} />
  } else if (demo && route === '#/summary') {
    view = <Summary flights={SAMPLE_FLIGHTS} demo />
  } else if (needsLogin) {
    // Both previews follow the list/table view toggle like the main view.
    view = (
      <div class="connect-view">
        <ConnectProvider onDone={load} />
        <button type="button" class="link-btn" onClick={useLocally}>
          or use on this device only
        </button>
        {hasCached ? (
          <section class="sample-preview">
            <h2>Cached logbook</h2>
            <p class="muted">
              Your last synced flights — read-only until the connection is
              re-established. Reconnecting above refreshes them.
            </p>
            {tableMode ? (
              <FlightTable flights={flights} readOnly />
            ) : (
              <FlightList flights={flights} readOnly />
            )}
          </section>
        ) : (
          <section class="sample-preview">
            <h2>Example logbook</h2>
            <p class="muted">
              A few sample flights so you can see what Aviolog looks like
              before connecting — open one to explore the logbook. Your real
              flights load from your repo once connected.
            </p>
            {tableMode ? (
              <FlightTable flights={SAMPLE_FLIGHTS} />
            ) : (
              <FlightList flights={SAMPLE_FLIGHTS} />
            )}
          </section>
        )}
      </div>
    )
  } else if (route.startsWith('#/flight/')) {
    view = (
      <FlightDetail id={route.slice('#/flight/'.length)} onRemoved={load} />
    )
  } else if (route === '#/summary') {
    view = flights ? (
      <>
        <Summary flights={flights} />
        {localMode ? (
          <LocalPanel
            onConnect={() => setShowConnect(true)}
            onErase={eraseLocal}
          />
        ) : (
          <RepoPanel onUpdated={load} onDisconnect={disconnect} />
        )}
      </>
    ) : (
      <p class="loading">Loading…</p>
    )
  } else if (route === '#/add' && !demo) {
    // In demo mode there is nothing to add to — #/add falls through to the
    // connect screen (needsLogin) like the hidden nav button suggests.
    view = (
      <AddFlight
        local={localMode}
        onSaved={() => {
          load()
          window.location.hash = '#/'
        }}
      />
    )
  } else if (flights) {
    const q = query.trim().toLowerCase()
    const shown = q
      ? flights.filter((f) =>
          [
            f.departure,
            f.arrival,
            f.aircraft_type,
            f.registration,
            f.remarks,
            f.notes,
          ]
            .join(' ')
            .toLowerCase()
            .includes(q)
        )
      : flights
    view = (
      <div class="flights-view">
        <input
          class="search"
          type="search"
          placeholder="Search route, type, registration, remarks, notes…"
          value={query}
          onInput={(e) => setQuery(e.target.value)}
        />
        {tableMode ? <FlightTable flights={shown} /> : <FlightList flights={shown} />}
      </div>
    )
  } else {
    view = <p class="loading">Loading…</p>
  }

  return (
    <div class="app">
      <header>
        <a class="brand" href="#/">
          {/* “Airplane” by Skoll, game-icons.net, CC BY 3.0 */}
          <svg class="brand-logo" viewBox="0 0 512 512" aria-hidden="true" focusable="false">
            <path
              fill="currentColor"
              d="M76.183 264.465l11.224 2.393-4.357 11.62a12.27 12.27 0 1 1-10.353-4.73zM378.67 321.61a21.078 21.078 0 1 0 11.968-5.17l-5.81-13.55h-14.257zm69.208-75.53c0 6.578-.221 12.934-.628 18.686h10.18v-33.93h-9.97c.232 4.845.406 9.981.406 15.28zm-22.903 40.438h-80.7c-115.408 0-213.503-28.504-286.336-42.459C26.415 238.018 21 226.526 21 213.151c0-17.894 9.633-59.656 39.24-59.656 24.576 0 53.08 61.364 62.422 61.364 3.986 0 170.033-9.144 170.033-9.144 0 8.354 13.851 12.526 27.714 12.526 13.862 0 27.887-4.218 27.887-12.62v-22.519s23.868 12.782 30.55 22.566h46.107c8.796 0 8.796 80.886.011 80.886zM408.8 247.802c0-3.998-3.66-7.251-8.134-7.251H248.168c-4.508 0-8.134 3.242-8.134 7.25 0 4.01 3.66 7.251 8.134 7.251h152.453c4.508.035 8.168-3.218 8.168-7.215zm73.984-57.007a8.134 8.134 0 0 0-8.134 8.134v94.283a8.175 8.175 0 0 0 16.349 0v-94.214a8.134 8.134 0 0 0-8.227-8.169z"
            />
          </svg>
          Aviolog
        </a>
        <nav>
          <a
            href="#/"
            class={route === '#/' || route.startsWith('#/flight/') ? 'active' : ''}
            onClick={(e) => {
              // On a flight detail: close it and go back to the list.
              if (route.startsWith('#/flight/')) {
                e.preventDefault()
                window.location.hash = '#/'
                return
              }
              // Already on the flights page: toggle the view mode.
              if (route === '#/') {
                e.preventDefault()
                toggleTable()
              }
            }}
            title={tableMode ? 'Switch to card view' : 'Switch to logbook table view'}
          >
            Flights{tableMode ? ' ☷' : ' ▤'}
          </a>
          <a href="#/summary" class={route === '#/summary' ? 'active' : ''}>Summary</a>
          {/* Adding flights needs a repo connection; in demo mode there is
              none, so the button is hidden (and #/add falls back to the
              connect screen). */}
          {!demo && <a href="#/add" class="add-btn">+ Add</a>}
        </nav>
      </header>
      {!localMode && (!online || stale) && (
        <div class="offline-banner">
          {!online ? 'Offline' : 'GitHub unreachable'} — showing cached
          logbook
        </div>
      )}
      {configured && !needsLogin && (
        <SyncBar state={syncState} online={online} onSync={runSync} />
      )}
      <main>
        {error && <p class="error">{error}</p>}
        {view}
      </main>
      {buildToast && (
        <div class="toast" role="status" onClick={() => setBuildToast(false)}>
          Updated to a new version
        </div>
      )}
    </div>
  )
}