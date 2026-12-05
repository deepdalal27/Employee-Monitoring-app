# FinDeependence WorkPulse

Time tracking, attendance and activity monitoring for the FinDeependence office, self-hosted.

A small desktop agent on each office computer records working time, idle time, the apps and websites in use, and screenshots at random moments. A web dashboard turns this into attendance, timesheets, reports, and leave and approvals. Everything stays on your own server.

![Overview](docs/screenshots/overview.jpg)

## What it does

| | |
|---|---|
| **Time tracking** | Clock-in to clock-out, to the second. Idle time (no keyboard or mouse input for 5+ minutes, configurable) is separated from working time. Sleep, screen lock and stopped time are never counted. |
| **Live team view** | Who is working, idle or offline right now, and the app or website each person is using. |
| **Attendance** | Worked out automatically from the agent: present, half day, absent, leave, holiday or week off; late arrivals and early leaving. Admins can correct any day, with a note. |
| **Timesheets** | Weekly worked hours per person, including approved offline time. |
| **Activity & productivity** | Activity % (seconds with input ÷ active seconds). Productive, neutral and unproductive time from app and website rules that you control, with optional per-team rules. |
| **Apps & websites** | Foreground time per application and per website (site name only, never the full address). |
| **Screenshots** | A set number per hour (default 12) at random moments, from all monitors, optionally blurred, kept for 90 days by default. |
| **Leave & offline time** | Leave requests with balances per leave type, holidays, and offline-work requests (client visits, calls) that never overlap tracked time. Managers approve. |
| **Reports & exports** | Summary per employee: present days, late days, average in/out, worked, idle, activity and productivity. CSV exports open in Excel. |
| **Roles** | Admin (everything), Manager (only the teams they manage), Employee (only their own data, which they can always see). |
| **Audit log** | Every settings change, correction, approval and deletion is logged. |

| Live team | One employee's day |
|---|---|
| ![Team](docs/screenshots/team-live.jpg) | ![Employee day](docs/screenshots/employee-day.jpg) |
| **Attendance register** | **Reports** |
| ![Attendance](docs/screenshots/attendance.jpg) | ![Reports](docs/screenshots/reports.jpg) |

More screens are in [`docs/screenshots`](docs/screenshots).

## How it fits together

```
 Office computers                      Your server                         Browser
┌──────────────────────┐   HTTPS   ┌──────────────────────────┐      ┌─────────────────┐
│ WorkPulse agent      │ ────────▶ │ server/  (Node, Express) │ ◀──▶ │ dashboard/      │
│ (Electron, tray app) │           │ SQLite database          │      │ (React)         │
│ • per-second tracker │ ◀──────── │ screenshots on disk      │      │ admin, managers │
│ • offline outbox     │  settings │ /downloads (installers,  │      │ and employees   │
│ • screenshots        │           │  auto-update feed)       │      └─────────────────┘
└──────────────────────┘           └──────────────────────────┘
```

- **`agent/`**: Windows, macOS and Linux desktop app. It counts every second, holds data in a durable on-disk queue while offline, and uploads in batches. Upload is exactly-once, so a retry never double-counts.
- **`server/`**: a single Node process with SQLite (no separate database to run). It serves the API and the built dashboard.
- **`dashboard/`**: React + TypeScript, styled in the FinDeependence look.

How every number is calculated is written down in **[docs/accuracy.md](docs/accuracy.md)**.

## Try it in two minutes (demo data)

```bash
cd server && npm install
```

```bash
cd dashboard && npm install && npm run build
```

```bash
cd server && DATA_DIR=./data-demo npm run seed:demo && DATA_DIR=./data-demo npm start
```

Open http://localhost:8080 and sign in as `admin@workpulse.demo` / `Demo@2026`. The demo company has 10 fictional employees with five weeks of history, screenshots, leave and approvals. The seeder prints a manager and an employee login too, so you can see each role.

## Run it for the office

The simplest production setup is Docker Compose on any small Linux server or cloud VM, with automatic HTTPS:

```bash
cp deploy/.env.example .env      # set WORKPULSE_DOMAIN to your server's DNS name
```

```bash
docker compose --profile https up -d
```

Then open `https://<your domain>` and create the owner account. Other options (a Windows PC in the office, plain Node, backups, upgrades) are in **[docs/deployment.md](docs/deployment.md)**.

## Install the agent on employee computers

1. **Build the installers.** On GitHub, open **Actions → Release → Run workflow**, or push a tag such as `v1.0.0` to also publish a GitHub Release. You get `WorkPulse-Setup-x.y.z.exe` (Windows), `.dmg` (macOS Intel and Apple Silicon) and `.AppImage`/`.deb` (Linux).
2. **Install and open WorkPulse** on each computer, enter the server address, and sign in with that employee's email and password (created under *Employees & teams*).
3. The employee reads the monitoring notice once, and tracking starts.

Silent installs, a pre-set server address, macOS permissions and auto-update are covered in **[docs/agent.md](docs/agent.md)**.

## Privacy

Keystroke contents are never recorded, only whether a key or the mouse was used in each second. Websites are stored as the site name only. Employees see a clear notice before tracking starts and can see all of their own data. Admins choose screenshot frequency, blurring, title and website capture, and retention. See **[docs/privacy.md](docs/privacy.md)**, which includes a notice template for employees under India's DPDP Act, 2023.

## Development

```
agent/       Electron desktop agent          npm test · npm run e2e · npm start
server/      API + SQLite                    npm test · npm run dev · npm run seed:demo
dashboard/   React dashboard                 npm run dev (proxies /api to :8080) · npm run build
deploy/      Caddy config for HTTPS
docs/        Guides and screenshots
```

Requirements: Node.js 22.

- `server`: `npm test` runs 31 API tests covering ingest accuracy, attendance, roles, leave, screenshots, privacy and CSV safety.
- `agent`: `npm test` runs the tracker and queue unit tests. `xvfb-run -a npm run e2e` starts a real server and the real Electron agent, signs in, tracks, and checks the data on the server.
- `dashboard`: `npm run build` type-checks and bundles.

GitHub Actions runs all of these, plus a Docker build, on every push ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)).
