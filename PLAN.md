# Aviolog — Plan

PPL flight log — markdown files in git, mobile-ready, serverless PWA.
Architecture, schema, and usage: see [README.md](README.md).

## Open items

- [x] **Normalize legacy body-notes** — done (flights repo `9fc0734`):
      moved the `notes:`/`remarks:` fields from the markdown body into the
      frontmatter in the 21 legacy logbook files, at the canonical FIELDS
      position (after the pilot-function fields, before `departure_time`),
      so the data matches the schema `web/src/lib/logbook.js` writes.
- [x] **Delete the self-hosted Go server** — done: removed `server/`,
      `logbook/`, `cmd/`, `Dockerfile`, `docker-compose.yml`, `go.mod`/`go.sum`,
      the stale `/bin/` server binary, and the Go `.gitignore` entries; README
      legacy section and layout entries dropped; stale Dockerfile comment in
      `pages.yml` removed. The web app does not depend on it — the logbook
      logic lives in `web/src/lib/logbook.js`.
- [x] **Bump the GitHub Actions node target** — done: Pages workflow now
      uses `checkout@v7`, `setup-node@v7`, `configure-pages@v6`,
      `upload-pages-artifact@v5`, `deploy-pages@v5` (all current majors, on
      the Node 24 runtime; GitHub removed Node 20 from hosted runners on
      2026-09-23). Build Node stays at 22.
- [x] **Merge `client-side` into `main`** — done: fast-forward merged, and the
      Pages workflow now triggers on `main` (the `client-side` branch remains
      in the repo but no longer deploys).