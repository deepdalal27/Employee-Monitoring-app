import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import { makeServer, browser, setupAdmin, createEmployee, agentLogin, ist, minutesBetween, segmentsBetween, uid, ADMIN } from './helpers.js';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7), Buffer.from([0xff, 0xd9])]);

// A fixed past Tuesday in IST so results never depend on "today".
const DAY = '2026-12-01';

describe('setup & authentication', () => {
  let srv;
  before(() => (srv = makeServer()));
  after(() => srv.cleanup());

  test('first-run setup creates the admin exactly once', async () => {
    const s0 = await request(srv.app).get('/api/auth/setup').expect(200);
    assert.equal(s0.body.needs_setup, true);
    const admin = await setupAdmin(srv.app);
    const me = await admin.get('/api/auth/me').expect(200);
    assert.equal(me.body.user.role, 'admin');
    await browser(srv.app)
      .post('/api/auth/setup')
      .send({ company_name: 'X', name: 'Y', email: 'y@y.test', password: 'Abcdefg123' })
      .expect(409);
  });

  test('login rejects wrong password and accepts the right one', async () => {
    await browser(srv.app).post('/api/auth/login').send({ email: ADMIN.email, password: 'nope' }).expect(401);
    const b = browser(srv.app);
    await b.post('/api/auth/login').send(ADMIN).expect(200);
    await b.get('/api/users').expect(200);
  });

  test('cookie-authenticated writes require the client header (CSRF)', async () => {
    const b = browser(srv.app);
    await b.post('/api/auth/login').send(ADMIN).expect(200);
    await b.raw.post('/api/teams').send({ name: 'Audit' }).expect(403);
    await b.post('/api/teams').send({ name: 'Audit' }).expect(201);
  });

  test('weak passwords are refused', async () => {
    const b = browser(srv.app);
    await b.post('/api/auth/login').send(ADMIN).expect(200);
    const r = await b.post('/api/users').send({ name: 'A', email: 'a@a.test', password: 'short', role: 'employee' }).expect(400);
    assert.match(r.body.error, /password/i);
  });

  test('disabling an employee revokes their agent immediately', async () => {
    const admin = browser(srv.app);
    await admin.post('/api/auth/login').send(ADMIN).expect(200);
    const emp = await createEmployee(admin);
    const agent = await agentLogin(srv.app, emp);
    await agent.get('/api/agent/config').expect(200);
    await admin.patch(`/api/users/${emp.id}`).send({ status: 'disabled' }).expect(200);
    await agent.get('/api/agent/config').expect(401);
  });
});

describe('agent ingest accuracy', () => {
  let srv, admin, emp, agent;
  before(async () => {
    srv = makeServer();
    admin = await setupAdmin(srv.app);
    emp = await createEmployee(admin, { name: 'Ravi Shah' });
    agent = await agentLogin(srv.app, emp);
  });
  after(() => srv.cleanup());

  test('a retried batch is applied exactly once', async () => {
    const start = ist(DAY, '10:00');
    const minutes = minutesBetween(start, start + 10 * 60000, { inputRatio: 0.5 });
    const batch = { batch_id: uid('b'), sent_at: Date.now(), minutes, segments: [], sessions: [] };
    const r1 = await agent.post('/api/agent/ingest').send(batch).expect(200);
    assert.equal(r1.body.result, 'applied');
    const r2 = await agent.post('/api/agent/ingest').send(batch).expect(200);
    assert.equal(r2.body.result, 'duplicate');
    const row = srv.db.prepare('SELECT SUM(tracked_s) AS t FROM activity_minutes WHERE user_id = ?').get(emp.id);
    assert.equal(row.t, 600);
  });

  test('partial minutes from two batches add up but never exceed 60 s', async () => {
    const m = Math.floor(ist(DAY, '11:00') / 60000);
    const send = (tracked) =>
      agent
        .post('/api/agent/ingest')
        .send({ batch_id: uid('b'), sent_at: Date.now(), minutes: [{ minute: m, tracked_s: tracked, idle_s: 0, input_s: tracked }] })
        .expect(200);
    await send(25);
    await send(20);
    let row = srv.db.prepare('SELECT tracked_s FROM activity_minutes WHERE user_id = ? AND minute = ?').get(emp.id, m);
    assert.equal(row.tracked_s, 45);
    await send(40);
    row = srv.db.prepare('SELECT tracked_s, input_s FROM activity_minutes WHERE user_id = ? AND minute = ?').get(emp.id, m);
    assert.equal(row.tracked_s, 60);
    assert.ok(row.input_s <= 60);
  });

  test('a PC clock that is 10 minutes slow is corrected', async () => {
    const realStart = Date.now() - 30 * 60000;
    const skew = -10 * 60000; // agent clock behind the server
    const seg = { id: uid('s'), start_ms: realStart + skew, end_ms: realStart + skew + 120000, app: 'EXCEL.EXE', title: 'Budget.xlsx' };
    const res = await agent
      .post('/api/agent/ingest')
      .send({ batch_id: uid('b'), sent_at: Date.now() + skew, segments: [seg] })
      .expect(200);
    assert.ok(Math.abs(res.body.clock_offset_ms - 600000) < 5000);
    const row = srv.db.prepare('SELECT start_ms, duration_s FROM app_segments WHERE id = ?').get(seg.id);
    assert.ok(Math.abs(row.start_ms - realStart) < 5000);
    assert.equal(row.duration_s, 120);
  });

  test('data from the future is rejected', async () => {
    const future = Date.now() + 3600_000;
    await agent
      .post('/api/agent/ingest')
      .send({ batch_id: uid('b'), sent_at: Date.now(), segments: [{ id: uid('s'), start_ms: future, end_ms: future + 1000, app: 'x' }] })
      .expect(200);
    const n = srv.db.prepare('SELECT COUNT(*) AS n FROM app_segments WHERE start_ms >= ?').get(future).n;
    assert.equal(n, 0);
  });

  test('two devices in the same minute are not double counted', async () => {
    const emp2 = await createEmployee(admin, { name: 'Two Devices' });
    const a1 = await agentLogin(srv.app, emp2, 'laptop-aaaaaa');
    const a2 = await agentLogin(srv.app, emp2, 'desktop-bbbbbb');
    const start = ist(DAY, '14:00');
    const minutes = minutesBetween(start, start + 30 * 60000);
    for (const a of [a1, a2]) await a.post('/api/agent/ingest').send({ batch_id: uid('b'), sent_at: Date.now(), minutes }).expect(200);
    const att = await admin.get(`/api/attendance?from=${DAY}&to=${DAY}&user_id=${emp2.id}`).expect(200);
    assert.equal(att.body.records[0].tracked_s, 30 * 60);
  });
});

describe('attendance, reports and productivity', () => {
  let srv, admin, emp, agent;
  before(async () => {
    srv = makeServer();
    admin = await setupAdmin(srv.app);
    emp = await createEmployee(admin, { name: 'Neha Joshi', employee_code: 'FD-007' });
    agent = await agentLogin(srv.app, emp);
    // 09:52:20 → 18:40 IST with a 30-minute idle stretch at 13:00 (late arrival).
    const start = ist(DAY, '09:52') + 20_000;
    const end = ist(DAY, '18:40');
    const idle = [[ist(DAY, '13:00'), ist(DAY, '13:30')]];
    const minutes = minutesBetween(start, end, { idle, inputRatio: 0.6 });
    const segments = [
      ...segmentsBetween(start, ist(DAY, '12:00'), { app: 'EXCEL.EXE', title: 'GST reco.xlsx' }),
      ...segmentsBetween(ist(DAY, '12:00'), ist(DAY, '12:30'), { app: 'chrome.exe', title: 'YouTube', url: 'https://www.youtube.com/watch?v=1', domain: 'youtube.com' }),
      ...segmentsBetween(ist(DAY, '12:30'), ist(DAY, '13:00'), { app: 'notepad.exe', title: 'notes.txt' }),
    ];
    const sessions = [{ id: uid('w'), started_at: start, ended_at: end, end_reason: 'stopped' }];
    await agent.post('/api/agent/ingest').send({ batch_id: uid('b'), sent_at: Date.now(), minutes, segments, sessions }).expect(200);
  });
  after(() => srv.cleanup());

  test('first-in / last-out are exact to the second; late is flagged', async () => {
    const r = await admin.get(`/api/attendance?from=${DAY}&to=${DAY}&user_id=${emp.id}`).expect(200);
    const a = r.body.records[0];
    assert.equal(a.first_in, ist(DAY, '09:52') + 20_000);
    assert.equal(a.last_out, ist(DAY, '18:40'));
    assert.equal(a.status, 'present');
    assert.equal(a.late, true);
    assert.equal(a.early_leave, false);
    const total = ist(DAY, '18:40') - (ist(DAY, '09:52') + 20_000);
    assert.equal(a.tracked_s, total / 1000);
    assert.equal(a.idle_s, 30 * 60);
    assert.equal(a.worked_s, total / 1000 - 30 * 60);
  });

  test('summary report: activity and productivity percentages', async () => {
    const r = await admin.get(`/api/reports/summary?from=${DAY}&to=${DAY}&user_id=${emp.id}`).expect(200);
    const s = r.body.rows[0];
    assert.equal(s.present_days, 1);
    assert.equal(s.late_days, 1);
    assert.ok(s.activity_pct >= 59 && s.activity_pct <= 60, `activity ${s.activity_pct}`);
    const excel = ist(DAY, '12:00') - (ist(DAY, '09:52') + 20_000);
    assert.equal(s.productive_s, excel / 1000);
    assert.equal(s.unproductive_s, 30 * 60);
    assert.equal(s.neutral_s, 30 * 60);
  });

  test('re-categorising a site updates reports retroactively', async () => {
    await admin.post('/api/rules').send({ match_type: 'domain', pattern: 'https://www.youtube.com/', category: 'productive' }).expect(201);
    const r = await admin.get(`/api/reports/summary?from=${DAY}&to=${DAY}&user_id=${emp.id}`).expect(200);
    assert.equal(r.body.rows[0].unproductive_s, 0);
  });

  test('timeline marks the idle stretch', async () => {
    const r = await admin.get(`/api/employees/${emp.id}/day?date=${DAY}`).expect(200);
    const idle = r.body.timeline.spans.filter((s) => s.state === 'idle');
    assert.equal(idle.length, 1);
    assert.equal(idle[0].start, ist(DAY, '13:00'));
    assert.equal(idle[0].end, ist(DAY, '13:30'));
    assert.equal(r.body.hourly[13].idle_s, 30 * 60);
  });

  test('websites are stored as the site name only', async () => {
    const rows = srv.db.prepare("SELECT url, domain FROM app_segments WHERE user_id = ? AND app = 'chrome.exe'").all(emp.id);
    assert.ok(rows.length > 0);
    for (const r of rows) {
      assert.equal(r.url, null);
      assert.equal(r.domain, 'youtube.com');
    }
  });

  test('CSV exports escape spreadsheet formulas', async () => {
    await admin.patch(`/api/users/${emp.id}`).send({ name: '=HYPERLINK("x")' }).expect(200);
    const r = await admin.get(`/api/reports/summary?from=${DAY}&to=${DAY}&format=csv`).expect(200);
    assert.match(r.headers['content-type'], /text\/csv/);
    assert.match(r.text, /'=HYPERLINK/);
  });

  test('absent on a working day, weekend on Sunday', async () => {
    const r = await admin.get(`/api/attendance?from=2026-11-28&to=2026-11-29&user_id=${emp.id}`).expect(200);
    assert.deepEqual(
      r.body.records.map((x) => x.status),
      ['absent', 'weekend'], // Saturday is a working day by default; Sunday is not
    );
  });

  test('admin attendance override wins', async () => {
    await admin.put('/api/attendance/override').send({ user_id: emp.id, date: '2026-11-28', status: 'present', note: 'Client visit' }).expect(200);
    const r = await admin.get(`/api/attendance?from=2026-11-28&to=2026-11-28&user_id=${emp.id}`).expect(200);
    assert.equal(r.body.records[0].status, 'present');
    assert.equal(r.body.records[0].overridden, true);
  });
});

describe('roles, leaves and manual time', () => {
  let srv, admin, mgr, mgrB, emp, other, empB;
  before(async () => {
    srv = makeServer();
    admin = await setupAdmin(srv.app);
    const t1 = (await admin.post('/api/teams').send({ name: 'Accounts' }).expect(201)).body.id;
    const t2 = (await admin.post('/api/teams').send({ name: 'Research' }).expect(201)).body.id;
    const mgrUser = await createEmployee(admin, { name: 'Manager', role: 'manager', team_id: t1, managed_team_ids: [t1] });
    emp = await createEmployee(admin, { name: 'In team', team_id: t1 });
    other = await createEmployee(admin, { name: 'Other team', team_id: t2 });
    mgr = browser(srv.app);
    await mgr.post('/api/auth/login').send({ email: mgrUser.email, password: mgrUser.password }).expect(200);
    mgrB = mgrUser;
    empB = browser(srv.app);
    await empB.post('/api/auth/login').send({ email: emp.email, password: emp.password }).expect(200);
  });
  after(() => srv.cleanup());

  test('managers see only their teams; employees only themselves', async () => {
    const list = await mgr.get('/api/users').expect(200);
    const names = list.body.users.map((u) => u.name).sort();
    assert.deepEqual(names, ['In team', 'Manager']);
    await mgr.get(`/api/employees/${other.id}/day?date=${DAY}`).expect(403);
    await mgr.get(`/api/employees/${emp.id}/day?date=${DAY}`).expect(200);
    await empB.get(`/api/employees/${other.id}/day?date=${DAY}`).expect(403);
    await empB.get(`/api/employees/${emp.id}/day?date=${DAY}`).expect(200);
    await empB.get('/api/devices').expect(403);
    await empB.patch('/api/settings').send({ idle_threshold_min: 1 }).expect(403);
  });

  test('leave: apply, manager approves, balance and attendance update', async () => {
    const r = await empB.post('/api/leaves').send({ leave_type: 'CL', start_date: '2026-12-07', end_date: '2026-12-08', reason: 'Family function' }).expect(201);
    assert.equal(r.body.status, 'pending');
    // Overlapping request is refused.
    await empB.post('/api/leaves').send({ leave_type: 'SL', start_date: '2026-12-08', end_date: '2026-12-08' }).expect(409);
    // An employee cannot approve their own leave.
    await empB.post(`/api/leaves/${r.body.id}/review`).send({ decision: 'approved' }).expect(403);
    await mgr.post(`/api/leaves/${r.body.id}/review`).send({ decision: 'approved' }).expect(200);
    const bal = await empB.get('/api/leaves/balance?year=2026').expect(200);
    const cl = bal.body.balance.find((b) => b.code === 'CL');
    assert.equal(cl.used, 2);
    assert.equal(cl.remaining, 10);
    const att = await admin.get(`/api/attendance?from=2026-12-07&to=2026-12-08&user_id=${emp.id}`).expect(200);
    assert.deepEqual(att.body.records.map((x) => x.status), ['leave', 'leave']);
  });

  test('manager cannot approve their own leave', async () => {
    const r = await mgr.post('/api/leaves').send({ leave_type: 'CL', start_date: '2026-12-14', end_date: '2026-12-14' }).expect(201);
    await mgr.post(`/api/leaves/${r.body.id}/review`).send({ decision: 'approved' }).expect(403);
    assert.ok(mgrB);
  });

  test('manual time cannot overlap tracked time', async () => {
    const agent = await agentLogin(srv.app, emp);
    const s = ist(DAY, '15:00');
    await agent.post('/api/agent/ingest').send({ batch_id: uid('b'), sent_at: Date.now(), minutes: minutesBetween(s, s + 600000) }).expect(200);
    await empB.post('/api/time-requests').send({ start_ms: s - 300000, end_ms: s + 300000, reason: 'Client meeting' }).expect(409);
    const ok = await empB.post('/api/time-requests').send({ start_ms: ist(DAY, '16:00'), end_ms: ist(DAY, '17:00'), reason: 'Client meeting' }).expect(201);
    await mgr.post(`/api/time-requests/${ok.body.id}/review`).send({ decision: 'approved' }).expect(200);
    const att = await admin.get(`/api/attendance?from=${DAY}&to=${DAY}&user_id=${emp.id}`).expect(200);
    assert.equal(att.body.records[0].manual_s, 3600);
    assert.equal(att.body.records[0].worked_s, 3600 + 600); // manual + tracked, no overlap
  });
});

describe('screenshots', () => {
  let srv, admin, emp, agent, empB;
  before(async () => {
    srv = makeServer();
    admin = await setupAdmin(srv.app);
    emp = await createEmployee(admin);
    agent = await agentLogin(srv.app, emp);
    empB = browser(srv.app);
    await empB.post('/api/auth/login').send({ email: emp.email, password: emp.password }).expect(200);
  });
  after(() => srv.cleanup());

  const meta = (id) => JSON.stringify({ id, sent_at: Date.now(), taken_at: Date.now() - 1000, activity_pct: 64, app: 'EXCEL.EXE', title: 'Book1' });

  test('upload, list, view, idempotent retry', async () => {
    const id = uid('shot');
    await agent.post('/api/agent/screenshots').field('meta', meta(id)).attach('image', JPEG, 'a.jpg').attach('thumb', JPEG, 't.jpg').expect(200);
    const again = await agent.post('/api/agent/screenshots').field('meta', meta(id)).attach('image', JPEG, 'a.jpg').expect(200);
    assert.equal(again.body.result, 'duplicate');
    const list = await admin.get(`/api/screenshots?user_id=${emp.id}`).expect(200);
    assert.equal(list.body.screenshots.length, 1);
    const img = await admin.get(`/api/screenshots/${id}/image`).expect(200);
    assert.equal(img.body[0], 0xff);
    // Employees can see their own screenshots (transparency) but cannot delete them.
    await empB.get(`/api/screenshots/${id}/thumb`).expect(200);
    await empB.delete(`/api/screenshots/${id}`).expect(403);
    await admin.delete(`/api/screenshots/${id}`).expect(200);
  });

  test('deleting an employee erases their data and screenshot files', async () => {
    const other = await createEmployee(admin, { name: 'Leaving Soon' });
    const otherAgent = await agentLogin(srv.app, other);
    const id = uid('shot');
    await otherAgent.post('/api/agent/screenshots').field('meta', meta(id)).attach('image', JPEG, 'a.jpg').attach('thumb', JPEG, 't.jpg').expect(200);
    const row = srv.db.prepare('SELECT file, thumb FROM screenshots WHERE id = ?').get(id);
    const files = [row.file, row.thumb].map((f) => path.join(srv.dataDir, f));
    for (const f of files) assert.ok(fs.existsSync(f));
    await admin.delete(`/api/users/${other.id}`).expect(200);
    for (const f of files) assert.equal(fs.existsSync(f), false);
    for (const t of ['screenshots', 'devices', 'activity_minutes', 'app_segments']) {
      assert.equal(srv.db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE user_id = ?`).get(other.id).n, 0);
    }
    await otherAgent.post('/api/agent/heartbeat').send({}).expect(401);
  });

  test('non-images are refused', async () => {
    await agent
      .post('/api/agent/screenshots')
      .field('meta', meta(uid('shot')))
      .attach('image', Buffer.from('<script>alert(1)</script>'), 'x.jpg')
      .expect(400);
  });
});

describe('today and who is reported on', () => {
  let srv, admin, emp, agent;
  before(async () => {
    srv = makeServer();
    admin = await setupAdmin(srv.app);
    emp = await createEmployee(admin, { name: 'Kabir Rao' });
    agent = await agentLogin(srv.app, emp);
  });
  after(() => srv.cleanup());

  test('a day still in progress is "present", not "half day"', async (t) => {
    const now = Date.now();
    const dayStart = ist(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now), '00:00');
    if (now - dayStart < 15 * 60_000) return t.skip('too early in the IST day to have 10 tracked minutes');
    // Office ends at 23:59, so the day is open; 10 minutes worked is above a 6-minute half day.
    await admin.patch('/api/settings').send({ work_end: '23:59', half_day_hours: 0.1, full_day_hours: 8, working_days: [0, 1, 2, 3, 4, 5, 6] }).expect(200);
    const start = now - 12 * 60_000;
    await agent.post('/api/agent/ingest').send({ batch_id: uid('b'), sent_at: now, minutes: minutesBetween(start, now - 60_000) }).expect(200);
    const res = await admin.get(`/api/me/today`).expect(200); // admin's own: untouched
    assert.equal(res.body.attendance.worked_s, 0);
    const att = await admin.get(`/api/attendance?user_id=${emp.id}&from=${res.body.date}&to=${res.body.date}`).expect(200);
    assert.equal(att.body.records[0].status, 'present');
  });

  test('accounts with tracking off are left out of reports, but can be opened by id', async () => {
    const me = await admin.get('/api/auth/me').expect(200);
    await admin.patch(`/api/users/${me.body.user.id}`).send({ tracking_enabled: false }).expect(200);
    const ov = await admin.get('/api/dashboard/overview').expect(200);
    assert.deepEqual(
      ov.body.live.map((l) => l.user_id),
      [emp.id],
    );
    assert.equal(ov.body.kpis.employees, 1);
    const one = await admin.get(`/api/attendance?user_id=${me.body.user.id}`).expect(200);
    assert.equal(one.body.users.length, 1);
    // The people list still shows everyone.
    const users = await admin.get('/api/users').expect(200);
    assert.equal(users.body.users.length, 2);
  });
});

describe('team-specific productivity rules', () => {
  test('the same site counts as productive for one team and neutral for another', async () => {
    const srv = makeServer();
    try {
      const admin = await setupAdmin(srv.app);
      const sales = (await admin.post('/api/teams').send({ name: 'Sales' }).expect(201)).body.id;
      const ops = (await admin.post('/api/teams').send({ name: 'Ops' }).expect(201)).body.id;
      const a = await createEmployee(admin, { name: 'Sales Person', team_id: sales });
      const b = await createEmployee(admin, { name: 'Ops Person', team_id: ops });
      await admin.post('/api/rules').send({ match_type: 'domain', pattern: 'linkedin.com', category: 'productive', team_id: sales }).expect(201);
      for (const [emp, mins] of [
        [a, 60],
        [b, 30],
      ]) {
        const ag = await agentLogin(srv.app, emp);
        const start = ist(DAY, '10:00');
        const end = start + mins * 60_000;
        await ag
          .post('/api/agent/ingest')
          .send({ batch_id: uid('b'), sent_at: Date.now(), minutes: minutesBetween(start, end), segments: segmentsBetween(start, end, { app: 'chrome', title: 'LinkedIn', domain: 'linkedin.com' }) })
          .expect(200);
      }
      const rep = await admin.get(`/api/reports/apps?from=${DAY}&to=${DAY}`).expect(200);
      const li = rep.body.rows.find((r) => r.domain === 'linkedin.com');
      assert.equal(li.seconds, 5400);
      assert.equal(li.mixed, true);
      assert.deepEqual(li.split, { productive: 3600, neutral: 1800, unproductive: 0 });
      const ov = await admin.get(`/api/dashboard/overview?date=${DAY}`).expect(200);
      assert.equal(ov.body.kpis.productivity.productive, 3600);
      assert.equal(ov.body.kpis.productivity.neutral, 1800);
    } finally {
      srv.cleanup();
    }
  });
});
