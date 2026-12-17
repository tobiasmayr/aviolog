import { h } from 'preact'
import { useState, useEffect, useCallback } from 'preact/hooks'
import {
  listFlights,
  getFlight,
  createFlight,
  getConfig,
  setConfig,
  clearConfig,
  isStale,
  readCachedFlights,
} from './api.js'
import { SAMPLE_FLIGHTS } from './lib/samples.js'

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

// Display helper: decimal hours -> H:MM (logbook convention).
// Stored data stays decimal in the markdown files.
function fmtHM(x) {
  if (!x) return '–'
  const total = Math.round(x * 60)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

// ---- views -----------------------------------------------------------------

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
        {f.night > 0 && <span class="badge">night {fmtHM(f.night)}</span>}
        {f.pic > 0 && <span class="badge">PIC</span>}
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
        {flights.map((f) => (
          <li key={f.id}>
            {readOnly ? (
              <div class="flight-row-static">
                <FlightRow f={f} />
              </div>
            ) : (
              <a href={`#/flight/${f.id}`}>
                <FlightRow f={f} />
              </a>
            )}
          </li>
        ))}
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
    { h: 'IM', get: (f) => (f.instrument_actual || 0) + (f.instrument_simulated || 0), num: true },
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
            return (
              <tr
                key={f.id}
                class="flight-row"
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
// rows are browsable before a repo is connected.
function FlightDetail({ id, samples }) {
  const [flight, setFlight] = useState(null)
  const [error, setError] = useState(null)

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
  ].filter(([k, v]) => k === 'Total' || (v !== undefined && v !== null && v !== '' && v !== 0 && v !== '–'))

  const fromSamples = !!(samples && flight && samples.some((f) => f.id === flight.id))

  return (
    <div>
      <a class="back" href="#/">← All flights</a>
      <h2>
        {flight.departure} → {flight.arrival}
      </h2>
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
    t.count++
    t.total += f.total
    t.pic += f.pic || 0
    t.copilot += f.copilot || 0
    t.dual += f.dual || 0
    t.fi += f.fi || 0
    t.night += f.night || 0
    t.im += f.instrument_actual || 0
    t.ims += f.instrument_simulated || 0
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
                  <td>{fmtHM(s.total)}</td>
                  <td>{fmtHM(s.pic)}</td>
                  <td>{fmtHM(s.copilot)}</td>
                  <td>{fmtHM(s.dual)}</td>
                  <td>{fmtHM(s.fi)}</td>
                  <td>{fmtHM(s.night)}</td>
                  <td>{fmtHM(s.im)}</td>
                  <td>{s.landings || ''}</td>
                </tr>
              )
            })}
            <tr class="total-row">
              <th class="sticky-col">Total</th>
              <td>{grand.count}</td>
              <td>{fmtHM(grand.total)}</td>
              <td>{fmtHM(grand.pic)}</td>
              <td>{fmtHM(grand.copilot)}</td>
              <td>{fmtHM(grand.dual)}</td>
              <td>{fmtHM(grand.fi)}</td>
              <td>{fmtHM(grand.night)}</td>
              <td>{fmtHM(grand.im)}</td>
              <td>{grand.landings || ''}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  )
}

// Connection settings shown under the summary table: which repo the logbook
// comes from, a field to swap the PAT, and disconnect (drops the token).
function RepoPanel({ onUpdated, onDisconnect }) {
  const { repo } = getConfig()
  const [pat, setPat] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [updated, setUpdated] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    const next = pat.trim()
    if (!next || busy) return
    setBusy(true)
    setError(null)
    setUpdated(false)
    // Swap the token and validate it by loading the logbook. It is only
    // kept if it works: an auth error puts the previous token back.
    const prev = getConfig()
    setConfig({ pat: next, repo: prev.repo })
    try {
      await listFlights()
      setPat('')
      setUpdated(true)
      onUpdated()
    } catch (err) {
      setConfig(prev)
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form class="add-form repo-panel" onSubmit={submit}>
      <h2>Connection</h2>
      <p class="muted">
        Repo <code>{repo || '—'}</code> · token stored only in this browser
      </p>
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
  aircraft_type: '',
  registration: '',
  total: '',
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

function AddFlight({ onSaved }) {
  const [form, setForm] = useState(emptyForm)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const online = useOnline()

  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value })

  const submit = async (e) => {
    e.preventDefault()
    setError(null)
    setBusy(true)
    const num = (v) => (v === '' || v == null ? 0 : Number(v))
    const flight = {
      date: form.date,
      departure: form.departure.trim().toUpperCase(),
      arrival: form.arrival.trim().toUpperCase(),
      aircraft_type: form.aircraft_type.trim(),
      registration: form.registration.trim().toUpperCase(),
      total: num(form.total),
      pic: num(form.pic),
      copilot: num(form.copilot),
      dual: num(form.dual),
      fi: num(form.fi),
      night: num(form.night),
      instrument_actual: num(form.instrument_actual),
      instrument_simulated: num(form.instrument_simulated),
      remarks: form.remarks.trim(),
      notes: form.notes.trim(),
    }
    try {
      const res = await createFlight(flight)
      onSaved(res)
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

  return (
    <form class="add-form" onSubmit={submit}>
      <h2>Add flight</h2>
      {!online && (
        <p class="offline-note">
          Offline — flights can only be added while online. Everything else keeps
          working from cache.
        </p>
      )}
      {error && <p class="error">{error}</p>}

      {field('Date', 'date', { type: 'date', required: true })}
      <div class="row">
        {field('Departure', 'departure', { required: true, placeholder: 'EGLF', maxlength: 10 })}
        {field('Arrival', 'arrival', { required: true, placeholder: 'EGLL', maxlength: 10 })}
      </div>
      <div class="row">
        {field('Aircraft type', 'aircraft_type', { required: true, placeholder: 'C172' })}
        {field('Registration', 'registration', { required: true, placeholder: 'G-ABCD', maxlength: 10 })}
      </div>
      <div class="row">
        {field('Total (h)', 'total', { type: 'number', step: '0.1', min: '0.1', required: true })}
        {field('PIC (h)', 'pic', { type: 'number', step: '0.1', min: '0' })}
      </div>
      <div class="row">
        {field('Co-pilot (h)', 'copilot', { type: 'number', step: '0.1', min: '0' })}
        {field('Dual (h)', 'dual', { type: 'number', step: '0.1', min: '0' })}
      </div>
      <div class="row">
        {field('FI (h)', 'fi', { type: 'number', step: '0.1', min: '0' })}
      </div>
      <div class="row">
        {field('Night (h)', 'night', { type: 'number', step: '0.1', min: '0' })}
        {field('IM actual (h)', 'instrument_actual', { type: 'number', step: '0.1', min: '0' })}
      </div>
      {field('IM simulated (h)', 'instrument_simulated', { type: 'number', step: '0.1', min: '0' })}
      <label>
        Remarks
        <textarea value={form.remarks} onInput={set('remarks')} rows="3" />
      </label>
      <label>
        Notes (private)
        <textarea value={form.notes} onInput={set('notes')} rows="3" />
      </label>

      <button type="submit" disabled={busy || !online}>
        {busy ? 'Saving…' : 'Save flight'}
      </button>
    </form>
  )
}

function ConnectGitHub({ onDone }) {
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
      setConfig({ pat: pat.trim(), repo: repo.trim() })
      await listFlights() // validate the credentials by loading the logbook
      onDone()
    } catch (err) {
      clearConfig()
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form class="add-form" onSubmit={submit}>
      <h2>Connect GitHub</h2>
      <p class="muted">
        Serverless logbook — this app talks to GitHub directly, no backend. Paste a
        fine-grained PAT scoped to your logbook repo (Contents: Read &amp; write)
        and the repo as <code>owner/repo</code>. Stored only in this browser.
      </p>
      {error && <p class="error">{error}</p>}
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
      <button type="submit" disabled={busy || !pat.trim() || !repo.trim()}>
        {busy ? 'Connecting…' : 'Connect'}
      </button>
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

  const load = useCallback(() => {
    // Stale-while-revalidate: paint the persisted copy immediately (flagged
    // stale) and refresh from GitHub in the background. The refresh skips
    // files whose blob SHA has not changed, so an unchanged logbook costs a
    // single tree request.
    const cached = readCachedFlights()
    if (cached && cached.length) {
      setFlights(cached)
      setStale(true)
      setError(null)
    }
    listFlights()
      .then((fs) => {
        setFlights(fs)
        setError(null)
        setNeedsLogin(false)
        setStale(isStale())
      })
      .catch((e) => {
        setStale(false)
        if (e.status === 401) setNeedsLogin(true)
        else setError(e.message)
      })
  }, [])

  useEffect(load, [load])

  // Disconnect from the connected logbook: drop token + repo + cache and
  // fall back to the connect screen immediately.
  const disconnect = () => {
    clearConfig()
    setFlights(null)
    setError(null)
    setQuery('')
    setStale(false)
    setNeedsLogin(true)
  }

  // Demo mode: not connected and the offline cache holds no real flights —
  // the sample logbook is the data source. #/flight/:id and #/summary render
  // from SAMPLE_FLIGHTS without network calls. Gated strictly on needsLogin
  // plus an empty cache, so real flights are never shadowed.
  const demo = needsLogin && (!flights || flights.length === 0)
  // Cached flights exist but the connection is broken (e.g. expired PAT):
  // the connect screen shows them read-only instead of the samples.
  const hasCached = !!flights && flights.length > 0

  let view
  if (demo && route.startsWith('#/flight/')) {
    view = <FlightDetail id={route.slice('#/flight/'.length)} samples={SAMPLE_FLIGHTS} />
  } else if (demo && route === '#/summary') {
    view = <Summary flights={SAMPLE_FLIGHTS} demo />
  } else if (needsLogin) {
    // Both previews follow the list/table view toggle like the main view.
    view = (
      <div class="connect-view">
        <ConnectGitHub onDone={load} />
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
    view = <FlightDetail id={route.slice('#/flight/'.length)} />
  } else if (route === '#/summary') {
    view = flights ? (
      <>
        <Summary flights={flights} />
        <RepoPanel onUpdated={load} onDisconnect={disconnect} />
      </>
    ) : (
      <p class="loading">Loading…</p>
    )
  } else if (route === '#/add') {
    view = <AddFlight onSaved={() => { load(); window.location.hash = '#/' }} />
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
      {(!online || stale) && (
        <div class="offline-banner">
          {!online
            ? 'Offline — read-only from cache'
            : 'GitHub unreachable — showing cached logbook'}
        </div>
      )}
      <main>
        {error && <p class="error">{error}</p>}
        {view}
      </main>
    </div>
  )
}