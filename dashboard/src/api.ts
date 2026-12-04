export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Opts = { method?: string; body?: unknown; signal?: AbortSignal };

export async function api<T = any>(path: string, opts: Opts = {}): Promise<T> {
  const method = opts.method || (opts.body !== undefined ? 'POST' : 'GET');
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    signal: opts.signal,
    headers: {
      'X-FD-Client': 'dashboard',
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* empty */
  }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) window.dispatchEvent(new Event('fd:signed-out'));
    throw new ApiError(res.status, data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export function qs(params: Record<string, string | number | undefined | null | boolean>) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '' && v !== false) s.set(k, String(v));
  const str = s.toString();
  return str ? `?${str}` : '';
}

// ---------- shared types ----------
export type Role = 'admin' | 'manager' | 'employee';
export type Presence = { state: 'working' | 'idle' | 'paused' | 'stopped' | 'offline'; app?: string | null; title?: string | null; domain?: string | null; last_seen?: number | null; hostname?: string; os?: string };
export type User = {
  id: number;
  name: string;
  email: string;
  role: Role;
  team_id: number | null;
  team_name?: string | null;
  employee_code?: string | null;
  designation?: string | null;
  phone?: string | null;
  joined_on?: string | null;
  status?: 'active' | 'disabled';
  tracking_enabled?: boolean;
  managed_team_ids?: number[];
  devices?: number;
  presence?: Presence;
  last_login_at?: number | null;
};
export type Team = { id: number; name: string; members: number; managers: string | null };
export type AttendanceStatus = 'present' | 'half_day' | 'absent' | 'leave' | 'holiday' | 'weekend' | 'upcoming' | 'not_joined';
export type AttendanceRecord = {
  user_id: number;
  date: string;
  status: AttendanceStatus;
  overridden: boolean;
  override_note: string | null;
  leave_type: string | null;
  holiday: string | null;
  first_in: number | null;
  last_out: number | null;
  tracked_s: number;
  worked_s: number;
  idle_s: number;
  manual_s: number;
  input_s: number;
  activity_pct: number | null;
  late: boolean;
  early_leave: boolean;
};
export type HourBucket = { hour: number; tracked_s: number; active_s: number; idle_s: number; activity_pct: number | null; users: number };
export type AppRow = {
  key: string;
  kind: 'app' | 'website';
  name: string;
  app: string;
  domain: string | null;
  sample_title: string | null;
  /** Main category; `mixed` means team-specific rules put some people's time elsewhere (see `split`). */
  category: Category;
  mixed?: boolean;
  split?: Record<Category, number>;
  seconds: number;
  users: number;
};
export type Category = 'productive' | 'unproductive' | 'neutral';
export type Screenshot = { id: string; user_id?: number; name?: string; taken_at: number; screen: number; screens: number; activity_pct: number | null; app: string | null; title: string | null; domain: string | null; blurred: number };
export type LeaveType = { code: string; name: string; quota: number | null; paid: boolean };
export type Settings = {
  company_name: string;
  timezone: string;
  work_start: string;
  work_end: string;
  late_grace_min: number;
  early_leave_grace_min: number;
  working_days: number[];
  full_day_hours: number;
  half_day_hours: number;
  attendance_basis: 'tracked' | 'active';
  idle_threshold_min: number;
  screenshots_per_hour: number;
  blur_screenshots: boolean;
  track_urls: boolean;
  track_titles: boolean;
  auto_start_tracking: boolean;
  allow_pause: boolean;
  low_activity_pct: number;
  screenshot_retention_days: number;
  activity_retention_days: number;
  agent_download_url: string;
  leave_types: LeaveType[];
};
export type SummaryRow = {
  user_id: number;
  name: string;
  employee_code: string | null;
  team_name: string | null;
  tracked_s: number;
  worked_s: number;
  idle_s: number;
  manual_s: number;
  input_s: number;
  productive_s: number;
  unproductive_s: number;
  neutral_s: number;
  present_days: number;
  half_days: number;
  absent_days: number;
  leave_days: number;
  late_days: number;
  early_leave_days: number;
  activity_pct: number | null;
  productivity_pct: number | null;
  avg_first_in_min: number | null;
  avg_last_out_min: number | null;
};
