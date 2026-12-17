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
- [ ] **Bump the GitHub Actions node target** — the Pages workflow's pinned
      action versions target the deprecated Node 20 runtime; bump to current
      majors.
- [ ] **Merge `client-side` into `main`** — then switch the Pages workflow
      trigger from `client-side` to `main`.