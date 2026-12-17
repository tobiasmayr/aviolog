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
| Client-side variant | **Building** a serverless/shareable form: PWA → GitHub directly (fine-grained PAT), no backend, host static PWA on Pages; each user authorizes their own logbook repo. See "Client-side (serverless) direction" below. |

## Architecture

```
aviolog/                        # code repository
├── flights/                    # SEPARATE git repo (logbook), ignored by aviolog
│   └── 2025/2025-03-14-c172-g-xxxx-lhr-egkk.md
├── web/                        # PWA client (preact + vite-plugin-pwa)
├── server/                     # Go binary: static files + API + git ops
├── logbook/                    # importable flight model + store
├── cmd/migrate/                # one-off Google Sheets CSV → markdown converter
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
pic: 1.0                 # pilot function time breakdown: pic / copilot / dual / fi
 copilot: 0                # (total = pic + copilot + dual + fi, validated)
dual: 0
fi: 0
night: 0.3               # night time
instrument_actual: 0
instrument_simulated: 0
conditions: [ILS approach x2, stalling, steep turns]   # AMC1 FCL.050(e)
remarks: "..."               # public: route/condition/training notes
notes: "..."                 # private notes (passengers, personal), never shown to third parties
# optional extras preserved from the source sheet:
departure_time: "06:25"   # HH:MM zulu
arrival_time: "07:30"
takeoffs: 2
landings: 2
instructor: SMITH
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
- Client-side (GitHub) variant: the SW only precaches the app shell — GitHub API responses
  are authenticated and not SW-cached. Instead the app persists the loaded flight index to
  localStorage and serves it when GitHub is unreachable, flagged as stale in the UI

## Milestones

- [x] 1. Repo skeleton + schema + validation — Go server core, flight file model, tests
      (13 tests passing; `GET /api/flights` + `/api/health` smoke-tested; Go 1.27.5 installed at ~/.local/go)
- [x] 2. API + git commit/push — create-flight endpoint, bot commit identity, auto-push
      (POST /api/flights validates → writes → commits as aviolog-bot → pushes to origin;
       push failure is a warning in the response, retried on next write.
       Auth: AVIOLOG_PASSWORD env → session cookie or bearer token, login at POST /api/login.
       18 tests passing; end-to-end smoke test against a throwaway repo + bare remote)
- [x] 3. PWA client — list/detail/summary views, add-flight form, service worker
      (card + logbook-table list views, flight detail, summary by aircraft type, search,
       add-flight form, SW shell precache; data source is now the GitHub API — see
       "Client-side (serverless) direction"; offline reads served from the persisted
       index in localStorage)
- [x] 4. Migration script — Sheets CSV export → markdown files
      (cmd/migrate; column mapping verified against the real export; flight model
       refactored into importable logbook/ package; all flights imported into the
       flights/ logbook repo, totals match the sheet exactly)
- [x] 5. Pi deployment — Dockerfile, compose, Tailscale setup notes
      (multi-stage Dockerfile: node → PWA, golang → server, alpine runtime with git;
       compose binds loopback only, README documents tailscale serve + deploy-key push;
       server auto-initialises the logbook repo on first start)

## Configuration (server env vars)

| Var | Purpose |
|---|---|
| `AVIOLOG_PASSWORD` | Auth password; unset = auth disabled (dev only) |
| `AVIOLOG_GIT_NAME` | Bot commit author name (default `aviolog-bot`) |
| `AVIOLOG_GIT_EMAIL` | Bot commit author email (default `aviolog-bot@localhost`) |

## Backlog

- [x] **Logbook theme (wide screens):** second visual style — classic paper-logbook
      look: one table row per flight, many columns (date, dep/arr + zulu times, type,
      registration, total, dual, solo, PIC, night, IM, T/O, LND, XC, remarks),
      alternating grey/white row stripes. Won't fit on a phone screen by design;
      targets full HD and up. Default on small screens stays the current card view,
      logbook table becomes the default on wide screens (≥1024px via
      matchMedia; manual toggle in the header, preference persisted in
      localStorage; click a row to open its detail view).

## Schema change: pilot function time fields

- [x] Replaced the solo/pic breakdown with EASA pilot function fields:
      `pic`, `copilot`, `dual`, `fi` (no `_time` suffix); `solo` dropped.
      Validation now enforces total = pic + copilot + dual + fi (± rounding
      tolerance). Migrate tool maps solo flights (name SELF + PIC tick) to
      pic_time; dual flights to dual_time. Existing logbook: solo dropped
      from 64 files, pic kept where it was set (solo flights), dual kept.
      UI: table + summary + add form show PIC/CP/Dual/FI columns.

## Open items

- [x] CSV export of the flight log (received; `FlightLog - Logbook.csv`, gitignored)
- [x] Private GitHub remote for the logbook repo configured in flights/ (URL intentionally
      not recorded in this repo), all history pushed; server auto-push verified
      end-to-end: POST /api/flights → commit → remote. Note: server processes need
      SSH_AUTH_SOCK pointing at the user ssh-agent socket; docker deployment mounts
      the deploy key instead.

## Notes column (private notes)

- [x] Added `notes` field to the flight schema (alongside `remarks`), migrate tool
      maps the sheet's "Private note" column to it instead of merging into remarks,
      UI shows it in the add form and detail view (search covers both). Existing
      flights split: 18 personal/passenger entries moved from remarks to notes;
      mixed entries keep the public part in remarks. CSV export of the sheet is not
      available on this machine, so the split was done by review (public =
      route/training/condition notes, private = people and personal notes).

## Client-side (serverless) direction

**Decision:** build a serverless, shareable Aviolog — the PWA talks to GitHub
directly with **no backend of ours**. Each user authorizes with a fine-grained
PAT scoped to their own logbook repo; the app reads/writes flights via the
GitHub Contents API. Host the static PWA on GitHub Pages and share the URL;
anyone can connect their own repo.

- **Auth:** fine-grained PAT, not OAuth. The OAuth/device-flow exchange can't run
  in a browser (`github.com` sends no CORS headers; only `api.github.com` does),
  so a "Connect GitHub" button would need a backend. A fine-grained PAT is the
  browser-only credential — narrower than classic `repo` scope (single repo,
  Contents permission only).
- **Validated:** the read path works end-to-end in a browser — PAT → GitHub tree
  + contents API → base64/UTF-8 → frontmatter parse → render (verified against
  the live logbook repo).

### Milestones

- [x] **Port logbook logic to JS** — `web/src/lib/logbook.js`: schema, validation
      (`total = pic + copilot + dual + fi`, required fields), frontmatter
      parse/render, filename + ordering. Mirrors the Go `logbook` package
      (17 tests via `node --test`); round-trip stable across all 106 files.
- [x] **Write path** — `web/src/lib/github.js`: read (git tree + contents) and
      create via Contents `PUT`, with client-side validation, path
      disambiguation (-2, -3 …), and conflict (409) handling; commits are
      authored by the PAT owner. Validated end-to-end: read all flights from the
      live logbook, create round-trip lossless against a scratch repo. Update
      (sha-on-update) lands with the edit feature.
- [x] **Integrate into the PWA** — list/detail/add/summary driven by the GitHub API
      instead of the Go API; PAT onboarding UI.
      (api.js delegates to the GitHub client, PAT/repo config in localStorage, Connect
       GitHub onboarding form validated by a trial load. Offline: every successful load
       persists the flight index (lib/cache.js) and serves it when GitHub is unreachable
       (network/5xx only — auth/config errors surface), with a "showing cached logbook"
       banner; createFlight updates the cache optimistically; clearConfig wipes it.
       Dead Go-API runtimeCaching rules + dev proxy removed from the vite config.
       Validated in Node: 28 lib tests (6 new cache tests) + full data-layer walkthrough
       against a stubbed GitHub (config gate, load/persist, offline fallback, deep-link
       getFlight, create round-trip, clearConfig); PWA builds clean.)
- [x] **GitHub Pages deploy** — build + publish the static PWA; shareable URL.
      (repo made public; .github/workflows/pages.yml builds web/ with Node 22
       (matches Dockerfile) and deploys via actions/deploy-pages. Vite base path
       via AVIOLOG_BASE env — '/' self-hosted, '/aviolog/' for Pages; manifest
       start_url/scope, asset paths and SW navigateFallback all follow the base
       (verified in both builds). Site: https://tobiasmayr.github.io/aviolog/.
       Triggered on the client-side branch; switch the workflow to main once
       that is merged.)
- [ ] **Normalize legacy body-notes** — move the `notes:`/`remarks:` fields from
      the markdown body into the frontmatter in the ~21 legacy logbook files, so
      the data matches the canonical schema.

### Open questions

- **Relationship to the self-hosted Go server:** replace, or keep both (server =
  self-hosted form, client-side = shareable form)? The schema/validation is
  reusable across both.
- **Multi-device conflicts:** same repo edited from two devices — Contents `PUT`
  rejects on sha mismatch (clean failure), but the UX for resolving is TBD.