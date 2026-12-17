# Aviolog

PPL flight log: markdown files in git, installable PWA, EASA Part-FCL
(AMC1 FCL.050) schema. Serverless — the PWA talks to GitHub directly, with no
backend of our own. Open items and project decisions: [PLAN.md](PLAN.md).

**Live app:** <https://tobiasmayr.github.io/aviolog/>

## How it works

- **Data:** your logbook is a git repo with one markdown file per flight under
  `YYYY/`, holding YAML frontmatter (schema below). Corrections are new
  commits — git history is the audit trail.
- **App:** a Preact PWA (installable, service worker). Connect it to your
  logbook repo with a fine-grained PAT scoped to that repo (Contents:
  Read & write); the PAT stays in your browser's localStorage. Flights are
  read and written via the GitHub Contents API; commits are authored by the
  PAT owner. No OAuth: github.com's token exchange sends no CORS headers, so
  a browser-only flow needs a PAT.
- **Offline:** every successful load caches the flight index in localStorage;
  browsing works fully offline from that copy (the app flags when it's
  showing cached data). Adding flights requires a connection.
- **Multi-device conflicts:** a Contents `PUT` rejects on sha mismatch (clean
  failure). For now the resolution is simply: pull the latest and override
  your local changes.
- **Views:** reverse-chronological flight list (cards on phones, a classic
  logbook table on wide screens), flight detail, search, and a summary by
  aircraft type per the Part-FCL logbook columns.

## Flight schema

```yaml
# required
date: 2025-03-14
departure: EGLF          # or point of departure
arrival: EGLL
aircraft_type: C172
registration: G-XXXX
total: 1.2               # hours, decimal

# pilot function time — validated: total = pic + copilot + dual + fi
pic: 1.0
copilot: 0
dual: 0
fi: 0

# optional
night: 0.3
instrument_actual: 0
instrument_simulated: 0
departure_time: "06:25"  # HH:MM zulu
arrival_time: "07:30"
takeoffs: 2
landings: 2
instructor: WALZL
remarks: "Route/condition/training notes"  # public
notes: "..."                                 # private, never shown to third parties
```

## Layout

```
flights/        logbook git repo (your data — a separate repo, ignored here)
web/            the PWA client (Preact + vite + vite-plugin-pwa)
.github/workflows/pages.yml   GitHub Pages deploy workflow
server/         legacy Go API server (deprecated, being removed)
logbook/        legacy Go flight model (deprecated, being removed)
cmd/migrate/    one-off Google Sheets CSV → markdown converter (ran; to be removed)
```

## Development

```sh
cd web
npm install
node --test src/lib/    # logbook logic, GitHub client, offline cache
npm run build           # → dist/ (AVIOLOG_BASE=/aviolog/ for the Pages site)
npm run dev             # local dev server
```

The build base path comes from the `AVIOLOG_BASE` env var: `/` by default,
`/aviolog/` for the GitHub Pages project site. The workflow sets it
automatically.

## Deployment (GitHub Pages)

`.github/workflows/pages.yml` builds `web/` with Node 22 and publishes it via
`actions/deploy-pages` on pushes to the trigger branch (currently
`client-side`; switch to `main` once that is merged). Pages is enabled with
`build_type: workflow`, and the `github-pages` environment allows the `main`
and `client-side` branches.

## Legacy: self-hosted variant

An earlier version of this project ran a single Go binary (JSON API, password
auth, git commit/push) on a Raspberry Pi behind Tailscale, serving the built
PWA. That variant was dropped — the client-side PWA replaces it — and the Go
code (`server/`, `logbook/`, `cmd/`, plus the Docker files) is being removed;
the removal is tracked as an open item in [PLAN.md](PLAN.md).