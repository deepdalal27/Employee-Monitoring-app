import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { dateParam, fmtHours, h, HttpError, intParam, sendCsv } from '../lib/http.js';
import { addDays, dayRangeUtc, eachDate, localDate, today } from '../lib/time.js';

function hhmm(ms, tz) {
  if (!ms) return '';
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
}
function minToHHMM(m) {
  if (m === null || m === undefined) return '';
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export function dataRoutes({ db, auth, people, analytics, settings, dataDir, audit }) {
  const r = Router();
  r.use(auth.requireUser);
  const tz = () => settings.get('timezone');

  function range(q, defaultDays = 7) {
    const to = dateParam(q.to, 'to', today(tz()));
    const from = dateParam(q.from, 'from', addDays(to, -(defaultDays - 1)));
    if (from > to) throw new HttpError(400, '"from" must be on or before "to"');
    eachDate(from, to); // enforces the max range
    return { from, to };
  }

  // ---------------- overview ----------------
  r.get(
    '/dashboard/overview',
    h((req, res) => {
      const date = dateParam(req.query.date, 'date', today(tz()));
      const users = people.scope(req.user, req.query);
      const ids = users.map((u) => u.id);
      const s = settings.all();
      const att = analytics.attendance(users, date, date);
      const pres = people.presence(ids);
      const apps = analytics.appsReport(users, date, date);
      const hourly = analytics.hourly(ids, date);

      const prodTotals = { productive: 0, unproductive: 0, neutral: 0 };
      for (const a of apps) for (const c of Object.keys(prodTotals)) prodTotals[c] += a.split[c];

      const counts = { present: 0, half_day: 0, absent: 0, leave: 0, holiday: 0, weekend: 0, upcoming: 0, not_joined: 0, late: 0 };
      let worked = 0;
      let input = 0;
      let active = 0;
      let idle = 0;
      for (const a of att) {
        counts[a.status] += 1;
        if (a.late) counts.late += 1;
        worked += a.worked_s;
        idle += a.idle_s;
        input += a.input_s;
        active += a.worked_s - a.manual_s;
      }
      const live = users.map((u) => {
        const a = att.find((x) => x.user_id === u.id);
        return {
          user_id: u.id,
          name: u.name,
          team_name: u.team_name,
          designation: u.designation,
          presence: pres.get(u.id) || { state: 'offline', last_seen: null },
          status: a.status,
          late: a.late,
          first_in: a.first_in,
          last_out: a.last_out,
          worked_s: a.worked_s,
          idle_s: a.idle_s,
          activity_pct: a.activity_pct,
        };
      });
      const onlineNow = live.filter((l) => ['working', 'idle'].includes(l.presence.state)).length;

      // Alerts worth a manager's attention today.
      const alerts = [];
      for (const l of live) {
        if (l.late) alerts.push({ type: 'late', user_id: l.user_id, name: l.name, at: l.first_in });
        if (l.activity_pct !== null && l.worked_s > 1800 && l.activity_pct < s.low_activity_pct) {
          alerts.push({ type: 'low_activity', user_id: l.user_id, name: l.name, value: l.activity_pct });
        }
        if (l.presence.state === 'idle') alerts.push({ type: 'idle_now', user_id: l.user_id, name: l.name, at: l.presence.last_seen });
        if (l.status === 'absent' && date === today(tz())) alerts.push({ type: 'not_started', user_id: l.user_id, name: l.name });
      }
      const unprod = apps.filter((a) => a.split.unproductive > 1800).sort((a, b) => b.split.unproductive - a.split.unproductive).slice(0, 3);
      for (const a of unprod) alerts.push({ type: 'unproductive_site', name: a.name, value: a.split.unproductive });

      res.json({
        date,
        kpis: {
          employees: users.length,
          online_now: onlineNow,
          ...counts,
          worked_s: worked,
          idle_s: idle,
          avg_worked_s: counts.present + counts.half_day ? Math.round(worked / Math.max(1, att.filter((a) => a.worked_s > 0).length)) : 0,
          activity_pct: active > 0 ? Math.round((input / active) * 100) : null,
          productivity: prodTotals,
        },
        live,
        hourly,
        top_apps: apps.slice(0, 10),
        alerts,
      });
    }),
  );

  r.get(
    '/live',
    h((req, res) => {
      const users = people.scope(req.user, req.query);
      const pres = people.presence(users.map((u) => u.id));
      res.json({
        users: users.map((u) => ({ user_id: u.id, name: u.name, team_name: u.team_name, presence: pres.get(u.id) || { state: 'offline' } })),
      });
    }),
  );

  // ---------------- one employee, one day ----------------
  r.get(
    '/employees/:id/day',
    h((req, res) => {
      const id = intParam(req.params.id, 'id');
      auth.assertCanSee(req.user, id);
      const date = dateParam(req.query.date, 'date', today(tz()));
      const users = people.list(req.user, { userId: id, includeDisabled: true });
      if (!users.length) throw new HttpError(404, 'Employee not found');
      const [att] = analytics.attendance(users, date, date);
      const [sum] = analytics.summary(users, date, date);
      const [s, e] = dayRangeUtc(date, tz());
      const screenshots = db
        .prepare(
          `SELECT id, taken_at, screen, screens, activity_pct, app, title, domain, blurred
             FROM screenshots WHERE user_id = ? AND taken_at >= ? AND taken_at < ? ORDER BY taken_at, screen`,
        )
        .all(id, s, e);
      const sessions = db
        .prepare('SELECT id, started_at, ended_at, end_reason FROM work_sessions WHERE user_id = ? AND started_at < ? AND (ended_at IS NULL OR ended_at >= ?) ORDER BY started_at')
        .all(id, e, s);
      const manual = db
        .prepare("SELECT id, start_ms, end_ms, reason, status FROM time_requests WHERE user_id = ? AND start_ms < ? AND end_ms > ? AND status != 'cancelled' ORDER BY start_ms")
        .all(id, e, s);
      res.json({
        date,
        user: users[0],
        presence: people.presence([id]).get(id) || { state: 'offline' },
        attendance: att,
        summary: sum,
        timeline: analytics.timeline(id, date),
        hourly: analytics.hourly([id], date),
        apps: analytics.appsReport(users, date, date),
        screenshots,
        sessions,
        manual,
      });
    }),
  );

  // ---------------- screenshots ----------------
  r.get(
    '/screenshots',
    h((req, res) => {
      const date = dateParam(req.query.date, 'date', today(tz()));
      const users = people.scope(req.user, req.query);
      const ids = users.map((u) => u.id);
      const [s, e] = dayRangeUtc(date, tz());
      const rows = ids.length
        ? db
            .prepare(
              `SELECT sc.id, sc.user_id, u.name, sc.taken_at, sc.screen, sc.screens, sc.activity_pct, sc.app, sc.title, sc.domain, sc.blurred
                 FROM screenshots sc JOIN users u ON u.id = sc.user_id
                WHERE sc.taken_at >= ? AND sc.taken_at < ? AND sc.user_id IN (${ids.map(() => '?').join(',')})
                ORDER BY sc.taken_at DESC LIMIT 2000`,
            )
            .all(s, e, ...ids)
        : [];
      res.json({ date, screenshots: rows });
    }),
  );

  function screenshotFor(req) {
    const row = db.prepare('SELECT * FROM screenshots WHERE id = ?').get(req.params.id);
    if (!row) throw new HttpError(404, 'Screenshot not found');
    auth.assertCanSee(req.user, row.user_id);
    return row;
  }

  function sendFile(res, rel) {
    const abs = path.resolve(dataDir, rel);
    if (!abs.startsWith(path.resolve(dataDir) + path.sep) || !fs.existsSync(abs)) throw new HttpError(404, 'File missing');
    res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
    res.sendFile(abs);
  }

  r.get(
    '/screenshots/:id/image',
    h((req, res) => sendFile(res, screenshotFor(req).file)),
  );
  r.get(
    '/screenshots/:id/thumb',
    h((req, res) => {
      const row = screenshotFor(req);
      sendFile(res, row.thumb || row.file);
    }),
  );

  r.delete(
    '/screenshots/:id',
    auth.requireRole('admin'),
    h((req, res) => {
      const row = screenshotFor(req);
      for (const f of [row.file, row.thumb]) if (f) fs.rmSync(path.join(dataDir, f), { force: true });
      db.prepare('DELETE FROM screenshots WHERE id = ?').run(row.id);
      audit(req.user.id, 'screenshot.deleted', `screenshot:${row.id}`, { user_id: row.user_id, taken_at: row.taken_at });
      res.json({ ok: true });
    }),
  );

  // ---------------- apps & websites ----------------
  r.get(
    '/reports/apps',
    h((req, res) => {
      const { from, to } = range(req.query);
      const users = people.scope(req.user, req.query);
      const rows = analytics.appsReport(users, from, to);
      if (req.query.format === 'csv') {
        return sendCsv(res, `apps_${from}_${to}.csv`, rows, [
          { label: 'Type', key: 'kind' },
          { label: 'Name', key: 'name' },
          { label: 'Category', value: (x) => (x.mixed ? `${x.category} (varies by team)` : x.category) },
          { label: 'Hours', value: (x) => fmtHours(x.seconds) },
          { label: 'Productive hours', value: (x) => fmtHours(x.split.productive) },
          { label: 'Unproductive hours', value: (x) => fmtHours(x.split.unproductive) },
          { label: 'Employees', key: 'users' },
        ]);
      }
      res.json({ from, to, rows });
    }),
  );

  // ---------------- attendance ----------------
  r.get(
    '/attendance',
    h((req, res) => {
      const { from, to } = range(req.query, 31);
      const users = people.scope(req.user, req.query);
      const records = analytics.attendance(users, from, to);
      if (req.query.format === 'csv') {
        const names = new Map(users.map((u) => [u.id, u]));
        return sendCsv(res, `attendance_${from}_${to}.csv`, records, [
          { label: 'Employee', value: (x) => names.get(x.user_id).name },
          { label: 'Code', value: (x) => names.get(x.user_id).employee_code },
          { label: 'Date', key: 'date' },
          { label: 'Status', key: 'status' },
          { label: 'Leave type', key: 'leave_type' },
          { label: 'First in', value: (x) => hhmm(x.first_in, tz()) },
          { label: 'Last out', value: (x) => hhmm(x.last_out, tz()) },
          { label: 'Total hours', value: (x) => fmtHours(x.tracked_s + x.manual_s) },
          { label: 'Worked hours', value: (x) => fmtHours(x.worked_s) },
          { label: 'Idle hours', value: (x) => fmtHours(x.idle_s) },
          { label: 'Late', value: (x) => (x.late ? 'Yes' : '') },
          { label: 'Left early', value: (x) => (x.early_leave ? 'Yes' : '') },
        ]);
      }
      res.json({
        from,
        to,
        users: users.map((u) => ({ id: u.id, name: u.name, team_name: u.team_name, employee_code: u.employee_code })),
        records,
      });
    }),
  );

  // ---------------- timesheets ----------------
  r.get(
    '/timesheets',
    h((req, res) => {
      const { from, to } = range(req.query, 7);
      const users = people.scope(req.user, req.query);
      const records = analytics.attendance(users, from, to);
      const dates = eachDate(from, to);
      const rows = users.map((u) => {
        const mine = records.filter((r) => r.user_id === u.id);
        const days = Object.fromEntries(mine.map((r) => [r.date, { worked_s: r.worked_s, idle_s: r.idle_s, manual_s: r.manual_s, status: r.status }]));
        return {
          user_id: u.id,
          name: u.name,
          employee_code: u.employee_code,
          team_name: u.team_name,
          days,
          total_worked_s: mine.reduce((a, r) => a + r.worked_s, 0),
          total_idle_s: mine.reduce((a, r) => a + r.idle_s, 0),
        };
      });
      if (req.query.format === 'csv') {
        return sendCsv(res, `timesheet_${from}_${to}.csv`, rows, [
          { label: 'Employee', key: 'name' },
          { label: 'Code', key: 'employee_code' },
          ...dates.map((d) => ({ label: d, value: (x) => fmtHours(x.days[d]?.worked_s || 0) })),
          { label: 'Total worked hours', value: (x) => fmtHours(x.total_worked_s) },
          { label: 'Total idle hours', value: (x) => fmtHours(x.total_idle_s) },
        ]);
      }
      res.json({ from, to, dates, rows });
    }),
  );

  // ---------------- summary & daily reports ----------------
  r.get(
    '/reports/summary',
    h((req, res) => {
      const { from, to } = range(req.query);
      const users = people.scope(req.user, req.query);
      const rows = analytics.summary(users, from, to);
      if (req.query.format === 'csv') {
        return sendCsv(res, `summary_${from}_${to}.csv`, rows, [
          { label: 'Employee', key: 'name' },
          { label: 'Code', key: 'employee_code' },
          { label: 'Team', key: 'team_name' },
          { label: 'Present days', key: 'present_days' },
          { label: 'Half days', key: 'half_days' },
          { label: 'Absent days', key: 'absent_days' },
          { label: 'Leave days', key: 'leave_days' },
          { label: 'Late days', key: 'late_days' },
          { label: 'Avg first in', value: (x) => minToHHMM(x.avg_first_in_min) },
          { label: 'Avg last out', value: (x) => minToHHMM(x.avg_last_out_min) },
          { label: 'Total hours', value: (x) => fmtHours(x.tracked_s + x.manual_s) },
          { label: 'Worked hours', value: (x) => fmtHours(x.worked_s) },
          { label: 'Idle hours', value: (x) => fmtHours(x.idle_s) },
          { label: 'Manual hours', value: (x) => fmtHours(x.manual_s) },
          { label: 'Activity %', key: 'activity_pct' },
          { label: 'Productive hours', value: (x) => fmtHours(x.productive_s) },
          { label: 'Unproductive hours', value: (x) => fmtHours(x.unproductive_s) },
          { label: 'Productivity %', key: 'productivity_pct' },
        ]);
      }
      res.json({ from, to, rows });
    }),
  );

  r.get(
    '/reports/daily',
    h((req, res) => {
      const { from, to } = range(req.query);
      const users = people.scope(req.user, req.query);
      const records = analytics.attendance(users, from, to);
      const byDate = new Map(eachDate(from, to).map((d) => [d, { date: d, worked_s: 0, idle_s: 0, input_s: 0, active_s: 0, present: 0, late: 0 }]));
      for (const r of records) {
        const b = byDate.get(r.date);
        b.worked_s += r.worked_s;
        b.idle_s += r.idle_s;
        b.input_s += r.input_s;
        b.active_s += r.worked_s - r.manual_s;
        if (r.status === 'present' || r.status === 'half_day') b.present += 1;
        if (r.late) b.late += 1;
      }
      res.json({
        from,
        to,
        days: [...byDate.values()].map((b) => ({ ...b, activity_pct: b.active_s ? Math.round((b.input_s / b.active_s) * 100) : null })),
      });
    }),
  );

  r.get(
    '/me/today',
    h((req, res) => {
      const date = today(tz());
      const users = people.list(req.user, { userId: req.user.id, includeDisabled: true });
      const [att] = analytics.attendance(users, date, date);
      res.json({ date, attendance: att, server_date: localDate(Date.now(), tz()) });
    }),
  );

  return r;
}
