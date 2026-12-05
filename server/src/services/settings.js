import { z } from 'zod';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)');

export const leaveTypeSchema = z.object({
  code: z.string().min(1).max(8),
  name: z.string().min(1).max(60),
  quota: z.number().min(0).max(365).nullable(), // days per year; null = unlimited
  paid: z.boolean().default(true),
});

export const settingsSchema = z.object({
  company_name: z.string().min(1).max(80),
  timezone: z.string().refine((tz) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'Unknown time zone'),
  work_start: hhmm,
  work_end: hhmm,
  late_grace_min: z.number().int().min(0).max(240),
  early_leave_grace_min: z.number().int().min(0).max(240),
  working_days: z.array(z.number().int().min(0).max(6)).max(7),
  full_day_hours: z.number().min(0.5).max(24),
  half_day_hours: z.number().min(0).max(24),
  attendance_basis: z.enum(['tracked', 'active']),
  idle_threshold_min: z.number().int().min(1).max(60),
  screenshots_per_hour: z.number().int().min(0).max(60),
  blur_screenshots: z.boolean(),
  track_urls: z.boolean(),
  track_titles: z.boolean(),
  auto_start_tracking: z.boolean(),
  allow_pause: z.boolean(),
  low_activity_pct: z.number().int().min(0).max(100),
  screenshot_retention_days: z.number().int().min(1).max(3650),
  activity_retention_days: z.number().int().min(30).max(3650),
  agent_download_url: z.string().max(500),
  leave_types: z.array(leaveTypeSchema).max(20),
});

export const DEFAULT_SETTINGS = {
  company_name: 'FinDeependence',
  timezone: 'Asia/Kolkata',
  work_start: '09:30',
  work_end: '18:30',
  late_grace_min: 15,
  early_leave_grace_min: 15,
  working_days: [1, 2, 3, 4, 5, 6],
  full_day_hours: 8,
  half_day_hours: 4,
  // 'tracked' = time the agent was clocked in (idle included); 'active' = non-idle time only.
  attendance_basis: 'tracked',
  idle_threshold_min: 5,
  screenshots_per_hour: 12,
  blur_screenshots: false,
  track_urls: true,
  track_titles: true,
  auto_start_tracking: true,
  allow_pause: true,
  low_activity_pct: 30,
  screenshot_retention_days: 90,
  activity_retention_days: 730,
  agent_download_url: '',
  leave_types: [
    { code: 'CL', name: 'Casual leave', quota: 12, paid: true },
    { code: 'SL', name: 'Sick leave', quota: 12, paid: true },
    { code: 'EL', name: 'Earned leave', quota: 15, paid: true },
    { code: 'LWP', name: 'Leave without pay', quota: null, paid: false },
  ],
};

// The subset the desktop agent needs.
export const AGENT_KEYS = [
  'idle_threshold_min',
  'screenshots_per_hour',
  'blur_screenshots',
  'track_urls',
  'track_titles',
  'auto_start_tracking',
  'allow_pause',
  'work_start',
  'work_end',
  'working_days',
  'timezone',
  'company_name',
];

export function createSettings(db) {
  const getAll = db.prepare('SELECT key, value FROM settings');
  const upsert = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  let cache = null;

  function all() {
    if (!cache) {
      const stored = Object.fromEntries(getAll.all().map((r) => [r.key, JSON.parse(r.value)]));
      cache = { ...DEFAULT_SETTINGS, ...stored };
    }
    return cache;
  }

  function update(patch) {
    const merged = settingsSchema.parse({ ...all(), ...patch });
    if (merged.half_day_hours > merged.full_day_hours) {
      throw Object.assign(new Error('Half-day hours cannot exceed full-day hours'), { status: 400 });
    }
    db.transaction(() => {
      for (const [k, v] of Object.entries(merged)) {
        if (k in patch) upsert.run(k, JSON.stringify(v));
      }
    })();
    cache = null;
    return all();
  }

  function forAgent() {
    const s = all();
    return Object.fromEntries(AGENT_KEYS.map((k) => [k, s[k]]));
  }

  return { all, get: (k) => all()[k], update, forAgent };
}
