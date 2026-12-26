# Aviolog

PPL flight log: one markdown file per flight, installable PWA, EASA
Part-FCL (AMC1 FCL.050) schema. Serverless — the PWA talks to your storage
provider directly (a git repo on GitHub for now), with no backend of our
own. It also runs fully offline on-device with no provider at all.

**Live app:** <https://tobiasmayr.github.io/aviolog/>

## How it works

- **Data:** your logbook is a git repo with one markdown file per flight under
  `YYYY/`, holding YAML frontmatter (schema below). Corrections are new
  commits — git history is the audit trail.
- **Storage providers:** the PWA reads and writes through a small provider
  interface (`web/src/lib/storage.js`), so additional backends (cloud drives,
  WebDAV) can plug in later; the git repo is the only one so far. Connection
  state is provider-agnostic (`web/src/lib/config.js`): each provider's
  credentials are stored under its own key, exactly one provider is active at
  a time (selecting another switches away — its credentials stay stored), and
  connections made under the old GitHub-specific keys
  (`aviolog-gh-pat`/`aviolog-gh-repo`) migrate automatically — no user gets
  disconnected by the upgrade.
- **App:** a Preact PWA (installable, service worker). Connect it to your
  logbook repo with a fine-grained PAT scoped to that repo (Contents:
  Read & write); the PAT stays in your browser's localStorage. Flights are
  read and written via the GitHub Contents API; commits are authored by the
  PAT owner. No OAuth: github.com's token exchange sends no CORS headers, so
  a browser-only flow needs a PAT.
- **Sync:** every flight is saved to the local working store first, then
  pushed to the repo by the sync engine (`web/src/lib/sync.js`) — instantly
  when online, or queued as *pending* (a strip under the header shows the
  count with a Sync now / Retry button) until the connection is back. Pushes
  are a compare-and-swap on the repo HEAD: if the remote moved since the
  working copy was last synced, the engine pulls first and re-applies the
  pending flights on top — identical flights dedupe, path collisions get the
  `-2` suffix, and local data is never overwritten. When a complete pull
  finds a flight missing from the repo — deleted remotely, or lost to a
  history rewrite — the record is **kept and flagged *stale*** (a red
  stripe in the list, a "Not in your repo" banner on the detail view);
  sync never deletes, and the flag clears on its own if the flight
  reappears in the repo. Stale flights still show in the list and summary
  and are included in exports until removed — removal is the explicit way
  out: the detail view offers a confirmed **Remove from this device**
  action (local-only, since the repo is already gone of the flight).
  Full edit/delete support for repo flights is a later phase (#10). A
  pending count of zero with no error means *synced* (the quiet state —
  no strip).
- **Local working store:** every flight is mirrored into an IndexedDB store
  (`web/src/lib/idb.js`) — the app's local copy of the logbook and its only
  local persistence. Browsing works fully offline from it (the app flags when
  it's showing cached data); the old localStorage cache is migrated once and
  retired.
- **Local-only mode:** with no provider connected you can opt to keep the
  logbook on the device alone ("use on this device only" on the connect
  screen). Adding flights works offline; export/import moves the markdown
  files in and out as a zip or loose `.md` files (summary page → "This
  device"). Connect a provider later to sync and back up — locally-created
  flights are kept and pushed as soon as a provider is connected.
- **Multi-device conflicts:** the repo is the source of truth and local data
  is never overwritten. A push checks the remote HEAD first (see **Sync**):
  if another device pushed in the meantime, the engine pulls, dedupes
  identical flights, disambiguates path collisions, and re-applies what was
  pending on top. A Contents `PUT` that loses a race fails cleanly (409) and
  is retried on the next sync.
- **Views:** reverse-chronological flight list (cards on phones, a classic
  logbook table on wide screens), flight detail, search, and a summary by
  aircraft type per the Part-FCL logbook columns.

## Flight schema

```yaml
# required
date: 2025-03-14
departure: EGLF          # or point of departure
arrival: EGLL
departure_time: "06:25"  # HH:MM zulu
arrival_time: "07:30"    # HH:MM zulu
aircraft_type: C172
registration: G-XXXX
total: "1:12"            # H:MM — computed: pic + copilot + dual + fi

# pilot function time — validated: total = pic + copilot + dual + fi
pic: "1:00"
copilot: "0:00"
dual: "0:00"
fi: "0:00"

# optional
night: "0:18"
instrument_actual: "0:00"
instrument_simulated: "0:00"
takeoffs: 2
landings: 2
instructor: WALZL
remarks: "Route/condition/training notes"  # public
notes: "..."                                 # private, never shown to third parties
```

Durations are `H:MM` strings, always quoted — an unquoted `1:12` is a YAML
1.1 sexagesimal literal that many parsers read as 72. They are exact
(integer minutes); the old decimal-hours format is not read.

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
