// Time-zone helpers. Everything is stored as UTC epoch milliseconds; "days" are
// always interpreted in the organisation's time zone (default Asia/Kolkata), so a
// shift that starts at 09:30 IST is attributed to the right calendar day no matter
// where the server runs.

const fmtCache = new Map();

function partsFormatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

/** Wall-clock parts of a UTC instant in a time zone. */
export function zonedParts(utcMs, tz) {
  const out = {};
  for (const p of partsFormatter(tz).formatToParts(new Date(utcMs))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return out; // {year, month, day, hour, minute, second}
}

/** Offset (ms) of the zone from UTC at a given instant: local = utc + offset. */
export function tzOffsetMs(utcMs, tz) {
  const p = zonedParts(utcMs, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** UTC instant of a local wall-clock time (handles DST by re-checking the offset). */
export function zonedTimeToUtc(dateStr, timeStr, tz) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh = 0, mm = 0] = (timeStr || '00:00').split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm, 0);
  let guess = wall - tzOffsetMs(wall, tz);
  const second = wall - tzOffsetMs(guess, tz);
  if (second !== guess) guess = second;
  return guess;
}

export function dayStartUtc(dateStr, tz) {
  return zonedTimeToUtc(dateStr, '00:00', tz);
}

/** [startUtc, endUtc) of a local calendar day. */
export function dayRangeUtc(dateStr, tz) {
  return [dayStartUtc(dateStr, tz), dayStartUtc(addDays(dateStr, 1), tz)];
}

export function localDate(utcMs, tz) {
  const p = zonedParts(utcMs, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function localMinuteOfDay(utcMs, tz) {
  const p = zonedParts(utcMs, tz);
  return p.hour * 60 + p.minute;
}

export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday for a YYYY-MM-DD date. */
export function weekday(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function eachDate(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    out.push(d);
    if (out.length > 400) throw new Error('Date range too large (max 400 days)');
  }
  return out;
}

export function isDateStr(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
}

export function hhmmToMinutes(s) {
  const [h, m] = String(s || '0:0').split(':').map(Number);
  return h * 60 + (m || 0);
}

export function today(tz) {
  return localDate(Date.now(), tz);
}
