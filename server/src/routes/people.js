import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { h, HttpError, intParam } from '../lib/http.js';
import { hashPassword } from '../lib/auth.js';
import { passwordSchema } from './auth.js';

const optStr = (n) =>
  z
    .string()
    .max(n)
    .nullish()
    .transform((v) => (v ? v.trim() || null : null));

const userBase = {
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().email().max(200),
  role: z.enum(['admin', 'manager', 'employee']),
  team_id: z.number().int().positive().nullish(),
  employee_code: optStr(30),
  designation: optStr(80),
  phone: optStr(30),
  joined_on: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullish()
    .or(z.literal('').transform(() => null)),
  managed_team_ids: z.array(z.number().int().positive()).optional(),
  tracking_enabled: z.boolean().optional(),
};

const createSchema = z.object({ ...userBase, password: passwordSchema });
const updateSchema = z
  .object({
    ...userBase,
    password: passwordSchema.optional(),
    status: z.enum(['active', 'disabled']).optional(),
  })
  .partial();

export function peopleRoutes({ db, auth, people, audit, dataDir }) {
  const r = Router();
  r.use(auth.requireUser);
  const admin = auth.requireRole('admin');

  function setManagedTeams(userId, teamIds) {
    db.prepare('DELETE FROM team_managers WHERE user_id = ?').run(userId);
    const ins = db.prepare('INSERT OR IGNORE INTO team_managers (team_id, user_id) VALUES (?, ?)');
    for (const t of teamIds) ins.run(t, userId);
  }

  function withExtras(users) {
    const pres = people.presence(users.map((u) => u.id));
    const managed = db.prepare('SELECT team_id, user_id FROM team_managers').all();
    const devices = db
      .prepare('SELECT user_id, COUNT(*) AS n FROM devices WHERE revoked_at IS NULL GROUP BY user_id')
      .all();
    const devMap = new Map(devices.map((d) => [d.user_id, d.n]));
    return users.map((u) => ({
      ...u,
      tracking_enabled: !!u.tracking_enabled,
      managed_team_ids: managed.filter((m) => m.user_id === u.id).map((m) => m.team_id),
      devices: devMap.get(u.id) || 0,
      presence: pres.get(u.id) || { state: 'offline', last_seen: null },
    }));
  }

  // ---------------- employees ----------------
  r.get(
    '/users',
    h((req, res) => {
      const users = people.list(req.user, {
        includeDisabled: req.query.include_disabled === '1',
        teamId: intParam(req.query.team_id, 'team_id', { optional: true }),
      });
      res.json({ users: withExtras(users) });
    }),
  );

  r.get(
    '/users/:id',
    h((req, res) => {
      const id = intParam(req.params.id, 'id');
      auth.assertCanSee(req.user, id);
      const [u] = people.list(req.user, { userId: id, includeDisabled: true });
      if (!u) throw new HttpError(404, 'Employee not found');
      const devices = db
        .prepare(
          'SELECT id, hostname, os, os_version, agent_version, created_at, last_seen_at, clock_offset_ms FROM devices WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen_at DESC',
        )
        .all(id);
      res.json({ user: withExtras([u])[0], devices });
    }),
  );

  r.post(
    '/users',
    admin,
    h((req, res) => {
      const b = createSchema.parse(req.body);
      const user = db.transaction(() => {
        const info = db
          .prepare(
            `INSERT INTO users (name, email, password_hash, role, team_id, employee_code, designation, phone, joined_on,
                                tracking_enabled, created_at)
             VALUES (@name, @email, @password_hash, @role, @team_id, @employee_code, @designation, @phone, @joined_on,
                     @tracking_enabled, @created_at)`,
          )
          .run({
            ...b,
            team_id: b.team_id ?? null,
            joined_on: b.joined_on ?? null,
            tracking_enabled: b.tracking_enabled === false ? 0 : 1,
            password_hash: hashPassword(b.password),
            created_at: Date.now(),
          });
        const id = Number(info.lastInsertRowid);
        if (b.role === 'manager' && b.managed_team_ids) setManagedTeams(id, b.managed_team_ids);
        return id;
      })();
      audit(req.user.id, 'user.created', `user:${user}`, { email: b.email, role: b.role });
      res.status(201).json({ id: user });
    }),
  );

  r.patch(
    '/users/:id',
    admin,
    h((req, res) => {
      const id = intParam(req.params.id, 'id');
      const b = updateSchema.parse(req.body);
      const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      if (!existing) throw new HttpError(404, 'Employee not found');
      if (id === req.user.id && (b.role && b.role !== 'admin' || b.status === 'disabled')) {
        throw new HttpError(400, 'You cannot remove your own admin access');
      }
      db.transaction(() => {
        const fields = ['name', 'email', 'role', 'team_id', 'employee_code', 'designation', 'phone', 'joined_on', 'status'];
        const sets = [];
        const args = {};
        for (const f of fields) {
          if (f in b) {
            sets.push(`${f} = @${f}`);
            args[f] = b[f] ?? null;
          }
        }
        if ('tracking_enabled' in b) {
          sets.push('tracking_enabled = @tracking_enabled');
          args.tracking_enabled = b.tracking_enabled ? 1 : 0;
        }
        if (b.password) {
          sets.push('password_hash = @password_hash', 'token_version = token_version + 1');
          args.password_hash = hashPassword(b.password);
        }
        if (b.status === 'disabled') sets.push('token_version = token_version + 1');
        if (sets.length) db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = @id`).run({ ...args, id });
        if (b.status === 'disabled') db.prepare('UPDATE devices SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(Date.now(), id);
        const role = b.role || existing.role;
        if (role !== 'manager') setManagedTeams(id, []);
        else if (b.managed_team_ids) setManagedTeams(id, b.managed_team_ids);
      })();
      const { password, ...logged } = b;
      audit(req.user.id, 'user.updated', `user:${id}`, { ...logged, password_reset: !!password });
      res.json({ ok: true });
    }),
  );

  r.delete(
    '/users/:id',
    admin,
    h((req, res) => {
      const id = intParam(req.params.id, 'id');
      if (id === req.user.id) throw new HttpError(400, 'You cannot delete your own account');
      const u = db.prepare('SELECT email FROM users WHERE id = ?').get(id);
      if (!u) throw new HttpError(404, 'Employee not found');
      // Erases everything about the person: their rows go by ON DELETE CASCADE,
      // and their screenshot files are removed from disk here.
      const files = db.prepare('SELECT file, thumb FROM screenshots WHERE user_id = ?').all(id);
      db.prepare('DELETE FROM users WHERE id = ?').run(id);
      for (const row of files) {
        for (const f of [row.file, row.thumb]) if (f) fs.rmSync(path.join(dataDir, f), { force: true });
      }
      audit(req.user.id, 'user.deleted', `user:${id}`, { email: u.email });
      res.json({ ok: true });
    }),
  );

  // ---------------- teams ----------------
  r.get(
    '/teams',
    h((_req, res) => {
      const teams = db
        .prepare(
          `SELECT t.id, t.name, t.created_at,
                  (SELECT COUNT(*) FROM users u WHERE u.team_id = t.id AND u.status = 'active') AS members,
                  (SELECT GROUP_CONCAT(u.name, ', ') FROM team_managers m JOIN users u ON u.id = m.user_id WHERE m.team_id = t.id) AS managers
             FROM teams t ORDER BY t.name COLLATE NOCASE`,
        )
        .all();
      res.json({ teams });
    }),
  );

  r.post(
    '/teams',
    admin,
    h((req, res) => {
      const { name } = z.object({ name: z.string().trim().min(1).max(60) }).parse(req.body);
      const info = db.prepare('INSERT INTO teams (name, created_at) VALUES (?, ?)').run(name, Date.now());
      audit(req.user.id, 'team.created', `team:${info.lastInsertRowid}`, { name });
      res.status(201).json({ id: Number(info.lastInsertRowid) });
    }),
  );

  r.patch(
    '/teams/:id',
    admin,
    h((req, res) => {
      const id = intParam(req.params.id, 'id');
      const { name } = z.object({ name: z.string().trim().min(1).max(60) }).parse(req.body);
      const info = db.prepare('UPDATE teams SET name = ? WHERE id = ?').run(name, id);
      if (!info.changes) throw new HttpError(404, 'Team not found');
      audit(req.user.id, 'team.renamed', `team:${id}`, { name });
      res.json({ ok: true });
    }),
  );

  r.delete(
    '/teams/:id',
    admin,
    h((req, res) => {
      const id = intParam(req.params.id, 'id');
      db.prepare('DELETE FROM teams WHERE id = ?').run(id);
      audit(req.user.id, 'team.deleted', `team:${id}`);
      res.json({ ok: true });
    }),
  );

  // ---------------- devices ----------------
  r.get(
    '/devices',
    admin,
    h((_req, res) => {
      const devices = db
        .prepare(
          `SELECT d.id, d.hostname, d.os, d.os_version, d.agent_version, d.created_at, d.last_seen_at, d.clock_offset_ms,
                  u.id AS user_id, u.name AS user_name
             FROM devices d JOIN users u ON u.id = d.user_id
            WHERE d.revoked_at IS NULL ORDER BY d.last_seen_at DESC`,
        )
        .all();
      res.json({ devices });
    }),
  );

  r.delete(
    '/devices/:id',
    admin,
    h((req, res) => {
      const info = db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(Date.now(), req.params.id);
      if (!info.changes) throw new HttpError(404, 'Device not found');
      db.prepare('DELETE FROM device_status WHERE device_id = ?').run(req.params.id);
      audit(req.user.id, 'device.revoked', `device:${req.params.id}`);
      res.json({ ok: true });
    }),
  );

  return r;
}
