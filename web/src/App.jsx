import { h } from 'preact'
import { useState, useEffect, useCallback } from 'preact/hooks'
import { listFlights, getFlight, createFlight, login } from './api.js'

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

function FlightList({ flights, query, setQuery }) {
  const q = query.trim().toLowerCase()
  const shown = q
    ? flights.filter((f) =>
        [f.departure, f.arrival, f.aircraft_type, f.registration, f.remarks, ...(f.conditions || [])]
          .join(' ')
          .toLowerCase()
          .includes(q)
      )
    : flights

  return (
    <div>
      <input
        class="search"
        type="search"
        placeholder="Search route, type, registration, remarks…"
        value={query}
        onInput={(e) => setQuery(e.target.value)}
      />
      {shown.length === 0 && <p class="empty">No flights found.</p>}
      <ul class="flight-list">
        {shown.map((f) => (
          <li key={f.id}>
            <a href={`#/flight/${f.id}`}>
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
              </div>
            </a>
          </li>
        ))}
      </ul>
    </div>
  )
}

function FlightDetail({ id }) {
  const [flight, setFlight] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    setFlight(null)
    setError(null)
    getFlight(id)
      .then(setFlight)
      .catch((e) => setError(e.message))
  }, [id])

  if (error) return <p class="error">{error}</p>
  if (!flight) return <p class="loading">Loading…</p>

  const rows = [
    ['Date', flight.date],
    ['Departure', flight.departure],
    ['Arrival', flight.arrival],
    ['Aircraft', `${flight.aircraft_type} ${flight.registration}`],
    ['Total', `${fmtHM(flight.total)}`],
    ['Dual', `${fmtHM(flight.dual)}`],
    ['Solo', `${fmtHM(flight.solo)}`],
    ['PIC', `${fmtHM(flight.pic)}`],
    ['Night', `${fmtHM(flight.night)}`],
    ['Instrument (actual)', `${fmtHM(flight.instrument_actual)}`],
    ['Instrument (simulated)', `${fmtHM(flight.instrument_simulated)}`],
  ]

  return (
    <div>
      <a class="back" href="#/">← All flights</a>
      <h2>
        {flight.departure} → {flight.arrival}
      </h2>
      <table class="detail">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <th>{k}</th>
              <td>{v}</td>
            </tr>
          ))}
          {(flight.conditions || []).length > 0 && (
            <tr>
              <th>Conditions</th>
              <td>{flight.conditions.join(', ')}</td>
            </tr>
          )}
        </tbody>
      </table>
      {flight.remarks && <p class="remarks">{flight.remarks}</p>}
    </div>
  )
}

function Summary({ flights }) {
  const byType = {}
  for (const f of flights) {
    const t = (byType[f.aircraft_type] ??= {
      count: 0,
      total: 0,
      dual: 0,
      solo: 0,
      pic: 0,
      night: 0,
      im: 0,
      ims: 0,
    })
    t.count++
    t.total += f.total
    t.dual += f.dual || 0
    t.solo += f.solo || 0
    t.pic += f.pic || 0
    t.night += f.night || 0
    t.im += f.instrument_actual || 0
    t.ims += f.instrument_simulated || 0
  }
  const types = Object.keys(byType).sort()

  return (
    <div>
      <h2>Summary by aircraft type</h2>
      <p class="muted">
        {flights.length} flights · logbook totals per AMC1 FCL.050 summary
      </p>
      <table class="detail">
        <thead>
          <tr>
            <th>Type</th>
            <th>Flights</th>
            <th>Total</th>
            <th>Dual</th>
            <th>Solo</th>
            <th>PIC</th>
            <th>Night</th>
            <th>IM</th>
          </tr>
        </thead>
        <tbody>
          {types.map((t) => {
            const s = byType[t]
            return (
              <tr key={t}>
                <th>{t}</th>
                <td>{s.count}</td>
                <td>{fmtHM(s.total)}</td>
                <td>{fmtHM(s.dual)}</td>
                <td>{fmtHM(s.solo)}</td>
                <td>{fmtHM(s.pic)}</td>
                <td>{fmtHM(s.night)}</td>
                <td>{fmtHM(s.im)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

const emptyForm = {
  date: new Date().toISOString().slice(0, 10),
  departure: '',
  arrival: '',
  aircraft_type: '',
  registration: '',
  total: '',
  dual: '',
  solo: '',
  pic: '',
  night: '',
  instrument_actual: '',
  instrument_simulated: '',
  conditions: '',
  remarks: '',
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
      dual: num(form.dual),
      solo: num(form.solo),
      pic: num(form.pic),
      night: num(form.night),
      instrument_actual: num(form.instrument_actual),
      instrument_simulated: num(form.instrument_simulated),
      conditions: form.conditions
        ? form.conditions.split(',').map((s) => s.trim()).filter(Boolean)
        : [],
      remarks: form.remarks.trim(),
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
        {field('Dual (h)', 'dual', { type: 'number', step: '0.1', min: '0' })}
      </div>
      <div class="row">
        {field('Solo (h)', 'solo', { type: 'number', step: '0.1', min: '0' })}
        {field('PIC (h)', 'pic', { type: 'number', step: '0.1', min: '0' })}
      </div>
      <div class="row">
        {field('Night (h)', 'night', { type: 'number', step: '0.1', min: '0' })}
        {field('IM actual (h)', 'instrument_actual', { type: 'number', step: '0.1', min: '0' })}
      </div>
      {field('IM simulated (h)', 'instrument_simulated', { type: 'number', step: '0.1', min: '0' })}
      {field('Conditions (comma separated)', 'conditions', { placeholder: 'ILS approach x2, stalling' })}
      <label>
        Remarks
        <textarea value={form.remarks} onInput={set('remarks')} rows="3" />
      </label>

      <button type="submit" disabled={busy || !online}>
        {busy ? 'Saving…' : 'Save flight'}
      </button>
    </form>
  )
}

function Login({ onDone }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await login(password)
      onDone()
    } catch (err) {
      setError(err.status === 401 ? 'Wrong password.' : err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form class="add-form" onSubmit={submit}>
      <h2>Sign in</h2>
      {error && <p class="error">{error}</p>}
      <label>
        Password
        <input
          type="password"
          value={password}
          onInput={(e) => setPassword(e.target.value)}
          autocomplete="current-password"
          autofocus
        />
      </label>
      <button type="submit" disabled={busy}>
        {busy ? '…' : 'Sign in'}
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

  const load = useCallback(() => {
    listFlights()
      .then((fs) => {
        setFlights(fs)
        setError(null)
        setNeedsLogin(false)
      })
      .catch((e) => {
        if (e.status === 401) setNeedsLogin(true)
        else setError(e.message)
      })
  }, [])

  useEffect(load, [load])

  let view
  if (needsLogin) {
    view = <Login onDone={load} />
  } else if (route.startsWith('#/flight/')) {
    view = <FlightDetail id={route.slice('#/flight/'.length)} />
  } else if (route === '#/summary') {
    view = flights ? <Summary flights={flights} /> : <p class="loading">Loading…</p>
  } else if (route === '#/add') {
    view = <AddFlight onSaved={() => { load(); window.location.hash = '#/' }} />
  } else {
    view = flights ? (
      <FlightList flights={flights} query={query} setQuery={setQuery} />
    ) : (
      <p class="loading">Loading…</p>
    )
  }

  return (
    <div class="app">
      <header>
        <a class="brand" href="#/">✈ Aviolog</a>
        <nav>
          <a href="#/" class={route === '#/' || route.startsWith('#/flight/') ? 'active' : ''}>Flights</a>
          <a href="#/summary" class={route === '#/summary' ? 'active' : ''}>Summary</a>
          <a href="#/add" class="add-btn">+ Add</a>
        </nav>
      </header>
      {!online && <div class="offline-banner">Offline — read-only from cache</div>}
      <main>
        {error && <p class="error">{error}</p>}
        {view}
      </main>
    </div>
  )
}