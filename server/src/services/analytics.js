import {
  addDays,
  dayRangeUtc,
  eachDate,
  hhmmToMinutes,
  localDate,
  localMinuteOfDay,
  today,
  weekday,
} from '../lib/time.js';

export const CATEGORIES = ['productive', 'unproductive', 'neutral'];

/** Normalise an app/process name for rule matching: "EXCEL.EXE" -> "excel". */
export function normApp(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\.(exe|app)$/i, '');
}

function globToRegex(pattern) {
  const esc = pattern.toLowerCase().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*');
  return new RegExp(`^${esc}$`);
}

export function createAnalytics({ db, settings }) {
  const tz = () => settings.get('timezone');

  // ---------- productivity rules ----------
  let rulesCache = null;
  function rules() {
    if (!rulesCache) {
      const rows = db.prepare('SELECT * FROM app_rules').all();
      rulesCache = rows.map((r) => ({
        ...r,
        pattern: r.pattern.toLowerCase(),
        re: r.match_type === 'app' && r.pattern.includes('*') ? globToRegex(normApp(r.pattern)) : null,
        norm: r.match_type === 'app' ? normApp(r.pattern) : r.pattern.toLowerCase().replace(/^www\./, ''),
      }));
      // Team-specific rules win over global ones; longer (more specific) patterns first.
      rulesCache.sort((a, b) => (b.team_id ? 1 : 0) - (a.team_id ? 1 : 0) || b.norm.length - a.norm.length);
    }
    return rulesCache;
  }
  function invalidateRules() {
    rulesCache = null;
  }

  function categorize(app, domain, teamId) {
    const list = rules().filter((r) => !r.team_id || r.team_id === teamId);
    if (domain) {
      const d = domain.toLowerCase().replace(/^www\./, '');
      for (const r of list) {
        if (r.match_type === 'domain' && (d === r.norm || d.endsWith('.' + r.norm))) return r.category;
      }
    }
    const a = normApp(app);
    for (const r of list) {
      if (r.match_type !== 'app') continue;
      if (r.re ? r.re.test(a) : a === r.norm) return r.category;
    }
    return 'neutral';
  }

  // ---------- helpers ----------
  function dayWindows(from, to) {
    return eachDate(from, to).map((d) => {
      const [s, e] = dayRangeUtc(d, tz());
      return { d, s, e };
    });
  }

  function inList(ids) {
    return ids === null ? { sql: '', args: [] } : { sql: ` AND user_id IN (${ids.map(() => '?').join(',') || 'NULL'})`, args: ids };
  }

  function daysCte(windows, unit) {
    const div = unit === 'minute' ? 60000 : 1;
    return {
      sql: `days(d, s, e) AS (VALUES ${windows.map(() => '(?, ?, ?)').join(', ')})`,
      args: windows.flatMap((w) => [w.d, w.s / div, w.e / div]),
    };
  }

  /**
   * Activity totals per user per local day. When a user runs the agent on two
   * devices in the same minute, the minute is counted once (max), never twice.
   */
  function activityByUserDay(userIds, from, to) {
    const windows = dayWindows(from, to);
    const startMin = windows[0].s / 60000;
    const endMin = windows[windows.length - 1].e / 60000;
    const days = daysCte(windows, 'minute');
    const users = inList(userIds);
    const rows = db
      .prepare(
        `WITH ${days.sql},
         m AS (
           SELECT user_id, minute,
                  MAX(tracked_s) AS tracked, MAX(tracked_s - idle_s) AS active,
                  MAX(input_s) AS input, SUM(keys) AS keys, SUM(mouse) AS mouse
             FROM activity_minutes
            WHERE minute >= ? AND minute < ? ${users.sql}
            GROUP BY user_id, minute)
         SELECT m.user_id, days.d,
                SUM(m.tracked) AS tracked_s, SUM(m.active) AS active_s, SUM(m.input) AS input_s,
                SUM(m.keys) AS keys, SUM(m.mouse) AS mouse,
                MIN(m.minute) AS first_min, MAX(m.minute) AS last_min
           FROM m JOIN days ON m.minute >= days.s AND m.minute < days.e
          WHERE m.tracked > 0
          GROUP BY m.user_id, days.d`,
      )
      .all(...days.args, startMin, endMin, ...users.args);

    const minuteRow = db.prepare(
      'SELECT MAX(tracked_s) AS tracked FROM activity_minutes WHERE user_id = ? AND minute = ?',
    );
    const out = new Map();
    for (const r of rows) {
      // Tracking that starts mid-minute fills the end of that minute, and tracking
      // that stops mid-minute fills its start: recover exact clock-in/out times.
      const firstTracked = minuteRow.get(r.user_id, r.first_min).tracked;
      const lastTracked = minuteRow.get(r.user_id, r.last_min).tracked;
      out.set(`${r.user_id}|${r.d}`, {
        tracked_s: r.tracked_s,
        active_s: r.active_s,
        idle_s: r.tracked_s - r.active_s,
        input_s: r.input_s,
        keys: r.keys,
        mouse: r.mouse,
        first_in: r.first_min * 60000 + (60 - firstTracked) * 1000,
        last_out: r.last_min * 60000 + lastTracked * 1000,
      });
    }
    return out;
  }

  /** Approved manual/offline time per user per day (split at midnight). */
  function manualByUserDay(userIds, from, to) {
    const windows = dayWindows(from, to);
    const users = inList(userIds);
    const rows = db
      .prepare(
        `SELECT user_id, start_ms, end_ms FROM time_requests
          WHERE status = 'approved' AND end_ms > ? AND start_ms < ? ${users.sql}`,
      )
      .all(windows[0].s, windows[windows.length - 1].e, ...users.args);
    const out = new Map();
    for (const r of rows) {
      for (const w of windows) {
        const ov = Math.min(r.end_ms, w.e) - Math.max(r.start_ms, w.s);
        if (ov > 0) {
          const k = `${r.user_id}|${w.d}`;
          out.set(k, (out.get(k) || 0) + Math.round(ov / 1000));
        }
      }
    }
    return out;
  }

  /** App/website usage rows, optionally grouped by user and/or day. */
  function appUsage(userIds, from, to, { byUser = false, byDay = false } = {}) {
    const windows = dayWindows(from, to);
    const days = daysCte(windows, 'ms');
    const users = inList(userIds);
    const groupCols = ['a.app', 'a.domain', ...(byUser ? ['a.user_id'] : []), ...(byDay ? ['days.d'] : [])];
    return db
      .prepare(
        `WITH ${days.sql}
         SELECT a.app, a.domain, ${byUser ? 'a.user_id,' : ''} ${byDay ? 'days.d,' : ''}
                SUM(a.duration_s) AS seconds, COUNT(*) AS segments,
                -- SQLite: with exactly one MAX(), bare columns come from that row.
                MAX(a.duration_s) AS longest_s, a.title AS sample_title
           FROM app_segments a JOIN days ON a.start_ms >= days.s AND a.start_ms < days.e
          WHERE a.start_ms >= ? AND a.start_ms < ? ${users.sql.replaceAll('user_id', 'a.user_id')}
          GROUP BY ${groupCols.join(', ')}
          ORDER BY seconds DESC`,
      )
      .all(...days.args, windows[0].s, windows[windows.length - 1].e, ...users.args);
  }

  function productivityByUserDay(userIds, from, to, teamOf) {
    const out = new Map();
    for (const r of appUsage(userIds, from, to, { byUser: true, byDay: true })) {
      const k = `${r.user_id}|${r.d}`;
      const cur = out.get(k) || { productive: 0, unproductive: 0, neutral: 0 };
      cur[categorize(r.app, r.domain, teamOf(r.user_id))] += r.seconds;
      out.set(k, cur);
    }
    return out;
  }

  // ---------- attendance ----------
  function leavesByUserDay(userIds, from, to) {
    const users = inList(userIds);
    const rows = db
      .prepare(
        `SELECT user_id, leave_type, start_date, end_date, half_day FROM leaves
          WHERE status = 'approved' AND start_date <= ? AND end_date >= ? ${users.sql}`,
      )
      .all(to, from, ...users.args);
    const out = new Map();
    for (const r of rows) {
      for (let d = r.start_date; d <= r.end_date; d = addDays(d, 1)) {
        out.set(`${r.user_id}|${d}`, { type: r.leave_type, half: !!r.half_day });
      }
    }
    return out;
  }

  function holidaysBetween(from, to) {
    return new Map(db.prepare('SELECT date, name FROM holidays WHERE date BETWEEN ? AND ?').all(from, to).map((r) => [r.date, r.name]));
  }

  function overridesBetween(userIds, from, to) {
    const users = inList(userIds);
    return new Map(
      db
        .prepare(`SELECT * FROM attendance_overrides WHERE date BETWEEN ? AND ? ${users.sql}`)
        .all(from, to, ...users.args)
        .map((r) => [`${r.user_id}|${r.date}`, r]),
    );
  }

  /**
   * Day-by-day attendance records for the given users.
   * status: present | half_day | absent | leave | holiday | weekend | upcoming
   */
  function attendance(users, from, to) {
    const s = settings.all();
    const ids = users.map((u) => u.id);
    const act = activityByUserDay(ids, from, to);
    const manual = manualByUserDay(ids, from, to);
    const leaves = leavesByUserDay(ids, from, to);
    const holidays = holidaysBetween(from, to);
    const overrides = overridesBetween(ids, from, to);
    const nowDate = today(s.timezone);
    const startMin = hhmmToMinutes(s.work_start);
    const endMin = hhmmToMinutes(s.work_end);
    const fullS = s.full_day_hours * 3600;
    const halfS = s.half_day_hours * 3600;
    // Today is provisional until an hour after office end: someone who has started
    // work is "present" rather than "half day" just because the day isn't over yet.
    const todayOpen = localMinuteOfDay(Date.now(), s.timezone) < endMin + 60;

    const records = [];
    for (const u of users) {
      for (const d of eachDate(from, to)) {
        const k = `${u.id}|${d}`;
        const a = act.get(k);
        const manual_s = manual.get(k) || 0;
        const worked_s = (a?.active_s || 0) + manual_s;
        const total_s = (a?.tracked_s || 0) + manual_s;
        const basis = s.attendance_basis === 'active' ? worked_s : total_s;
        const leave = leaves.get(k);
        const holiday = holidays.get(d);
        const working = s.working_days.includes(weekday(d));
        const joined = !u.joined_on || d >= u.joined_on;
        let status;
        if (!joined) status = 'not_joined';
        else if (holiday) status = 'holiday';
        else if (leave && !leave.half) status = 'leave'; // planned future leave shows too
        else if (!working) status = basis > 0 ? (basis >= halfS ? 'present' : 'half_day') : 'weekend';
        else if (d > nowDate) status = leave?.half ? 'leave' : 'upcoming';
        else if (leave?.half) status = basis >= halfS ? 'half_day' : 'leave';
        else if (basis >= fullS) status = 'present';
        else if (d === nowDate && todayOpen && basis > 0) status = 'present'; // day in progress
        else if (basis >= halfS) status = 'half_day';
        else status = 'absent';

        const ov = overrides.get(k);
        if (ov) status = ov.status;

        let late = false;
        let early = false;
        if (a && working && !holiday && !(leave && !leave.half)) {
          late = localMinuteOfDay(a.first_in, s.timezone) > startMin + s.late_grace_min;
          const inProgress = d === nowDate && Date.now() - a.last_out < 10 * 60000;
          early = !inProgress && localMinuteOfDay(a.last_out, s.timezone) < endMin - s.early_leave_grace_min;
        }
        records.push({
          user_id: u.id,
          date: d,
          status,
          overridden: !!ov,
          override_note: ov?.note || null,
          leave_type: leave?.type || null,
          holiday: holiday || null,
          first_in: a?.first_in || null,
          last_out: a?.last_out || null,
          tracked_s: a?.tracked_s || 0,
          worked_s,
          idle_s: a?.idle_s || 0,
          manual_s,
          input_s: a?.input_s || 0,
          activity_pct: a?.tracked_s ? Math.round((a.input_s / Math.max(1, a.active_s)) * 100) : null,
          late,
          early_leave: early,
        });
      }
    }
    return records;
  }

  // ---------- per-day detail ----------
  /** Minute-by-minute states for one user on one day: 0 offline, 1 working, 2 idle. */
  function timeline(userId, date) {
    const [s, e] = dayRangeUtc(date, tz());
    const rows = db
      .prepare(
        `SELECT minute, MAX(tracked_s) AS tracked, MAX(tracked_s - idle_s) AS active, MAX(input_s) AS input
           FROM activity_minutes WHERE user_id = ? AND minute >= ? AND minute < ?
          GROUP BY minute ORDER BY minute`,
      )
      .all(userId, s / 60000, e / 60000);
    const spans = [];
    let cur = null;
    for (const r of rows) {
      const state = r.tracked === 0 ? 'offline' : r.active >= r.tracked / 2 ? 'working' : 'idle';
      const startMs = r.minute * 60000;
      if (cur && cur.state === state && cur.end === startMs) cur.end = startMs + 60000;
      else {
        cur = { state, start: startMs, end: startMs + 60000 };
        spans.push(cur);
      }
    }
    return { day_start: s, day_end: e, spans };
  }

  function hourly(userIds, date) {
    const [s, e] = dayRangeUtc(date, tz());
    const users = inList(userIds);
    const rows = db
      .prepare(
        `SELECT minute, user_id, MAX(tracked_s) AS tracked, MAX(tracked_s - idle_s) AS active, MAX(input_s) AS input
           FROM activity_minutes WHERE minute >= ? AND minute < ? ${users.sql}
          GROUP BY user_id, minute`,
      )
      .all(s / 60000, e / 60000, ...users.args);
    const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, tracked_s: 0, active_s: 0, input_s: 0, users: new Set() }));
    for (const r of rows) {
      const h = Math.floor(localMinuteOfDay(r.minute * 60000, tz()) / 60);
      const b = hours[h];
      b.tracked_s += r.tracked;
      b.active_s += r.active;
      b.input_s += r.input;
      b.users.add(r.user_id);
    }
    return hours.map((b) => ({
      hour: b.hour,
      tracked_s: b.tracked_s,
      active_s: b.active_s,
      idle_s: b.tracked_s - b.active_s,
      activity_pct: b.active_s ? Math.round((b.input_s / b.active_s) * 100) : null,
      users: b.users.size,
    }));
  }

  // ---------- reports ----------
  function summary(users, from, to) {
    const ids = users.map((u) => u.id);
    const teamOf = teamLookup(users);
    const att = attendance(users, from, to);
    const prod = productivityByUserDay(ids, from, to, teamOf);
    const byUser = new Map(users.map((u) => [u.id, blankSummary(u)]));
    for (const r of att) {
      const t = byUser.get(r.user_id);
      t.tracked_s += r.tracked_s;
      t.worked_s += r.worked_s;
      t.idle_s += r.idle_s;
      t.manual_s += r.manual_s;
      t.input_s += r.input_s;
      if (r.status === 'present') t.present_days += 1;
      if (r.status === 'half_day') t.half_days += 1;
      if (r.status === 'absent') t.absent_days += 1;
      if (r.status === 'leave') t.leave_days += 1;
      if (r.late) t.late_days += 1;
      if (r.early_leave) t.early_leave_days += 1;
      if (r.first_in) {
        t._firsts.push(localMinuteOfDay(r.first_in, tz()));
        t._lasts.push(localMinuteOfDay(r.last_out, tz()));
      }
      const p = prod.get(`${r.user_id}|${r.date}`);
      if (p) {
        t.productive_s += p.productive;
        t.unproductive_s += p.unproductive;
        t.neutral_s += p.neutral;
      }
    }
    return [...byUser.values()].map((t) => {
      const active = t.worked_s - t.manual_s;
      const appTotal = t.productive_s + t.unproductive_s + t.neutral_s;
      const avg = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
      const { _firsts, _lasts, ...rest } = t;
      return {
        ...rest,
        activity_pct: active > 0 ? Math.round((t.input_s / active) * 100) : null,
        productivity_pct: appTotal > 0 ? Math.round((t.productive_s / appTotal) * 100) : null,
        avg_first_in_min: avg(_firsts),
        avg_last_out_min: avg(_lasts),
      };
    });
  }

  function blankSummary(u) {
    return {
      user_id: u.id,
      name: u.name,
      employee_code: u.employee_code,
      team_name: u.team_name,
      tracked_s: 0,
      worked_s: 0,
      idle_s: 0,
      manual_s: 0,
      input_s: 0,
      productive_s: 0,
      unproductive_s: 0,
      neutral_s: 0,
      present_days: 0,
      half_days: 0,
      absent_days: 0,
      leave_days: 0,
      late_days: 0,
      early_leave_days: 0,
      _firsts: [],
      _lasts: [],
    };
  }

  function teamLookup(users) {
    const m = new Map(users.map((u) => [u.id, u.team_id]));
    return (id) => m.get(id) ?? null;
  }

  function appsReport(users, from, to) {
    const teamOf = teamLookup(users);
    const ids = users.map((u) => u.id);
    const rows = appUsage(ids, from, to, { byUser: true });
    const merged = new Map();
    for (const r of rows) {
      const key = r.domain ? `d:${r.domain}` : `a:${normApp(r.app)}`;
      const cat = categorize(r.app, r.domain, teamOf(r.user_id));
      const cur = merged.get(key) || {
        key,
        kind: r.domain ? 'website' : 'app',
        name: r.domain || r.app,
        app: r.app,
        domain: r.domain,
        sample_title: r.sample_title,
        seconds: 0,
        // Team-specific rules can put the same site in different categories for
        // different people, so time is split by category per person, not per row.
        split: { productive: 0, neutral: 0, unproductive: 0 },
        users: new Set(),
      };
      cur.seconds += r.seconds;
      cur.split[cat] += r.seconds;
      cur.users.add(r.user_id);
      merged.set(key, cur);
    }
    return [...merged.values()]
      .map((r) => {
        const cats = Object.entries(r.split).filter(([, v]) => v > 0);
        const category = cats.sort((a, b) => b[1] - a[1])[0]?.[0] || 'neutral';
        return { ...r, category, mixed: cats.length > 1, users: r.users.size };
      })
      .sort((a, b) => b.seconds - a.seconds);
  }

  return {
    categorize,
    invalidateRules,
    activityByUserDay,
    appUsage,
    attendance,
    timeline,
    hourly,
    summary,
    appsReport,
    localDate: (ms) => localDate(ms, tz()),
  };
}
