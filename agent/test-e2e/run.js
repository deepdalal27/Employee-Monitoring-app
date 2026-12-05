'use strict';
/**
 * End-to-end check: real server + real Electron agent (under Xvfb on Linux CI).
 * Signs in through the agent window, accepts the notice, lets it track for a bit,
 * then verifies on the server: device registered, heartbeat/live status, activity
 * minutes, a work session and at least one screenshot.
 *
 *   xvfb-run -a node test-e2e/run.js
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

let playwright;
try {
  playwright = require('playwright');
} catch {
  playwright = require(require.resolve('playwright', { paths: [process.cwd(), '/usr/lib/node_modules', '/usr/local/lib/node_modules'] }));
}

const ROOT = path.resolve(__dirname, '..', '..');
const PORT = 8099;
const BASE = `http://127.0.0.1:${PORT}`;
const TRACK_SECONDS = Number(process.env.E2E_TRACK_SECONDS || 75);
// Window captures go to a temp folder; E2E_SHOTS_DIR=docs/screenshots refreshes the README images.
const SHOTS_DIR = path.resolve(ROOT, process.env.E2E_SHOTS_DIR || path.join(os.tmpdir(), 'workpulse-e2e-shots'));
fs.mkdirSync(SHOTS_DIR, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, { body, cookie } = {}) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-FD-Client': 'dashboard', ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${JSON.stringify(data)}`);
  return { data, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-e2e-server-'));
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-e2e-agent-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, LOG_LEVEL: 'warn', JWT_SECRET: 'e2e' },
    stdio: 'inherit',
  });
  let app;
  try {
    for (let i = 0; i < 50; i++) {
      try {
        await fetch(BASE + '/api/health');
        break;
      } catch {
        await sleep(200);
      }
    }
    const { cookie } = await api('POST', '/api/auth/setup', {
      body: { company_name: 'FinDeependence', name: 'Owner', email: 'owner@e2e.test', password: 'Owner12345' },
    });
    await api('PATCH', '/api/settings', { cookie, body: { screenshots_per_hour: 60 } });
    const emp = (await api('POST', '/api/users', { cookie, body: { name: 'E2E Employee', email: 'emp@e2e.test', password: 'Employee123', role: 'employee' } })).data;

    app = await playwright._electron.launch({
      executablePath: require('electron'),
      args: ['--no-sandbox', path.resolve(__dirname, '..')],
      env: { ...process.env, WORKPULSE_USER_DATA: userData, WORKPULSE_SERVER_URL: BASE, ELECTRON_ENABLE_LOGGING: '1' },
    });
    const win = await app.firstWindow();
    await win.waitForSelector('#view-login:not([hidden])', { timeout: 20000 });
    assert.equal(await win.inputValue('#server'), BASE, 'server URL prefilled from config');
    await win.fill('#email', 'emp@e2e.test');
    await win.fill('#password', 'wrong-password1');
    await win.click('#login-btn');
    await win.waitForSelector('#login-error:not([hidden])');
    assert.match(await win.textContent('#login-error'), /wrong email or password/i);
    await win.fill('#password', 'Employee123');
    await win.click('#login-btn');
    await win.waitForSelector('#view-consent:not([hidden])', { timeout: 15000 });
    await win.screenshot({ path: path.join(SHOTS_DIR, 'agent-consent.png') });
    await win.click('#consent-btn');
    await win.waitForSelector('#view-main:not([hidden])');
    await win.waitForFunction(() => document.querySelector('#status-pill').textContent.match(/working|idle/i), null, { timeout: 15000 });
    console.log(`agent is tracking; waiting ${TRACK_SECONDS}s…`);
    await sleep(TRACK_SECONDS * 1000);
    await win.screenshot({ path: path.join(SHOTS_DIR, 'agent-main.png') });

    // Stop tracking via the UI: flushes everything held back and uploads.
    await win.click('#toggle');
    await win.waitForFunction(() => /not tracking/i.test(document.querySelector('#status-pill').textContent), null, { timeout: 10000 });
    for (let i = 0; i < 40; i++) {
      if (/All data uploaded/.test(await win.textContent('#sync-text'))) break;
      await sleep(500);
    }

    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const day = (await api('GET', `/api/employees/${emp.id}/day?date=${today}`, { cookie })).data;
    const users = (await api('GET', '/api/users', { cookie })).data.users;
    const me = users.find((u) => u.id === emp.id);
    console.log(JSON.stringify({ attendance: day.attendance, sessions: day.sessions, screenshots: day.screenshots.length, devices: me.devices, presence: me.presence }, null, 2));

    assert.equal(me.devices, 1, 'device registered');
    assert.ok(day.attendance.tracked_s >= TRACK_SECONDS - 10, `tracked ${day.attendance.tracked_s}s`);
    assert.ok(day.attendance.tracked_s <= TRACK_SECONDS + 30, `not over-counted (${day.attendance.tracked_s}s)`);
    assert.ok(day.sessions.length >= 1 && day.sessions[0].ended_at, 'session opened and closed');
    assert.ok(day.screenshots.length >= 1, 'at least one screenshot uploaded');
    const shot = await fetch(`${BASE}/api/screenshots/${day.screenshots[0].id}/image`, { headers: { Cookie: cookie } });
    assert.equal(shot.status, 200);
    fs.writeFileSync(path.join(os.tmpdir(), 'wp-e2e-shot.jpg'), Buffer.from(await shot.arrayBuffer()));
    console.log('E2E PASSED');
  } finally {
    await app?.close().catch(() => {});
    server.kill();
  }
})().catch((e) => {
  console.error('E2E FAILED:', e);
  process.exit(1);
});
