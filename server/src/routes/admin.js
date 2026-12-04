import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { h, HttpError, intParam } from '../lib/http.js';

export function adminRoutes({ db, auth, settings, analytics, audit, dataDir }) {
  const r = Router();
  r.use(auth.requireUser);
  const admin = auth.requireRole('admin');

  // Settings are readable by everyone signed in (the UI needs work hours, leave
  // types, time zone); only admins can change them.
  r.get(
    '/settings',
    h((_req, res) => res.json({ settings: settings.all() })),
  );

  r.patch(
    '/settings',
    admin,
    h((req, res) => {
      const updated = settings.update(req.body || {});
      audit(req.user.id, 'settings.updated', null, req.body);
      res.json({ settings: updated });
    }),
  );

  // ---------------- productivity rules ----------------
  const ruleSchema = z.object({
    match_type: z.enum(['app', 'domain']),
    pattern: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .transform((p) => p.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')),
    category: z.enum(['productive', 'unproductive', 'neutral']),
    team_id: z.number().int().positive().nullish(),
  });

  r.get(
    '/rules',
    h((_req, res) => {
      res.json({
        rules: db
          .prepare('SELECT r.*, t.name AS team_name FROM app_rules r LEFT JOIN teams t ON t.id = r.team_id ORDER BY r.match_type, r.pattern')
          .all(),
      });
    }),
  );

  r.post(
    '/rules',
    admin,
    h((req, res) => {
      const b = ruleSchema.parse(req.body);
      // Upsert: re-categorising an app from the Apps page should just work.
      const existing = db
        .prepare('SELECT id FROM app_rules WHERE match_type = ? AND pattern = ? AND IFNULL(team_id, 0) = IFNULL(?, 0)')
        .get(b.match_type, b.pattern, b.team_id ?? null);
      if (existing) db.prepare('UPDATE app_rules SET category = ? WHERE id = ?').run(b.category, existing.id);
      else
        db.prepare('INSERT INTO app_rules (match_type, pattern, category, team_id, created_at) VALUES (?, ?, ?, ?, ?)').run(
          b.match_type,
          b.pattern,
          b.category,
          b.team_id ?? null,
          Date.now(),
        );
      analytics.invalidateRules();
      audit(req.user.id, 'rule.saved', `rule:${b.match_type}:${b.pattern}`, b);
      res.status(201).json({ ok: true });
    }),
  );

  r.delete(
    '/rules/:id',
    admin,
    h((req, res) => {
      const id = intParam(req.params.id, 'id');
      const info = db.prepare('DELETE FROM app_rules WHERE id = ?').run(id);
      if (!info.changes) throw new HttpError(404, 'Rule not found');
      analytics.invalidateRules();
      audit(req.user.id, 'rule.deleted', `rule:${id}`);
      res.json({ ok: true });
    }),
  );

  // ---------------- audit log ----------------
  r.get(
    '/audit',
    admin,
    h((req, res) => {
      const limit = Math.min(500, intParam(req.query.limit ?? 200, 'limit', { min: 1 }));
      res.json({
        entries: db
          .prepare(
            'SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.at DESC LIMIT ?',
          )
          .all(limit)
          .map((e) => ({ ...e, meta: e.meta ? JSON.parse(e.meta) : null })),
      });
    }),
  );

  // ---------------- agent downloads hosted by this server ----------------
  r.get(
    '/downloads',
    h((_req, res) => {
      const dir = path.join(dataDir, 'downloads');
      const files = fs.existsSync(dir)
        ? fs
            .readdirSync(dir)
            .filter((f) => /\.(exe|msi|dmg|pkg|AppImage|deb|zip)$/i.test(f))
            .map((f) => ({ name: f, size: fs.statSync(path.join(dir, f)).size, url: `/downloads/${encodeURIComponent(f)}` }))
        : [];
      res.json({ files, external_url: settings.get('agent_download_url') || null });
    }),
  );

  return r;
}
