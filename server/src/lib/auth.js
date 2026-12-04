import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { HttpError } from './http.js';

export const SESSION_COOKIE = 'fd_session';
const SESSION_TTL_S = 12 * 60 * 60;

export function hashPassword(pw) {
  return bcrypt.hashSync(pw, 11);
}

export function verifyPassword(pw, hash) {
  return bcrypt.compareSync(pw, hash);
}

export function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

export function newDeviceToken() {
  return 'fdd_' + crypto.randomBytes(32).toString('base64url');
}

export function createAuth({ db, secret, secureCookies }) {
  const userById = db.prepare(
    `SELECT id, name, email, role, team_id, status, token_version, employee_code, designation, tracking_enabled
       FROM users WHERE id = ?`,
  );
  const deviceByToken = db.prepare(
    `SELECT d.*, u.status AS user_status FROM devices d JOIN users u ON u.id = d.user_id
      WHERE d.token_hash = ? AND d.revoked_at IS NULL`,
  );
  const managedTeams = db.prepare('SELECT team_id FROM team_managers WHERE user_id = ?');
  const usersInTeams = (teamIds) =>
    teamIds.length
      ? db
          .prepare(`SELECT id FROM users WHERE team_id IN (${teamIds.map(() => '?').join(',')})`)
          .all(...teamIds)
          .map((r) => r.id)
      : [];

  function issueSession(res, user) {
    const token = jwt.sign({ sub: user.id, tv: user.token_version }, secret, {
      expiresIn: SESSION_TTL_S,
    });
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: secureCookies,
      maxAge: SESSION_TTL_S * 1000,
      path: '/',
    });
    return token;
  }

  function clearSession(res) {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  /** Dashboard users: cookie session (or Bearer JWT for API clients). */
  function requireUser(req, _res, next) {
    let token = req.cookies?.[SESSION_COOKIE];
    const header = req.get('authorization');
    if (!token && header?.startsWith('Bearer ') && !header.includes('fdd_')) token = header.slice(7);
    if (!token) return next(new HttpError(401, 'Please sign in'));
    let payload;
    try {
      payload = jwt.verify(token, secret);
    } catch {
      return next(new HttpError(401, 'Session expired, please sign in again'));
    }
    const user = userById.get(payload.sub);
    if (!user || user.status !== 'active' || user.token_version !== payload.tv) {
      return next(new HttpError(401, 'Session is no longer valid'));
    }
    // CSRF defence for cookie-authenticated writes: browsers cannot add custom
    // headers cross-site without a CORS preflight, which this server never allows.
    if (req.cookies?.[SESSION_COOKIE] && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (req.get('x-fd-client') !== 'dashboard') return next(new HttpError(403, 'Missing client header'));
    }
    req.user = user;
    next();
  }

  /** Desktop agent: long-lived, revocable device token. */
  function requireDevice(req, _res, next) {
    const header = req.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token.startsWith('fdd_')) return next(new HttpError(401, 'Device not signed in'));
    const device = deviceByToken.get(sha256(token));
    if (!device) return next(new HttpError(401, 'Device token revoked, please sign in again'));
    if (device.user_status !== 'active') return next(new HttpError(403, 'Account disabled'));
    req.device = device;
    req.user = userById.get(device.user_id);
    next();
  }

  const requireRole =
    (...roles) =>
    (req, _res, next) =>
      roles.includes(req.user?.role) ? next() : next(new HttpError(403, 'You do not have access to this'));

  /**
   * IDs of users the caller may see. null means "everyone" (admins).
   * Managers see the teams they manage plus themselves; employees only themselves.
   */
  function visibleUserIds(user) {
    if (user.role === 'admin') return null;
    if (user.role === 'manager') {
      const teams = managedTeams.all(user.id).map((r) => r.team_id);
      return [...new Set([user.id, ...usersInTeams(teams)])];
    }
    return [user.id];
  }

  function canSee(user, targetUserId) {
    const ids = visibleUserIds(user);
    return ids === null || ids.includes(Number(targetUserId));
  }

  function assertCanSee(user, targetUserId) {
    if (!canSee(user, targetUserId)) throw new HttpError(403, 'You do not have access to this employee');
  }

  /** Can approve leaves / time for target (never your own unless admin). */
  function canApprove(user, targetUserId) {
    if (user.role === 'admin') return true;
    if (user.role !== 'manager' || Number(targetUserId) === user.id) return false;
    return canSee(user, targetUserId);
  }

  return {
    issueSession,
    clearSession,
    requireUser,
    requireDevice,
    requireRole,
    visibleUserIds,
    canSee,
    assertCanSee,
    canApprove,
  };
}
