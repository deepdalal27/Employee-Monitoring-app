import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, consoleLogger, VERSION } from './app.js';
import { runRetention } from './services/retention.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const log = consoleLogger(env.LOG_LEVEL || 'info');
const dataDir = path.resolve(env.DATA_DIR || path.join(here, '..', 'data'));
fs.mkdirSync(dataDir, { recursive: true });

// A stable session secret: use JWT_SECRET if given, else generate one once and keep it.
function sessionSecret() {
  if (env.JWT_SECRET) return env.JWT_SECRET;
  const file = path.join(dataDir, '.session-secret');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(file, 'utf8').trim();
}

const dashboardDir = env.DASHBOARD_DIR || path.resolve(here, '..', '..', 'dashboard', 'dist');
const { app, db, settings } = createApp({
  dataDir,
  jwtSecret: sessionSecret(),
  dashboardDir,
  secureCookies: env.SECURE_COOKIES === 'true',
  trustProxy: env.TRUST_PROXY || false,
  log,
});

const port = Number(env.PORT || 8080);
const server = app.listen(port, env.HOST || '0.0.0.0', () => {
  log.info({ port, dataDir, dashboard: fs.existsSync(dashboardDir) ? dashboardDir : 'not built', version: VERSION }, 'WorkPulse server running');
});

const retention = () => {
  try {
    runRetention({ db, settings, dataDir, log });
  } catch (e) {
    log.error({ err: String(e) }, 'retention failed');
  }
};
setTimeout(retention, 60_000);
setInterval(retention, 6 * 3600_000).unref();

function shutdown(sig) {
  log.info({ sig }, 'shutting down');
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
