#!/usr/bin/env node
// Fills an EMPTY WorkPulse server with two weeks of realistic demo data, so the
// dashboard can be tried out (and screenshotted) without installing agents.
//
// Everything goes through the real HTTP API, exactly as the desktop agent and
// the dashboard would send it, so the demo also exercises ingest validation.
//
//   DATA_DIR=./data-demo node scripts/seed-demo.js
//
// It refuses to run against a server that has already been set up. All people
// and companies here are fictional.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createApp, consoleLogger } from '../src/app.js';
import { addDays, eachDate, today, weekday, zonedTimeToUtc } from '../src/lib/time.js';

const TZ = 'Asia/Kolkata';
// At least two weeks: the planned leave, absence and corrections need past working days.
const DAYS = Math.max(14, Number(process.env.SEED_DAYS || 35));
const SHOT_DAYS = Number(process.env.SEED_SCREENSHOT_DAYS || 2);
const ADMIN = {
  name: 'Demo Admin',
  email: process.env.SEED_ADMIN_EMAIL || 'admin@workpulse.demo',
  password: process.env.SEED_ADMIN_PASSWORD || 'Demo@2026',
};
const EMP_PASSWORD = 'Employee@2026';

// ---------- deterministic randomness ----------
let seed = 20261204;
function rnd() {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (a, b) => a + rnd() * (b - a);
const int = (a, b) => Math.floor(between(a, b + 1));
const gauss = (mean, sd) => mean + sd * (rnd() + rnd() + rnd() - 1.5) * 1.41;
const pick = (arr) => {
  const total = arr.reduce((t, x) => t + x.w, 0);
  let r = rnd() * total;
  for (const x of arr) if ((r -= x.w) <= 0) return x;
  return arr[arr.length - 1];
};
const uid = () => Math.floor(rnd() * 1e16).toString(36) + Math.floor(rnd() * 1e16).toString(36);

// ---------- what people do all day ----------
const W = (w, app, title, domain = null) => ({ w, app, title, domain });
const MIX = {
  research: [
    W(26, 'EXCEL', 'Model_Q3FY27_Results.xlsx - Excel'),
    W(10, 'chrome', 'Screener - Company financials', 'screener.in'),
    W(8, 'chrome', 'NSE - Corporate announcements', 'nseindia.com'),
    W(7, 'chrome', 'TradingView - NIFTY 50 chart', 'tradingview.com'),
    W(6, 'chrome', 'Markets - Moneycontrol', 'moneycontrol.com'),
    W(9, 'WINWORD', 'Initiating_Coverage_Draft_v4.docx - Word'),
    W(6, 'Acrobat', 'Annual_Report_FY26.pdf - Adobe Acrobat'),
    W(6, 'OUTLOOK', 'Inbox - Outlook'),
    W(4, 'chrome', 'ChatGPT', 'chatgpt.com'),
    W(3, 'chrome', 'YouTube', 'youtube.com'),
    W(2, 'chrome', 'Cricbuzz - Live score', 'cricbuzz.com'),
    W(3, 'ms-teams', 'Research stand-up | Microsoft Teams'),
  ],
  ops: [
    W(28, 'tallyprime', 'TallyPrime - Gateway of Tally'),
    W(16, 'EXCEL', 'Bank_Reconciliation_Nov26.xlsx - Excel'),
    W(8, 'chrome', 'GST Portal - Returns dashboard', 'gst.gov.in'),
    W(6, 'chrome', 'e-Filing - Income Tax', 'incometax.gov.in'),
    W(5, 'chrome', 'TRACES - TDS', 'tdscpc.gov.in'),
    W(9, 'chrome', 'Inbox - Gmail', 'mail.google.com'),
    W(6, 'OUTLOOK', 'Vendor payments - Outlook'),
    W(6, 'WhatsApp', 'WhatsApp'),
    W(3, 'explorer', 'Downloads - File Explorer'),
    W(3, 'chrome', 'Amazon.in - Shopping', 'amazon.in'),
  ],
  advisory: [
    W(14, 'chrome', 'Inbox - Gmail', 'mail.google.com'),
    W(12, 'zoom', 'Zoom Meeting - Portfolio review'),
    W(14, 'EXCEL', 'Client_Portfolio_Review.xlsx - Excel'),
    W(8, 'chrome', 'WhatsApp', 'web.whatsapp.com'),
    W(8, 'chrome', 'Zoho CRM - Leads', 'zoho.in'),
    W(6, 'chrome', 'AMFI - NAV history', 'amfiindia.com'),
    W(8, 'WINWORD', 'Financial_Plan_Proposal.docx - Word'),
    W(5, 'chrome', 'Google Calendar', 'calendar.google.com'),
    W(4, 'chrome', 'LinkedIn', 'linkedin.com'),
    W(4, 'chrome', 'Instagram', 'instagram.com'),
  ],
};

const TEAMS = ['Research', 'Operations', 'Client Advisory'];
// arrive: mean minutes after midnight; activity: share of active seconds with input
const PEOPLE = [
  { name: 'Meera Bhatt', code: 'FD-002', designation: 'Head of Research', team: 'Research', role: 'manager', manages: ['Research', 'Client Advisory'], mix: 'research', arrive: 9 * 60 + 18, activity: 0.72, idle: 0.012 },
  { name: 'Aarav Mehta', code: 'FD-011', designation: 'Research Analyst', team: 'Research', mix: 'research', arrive: 9 * 60 + 25, activity: 0.78, idle: 0.01 },
  { name: 'Isha Kapoor', code: 'FD-014', designation: 'Equity Research Associate', team: 'Research', mix: 'research', arrive: 9 * 60 + 40, activity: 0.66, idle: 0.018 },
  { name: 'Rohan Iyer', code: 'FD-019', designation: 'Data Analyst', team: 'Research', mix: 'research', arrive: 9 * 60 + 52, activity: 0.58, idle: 0.025 },
  { name: 'Priya Nair', code: 'FD-021', designation: 'Accounts Executive', team: 'Operations', mix: 'ops', arrive: 9 * 60 + 20, activity: 0.74, idle: 0.012 },
  { name: 'Karan Shah', code: 'FD-023', designation: 'Operations Executive', team: 'Operations', mix: 'ops', arrive: 9 * 60 + 35, activity: 0.62, idle: 0.02 },
  { name: 'Sneha Kulkarni', code: 'FD-027', designation: 'Compliance Officer', team: 'Operations', mix: 'ops', arrive: 9 * 60 + 28, activity: 0.69, idle: 0.015 },
  { name: 'Vikram Joshi', code: 'FD-031', designation: 'Relationship Manager', team: 'Client Advisory', mix: 'advisory', arrive: 9 * 60 + 45, activity: 0.55, idle: 0.022 },
  { name: 'Ananya Rao', code: 'FD-034', designation: 'Client Advisor', team: 'Client Advisory', mix: 'advisory', arrive: 9 * 60 + 30, activity: 0.64, idle: 0.016 },
  { name: 'Neha Desai', code: 'FD-038', designation: 'Client Advisor', team: 'Client Advisory', mix: 'advisory', arrive: 9 * 60 + 58, activity: 0.49, idle: 0.03 },
];

// ---------- a tiny PNG writer for synthetic screenshots ----------
const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, px) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    px.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}
const hex = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];

const LOOK = {
  excel: { bar: '#1D6F42', kind: 'grid' },
  winword: { bar: '#2B579A', kind: 'doc' },
  outlook: { bar: '#0F6CBD', kind: 'mail' },
  acrobat: { bar: '#B30B00', kind: 'doc' },
  tallyprime: { bar: '#0E7C86', kind: 'tally' },
  'ms-teams': { bar: '#4B53BC', kind: 'call' },
  zoom: { bar: '#0B5CFF', kind: 'call' },
  whatsapp: { bar: '#128C7E', kind: 'mail' },
  explorer: { bar: '#E8B10A', kind: 'mail' },
};
const SITE = { 'youtube.com': '#E62117', 'instagram.com': '#C13584', 'amazon.in': '#232F3E', 'cricbuzz.com': '#0B7A4B', 'mail.google.com': '#D93025', 'web.whatsapp.com': '#128C7E', 'linkedin.com': '#0A66C2' };

function drawScreen(seg, w, h) {
  const px = Buffer.alloc(w * h * 3);
  const rect = (x, y, rw, rh, color) => {
    const [r, g, b] = hex(color);
    for (let j = Math.max(0, y | 0); j < Math.min(h, (y + rh) | 0); j++)
      for (let i = Math.max(0, x | 0); i < Math.min(w, (x + rw) | 0); i++) {
        const o = (j * w + i) * 3;
        px[o] = r;
        px[o + 1] = g;
        px[o + 2] = b;
      }
  };
  const s = w / 640;
  const text = (x, y, len, color = '#B9C0C8') => rect(x * s, y * s, len * s, 5 * s, color);
  rect(0, 0, w, h, '#DCE3EA');
  const app = seg.app.toLowerCase();
  const browser = !!seg.domain;
  const look = LOOK[app] || { bar: '#5D6B7A', kind: 'doc' };
  // window chrome
  rect(0, 0, w, 22 * s, browser ? '#DEE1E6' : look.bar);
  if (browser) {
    rect(8 * s, 4 * s, 150 * s, 18 * s, '#FFFFFF');
    text(16, 10, 90, '#5F6368');
    rect(0, 22 * s, w, 26 * s, '#FFFFFF');
    rect(60 * s, 27 * s, 420 * s, 16 * s, '#F1F3F4');
    text(70, 33, 110, '#5F6368');
  } else text(10, 8, 120, '#FFFFFF');
  const top = (browser ? 48 : 22) * s;
  rect(0, top, w, h - top - 26 * s, '#FFFFFF');
  const kind = browser ? (SITE[seg.domain] ? 'site' : 'web') : look.kind;
  const accent = browser ? SITE[seg.domain] || '#2C8F93' : look.bar;
  if (kind === 'grid') {
    rect(0, top, w, 30 * s, '#F3F2F1');
    for (let x = 40; x < 640; x += 64) rect(x * s, top + 30 * s, 1, h, '#E1DFDD');
    for (let y = 30; y < 400; y += 14) rect(0, top + y * s, w, 1, '#E1DFDD');
    for (let r = 0; r < 18; r++)
      for (let c = 0; c < 8; c++) if (rnd() > 0.25) text(46 + c * 64, (top / s) + 35 + r * 14, int(18, 50), c === 0 ? '#323130' : '#8A8886');
    rect(104 * s, top + 72 * s, 64 * s, 14 * s, '#C6EFCE');
  } else if (kind === 'tally') {
    rect(0, top, w, h, '#FFF7DA');
    rect(0, top, w, 18 * s, accent);
    for (let r = 0; r < 18; r++) {
      text(30, top / s + 30 + r * 16, int(80, 200), '#3B3B3B');
      text(470, top / s + 30 + r * 16, int(40, 90), '#3B3B3B');
    }
    rect(560 * s, top + 18 * s, 80 * s, h, '#E3F1F1');
  } else if (kind === 'mail') {
    rect(0, top, 150 * s, h, '#F5F5F5');
    for (let r = 0; r < 14; r++) {
      text(12, top / s + 14 + r * 22, int(60, 120), '#605E5C');
      text(165, top / s + 14 + r * 24, int(140, 200), r === 2 ? accent : '#323130');
      text(165, top / s + 22 + r * 24, int(100, 180));
    }
  } else if (kind === 'call') {
    rect(0, top, w, h, '#1F1F1F');
    for (let i = 0; i < 4; i++) rect((20 + (i % 2) * 305) * s, top + (20 + Math.floor(i / 2) * 150) * s, 295 * s, 140 * s, ['#3A3F47', '#454B55', '#3D4452', '#4A4F57'][i]);
    rect(270 * s, h - 60 * s, 100 * s, 22 * s, accent);
  } else if (kind === 'site') {
    rect(0, top, w, 34 * s, accent);
    text(20, top / s + 14, 80, '#FFFFFF');
    for (let i = 0; i < 6; i++) rect((20 + (i % 3) * 205) * s, top + (50 + Math.floor(i / 3) * 140) * s, 190 * s, 105 * s, ['#2B2B2B', '#3C3C3C', '#4D4D4D'][i % 3]);
  } else {
    rect(0, top, w, 34 * s, accent);
    text(20, top / s + 14, 120, '#FFFFFF');
    for (let r = 0; r < 20; r++) text(40, top / s + 50 + r * 14, r % 6 === 0 ? 0 : int(260, 540));
    rect(420 * s, top + 60 * s, 180 * s, 110 * s, '#EEF2F5');
  }
  // taskbar
  rect(0, h - 26 * s, w, 26 * s, '#1B2735');
  for (let i = 0; i < 6; i++) rect((250 + i * 24) * s, h - 20 * s, 16 * s, 14 * s, i === 2 ? accent : '#5D6B7A');
  return png(w, h, px);
}

// ---------- HTTP helpers ----------
function client(base) {
  let cookie = '';
  async function call(method, url, body, headers = {}) {
    const res = await fetch(base + url, {
      method,
      headers: { 'X-FD-Client': 'dashboard', ...(cookie ? { Cookie: cookie } : {}), ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? (body instanceof FormData ? body : JSON.stringify(body)) : undefined,
    });
    const set = res.headers.getSetCookie?.() || [];
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${JSON.stringify(data)}`);
    return data;
  }
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b ?? {}), patch: (u, b) => call('PATCH', u, b), put: (u, b) => call('PUT', u, b), raw: call };
}

// ---------- a simulated work day for one person ----------
function simulateDay(p, date, nowMs, opts = {}) {
  const at = (min) => zonedTimeToUtc(date, `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(Math.floor(min % 60)).padStart(2, '0')}`, TZ) + Math.round((min % 1) * 60) * 1000;
  let arrive = gauss(p.arrive, 9) + (rnd() < 0.12 ? between(25, 55) : 0); // the occasional late morning
  let leave = arrive + gauss(9 * 60 + 5, 25);
  if (opts.leaveAt) leave = opts.leaveAt;
  const lunchStart = gauss(13 * 60 + 20, 10);
  const lunchEnd = lunchStart + gauss(40, 6);
  const blocks = [
    [arrive, lunchStart, 'locked'],
    [lunchEnd, leave, rnd() < 0.7 ? 'shutdown' : 'stopped'],
  ];
  if (opts.away) blocks.splice(1, 1, [lunchEnd, opts.away[0], 'stopped'], [opts.away[1], leave, 'shutdown']);

  const minutes = [];
  const segments = [];
  const sessions = [];
  const idleUntil = { t: 0 };
  for (const [fromMin, toMin, reason] of blocks) {
    if (toMin - fromMin < 2) continue;
    const start = at(fromMin);
    let end = at(toMin);
    if (start >= nowMs) continue;
    const open = end > nowMs;
    if (open) end = nowMs - 20_000;
    sessions.push({ id: uid(), started_at: start, ended_at: open ? null : end, end_reason: open ? null : reason });
    // per-minute buckets, partial first/last minutes like the real agent
    let segStart = start;
    let seg = pick(MIX[p.mix]);
    let segLen = between(3, 14) * 60_000;
    for (let m = Math.floor(start / 60000); m * 60000 < end; m++) {
      const a = Math.max(start, m * 60000);
      const b = Math.min(end, (m + 1) * 60000);
      const tracked = Math.round((b - a) / 1000);
      if (tracked <= 0) continue;
      if (m * 60000 >= idleUntil.t && rnd() < p.idle) idleUntil.t = m * 60000 + between(6, 22) * 60_000;
      const idle = m * 60000 < idleUntil.t ? tracked : 0;
      const active = tracked - idle;
      const input = Math.max(0, Math.min(active, Math.round(active * Math.min(0.98, gauss(p.activity, 0.12)))));
      minutes.push({ minute: m, tracked_s: tracked, idle_s: idle, input_s: input, keys: input * int(1, 3), mouse: input * int(4, 20) });
      // app segments: switch every few minutes (never while idle), at most 5 min long like the agent
      if ((b - segStart >= segLen && !idle) || b - segStart >= 5 * 60_000 || b >= end) {
        segments.push({ id: uid(), start_ms: segStart, end_ms: b, app: seg.app, title: seg.title, domain: seg.domain });
        segStart = b;
        if (rnd() < 0.55) {
          seg = pick(MIX[p.mix]);
          segLen = between(3, 14) * 60_000;
        }
      }
    }
  }
  return { minutes, segments, sessions, arrive: at(arrive), leave: at(leave) };
}

async function main() {
  const dataDir = path.resolve(process.env.DATA_DIR || 'data-demo');
  fs.mkdirSync(dataDir, { recursive: true });
  const { app, db } = createApp({ dataDir, jwtSecret: 'seed-only', log: consoleLogger('warn'), loginRateLimit: 100_000 });
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) {
    console.error(`${dataDir} already has users. Seed only into a fresh, empty data directory.`);
    process.exit(1);
  }
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = client(base);
  const nowMs = Date.now();
  const t = today(TZ);

  console.log('Setting up company and admin…');
  await admin.post('/api/auth/setup', { company_name: 'FinDeependence', name: ADMIN.name, email: ADMIN.email, password: ADMIN.password, timezone: TZ });
  const me = await admin.get('/api/auth/me');
  await admin.patch(`/api/users/${me.user.id}`, { tracking_enabled: false, designation: 'Founder', employee_code: 'FD-001' });

  const teamIds = {};
  for (const name of TEAMS) teamIds[name] = (await admin.post('/api/teams', { name })).id;

  const from = addDays(t, -(DAYS - 1));
  const holiday = eachDate(from, t).find((d) => d.endsWith('-11-24')); // Guru Nanak Jayanti 2026
  if (holiday) await admin.post('/api/holidays', { date: holiday, name: 'Guru Nanak Jayanti' });
  await admin.post('/api/holidays', { date: `${t.slice(0, 4)}-12-25`, name: 'Christmas' });

  const people = [];
  for (const p of PEOPLE) {
    const email = p.name.toLowerCase().replace(/[^a-z]+/g, '.') + '@workpulse.demo';
    const res = await admin.post('/api/users', {
      name: p.name,
      email,
      password: EMP_PASSWORD,
      role: p.role || 'employee',
      team_id: teamIds[p.team],
      employee_code: p.code,
      designation: p.designation,
      joined_on: '2025-04-01',
      managed_team_ids: (p.manages || []).map((n) => teamIds[n]),
    });
    people.push({ ...p, id: res.id, email });
  }

  const workdays = eachDate(from, t).filter((d) => weekday(d) !== 0 && d !== holiday);
  const pastWork = workdays.filter((d) => d < t);
  // Planned absences, decided up front so no activity is generated on those days.
  const leaveDays = new Map([
    [people[2].id, { dates: pastWork.slice(-6, -4), type: 'CL', reason: 'Sister’s wedding in Pune' }],
    [people[8].id, { dates: pastWork.slice(-3, -2), type: 'SL', reason: 'Fever, doctor advised rest' }],
  ]);
  const absent = new Map([[people[5].id, [pastWork[pastWork.length - 8]]]]);
  const away = new Map([[people[7].id, pastWork[pastWork.length - 2]]]); // client visit, logs offline time
  const notYet = new Set([people[9].id]); // not in yet today

  console.log(`Simulating ${DAYS} days for ${people.length} people…`);
  for (const p of people) {
    const agent = client(base);
    const login = await agent.post('/api/agent/login', {
      email: p.email,
      password: EMP_PASSWORD,
      device: { id: `dev-${p.code.toLowerCase()}-${uid().slice(0, 6)}`, hostname: `FD-${p.name.split(' ')[0].toUpperCase()}-PC`, os: 'win32', os_version: 'Windows 11 Pro 24H2', agent_version: '1.0.0' },
    });
    const auth = { Authorization: `Bearer ${login.device_token}` };
    const send = (url, body) => agent.raw('POST', url, body, auth);
    const lv = leaveDays.get(p.id);
    let lastDay = null;
    for (const d of workdays) {
      if (lv?.dates.includes(d) || absent.get(p.id)?.includes(d)) continue;
      if (d === t && notYet.has(p.id)) continue;
      const awayDay = away.get(p.id) === d;
      const day = simulateDay(p, d, nowMs, awayDay ? { away: [14 * 60 + 30, 16 * 60 + 45] } : {});
      if (!day.minutes.length) continue;
      await send('/api/agent/ingest', { batch_id: uid(), sent_at: Date.now(), minutes: day.minutes, segments: day.segments, sessions: day.sessions });
      lastDay = { d, ...day };

      // Screenshots for the most recent days, ~3 per hour at random moments.
      if (d >= addDays(t, -(SHOT_DAYS - 1))) {
        const tracked = new Map(day.minutes.map((m) => [m.minute, m]));
        for (const s of day.sessions) {
          const end = s.ended_at || nowMs - 30_000;
          for (let slot = s.started_at; slot < end; slot += 20 * 60_000) {
            const takenAt = Math.round(slot + rnd() * Math.min(20 * 60_000, end - slot));
            const seg = day.segments.find((g) => g.start_ms <= takenAt && g.end_ms > takenAt);
            if (!seg) continue;
            let inp = 0;
            let act = 0;
            for (let k = 0; k < 5; k++) {
              const m = tracked.get(Math.floor(takenAt / 60000) - k);
              if (m) {
                inp += m.input_s;
                act += m.tracked_s - m.idle_s;
              }
            }
            const form = new FormData();
            form.set('meta', JSON.stringify({ id: uid(), sent_at: Date.now(), taken_at: takenAt, screen: 0, screens: 1, width: 1280, height: 800, activity_pct: act ? Math.round((inp / act) * 100) : null, app: seg.app, title: seg.title, domain: seg.domain }));
            form.set('image', new Blob([drawScreen(seg, 960, 600)], { type: 'image/png' }), 'shot.png');
            form.set('thumb', new Blob([drawScreen(seg, 320, 200)], { type: 'image/png' }), 'thumb.png');
            await agent.raw('POST', '/api/agent/screenshots', form, auth);
          }
        }
      }
    }
    // Live presence for people still at their desk right now.
    if (lastDay?.d === t) {
      const open = lastDay.sessions.find((s) => !s.ended_at);
      const seg = lastDay.segments[lastDay.segments.length - 1];
      const lastMin = lastDay.minutes[lastDay.minutes.length - 1];
      await send('/api/agent/heartbeat', {
        sent_at: Date.now(),
        state: open ? (lastMin.idle_s ? 'idle' : 'working') : 'stopped',
        app: seg?.app,
        title: seg?.title,
        domain: seg?.domain,
        session_id: open?.id,
      });
    }
  }

  console.log('Adding leave, offline time and corrections…');
  const browserFor = async (p) => {
    const c = client(base);
    await c.post('/api/auth/login', { email: p.email, password: EMP_PASSWORD });
    return c;
  };
  for (const [userId, lv] of leaveDays) {
    const p = people.find((x) => x.id === userId);
    const c = await browserFor(p);
    const r = await c.post('/api/leaves', { leave_type: lv.type, start_date: lv.dates[0], end_date: lv.dates[lv.dates.length - 1], reason: lv.reason });
    await admin.post(`/api/leaves/${r.id}/review`, { decision: 'approved' });
  }
  // A pending request for next week, and a rejected one.
  const nextMon = addDays(t, ((8 - weekday(t)) % 7) || 7);
  const pend = await browserFor(people[4]);
  await pend.post('/api/leaves', { leave_type: 'EL', start_date: nextMon, end_date: addDays(nextMon, 2), reason: 'Family trip to Kerala' });
  const rej = await browserFor(people[6]);
  const rr = await rej.post('/api/leaves', { leave_type: 'CL', start_date: addDays(nextMon, 3), end_date: addDays(nextMon, 3), half_day: true, reason: 'Bank work' });
  await admin.post(`/api/leaves/${rr.id}/review`, { decision: 'rejected', note: 'Quarter-end filing that day, please pick another date' });

  // Offline client visit: one approved, one still waiting for the manager.
  for (const [userId, d] of away) {
    const p = people.find((x) => x.id === userId);
    const c = await browserFor(p);
    const r = await c.post('/api/time-requests', { start_ms: zonedTimeToUtc(d, '14:35', TZ), end_ms: zonedTimeToUtc(d, '16:40', TZ), reason: 'Client visit at Bandra for portfolio review and KYC documents' });
    await admin.post(`/api/time-requests/${r.id}/review`, { decision: 'approved' });
  }
  const yesterday = pastWork[pastWork.length - 1];
  const late = await browserFor(people[0]);
  await late
    .post('/api/time-requests', { start_ms: zonedTimeToUtc(yesterday, '20:30', TZ), end_ms: zonedTimeToUtc(yesterday, '21:45', TZ), reason: 'Results call with management of a covered company, from home' })
    .catch((e) => console.warn('  (skipped evening time request)', e.message));

  // An admin correction: Karan's agent was off on a day he was in the office.
  const [absDay] = absent.get(people[5].id);
  await admin.put('/api/attendance/override', { user_id: people[5].id, date: absDay, status: 'present', note: 'Worked from the client office, laptop agent was not running' });

  // Admin fine-tunes a rule, as they would from the Apps page.
  await admin.post('/api/rules', { match_type: 'domain', pattern: 'linkedin.com', category: 'productive', team_id: teamIds['Client Advisory'] });

  server.close();
  db.close();
  console.log(`\nDone. Data is in ${dataDir}\n`);
  console.log(`  Admin:     ${ADMIN.email} / ${ADMIN.password}`);
  console.log(`  Manager:   ${people[0].email} / ${EMP_PASSWORD}`);
  console.log(`  Employee:  ${people[1].email} / ${EMP_PASSWORD}`);
  console.log(`\nStart the server with DATA_DIR=${dataDir} npm start`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
