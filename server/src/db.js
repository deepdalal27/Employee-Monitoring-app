import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

// Versioned migrations. Append new entries; never edit an applied one.
const MIGRATIONS = [
  `
  CREATE TABLE teams (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at  INTEGER NOT NULL
  );

  CREATE TABLE users (
    id               INTEGER PRIMARY KEY,
    employee_code    TEXT UNIQUE,
    name             TEXT NOT NULL,
    email            TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash    TEXT NOT NULL,
    role             TEXT NOT NULL CHECK (role IN ('admin','manager','employee')),
    team_id          INTEGER REFERENCES teams(id) ON DELETE SET NULL,
    designation      TEXT,
    phone            TEXT,
    joined_on        TEXT,
    status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
    tracking_enabled INTEGER NOT NULL DEFAULT 1,
    token_version    INTEGER NOT NULL DEFAULT 0,
    created_at       INTEGER NOT NULL,
    last_login_at    INTEGER
  );

  -- Which teams a manager can see and approve for.
  CREATE TABLE team_managers (
    team_id  INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (team_id, user_id)
  );

  CREATE TABLE devices (
    id              TEXT PRIMARY KEY,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash      TEXT NOT NULL UNIQUE,
    hostname        TEXT,
    os              TEXT,
    os_version      TEXT,
    agent_version   TEXT,
    clock_offset_ms INTEGER NOT NULL DEFAULT 0,
    created_at      INTEGER NOT NULL,
    last_seen_at    INTEGER,
    revoked_at      INTEGER
  );
  CREATE INDEX devices_user ON devices(user_id);

  -- Latest heartbeat from each device: drives the "live" view.
  CREATE TABLE device_status (
    device_id   TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    state       TEXT NOT NULL,            -- working | idle | paused | stopped
    app         TEXT,
    title       TEXT,
    domain      TEXT,
    session_id  TEXT,
    updated_at  INTEGER NOT NULL
  );

  -- Clock-in / clock-out sessions reported by the agent.
  CREATE TABLE work_sessions (
    id          TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id   TEXT REFERENCES devices(id) ON DELETE SET NULL,
    started_at  INTEGER NOT NULL,
    ended_at    INTEGER,
    end_reason  TEXT
  );
  CREATE INDEX work_sessions_user ON work_sessions(user_id, started_at);

  -- One row per user/device/minute. tracked_s = seconds clocked in during the
  -- minute, idle_s = of those, seconds classified idle (no input for longer than
  -- the idle threshold), input_s = seconds that had keyboard or mouse input.
  CREATE TABLE activity_minutes (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id  TEXT NOT NULL,
    minute     INTEGER NOT NULL,          -- epoch minutes (UTC)
    tracked_s  INTEGER NOT NULL DEFAULT 0,
    idle_s     INTEGER NOT NULL DEFAULT 0,
    input_s    INTEGER NOT NULL DEFAULT 0,
    keys       INTEGER NOT NULL DEFAULT 0,
    mouse      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, device_id, minute)
  ) WITHOUT ROWID;
  CREATE INDEX activity_minutes_minute ON activity_minutes(minute);

  -- Foreground application / website usage. Only non-idle, clocked-in time.
  CREATE TABLE app_segments (
    id          TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id   TEXT,
    start_ms    INTEGER NOT NULL,
    end_ms      INTEGER NOT NULL,
    duration_s  INTEGER NOT NULL,
    app         TEXT NOT NULL,
    title       TEXT,
    url         TEXT,
    domain      TEXT
  );
  CREATE INDEX app_segments_user ON app_segments(user_id, start_ms);

  CREATE TABLE screenshots (
    id            TEXT PRIMARY KEY,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id     TEXT,
    taken_at      INTEGER NOT NULL,
    screen        INTEGER NOT NULL DEFAULT 0,
    screens       INTEGER NOT NULL DEFAULT 1,
    width         INTEGER,
    height        INTEGER,
    file          TEXT NOT NULL,
    thumb         TEXT,
    activity_pct  INTEGER,
    app           TEXT,
    title         TEXT,
    domain        TEXT,
    blurred       INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL
  );
  CREATE INDEX screenshots_user ON screenshots(user_id, taken_at);

  -- Batches already applied: makes agent uploads exactly-once even when retried.
  CREATE TABLE ingest_batches (
    id          TEXT PRIMARY KEY,
    device_id   TEXT NOT NULL,
    received_at INTEGER NOT NULL
  );

  CREATE TABLE app_rules (
    id          INTEGER PRIMARY KEY,
    match_type  TEXT NOT NULL CHECK (match_type IN ('app','domain')),
    pattern     TEXT NOT NULL COLLATE NOCASE,
    category    TEXT NOT NULL CHECK (category IN ('productive','unproductive','neutral')),
    team_id     INTEGER REFERENCES teams(id) ON DELETE CASCADE,
    created_at  INTEGER NOT NULL,
    UNIQUE (match_type, pattern, team_id)
  );

  CREATE TABLE leaves (
    id           INTEGER PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    leave_type   TEXT NOT NULL,
    start_date   TEXT NOT NULL,
    end_date     TEXT NOT NULL,
    half_day     INTEGER NOT NULL DEFAULT 0,
    reason       TEXT,
    status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
    reviewed_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at  INTEGER,
    review_note  TEXT,
    created_at   INTEGER NOT NULL
  );
  CREATE INDEX leaves_user ON leaves(user_id, start_date);

  -- Manual / offline time (meetings away from the desk, field visits).
  CREATE TABLE time_requests (
    id           INTEGER PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    start_ms     INTEGER NOT NULL,
    end_ms       INTEGER NOT NULL,
    reason       TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
    reviewed_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at  INTEGER,
    review_note  TEXT,
    created_at   INTEGER NOT NULL
  );
  CREATE INDEX time_requests_user ON time_requests(user_id, start_ms);

  CREATE TABLE holidays (
    date  TEXT PRIMARY KEY,
    name  TEXT NOT NULL
  );

  -- Admin corrections to a day's attendance status.
  CREATE TABLE attendance_overrides (
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date        TEXT NOT NULL,
    status      TEXT NOT NULL CHECK (status IN ('present','half_day','absent','leave','holiday')),
    note        TEXT,
    set_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
    set_at      INTEGER NOT NULL,
    PRIMARY KEY (user_id, date)
  );

  CREATE TABLE settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
  );

  CREATE TABLE audit_log (
    id       INTEGER PRIMARY KEY,
    user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action   TEXT NOT NULL,
    target   TEXT,
    meta     TEXT,
    at       INTEGER NOT NULL
  );
  CREATE INDEX audit_log_at ON audit_log(at);
  `,
];

export function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

function migrate(db) {
  const current = db.pragma('user_version', { simple: true });
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}
