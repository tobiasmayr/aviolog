# Aviolog

Self-hosted PPL flight log: markdown files in git, mobile PWA, EASA Part-FCL
(AMC1 FCL.050) schema. See [PLAN.md](PLAN.md) for architecture and status.

- **Data:** one markdown file per flight under `flights/YYYY/` (YAML frontmatter).
  The `flights/` directory is its **own git repository**, separate from this code
  repo, auto-pushed to a configured remote after every write.
- **Server:** single Go binary — JSON API, password auth, git commit/push,
  serves the built PWA.
- **Client:** installable PWA (Preact + service worker). Fully browsable
  offline; adding flights requires a connection.

## Layout

```
flights/        logbook git repo (data, ignored by this repo)
logbook/        flight model + store (importable Go package)
server/         API server
web/            PWA client
cmd/migrate/    one-off Google Sheets CSV → markdown converter
```

## Development

```sh
go run ./server -flights ../mylogbook -web web/dist   # API + PWA
cd web && npm install && npm run dev                  # client dev server (proxies /api)
go test ./...                                         # tests
go run ./cmd/migrate -dry-run                         # preview a CSV migration
```

Set `AVIOLOG_PASSWORD` to enable auth (unset = open, dev only).

## GitHub Pages (serverless PWA)

The serverless variant (PWA → GitHub directly, fine-grained PAT, no backend) is
published on GitHub Pages: <https://tobiasmayr.github.io/aviolog/>. The deploy
workflow (`.github/workflows/pages.yml`) builds `web/` with Node 22 and publishes
it via `actions/deploy-pages`; the base path comes from the `AVIOLOG_BASE` env
var (`/aviolog/` for Pages, `/` for the self-hosted build). See the workflow
comments for which branch triggers a deploy.

## Deployment (Raspberry Pi + Tailscale)

1. Install Docker and Tailscale on the Pi; join the tailnet.
2. Clone this repo, e.g. `~/aviolog`.
3. Create `~/aviolog/.env` containing `AVIOLOG_PASSWORD=<secret>`.
4. Logbook repo + remote:
   ```sh
   mkdir -p ~/aviolog/data
   # first run creates data/flights as a git repo; then:
   git -C ~/aviolog/data/flights remote add origin git@github.com:<you>/aviolog-logbook.git
   # push auth via deploy key (write access):
   mkdir -p ~/aviolog/data/.ssh && ssh-keygen -t ed25519 -f ~/aviolog/data/.ssh/deploy_key -N ""
   # add data/.ssh/deploy_key.pub as deploy key on the logbook repo
   ```
5. `docker compose up -d --build`
6. Expose via Tailscale (HTTPS on your tailnet):
   ```sh
   sudo tailscale serve --bg --https=443 http://localhost:8080
   ```
   The PWA is then at `https://<pi>.<tailnet>.ts.net/` — install to home screen
   from the browser menu.