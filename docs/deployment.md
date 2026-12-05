# Deploying the WorkPulse server

The server is one Node.js process with an embedded SQLite database. It serves both the API (for the agents) and the dashboard. Everything it stores lives in one data folder:

```
data/
  workpulse.db            database (activity, attendance, users, settings, audit log)
  screenshots/            screenshot images, one folder per day and employee
  downloads/              agent installers and the auto-update feed (optional)
  .session-secret         signing key for dashboard sessions (created on first start)
  backups/                created by `npm run backup`
```

**Sizing:** a small VM (1 vCPU, 1 GB RAM) is plenty for an office. The database grows by about 1–2 MB per employee per month. Screenshots are JPEGs of roughly 100–300 KB each, so at 12 per hour that is about 0.3–0.6 GB per employee per month, kept for 90 days by default. Lower the rate or retention in Settings to save space.

## Option A: Docker Compose with automatic HTTPS (recommended)

On a Linux server or cloud VM with Docker:

```bash
git clone https://github.com/deepdalal27/Employee-Monitoring-app.git workpulse && cd workpulse
```

```bash
cp deploy/.env.example .env
```

Edit `.env` and set `WORKPULSE_DOMAIN` to a DNS name pointing at this machine (for example `workpulse.findeependence.com`). Open ports 80 and 443. Then:

```bash
docker compose --profile https up -d
```

Caddy gets a Let's Encrypt certificate automatically. Open `https://<your domain>` and create the owner account; the first account becomes the admin.

**Trial on the office network (no HTTPS):** `docker compose up -d workpulse` and open `http://<server-ip>:8080`. Fine for a trial, but use HTTPS for real use: screenshots and passwords cross the network.

Compose builds the image from this repository. The Release workflow also publishes it to `ghcr.io/deepdalal27/workpulse-server`; to use that instead, replace `build: .` with `image: ghcr.io/deepdalal27/workpulse-server:latest` in `docker-compose.yml` (make the package public under GitHub → Packages, or `docker login ghcr.io` first).

## Option B: plain Node.js

Requires Node.js 22. `better-sqlite3` compiles during `npm ci`, which needs build tools: `python3 make g++` on Linux, Xcode Command Line Tools on macOS, or Visual Studio Build Tools ("Desktop development with C++") on Windows.

```bash
cd dashboard && npm ci && npm run build && cd ..
```

```bash
cd server && npm ci --omit=dev && DATA_DIR=/var/lib/workpulse npm start
```

Keep it running with systemd, pm2, or on Windows [NSSM](https://nssm.cc/) (`nssm install WorkPulse "C:\Program Files\nodejs\node.exe" "C:\workpulse\server\src\index.js"`, plus `DATA_DIR` in the service environment). Put it behind a reverse proxy with HTTPS (Caddy, nginx, IIS) and set `SECURE_COOKIES=true` and `TRUST_PROXY=1`.

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `DATA_DIR` | `server/data` (`/data` in Docker) | Where the database, screenshots and installers live. |
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Listening address. |
| `SECURE_COOKIES` | `false` | Set `true` when served over HTTPS. |
| `TRUST_PROXY` | off | Set `1` behind one reverse proxy, so client IPs and HTTPS are detected correctly. |
| `JWT_SECRET` | generated | Session signing key. Generated once into `DATA_DIR/.session-secret` if not set. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` or `silent`. |
| `DASHBOARD_DIR` | `dashboard/dist` | Built dashboard to serve. |

Everything else (work hours, time zone, screenshot rate, idle threshold, retention, leave types) is set in the dashboard under **Settings**.

## Backups

```bash
docker compose exec workpulse npm run backup
```

This writes a consistent copy of the database to `/data/backups` while the server keeps running, and keeps the newest 14. Copy `/data/backups` and `/data/screenshots` off the machine with your usual backup tool. Outside Docker: `cd server && DATA_DIR=/var/lib/workpulse npm run backup [target-folder]`.

To restore: stop the server, replace `workpulse.db` (and delete any `workpulse.db-wal` / `-shm` files) with the backup, and start it again.

## Upgrades

```bash
git pull && docker compose --profile https up -d --build
```

Database migrations run automatically on start. Agents keep working across server upgrades. While the server is down they queue data locally and upload it afterwards.

## Hosting agent installers and auto-update

The dashboard's **Install agent** page lists installers placed in `DATA_DIR/downloads`. The agents also look there for updates. After a release, copy the files from the GitHub Release into that folder:

| Platform | Files to copy |
|---|---|
| Windows | `WorkPulse-Setup-x.y.z.exe`, its `.blockmap`, and `latest.yml` |
| macOS | `WorkPulse-x.y.z-mac-*.zip`, the `.dmg` files, and `latest-mac.yml` |
| Linux | `WorkPulse-x.y.z-linux-*.AppImage` and `latest-linux.yml` |

With Docker:

```bash
docker compose exec workpulse mkdir -p /data/downloads
```

```bash
docker compose cp ./WorkPulse-Setup-1.1.0.exe workpulse:/data/downloads/
```

Running agents check for updates every few hours, download in the background, and install the next time the agent restarts. Alternatively, set **Settings → Company → Agent download link** to your GitHub Releases page; the Install agent page then links there instead.
