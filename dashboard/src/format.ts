// Formatting helpers. Times are always shown in the organisation's time zone
// (Settings → Time zone), not the viewer's browser zone, so a manager travelling
// abroad still sees 09:42 for an employee who started at 09:42 in the office.

let orgTz = 'Asia/Kolkata';
export function setOrgTimezone(tz: string) {
  orgTz = tz || orgTz;
}
export function getOrgTimezone() {
  return orgTz;
}

export function dur(seconds: number | null | undefined, { zero = '0m' } = {}) {
  if (!seconds || seconds < 30) return seconds && seconds > 0 ? '<1m' : zero;
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  if (m === 60) return `${h + 1}h 00m`;
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
}

export function hours(seconds: number) {
  return (seconds / 3600).toFixed(1);
}

const timeFmt = new Map<string, Intl.DateTimeFormat>();
function fmt(opts: Intl.DateTimeFormatOptions) {
  const key = orgTz + JSON.stringify(opts);
  let f = timeFmt.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-IN', { timeZone: orgTz, ...opts });
    timeFmt.set(key, f);
  }
  return f;
}

export function clock(ms: number | null | undefined) {
  if (!ms) return '—';
  return fmt({ hour: '2-digit', minute: '2-digit', hour12: true }).format(ms).toUpperCase();
}

export function clockSec(ms: number | null | undefined) {
  if (!ms) return '—';
  return fmt({ hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }).format(ms).toUpperCase();
}

/** Hour of day (0-23) in the organisation's time zone. */
export function orgHour(ms: number) {
  return Number(fmt({ hour: '2-digit', hourCycle: 'h23' }).format(ms)) % 24;
}

export function minToClock(min: number | null | undefined) {
  if (min === null || min === undefined) return '—';
  const h = Math.floor(min / 60);
  const m = min % 60;
  const h12 = ((h + 11) % 12) + 1;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

export function hourLabel(h: number) {
  const h12 = ((h + 11) % 12) + 1;
  return `${h12}${h < 12 ? 'a' : 'p'}`;
}

export function today(): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: orgTz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(Date.now()).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}

export function addDays(date: string, n: number) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function weekday(date: string) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function startOfWeek(date: string) {
  const wd = weekday(date);
  return addDays(date, -((wd + 6) % 7)); // Monday
}

export function startOfMonth(date: string) {
  return date.slice(0, 8) + '01';
}

export function endOfMonth(date: string) {
  const [y, m] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function niceDate(date: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }) {
  const [y, m, d] = date.split('-').map(Number);
  return new Intl.DateTimeFormat('en-IN', { ...opts, timeZone: 'UTC' }).format(Date.UTC(y, m - 1, d));
}

export function niceDateTime(ms: number) {
  return fmt({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true }).format(ms);
}

export function ago(ms: number | null | undefined) {
  if (!ms) return 'never';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');
}

const APP_NAMES: Record<string, string> = {
  excel: 'Microsoft Excel',
  winword: 'Microsoft Word',
  powerpnt: 'Microsoft PowerPoint',
  outlook: 'Microsoft Outlook',
  onenote: 'Microsoft OneNote',
  msaccess: 'Microsoft Access',
  chrome: 'Google Chrome',
  msedge: 'Microsoft Edge',
  firefox: 'Firefox',
  brave: 'Brave',
  opera: 'Opera',
  explorer: 'File Explorer',
  code: 'VS Code',
  teams: 'Microsoft Teams',
  'ms-teams': 'Microsoft Teams',
  zoom: 'Zoom',
  slack: 'Slack',
  whatsapp: 'WhatsApp',
  tallyprime: 'TallyPrime',
  tally: 'Tally',
  acrord32: 'Adobe Acrobat Reader',
  acrobat: 'Adobe Acrobat',
  notepad: 'Notepad',
  'notepad++': 'Notepad++',
  spotify: 'Spotify',
  vlc: 'VLC',
};

export function appLabel(app: string | null | undefined) {
  if (!app) return 'Unknown';
  const k = app.toLowerCase().replace(/\.(exe|app)$/, '');
  return APP_NAMES[k] || app.replace(/\.(exe|app)$/i, '');
}

export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
