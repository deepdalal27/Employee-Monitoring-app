import { Router } from 'express';
import { z } from 'zod';
import { h, HttpError } from '../lib/http.js';
import { hashPassword, verifyPassword } from '../lib/auth.js';

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(200)
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), 'Password must contain letters and numbers');

const setupSchema = z.object({
  company_name: z.string().min(1).max(80),
  name: z.string().min(1).max(100),
  email: z.string().email().max(200),
  password: passwordSchema,
  timezone: z.string().optional(),
});

export function authRoutes({ db, auth, settings, audit, loginLimiter }) {
  const r = Router();
  const adminCount = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'");
  const byEmail = db.prepare('SELECT * FROM users WHERE email = ?');

  function publicUser(u) {
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      team_id: u.team_id,
      employee_code: u.employee_code,
      designation: u.designation,
    };
  }

  r.get(
    '/setup',
    h((_req, res) => res.json({ needs_setup: adminCount.get().n === 0, company_name: settings.get('company_name') })),
  );

  // First-run: create the owner/admin account. Only works while no admin exists.
  r.post(
    '/setup',
    loginLimiter,
    h((req, res) => {
      const body = setupSchema.parse(req.body);
      const created = db.transaction(() => {
        if (adminCount.get().n > 0) throw new HttpError(409, 'Setup has already been completed');
        const patch = { company_name: body.company_name };
        if (body.timezone) patch.timezone = body.timezone;
        settings.update(patch);
        const info = db
          .prepare(
            `INSERT INTO users (name, email, password_hash, role, employee_code, designation, created_at)
             VALUES (?, ?, ?, 'admin', 'FD-001', 'Owner', ?)`,
          )
          .run(body.name, body.email, hashPassword(body.password), Date.now());
        return db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
      })();
      audit(created.id, 'setup.completed', null, { company: body.company_name });
      auth.issueSession(res, created);
      res.status(201).json({ user: publicUser(created) });
    }),
  );

  r.post(
    '/login',
    loginLimiter,
    h((req, res) => {
      const { email, password } = z
        .object({ email: z.string().email().max(200), password: z.string().min(1).max(200) })
        .parse(req.body);
      const u = byEmail.get(email);
      if (!u || !verifyPassword(password, u.password_hash)) throw new HttpError(401, 'Wrong email or password');
      if (u.status !== 'active') throw new HttpError(403, 'This account is disabled. Contact your admin.');
      db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(Date.now(), u.id);
      auth.issueSession(res, u);
      res.json({ user: publicUser(u) });
    }),
  );

  r.post('/logout', (_req, res) => {
    auth.clearSession(res);
    res.json({ ok: true });
  });

  r.get(
    '/me',
    auth.requireUser,
    h((req, res) => {
      const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
      const managed = db.prepare('SELECT team_id FROM team_managers WHERE user_id = ?').all(u.id).map((x) => x.team_id);
      res.json({ user: { ...publicUser(u), managed_team_ids: managed }, company_name: settings.get('company_name') });
    }),
  );

  r.post(
    '/change-password',
    auth.requireUser,
    h((req, res) => {
      const { current_password, new_password } = z
        .object({ current_password: z.string().min(1), new_password: passwordSchema })
        .parse(req.body);
      const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
      if (!verifyPassword(current_password, u.password_hash)) throw new HttpError(400, 'Current password is wrong');
      // Bumping token_version signs out every other browser session.
      db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?').run(
        hashPassword(new_password),
        u.id,
      );
      auth.issueSession(res, { ...u, token_version: u.token_version + 1 });
      audit(u.id, 'user.password_changed', `user:${u.id}`);
      res.json({ ok: true });
    }),
  );

  return r;
}
