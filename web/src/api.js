// Thin API client. All requests are same-origin (cookie auth via session).

async function request(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...options,
  })
  if (res.status === 401) {
    throw Object.assign(new Error('authentication required'), { status: 401 })
  }
  if (!res.ok) {
    let detail = res.statusText
    try {
      const body = await res.json()
      if (body.error) detail = body.error
    } catch {
      /* ignore */
    }
    throw Object.assign(new Error(detail), { status: res.status })
  }
  return res.status === 204 ? null : res.json()
}

export function listFlights() {
  return request('/api/flights')
}

export function getFlight(id) {
  return request(`/api/flights/${encodeURIComponent(id)}`)
}

export function createFlight(flight) {
  return request('/api/flights', {
    method: 'POST',
    body: JSON.stringify(flight),
  })
}

export function login(password) {
  return request('/api/login', {
    method: 'POST',
    body: JSON.stringify({ password }),
  })
}