'use strict';
/**
 * Tracking engine (pure logic, no Electron): turns once-a-second samples into
 * per-minute activity buckets and foreground-app segments.
 *
 * Accuracy rules:
 *  - Time is accounted in whole wall-clock seconds; each second is counted once.
 *  - A gap longer than GAP_LIMIT_S between samples (sleep, hibernate, frozen
 *    process, clock jump) is never counted as work.
 *  - Idle: when the OS reports no input for >= the idle threshold, every second
 *    since the last input is reclassified as idle - retroactively. Seconds are held
 *    back for (threshold + margin) before being finalised so the reclassification
 *    can always reach them; nothing is uploaded and then "taken back".
 *  - Activity % = seconds with keyboard/mouse input / non-idle seconds.
 */

const crypto = require('node:crypto');

const GAP_LIMIT_S = 15;
const HOLDBACK_MARGIN_S = 5;
const DEFAULT_MAX_SEGMENT_S = 300;

function windowKey(w) {
  return w ? `${w.app}\u0000${w.title || ''}\u0000${w.domain || w.url || ''}` : '';
}

class Tracker {
  /**
   * @param {object} o
   * @param {number} o.idleThresholdS  seconds without input before time counts as idle
   * @param {() => number} [o.now]     clock (ms), injectable for tests
   * @param {(date: Date) => string} [o.localDate] local YYYY-MM-DD for day totals
   * @param {number} [o.maxSegmentS]   split long app segments (keeps uploads timely)
   */
  constructor(o = {}) {
    this.idleThresholdS = o.idleThresholdS ?? 300;
    this.now = o.now || Date.now;
    this.maxSegmentS = o.maxSegmentS || DEFAULT_MAX_SEGMENT_S;
    this.localDate = o.localDate || defaultLocalDate;
    this.newId = o.newId || (() => crypto.randomUUID());

    this.running = false;
    this.session = null;
    this.buf = []; // pending per-second records, oldest first
    this.cursor = null; // last accounted epoch second
    this.lastIdleS = 0;
    this.lastWindow = null;

    this.openMinute = null; // bucket being filled by finalised seconds
    this.openSegment = null;
    this.out = { minutes: [], segments: [], sessions: [] };
    this.day = { date: this.localDate(new Date(this.now())), tracked_s: 0, idle_s: 0, input_s: 0 };
    this.recent = []; // last 10 min of finalised {input, idle} for activity %
  }

  get holdbackS() {
    return this.idleThresholdS + HOLDBACK_MARGIN_S;
  }

  setIdleThreshold(s) {
    if (s > 0) this.idleThresholdS = s;
  }

  /** Clock in. Returns the session id. */
  start() {
    if (this.running) return this.session.id;
    this.running = true;
    this.session = { id: this.newId(), started_at: this.now(), ended_at: null, end_reason: null };
    this.out.sessions.push({ ...this.session });
    this.cursor = Math.floor(this.now() / 1000);
    return this.session.id;
  }

  /** Clock out (or pause for lock/suspend/quit). Finalises everything. */
  stop(reason = 'stopped') {
    if (!this.running) return;
    // Account the seconds since the last tick, so clocking out never drops time.
    this.sample({ idleS: this.lastIdleS, keys: 0, mouse: 0 });
    this.flush();
    this.running = false;
    this.session.ended_at = this.now();
    this.session.end_reason = reason;
    this.out.sessions.push({ ...this.session });
    this.session = null;
    this.cursor = null;
  }

  /**
   * Feed one sample. Call about once per second.
   * @param {object} s
   * @param {number} s.idleS   OS-reported seconds since last keyboard/mouse input
   * @param {number} [s.keys]  key events since last sample
   * @param {number} [s.mouse] mouse events since last sample
   * @param {{app:string,title?:string,url?:string,domain?:string}|null} [s.window]
   */
  sample(s) {
    if (!this.running) return;
    const nowMs = this.now();
    const nowSec = Math.floor(nowMs / 1000);
    if (s.window !== undefined) this.lastWindow = s.window;
    this.lastIdleS = s.idleS;

    // `cursor` is the start of the first second not yet accounted. A sample at
    // time t accounts for the whole seconds that have fully elapsed: [cursor, t).
    if (nowSec < this.cursor) {
      // Clock moved backwards: re-anchor without counting anything.
      this.cursor = nowSec;
      return;
    }
    let from = this.cursor;
    if (nowSec - this.cursor > GAP_LIMIT_S) from = nowSec - 1; // gap: count only the last second
    const keys = s.keys || 0;
    const mouse = s.mouse || 0;
    const hadInput = s.idleS < 1 || keys + mouse > 0;
    const lastInputSec = nowSec - 1 - Math.floor(s.idleS);

    for (let sec = from; sec < nowSec; sec++) {
      const isLast = sec === nowSec - 1;
      this.buf.push({
        sec,
        idle: false,
        input: isLast ? hadInput : sec === lastInputSec,
        keys: isLast ? keys : 0,
        mouse: isLast ? mouse : 0,
        win: this.lastWindow,
      });
    }
    this.cursor = nowSec;

    // Retroactive idle: everything after the last input is idle once the threshold is hit.
    if (s.idleS >= this.idleThresholdS) {
      for (let i = this.buf.length - 1; i >= 0 && this.buf[i].sec > lastInputSec; i--) {
        if (this.buf[i].idle) break; // already marked on an earlier sample
        this.buf[i].idle = true;
        this.buf[i].input = false;
      }
    }

    this._finalise(nowSec - this.holdbackS);
  }

  /**
   * On lock/suspend the person has demonstrably left, so a trailing stretch with
   * no input (e.g. before an automatic screen lock) is idle even if it is shorter
   * than the idle threshold. A manual Win+L / Ctrl+Cmd+Q leaves ~0 s and is untouched.
   */
  markTrailingIdle(minS = 30) {
    if (!this.running || this.lastIdleS < minS) return;
    const lastInputSec = this.cursor - 1 - Math.floor(this.lastIdleS);
    for (let i = this.buf.length - 1; i >= 0 && this.buf[i].sec > lastInputSec; i--) {
      this.buf[i].idle = true;
      this.buf[i].input = false;
    }
  }

  /** Finalise all buffered seconds (stop, lock, quit, periodic flush before upload). */
  flush() {
    this._finalise(Infinity);
    this._closeMinute();
    this._closeSegment();
  }

  /** Take everything ready for upload. */
  drain() {
    const o = this.out;
    this.out = { minutes: [], segments: [], sessions: [] };
    return o;
  }

  hasPending() {
    return this.out.minutes.length + this.out.segments.length + this.out.sessions.length > 0;
  }

  /** working | idle | stopped */
  state() {
    if (!this.running) return 'stopped';
    return this.lastIdleS >= this.idleThresholdS ? 'idle' : 'working';
  }

  /** Activity % over the last ~10 minutes (for screenshot captions / UI). */
  recentActivityPct() {
    const pool = [...this.recent, ...this.buf.map((r) => ({ input: r.input, idle: r.idle }))].slice(-600);
    const active = pool.filter((r) => !r.idle);
    if (!active.length) return 0;
    return Math.round((active.filter((r) => r.input).length / active.length) * 100);
  }

  /** Today's local totals, including seconds still held back. */
  today() {
    this._rollDay(new Date(this.now()));
    let tracked = this.day.tracked_s;
    let idle = this.day.idle_s;
    let input = this.day.input_s;
    const today = this.day.date;
    for (const r of this.buf) {
      if (this.localDate(new Date(r.sec * 1000)) !== today) continue;
      tracked++;
      if (r.idle) idle++;
      else if (r.input) input++;
    }
    return { date: today, tracked_s: tracked, idle_s: idle, worked_s: tracked - idle, input_s: input };
  }

  restoreDay(day) {
    if (day && day.date === this.localDate(new Date(this.now()))) this.day = { ...this.day, ...day };
  }

  // ---------------- internals ----------------
  _rollDay(date) {
    const d = this.localDate(date);
    if (d !== this.day.date) this.day = { date: d, tracked_s: 0, idle_s: 0, input_s: 0 };
  }

  _finalise(uptoSec) {
    while (this.buf.length && this.buf[0].sec <= uptoSec) {
      const r = this.buf.shift();
      this._account(r);
    }
  }

  _account(r) {
    // Minute bucket
    const minute = Math.floor(r.sec / 60);
    if (this.openMinute && this.openMinute.minute !== minute) this._closeMinute();
    if (!this.openMinute) this.openMinute = { minute, tracked_s: 0, idle_s: 0, input_s: 0, keys: 0, mouse: 0 };
    const b = this.openMinute;
    b.tracked_s++;
    if (r.idle) b.idle_s++;
    else if (r.input) b.input_s++;
    b.keys += r.keys;
    b.mouse += r.mouse;

    // Day totals
    this._rollDay(new Date(r.sec * 1000));
    this.day.tracked_s++;
    if (r.idle) this.day.idle_s++;
    else if (r.input) this.day.input_s++;
    this.recent.push({ input: r.input, idle: r.idle });
    if (this.recent.length > 600) this.recent.shift();

    // App segment (non-idle time only)
    const seg = this.openSegment;
    const key = windowKey(r.win);
    if (r.idle || !r.win) {
      this._closeSegment();
      return;
    }
    const contiguous = seg && seg.endSec === r.sec - 1;
    if (seg && contiguous && seg.key === key && seg.endSec - seg.startSec + 1 < this.maxSegmentS) {
      seg.endSec = r.sec;
      return;
    }
    this._closeSegment();
    this.openSegment = { key, startSec: r.sec, endSec: r.sec, win: r.win };
  }

  _closeMinute() {
    if (this.openMinute && this.openMinute.tracked_s > 0) this.out.minutes.push(this.openMinute);
    this.openMinute = null;
  }

  _closeSegment() {
    const s = this.openSegment;
    if (s) {
      this.out.segments.push({
        id: this.newId(),
        start_ms: s.startSec * 1000,
        end_ms: (s.endSec + 1) * 1000,
        app: s.win.app,
        title: s.win.title || null,
        url: s.win.url || null,
        domain: s.win.domain || null,
      });
    }
    this.openSegment = null;
  }
}

function defaultLocalDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

module.exports = { Tracker, GAP_LIMIT_S, HOLDBACK_MARGIN_S };
