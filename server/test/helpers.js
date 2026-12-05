import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp, consoleLogger } from '../src/app.js';
import { zonedTimeToUtc } from '../src/lib/time.js';

export const ADMIN = { email: 'owner@findeependence.test', password: 'Owner12345' };

export function makeServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-test-'));
  const built = createApp({
    dataDir,
    dbFile: ':memory:',
    jwtSecret: 'test-secret',
    log: consoleLogger('silent'),
    loginRateLimit: 10_000,
  });
  return { ...built, dataDir, cleanup: () => fs.rmSync(dataDir, { recursive: true, force: true }) };
}

/** A supertest agent that keeps the session cookie and sends the CSRF header. */
export function browser(app) {
  const agent = request.agent(app);
  const wrap = (method) => (url) => agent[method](url).set('X-FD-Client', 'dashboard');
  return { get: (u) => agent.get(u), post: wrap('post'), patch: wrap('patch'), put: wrap('put'), delete: wrap('delete'), raw: agent };
}

export async function setupAdmin(app) {
  const b = browser(app);
  await b
    .post('/api/auth/setup')
    .send({ company_name: 'FinDeependence', name: 'Owner', ...ADMIN })
    .expect(201);
  return b;
}

export async function createEmployee(adminBrowser, fields = {}) {
  const body = {
    name: 'Asha Patel',
    email: `asha${Math.random().toString(36).slice(2, 7)}@findeependence.test`,
    password: 'Employee123',
    role: 'employee',
    ...fields,
  };
  const res = await adminBrowser.post('/api/users').send(body).expect(201);
  return { id: res.body.id, ...body };
}

export async function agentLogin(app, emp, deviceId = 'device-' + Math.random().toString(36).slice(2, 10)) {
  const res = await request(app)
    .post('/api/agent/login')
    .send({ email: emp.email, password: emp.password, device: { id: deviceId, hostname: 'PC-01', os: 'win32', agent_version: '1.0.0' } })
    .expect(200);
  const token = res.body.device_token;
  const call = (method, url) => request(app)[method](url).set('Authorization', `Bearer ${token}`);
  return { token, deviceId: res.body.device_id, body: res.body, post: (u) => call('post', u), get: (u) => call('get', u) };
}

/** IST wall-clock -> UTC ms. */
export const ist = (date, time) => zonedTimeToUtc(date, time, 'Asia/Kolkata');

/** Build per-minute rows between two instants (ms), with idle windows [[startMs, endMs], ...]. */
export function minutesBetween(startMs, endMs, { idle = [], inputRatio = 0.7 } = {}) {
  const rows = [];
  for (let m = Math.floor(startMs / 60000); m * 60000 < endMs; m++) {
    const ms = m * 60000;
    const segStart = Math.max(ms, startMs);
    const segEnd = Math.min(ms + 60000, endMs);
    const tracked = Math.round((segEnd - segStart) / 1000);
    let idleS = 0;
    for (const [a, b] of idle) idleS += Math.max(0, Math.min(segEnd, b) - Math.max(segStart, a)) / 1000;
    idleS = Math.round(idleS);
    const input = Math.floor((tracked - idleS) * inputRatio);
    rows.push({ minute: m, tracked_s: tracked, idle_s: idleS, input_s: input, keys: input * 2, mouse: input * 5 });
  }
  return rows;
}

/** Split a usage window into agent-style segments of at most 5 minutes. */
export function segmentsBetween(startMs, endMs, fields) {
  const out = [];
  for (let t = startMs; t < endMs; t += 300_000) {
    out.push({ id: uid('s'), start_ms: t, end_ms: Math.min(endMs, t + 300_000), ...fields });
  }
  return out;
}

let n = 0;
export const uid = (p = 'id') => `${p}-${Date.now().toString(36)}-${(n++).toString(36)}-x`;
