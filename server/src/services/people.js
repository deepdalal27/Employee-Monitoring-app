import { HttpError } from '../lib/http.js';

export const ONLINE_WINDOW_MS = 3 * 60_000;

export function createPeople({ db, auth }) {
  /** Users visible to the caller, with team name. Disabled users excluded unless asked. */
  function list(caller, { teamId, userId, includeDisabled = false, trackedOnly = false } = {}) {
    const ids = auth.visibleUserIds(caller);
    const where = [];
    const args = [];
    if (ids !== null) {
      where.push(`u.id IN (${ids.map(() => '?').join(',')})`);
      args.push(...ids);
    }
    if (!includeDisabled) where.push("u.status = 'active'");
    if (trackedOnly) where.push('u.tracking_enabled = 1');
    if (teamId) {
      where.push('u.team_id = ?');
      args.push(teamId);
    }
    if (userId) {
      where.push('u.id = ?');
      args.push(userId);
    }
    return db
      .prepare(
        `SELECT u.id, u.name, u.email, u.role, u.team_id, t.name AS team_name, u.employee_code, u.designation,
                u.phone, u.joined_on, u.status, u.tracking_enabled, u.created_at, u.last_login_at
           FROM users u LEFT JOIN teams t ON t.id = u.team_id
          ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
          ORDER BY u.name COLLATE NOCASE`,
      )
      .all(...args);
  }

  /** Resolve report scope from query params, enforcing visibility. */
  function scope(caller, query) {
    const userId = query.user_id ? Number(query.user_id) : undefined;
    const teamId = query.team_id ? Number(query.team_id) : undefined;
    if (userId) auth.assertCanSee(caller, userId);
    // Reports cover people whose computers are tracked; dashboard-only accounts (owner,
    // HR) would otherwise show up as absent every day. Asking for one person by id
    // always works.
    const users = list(caller, { userId, teamId, includeDisabled: !!userId, trackedOnly: !userId });
    if (userId && !users.length) throw new HttpError(404, 'Employee not found');
    return users;
  }

  /** Live presence: most recent heartbeat per user. */
  function presence(userIds) {
    if (!userIds.length) return new Map();
    const rows = db
      .prepare(
        `SELECT s.*, d.hostname, d.os FROM device_status s JOIN devices d ON d.id = s.device_id
          WHERE s.user_id IN (${userIds.map(() => '?').join(',')}) AND d.revoked_at IS NULL
          ORDER BY s.updated_at ASC`,
      )
      .all(...userIds);
    const now = Date.now();
    const out = new Map();
    for (const r of rows) {
      const online = now - r.updated_at < ONLINE_WINDOW_MS;
      const state = online ? r.state : 'offline';
      const prev = out.get(r.user_id);
      // Prefer an online device that is working over idle/paused ones.
      const rank = { working: 3, idle: 2, paused: 1, stopped: 0, offline: 0 };
      if (!prev || rank[state] >= rank[prev.state]) {
        out.set(r.user_id, {
          state,
          app: online ? r.app : null,
          title: online ? r.title : null,
          domain: online ? r.domain : null,
          last_seen: r.updated_at,
          hostname: r.hostname,
          os: r.os,
        });
      }
    }
    return out;
  }

  return { list, scope, presence };
}
