import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from './db.js';
import { createSettings } from './services/settings.js';
import { createAuth } from './lib/auth.js';
import { createPeople } from './services/people.js';
import { createAnalytics } from './services/analytics.js';
import { seedDefaults } from './services/defaults.js';
import { errorHandler } from './lib/http.js';
import { authRoutes } from './routes/auth.js';
import { agentRoutes } from './routes/agent.js';
import { peopleRoutes } from './routes/people.js';
import { dataRoutes } from './routes/data.js';
import { hrRoutes } from './routes/hr.js';
import { adminRoutes } from './routes/admin.js';

export const VERSION = '1.0.0';

export function consoleLogger(level = 'info') {
  const order = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };
  const emit = (lvl) => (obj, msg) => {
    if (order[lvl] < order[level]) return;
    const line = JSON.stringify({ t: new Date().toISOString(), level: lvl, msg, ...(typeof obj === 'object' ? obj : { detail: obj }) });
    (lvl === 'error' ? console.error : console.log)(line);
  };
  return { debug: emit('debug'), info: emit('info'), warn: emit('warn'), error: emit('error') };
}

/**
 * Build the Express app. Options:
 *  dataDir      where the SQLite file and screenshots live
 *  dbFile       override (":memory:" in tests)
 *  jwtSecret    signing secret for dashboard sessions
 *  dashboardDir built dashboard to serve (optional)
 */
export function createApp(opts) {
  const log = opts.log || consoleLogger(opts.logLevel);
  const dataDir = path.resolve(opts.dataDir);
  fs.mkdirSync(dataDir, { recursive: true });
  const db = opts.db || openDatabase(opts.dbFile || path.join(dataDir, 'workpulse.db'));
  seedDefaults(db);

  const settings = createSettings(db);
  const auth = createAuth({ db, secret: opts.jwtSecret, secureCookies: !!opts.secureCookies });
  const people = createPeople({ db, auth });
  const analytics = createAnalytics({ db, settings });
  const auditStmt = db.prepare('INSERT INTO audit_log (user_id, action, target, meta, at) VALUES (?, ?, ?, ?, ?)');
  const audit = (userId, action, target, meta) =>
    auditStmt.run(userId ?? null, action, target ?? null, meta ? JSON.stringify(meta) : null, Date.now());

  const app = express();
  app.disable('x-powered-by');
  if (opts.trustProxy) app.set('trust proxy', opts.trustProxy);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          styleSrc: ["'self'", "'unsafe-inline'"],
          fontSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: null,
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.use(compression());
  app.use(cookieParser());
  app.use(express.json({ limit: '5mb' }));

  const loginLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: opts.loginRateLimit ?? 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many sign-in attempts. Try again in 15 minutes.' },
  });

  const ctx = { db, auth, settings, people, analytics, audit, log, dataDir, loginLimiter };

  app.get('/api/health', (_req, res) => res.json({ ok: true, version: VERSION, time: Date.now() }));
  app.use('/api/auth', authRoutes(ctx));
  app.use('/api/agent', agentRoutes(ctx));
  app.use('/api', peopleRoutes(ctx));
  app.use('/api', dataRoutes(ctx));
  app.use('/api', hrRoutes(ctx));
  app.use('/api', adminRoutes(ctx));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  // Agent installers an admin drops into <dataDir>/downloads are served publicly.
  app.use('/downloads', express.static(path.join(dataDir, 'downloads'), { index: false, dotfiles: 'deny' }));

  if (opts.dashboardDir && fs.existsSync(opts.dashboardDir)) {
    app.use(express.static(opts.dashboardDir, { index: false, maxAge: '1h' }));
    const indexHtml = path.join(opts.dashboardDir, 'index.html');
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtml);
    });
  }

  app.use(errorHandler(log));
  return { app, db, settings, analytics, log, ctx };
}
