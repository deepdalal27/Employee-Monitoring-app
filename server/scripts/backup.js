#!/usr/bin/env node
// Consistent backup of the WorkPulse database while the server keeps running
// (SQLite's online backup API, so it is safe even mid-upload).
//
//   DATA_DIR=/data node scripts/backup.js [/path/to/backups]
//
// Writes workpulse-YYYY-MM-DD-HHMM.db (UTC time) into the backup folder (default
// <DATA_DIR>/backups) and keeps the newest 14. Screenshots are plain files under
// <DATA_DIR>/screenshots: copy that folder with your usual file backup.

import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const dataDir = path.resolve(process.env.DATA_DIR || 'data');
const src = path.join(dataDir, 'workpulse.db');
const outDir = path.resolve(process.argv[2] || path.join(dataDir, 'backups'));
const keep = Number(process.env.BACKUP_KEEP || 14);

if (!fs.existsSync(src)) {
  console.error(`No database at ${src}. Set DATA_DIR to the server's data folder.`);
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '');
const dest = path.join(outDir, `workpulse-${stamp}.db`);

const db = new Database(src, { readonly: true, fileMustExist: true });
await db.backup(dest);
db.close();
console.log(`Backed up to ${dest} (${(fs.statSync(dest).size / 1048576).toFixed(1)} MB)`);

const old = fs
  .readdirSync(outDir)
  .filter((f) => /^workpulse-.*\.db$/.test(f))
  .sort()
  .reverse()
  .slice(keep);
for (const f of old) fs.rmSync(path.join(outDir, f));
if (old.length) console.log(`Removed ${old.length} older backup(s)`);
