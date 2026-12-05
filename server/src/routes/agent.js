import { Router } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { h, HttpError } from '../lib/http.js';
import { newDeviceToken, sha256, verifyPassword } from '../lib/auth.js';

const CLOCK_TOLERANCE_MS = 30_000;
const MAX_FUTURE_MS = 2 * 60_000;

const id = z.string().min(8).max(64).regex(/^[\w-]+$/);
const str = (n) => z.string().max(n).nullish().transform((v) => (v ? v : null));

const loginSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(1).max(200),
  device: z.object({
    id: id.optional(),
    hostname: str(120),
    os: str(40),
    os_version: str(80),
    agent_version: str(40),
  }),
});

const minuteSchema = z.object({
  minute: z.number().int().positive(),
  tracked_s: z.number().int().min(0).max(60),
  idle_s: z.number().int().min(0).max(60),
  input_s: z.number().int().min(0).max(60),
  keys: z.number().int().min(0).max(100_000).default(0),
  mouse: z.number().int().min(0).max(1_000_000).default(0),
});

const segmentSchema = z.object({
  id,
  start_ms: z.number().int().positive(),
  end_ms: z.number().int().positive(),
  app: z.string().min(1).max(200),
  title: str(500),
  url: str(2000),
  domain: str(255),
});

const sessionSchema = z.object({
  id,
  started_at: z.number().int().positive(),
  ended_at: z.number().int().positive().nullish(),
  end_reason: str(40),
});

const ingestSchema = z.object({
  batch_id: id,
  sent_at: z.number().int().positive(),
  minutes: z.array(minuteSchema).max(5000).default([]),
  segments: z.array(segmentSchema).max(5000).default([]),
  sessions: z.array(sessionSchema).max(500).default([]),
});

const heartbeatSchema = z.object({
  sent_at: z.number().int().positive(),
  state: z.enum(['working', 'idle', 'paused', 'stopped']),
  app: str(200),
  title: str(500),
  domain: str(255),
  session_id: id.nullish(),
});

const screenshotMetaSchema = z.object({
  id,
  sent_at: z.number().int().positive(),
  taken_at: z.number().int().positive(),
  screen: z.number().int().min(0).max(16).default(0),
  screens: z.number().int().min(1).max(16).default(1),
  width: z.number().int().positive().max(20000).nullish(),
  height: z.number().int().positive().max(20000).nullish(),
  activity_pct: z.number().int().min(0).max(100).nullish(),
  app: str(200),
  title: str(500),
  domain: str(255),
  blurred: z.boolean().default(false),
});

/** Normalise a URL or host to a bare registrable-looking domain. */
export function domainOf(urlOrHost) {
  if (!urlOrHost) return null;
  let s = String(urlOrHost).trim().toLowerCase();
  if (!/^[a-z]+:\/\//.test(s)) s = 'http://' + s;
  try {
    const host = new URL(s).hostname.replace(/^www\./, '');
    return host && host.includes('.') ? host : null;
  } catch {
    return null;
  }
}

function isImage(buf) {
  if (!buf || buf.length < 4) return false;
  const jpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const png = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  return jpeg || png;
}

export function agentRoutes({ db, auth, settings, dataDir, log, loginLimiter }) {
  const r = Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 2 } });

  const stmt = {
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    deviceById: db.prepare('SELECT * FROM devices WHERE id = ?'),
    insertDevice: db.prepare(
      `INSERT INTO devices (id, user_id, token_hash, hostname, os, os_version, agent_version, created_at, last_seen_at)
       VALUES (@id, @user_id, @token_hash, @hostname, @os, @os_version, @agent_version, @now, @now)`,
    ),
    rekeyDevice: db.prepare(
      `UPDATE devices SET token_hash = @token_hash, user_id = @user_id, hostname = @hostname, os = @os,
              os_version = @os_version, agent_version = @agent_version, revoked_at = NULL, last_seen_at = @now
        WHERE id = @id`,
    ),
    touchDevice: db.prepare('UPDATE devices SET last_seen_at = ?, clock_offset_ms = ? WHERE id = ?'),
    revokeDevice: db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?'),
    batchSeen: db.prepare('SELECT 1 FROM ingest_batches WHERE id = ?'),
    batchInsert: db.prepare('INSERT INTO ingest_batches (id, device_id, received_at) VALUES (?, ?, ?)'),
    minuteUpsert: db.prepare(
      `INSERT INTO activity_minutes (user_id, device_id, minute, tracked_s, idle_s, input_s, keys, mouse)
       VALUES (@user_id, @device_id, @minute, @tracked_s, @idle_s, @input_s, @keys, @mouse)
       ON CONFLICT (user_id, device_id, minute) DO UPDATE SET
         tracked_s = MIN(60, tracked_s + excluded.tracked_s),
         idle_s    = MIN(MIN(60, tracked_s + excluded.tracked_s), idle_s + excluded.idle_s),
         input_s   = MIN(MIN(60, tracked_s + excluded.tracked_s), input_s + excluded.input_s),
         keys      = keys + excluded.keys,
         mouse     = mouse + excluded.mouse`,
    ),
    segmentInsert: db.prepare(
      `INSERT OR IGNORE INTO app_segments (id, user_id, device_id, start_ms, end_ms, duration_s, app, title, url, domain)
       VALUES (@id, @user_id, @device_id, @start_ms, @end_ms, @duration_s, @app, @title, @url, @domain)`,
    ),
    sessionUpsert: db.prepare(
      `INSERT INTO work_sessions (id, user_id, device_id, started_at, ended_at, end_reason)
       VALUES (@id, @user_id, @device_id, @started_at, @ended_at, @end_reason)
       ON CONFLICT (id) DO UPDATE SET
         ended_at = COALESCE(excluded.ended_at, ended_at),
         end_reason = COALESCE(excluded.end_reason, end_reason)`,
    ),
    statusUpsert: db.prepare(
      `INSERT INTO device_status (device_id, user_id, state, app, title, domain, session_id, updated_at)
       VALUES (@device_id, @user_id, @state, @app, @title, @domain, @session_id, @updated_at)
       ON CONFLICT (device_id) DO UPDATE SET user_id = excluded.user_id, state = excluded.state, app = excluded.app,
         title = excluded.title, domain = excluded.domain, session_id = excluded.session_id, updated_at = excluded.updated_at`,
    ),
    screenshotExists: db.prepare('SELECT 1 FROM screenshots WHERE id = ?'),
    screenshotInsert: db.prepare(
      `INSERT INTO screenshots (id, user_id, device_id, taken_at, screen, screens, width, height, file, thumb,
                                activity_pct, app, title, domain, blurred, created_at)
       VALUES (@id, @user_id, @device_id, @taken_at, @screen, @screens, @width, @height, @file, @thumb,
               @activity_pct, @app, @title, @domain, @blurred, @created_at)`,
    ),
  };

  /** Server-minus-agent clock difference; corrections apply only beyond tolerance. */
  function clockCorrection(req, sentAt) {
    const offset = Date.now() - sentAt;
    stmt.touchDevice.run(Date.now(), offset, req.device.id);
    return Math.abs(offset) > CLOCK_TOLERANCE_MS ? offset : 0;
  }

  function agentConfig(user) {
    return {
      server_time: Date.now(),
      user: { id: user.id, name: user.name, email: user.email, tracking_enabled: !!user.tracking_enabled },
      settings: settings.forAgent(),
    };
  }

  // ---- sign in: exchanges employee credentials for a revocable device token ----
  r.post(
    '/login',
    loginLimiter,
    h((req, res) => {
      const body = loginSchema.parse(req.body);
      const user = stmt.userByEmail.get(body.email);
      if (!user || !verifyPassword(body.password, user.password_hash)) {
        throw new HttpError(401, 'Wrong email or password');
      }
      if (user.status !== 'active') throw new HttpError(403, 'This account is disabled. Contact your admin.');
      const token = newDeviceToken();
      const now = Date.now();
      // A device keeps its id across sign-ins (and across users on a shared PC);
      // signing in again rotates its token, which invalidates the old one.
      const deviceId = body.device.id || crypto.randomUUID();
      const row = { ...body.device, id: deviceId, user_id: user.id, token_hash: sha256(token), now };
      if (stmt.deviceById.get(deviceId)) stmt.rekeyDevice.run(row);
      else stmt.insertDevice.run(row);
      log.info({ user: user.email, device: deviceId, host: body.device.hostname }, 'agent signed in');
      res.json({ device_id: deviceId, device_token: token, ...agentConfig(user) });
    }),
  );

  r.use(auth.requireDevice);

  r.get(
    '/config',
    h((req, res) => res.json(agentConfig(req.user))),
  );

  r.post(
    '/logout',
    h((req, res) => {
      stmt.revokeDevice.run(Date.now(), req.device.id);
      db.prepare('DELETE FROM device_status WHERE device_id = ?').run(req.device.id);
      res.json({ ok: true });
    }),
  );

  r.post(
    '/heartbeat',
    h((req, res) => {
      const b = heartbeatSchema.parse(req.body);
      clockCorrection(req, b.sent_at);
      const s = settings.all();
      stmt.statusUpsert.run({
        device_id: req.device.id,
        user_id: req.user.id,
        state: b.state,
        app: b.app,
        title: s.track_titles ? b.title : null,
        domain: s.track_urls ? b.domain : null,
        session_id: b.session_id ?? null,
        updated_at: Date.now(),
      });
      res.json(agentConfig(req.user));
    }),
  );

  // ---- activity upload: idempotent per batch_id, additive per minute ----
  r.post(
    '/ingest',
    h((req, res) => {
      const b = ingestSchema.parse(req.body);
      const shift = clockCorrection(req, b.sent_at);
      const shiftMin = Math.round(shift / 60000);
      const limit = Date.now() + MAX_FUTURE_MS;
      const s = settings.all();
      const userId = req.user.id;
      const deviceId = req.device.id;
      let accepted = { minutes: 0, segments: 0, sessions: 0 };

      const apply = db.transaction(() => {
        if (stmt.batchSeen.get(b.batch_id)) return 'duplicate';
        stmt.batchInsert.run(b.batch_id, deviceId, Date.now());
        for (const m of b.minutes) {
          const minute = m.minute + shiftMin;
          if (minute * 60000 > limit || m.tracked_s === 0) continue;
          const idle = Math.min(m.idle_s, m.tracked_s);
          stmt.minuteUpsert.run({
            user_id: userId,
            device_id: deviceId,
            minute,
            tracked_s: m.tracked_s,
            idle_s: idle,
            input_s: Math.min(m.input_s, m.tracked_s - idle),
            keys: m.keys,
            mouse: m.mouse,
          });
          accepted.minutes++;
        }
        for (const g of b.segments) {
          const start = g.start_ms + shift;
          const end = g.end_ms + shift;
          if (end < start || end > limit || end - start > 3_600_000) continue;
          const domain = s.track_urls ? domainOf(g.domain || g.url) : null;
          stmt.segmentInsert.run({
            id: g.id,
            user_id: userId,
            device_id: deviceId,
            start_ms: start,
            end_ms: end,
            duration_s: Math.round((end - start) / 1000),
            app: g.app,
            title: s.track_titles ? g.title : null,
            url: null, // websites are kept as the site name only (privacy)
            domain,
          });
          accepted.segments++;
        }
        for (const x of b.sessions) {
          stmt.sessionUpsert.run({
            id: x.id,
            user_id: userId,
            device_id: deviceId,
            started_at: x.started_at + shift,
            ended_at: x.ended_at ? x.ended_at + shift : null,
            end_reason: x.end_reason,
          });
          accepted.sessions++;
        }
        return 'applied';
      });

      const result = apply();
      res.json({ ok: true, result, accepted, clock_offset_ms: shift });
    }),
  );

  r.post(
    '/screenshots',
    upload.fields([
      { name: 'image', maxCount: 1 },
      { name: 'thumb', maxCount: 1 },
    ]),
    h((req, res) => {
      const meta = screenshotMetaSchema.parse(JSON.parse(req.body?.meta || '{}'));
      if (stmt.screenshotExists.get(meta.id)) return res.json({ ok: true, result: 'duplicate' });
      const image = req.files?.image?.[0];
      const thumb = req.files?.thumb?.[0];
      if (!isImage(image?.buffer)) throw new HttpError(400, 'Screenshot must be a JPEG or PNG image');
      if (thumb && !isImage(thumb.buffer)) throw new HttpError(400, 'Thumbnail must be a JPEG or PNG image');

      const shift = clockCorrection(req, meta.sent_at);
      const takenAt = meta.taken_at + shift;
      const day = new Date(takenAt).toISOString().slice(0, 10);
      const rel = path.posix.join('screenshots', day, String(req.user.id));
      const absDir = path.join(dataDir, rel);
      fs.mkdirSync(absDir, { recursive: true });
      const ext = image.buffer[0] === 0x89 ? 'png' : 'jpg';
      const file = path.posix.join(rel, `${meta.id}.${ext}`);
      fs.writeFileSync(path.join(dataDir, file), image.buffer);
      let thumbFile = null;
      if (thumb) {
        thumbFile = path.posix.join(rel, `${meta.id}_t.${thumb.buffer[0] === 0x89 ? 'png' : 'jpg'}`);
        fs.writeFileSync(path.join(dataDir, thumbFile), thumb.buffer);
      }
      const s = settings.all();
      stmt.screenshotInsert.run({
        ...meta,
        user_id: req.user.id,
        device_id: req.device.id,
        taken_at: takenAt,
        width: meta.width ?? null,
        height: meta.height ?? null,
        activity_pct: meta.activity_pct ?? null,
        title: s.track_titles ? meta.title : null,
        domain: s.track_urls ? domainOf(meta.domain) : null,
        file,
        thumb: thumbFile,
        blurred: meta.blurred ? 1 : 0,
        created_at: Date.now(),
      });
      res.json({ ok: true, result: 'stored' });
    }),
  );

  return r;
}
