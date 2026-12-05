import { Router } from 'express';
import { z } from 'zod';
import { dateParam, h, HttpError, intParam } from '../lib/http.js';
import { addDays, today, weekday } from '../lib/time.js';

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export function hrRoutes({ db, auth, people, settings, audit }) {
  const r = Router();
  r.use(auth.requireUser);
  const tz = () => settings.get('timezone');

  /** Working days a leave consumes (weekends and holidays are free). */
  function leaveDays(start, end, half) {
    const s = settings.all();
    const holidays = new Set(db.prepare('SELECT date FROM holidays WHERE date BETWEEN ? AND ?').all(start, end).map((x) => x.date));
    let n = 0;
    for (let d = start; d <= end; d = addDays(d, 1)) {
      if (s.working_days.includes(weekday(d)) && !holidays.has(d)) n += 1;
    }
    return half ? n * 0.5 : n;
  }

  function visibleFilter(user, alias = 'l') {
    const ids = auth.visibleUserIds(user);
    return ids === null
      ? { sql: '1 = 1', args: [] }
      : { sql: `${alias}.user_id IN (${ids.map(() => '?').join(',')})`, args: ids };
  }

  // ---------------- leaves ----------------
  r.get(
    '/leaves',
    h((req, res) => {
      const f = visibleFilter(req.user);
      const where = [f.sql];
      const args = [...f.args];
      if (req.query.status) {
        where.push('l.status = ?');
        args.push(String(req.query.status));
      }
      if (req.query.user_id) {
        where.push('l.user_id = ?');
        args.push(intParam(req.query.user_id, 'user_id'));
      }
      if (req.query.mine === '1') {
        where.push('l.user_id = ?');
        args.push(req.user.id);
      }
      const rows = db
        .prepare(
          `SELECT l.*, u.name, u.employee_code, rv.name AS reviewer_name
             FROM leaves l JOIN users u ON u.id = l.user_id LEFT JOIN users rv ON rv.id = l.reviewed_by
            WHERE ${where.join(' AND ')} ORDER BY l.start_date DESC, l.id DESC LIMIT 500`,
        )
        .all(...args);
      res.json({
        leaves: rows.map((l) => ({ ...l, half_day: !!l.half_day, days: leaveDays(l.start_date, l.end_date, l.half_day), can_review: auth.canApprove(req.user, l.user_id) })),
      });
    }),
  );

  r.get(
    '/leaves/balance',
    h((req, res) => {
      const userId = req.query.user_id ? intParam(req.query.user_id, 'user_id') : req.user.id;
      auth.assertCanSee(req.user, userId);
      const year = String(req.query.year || today(tz()).slice(0, 4));
      const rows = db
        .prepare(
          `SELECT leave_type, start_date, end_date, half_day, status FROM leaves
            WHERE user_id = ? AND status IN ('approved','pending') AND start_date <= ? AND end_date >= ?`,
        )
        .all(userId, `${year}-12-31`, `${year}-01-01`);
      const balance = settings.get('leave_types').map((t) => {
        let used = 0;
        let pending = 0;
        for (const l of rows.filter((x) => x.leave_type === t.code)) {
          const s = l.start_date < `${year}-01-01` ? `${year}-01-01` : l.start_date;
          const e = l.end_date > `${year}-12-31` ? `${year}-12-31` : l.end_date;
          const d = leaveDays(s, e, l.half_day);
          if (l.status === 'approved') used += d;
          else pending += d;
        }
        return { ...t, used, pending, remaining: t.quota === null ? null : t.quota - used };
      });
      res.json({ year, user_id: userId, balance });
    }),
  );

  r.post(
    '/leaves',
    h((req, res) => {
      const b = z
        .object({
          leave_type: z.string().min(1).max(8),
          start_date: dateStr,
          end_date: dateStr,
          half_day: z.boolean().default(false),
          reason: z.string().trim().max(500).optional(),
          user_id: z.number().int().positive().optional(), // admins may file on someone's behalf
        })
        .parse(req.body);
      const userId = b.user_id ?? req.user.id;
      if (userId !== req.user.id && req.user.role !== 'admin') throw new HttpError(403, 'Only admins can apply on behalf of others');
      if (b.end_date < b.start_date) throw new HttpError(400, 'End date is before start date');
      if (b.half_day && b.start_date !== b.end_date) throw new HttpError(400, 'A half-day leave must be a single day');
      const type = settings.get('leave_types').find((t) => t.code === b.leave_type);
      if (!type) throw new HttpError(400, 'Unknown leave type');
      if (leaveDays(b.start_date, b.end_date, b.half_day) === 0) throw new HttpError(400, 'Those dates are all weekends or holidays');
      const overlap = db
        .prepare(
          `SELECT 1 FROM leaves WHERE user_id = ? AND status IN ('pending','approved') AND start_date <= ? AND end_date >= ?`,
        )
        .get(userId, b.end_date, b.start_date);
      if (overlap) throw new HttpError(409, 'You already have a leave request covering some of these dates');
      const autoApprove = req.user.role === 'admin';
      const info = db
        .prepare(
          `INSERT INTO leaves (user_id, leave_type, start_date, end_date, half_day, reason, status, reviewed_by, reviewed_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          userId,
          b.leave_type,
          b.start_date,
          b.end_date,
          b.half_day ? 1 : 0,
          b.reason || null,
          autoApprove ? 'approved' : 'pending',
          autoApprove ? req.user.id : null,
          autoApprove ? Date.now() : null,
          Date.now(),
        );
      audit(req.user.id, 'leave.requested', `leave:${info.lastInsertRowid}`, { user_id: userId, ...b });
      res.status(201).json({ id: Number(info.lastInsertRowid), status: autoApprove ? 'approved' : 'pending' });
    }),
  );

  r.post(
    '/leaves/:id/review',
    h((req, res) => {
      const id = intParam(req.params.id, 'id');
      const { decision, note } = z
        .object({ decision: z.enum(['approved', 'rejected']), note: z.string().trim().max(500).optional() })
        .parse(req.body);
      const l = db.prepare('SELECT * FROM leaves WHERE id = ?').get(id);
      if (!l) throw new HttpError(404, 'Leave request not found');
      if (!auth.canApprove(req.user, l.user_id)) throw new HttpError(403, 'You cannot review this request');
      if (l.status !== 'pending' && !(req.user.role === 'admin' && l.status !== 'cancelled')) {
        throw new HttpError(409, `This request is already ${l.status}`);
      }
      db.prepare('UPDATE leaves SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?').run(
        decision,
        req.user.id,
        Date.now(),
        note || null,
        id,
      );
      audit(req.user.id, `leave.${decision}`, `leave:${id}`, { user_id: l.user_id });
      res.json({ ok: true });
    }),
  );

  r.post(
    '/leaves/:id/cancel',
    h((req, res) => {
      const id = intParam(req.params.id, 'id');
      const l = db.prepare('SELECT * FROM leaves WHERE id = ?').get(id);
      if (!l) throw new HttpError(404, 'Leave request not found');
      const own = l.user_id === req.user.id;
      if (!own && req.user.role !== 'admin') throw new HttpError(403, 'You cannot cancel this request');
      if (own && req.user.role !== 'admin' && l.status !== 'pending') throw new HttpError(409, 'Only pending requests can be cancelled; ask your manager');
      db.prepare("UPDATE leaves SET status = 'cancelled' WHERE id = ?").run(id);
      audit(req.user.id, 'leave.cancelled', `leave:${id}`);
      res.json({ ok: true });
    }),
  );

  // ---------------- manual / offline time ----------------
  r.get(
    '/time-requests',
    h((req, res) => {
      const f = visibleFilter(req.user, 't');
      const where = [f.sql];
      const args = [...f.args];
      if (req.query.status) {
        where.push('t.status = ?');
        args.push(String(req.query.status));
      }
      if (req.query.mine === '1') {
        where.push('t.user_id = ?');
        args.push(req.user.id);
      }
      const rows = db
        .prepare(
          `SELECT t.*, u.name, rv.name AS reviewer_name FROM time_requests t JOIN users u ON u.id = t.user_id
             LEFT JOIN users rv ON rv.id = t.reviewed_by
            WHERE ${where.join(' AND ')} ORDER BY t.start_ms DESC LIMIT 500`,
        )
        .all(...args);
      res.json({ requests: rows.map((t) => ({ ...t, can_review: auth.canApprove(req.user, t.user_id) })) });
    }),
  );

  r.post(
    '/time-requests',
    h((req, res) => {
      const b = z
        .object({
          start_ms: z.number().int().positive(),
          end_ms: z.number().int().positive(),
          reason: z.string().trim().min(3).max(500),
          user_id: z.number().int().positive().optional(),
        })
        .parse(req.body);
      const userId = b.user_id ?? req.user.id;
      if (userId !== req.user.id && req.user.role !== 'admin') throw new HttpError(403, 'Only admins can add time for others');
      if (b.end_ms <= b.start_ms) throw new HttpError(400, 'End time must be after start time');
      if (b.end_ms - b.start_ms > 16 * 3600_000) throw new HttpError(400, 'A single entry can be at most 16 hours');
      if (b.end_ms > Date.now() + 60_000) throw new HttpError(400, 'Manual time cannot be in the future');
      // Never let manual time overlap time the agent already tracked: that would double count.
      const tracked = db
        .prepare(
          'SELECT COUNT(*) AS n FROM activity_minutes WHERE user_id = ? AND minute >= ? AND minute < ? AND tracked_s > 0',
        )
        .get(userId, Math.floor(b.start_ms / 60000), Math.ceil(b.end_ms / 60000)).n;
      if (tracked > 0) throw new HttpError(409, `The agent already tracked ${tracked} minute(s) in that window. Pick a window with no tracked time.`);
      const overlap = db
        .prepare("SELECT 1 FROM time_requests WHERE user_id = ? AND status IN ('pending','approved') AND start_ms < ? AND end_ms > ?")
        .get(userId, b.end_ms, b.start_ms);
      if (overlap) throw new HttpError(409, 'This overlaps another manual time entry');
      const autoApprove = req.user.role === 'admin';
      const info = db
        .prepare(
          'INSERT INTO time_requests (user_id, start_ms, end_ms, reason, status, reviewed_by, reviewed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(userId, b.start_ms, b.end_ms, b.reason, autoApprove ? 'approved' : 'pending', autoApprove ? req.user.id : null, autoApprove ? Date.now() : null, Date.now());
      audit(req.user.id, 'time.requested', `time:${info.lastInsertRowid}`, { user_id: userId, start_ms: b.start_ms, end_ms: b.end_ms });
      res.status(201).json({ id: Number(info.lastInsertRowid), status: autoApprove ? 'approved' : 'pending' });
    }),
  );

  r.post(
    '/time-requests/:id/review',
    h((req, res) => {
      const id = intParam(req.params.id, 'id');
      const { decision, note } = z
        .object({ decision: z.enum(['approved', 'rejected']), note: z.string().trim().max(500).optional() })
        .parse(req.body);
      const t = db.prepare('SELECT * FROM time_requests WHERE id = ?').get(id);
      if (!t) throw new HttpError(404, 'Request not found');
      if (!auth.canApprove(req.user, t.user_id)) throw new HttpError(403, 'You cannot review this request');
      if (t.status !== 'pending' && req.user.role !== 'admin') throw new HttpError(409, `This request is already ${t.status}`);
      db.prepare('UPDATE time_requests SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?').run(decision, req.user.id, Date.now(), note || null, id);
      audit(req.user.id, `time.${decision}`, `time:${id}`, { user_id: t.user_id });
      res.json({ ok: true });
    }),
  );

  r.post(
    '/time-requests/:id/cancel',
    h((req, res) => {
      const id = intParam(req.params.id, 'id');
      const t = db.prepare('SELECT * FROM time_requests WHERE id = ?').get(id);
      if (!t) throw new HttpError(404, 'Request not found');
      if (t.user_id !== req.user.id && req.user.role !== 'admin') throw new HttpError(403, 'You cannot cancel this request');
      if (t.user_id === req.user.id && req.user.role !== 'admin' && t.status !== 'pending') throw new HttpError(409, 'Only pending requests can be cancelled');
      db.prepare("UPDATE time_requests SET status = 'cancelled' WHERE id = ?").run(id);
      res.json({ ok: true });
    }),
  );

  // ---------------- holidays ----------------
  r.get(
    '/holidays',
    h((req, res) => {
      const year = String(req.query.year || today(tz()).slice(0, 4));
      res.json({ holidays: db.prepare('SELECT * FROM holidays WHERE date LIKE ? ORDER BY date').all(`${year}-%`) });
    }),
  );

  r.post(
    '/holidays',
    auth.requireRole('admin'),
    h((req, res) => {
      const b = z.object({ date: dateStr, name: z.string().trim().min(1).max(80) }).parse(req.body);
      db.prepare('INSERT INTO holidays (date, name) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET name = excluded.name').run(b.date, b.name);
      audit(req.user.id, 'holiday.saved', `holiday:${b.date}`, b);
      res.status(201).json({ ok: true });
    }),
  );

  r.delete(
    '/holidays/:date',
    auth.requireRole('admin'),
    h((req, res) => {
      const date = dateParam(req.params.date, 'date');
      db.prepare('DELETE FROM holidays WHERE date = ?').run(date);
      audit(req.user.id, 'holiday.deleted', `holiday:${date}`);
      res.json({ ok: true });
    }),
  );

  // ---------------- attendance corrections ----------------
  r.put(
    '/attendance/override',
    auth.requireRole('admin'),
    h((req, res) => {
      const b = z
        .object({
          user_id: z.number().int().positive(),
          date: dateStr,
          status: z.enum(['present', 'half_day', 'absent', 'leave', 'holiday']).nullable(),
          note: z.string().trim().max(300).optional(),
        })
        .parse(req.body);
      if (!people.list(req.user, { userId: b.user_id, includeDisabled: true }).length) throw new HttpError(404, 'Employee not found');
      if (b.status === null) {
        db.prepare('DELETE FROM attendance_overrides WHERE user_id = ? AND date = ?').run(b.user_id, b.date);
      } else {
        db.prepare(
          `INSERT INTO attendance_overrides (user_id, date, status, note, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, date) DO UPDATE SET status = excluded.status, note = excluded.note, set_by = excluded.set_by, set_at = excluded.set_at`,
        ).run(b.user_id, b.date, b.status, b.note || null, req.user.id, Date.now());
      }
      audit(req.user.id, 'attendance.override', `user:${b.user_id}`, b);
      res.json({ ok: true });
    }),
  );

  return r;
}
