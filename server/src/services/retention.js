import fs from 'node:fs';
import path from 'node:path';

/** Deletes screenshots and activity older than the configured retention windows. */
export function runRetention({ db, settings, dataDir, log }) {
  const s = settings.all();
  const now = Date.now();
  const shotCutoff = now - s.screenshot_retention_days * 86400_000;
  const actCutoff = now - s.activity_retention_days * 86400_000;

  const old = db.prepare('SELECT id, file, thumb FROM screenshots WHERE taken_at < ?').all(shotCutoff);
  for (const row of old) {
    for (const f of [row.file, row.thumb]) if (f) fs.rmSync(path.join(dataDir, f), { force: true });
  }
  const shots = db.prepare('DELETE FROM screenshots WHERE taken_at < ?').run(shotCutoff).changes;
  const minutes = db.prepare('DELETE FROM activity_minutes WHERE minute < ?').run(Math.floor(actCutoff / 60000)).changes;
  const segments = db.prepare('DELETE FROM app_segments WHERE start_ms < ?').run(actCutoff).changes;
  const batches = db.prepare('DELETE FROM ingest_batches WHERE received_at < ?').run(now - 30 * 86400_000).changes;

  // Remove now-empty screenshot day folders.
  const root = path.join(dataDir, 'screenshots');
  if (fs.existsSync(root)) {
    for (const day of fs.readdirSync(root)) {
      const dayDir = path.join(root, day);
      for (const u of fs.readdirSync(dayDir)) {
        const ud = path.join(dayDir, u);
        if (fs.statSync(ud).isDirectory() && fs.readdirSync(ud).length === 0) fs.rmdirSync(ud);
      }
      if (fs.readdirSync(dayDir).length === 0) fs.rmdirSync(dayDir);
    }
  }
  if (shots || minutes || segments) log.info({ shots, minutes, segments, batches }, 'retention cleanup');
  return { shots, minutes, segments, batches };
}
