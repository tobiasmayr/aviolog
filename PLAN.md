# Aviolog — Plan

PPL flight log migrated from Google Sheets to markdown files in git, viewed via a
mobile-ready, self-hosted PWA (read-only offline, writable online).

## Decisions

| Topic | Decision |
|---|---|
| Data | One markdown file per flight under `flights/YYYY/`, YAML frontmatter per EASA Part-FCL AMC1 FCL.050 |
| Server | Single Go binary: serves PWA + JSON API + git commit/push |
| Client | Preact + vite-plugin-pwa, installable, offline read (precached shell + flight index) |
| Auth | Single password (session cookie) on top of Tailscale |
| Hosting | Raspberry Pi, Docker (`docker-compose.yml`), volume for repo + git creds |
| Access | Tailscale only (`http://<pi>.<tailnet>.ts.net`, optional `tailscale cert` for HTTPS) |
| Backup | Auto-push to private GitHub remote after each commit |
| Corrections | New commits; git history is the audit trail |

## Architecture

```
aviolog/
├── flights/                    # source of truth, one .md per flight
│   └── 2025/2025-03-14-c172-g-xxxx-lhr-egkk.md
├── web/                        # PWA client (preact + vite-plugin-pwa)
├── server/                     # Go binary: static files + API + git ops
└── Dockerfile / docker-compose.yml
```

### API

- `GET /api/flights` — parsed index of all flights
- `GET /api/flights/:id` — full flight
- `POST /api/flights` — validate against schema, write markdown, git commit (bot identity), auto-push to private remote
- `POST /api/login` — password → session cookie (auth disabled when AVIOLOG_PASSWORD is unset)
- Push failures don't block the commit; they're reported as a `warning` in the response and retried on the next write
- `PUT/DELETE` — deferred to v2 (logbook semantics favour append-only)

### Flight schema (AMC1 FCL.050)

```yaml
date: 2025-03-14
departure: EGLF          # or point of departure
arrival: EGLL
aircraft_type: C172
registration: G-XXXX
total: 1.2               # hours, decimal
dual: 1.0                # breakdown: dual / solo / pic / other — flexible subset
solo: 0
pic: 1.0
night: 0.3               # night time
instrument_actual: 0
instrument_simulated: 0
conditions: [ILS approach x2, stalling, steep turns]   # AMC1 FCL.050(e)
remarks: "..."
```

Required: date, departure, arrival, aircraft_type, registration, total.
Server validates and rejects bad input before writing.

### Client views

- Reverse-chronological flight list
- Flight detail
- Search
- Summary page: totals by aircraft type (time, dual, solo, PIC, night, instrument,
  approaches) computed from frontmatter — mirrors the Part-FCL logbook summary column

### Offline behaviour

- Service worker precaches app shell + full flight index (~100 flights, tiny)
- Browsing fully offline; "Add flight" form is online-only with a clear offline message
- After a successful save, SW cache updates so the new flight is immediately visible offline

## Milestones

- [x] 1. Repo skeleton + schema + validation — Go server core, flight file model, tests
      (13 tests passing; `GET /api/flights` + `/api/health` smoke-tested; Go 1.27.5 installed at ~/.local/go)
- [x] 2. API + git commit/push — create-flight endpoint, bot commit identity, auto-push
      (POST /api/flights validates → writes → commits as aviolog-bot → pushes to origin;
       push failure is a warning in the response, retried on next write.
       Auth: AVIOLOG_PASSWORD env → session cookie or bearer token, login at POST /api/login.
       18 tests passing; end-to-end smoke test against a throwaway repo + bare remote)
- [ ] 3. PWA client — list/detail/summary views, add-flight form, service worker
- [ ] 4. Migration script — Sheets CSV export → markdown files
      (needs CSV export of the logbook; schema must be sanity-checked against real columns)
- [ ] 5. Pi deployment — Dockerfile, compose, Tailscale setup notes, initial commit + push

## Configuration (server env vars)

| Var | Purpose |
|---|---|
| `AVIOLOG_PASSWORD` | Auth password; unset = auth disabled (dev only) |
| `AVIOLOG_GIT_NAME` | Bot commit author name (default `aviolog-bot`) |
| `AVIOLOG_GIT_EMAIL` | Bot commit author email (default `aviolog-bot@localhost`) |

## Open items

- [ ] CSV export of the flight log (blocks milestone 4 only)
- [ ] Private GitHub remote URL for auto-push (create it or provide the URL)