# Aviolog

PPL flight log: markdown files in git, installable PWA, EASA Part-FCL
(AMC1 FCL.050) schema. Serverless — the PWA talks to GitHub directly, with no
backend of our own.

**Live app:** <https://tobiasmayr.github.io/aviolog/>

## How it works

- **Data:** your logbook is a git repo with one markdown file per flight under
  `YYYY/`, holding YAML frontmatter (schema below). Corrections are new
  commits — git history is the audit trail.
- **Storage providers:** the PWA reads and writes through a small provider
  interface (`web/src/lib/storage.js`), so additional backends (device
  storage, cloud drives) can plug in later; the git repo is the only one so
  far.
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
`actions/deploy-pages` on pushes to `main`. Pages is enabled with
`build_type: workflow`, and the `github-pages` environment allows the `main`
and `client-side` branches.

The deploy step is retried with backoff (5 s / 20 s / 60 s) because the
artifact-name lookup in `deploy-pages` can lag the upload finalize by up to
~60 s and intermittently find nothing ([actions/deploy-pages#451](https://github.com/actions/deploy-pages/issues/451)).
The upload is never retried: a second upload would leave two `github-pages`
artifacts and break the run.

## Credits

- App icon and header logo: ["Airplane"](https://game-icons.net/1x1/skoll/airplane.html)
  by [Skoll](https://game-icons.net), [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).
