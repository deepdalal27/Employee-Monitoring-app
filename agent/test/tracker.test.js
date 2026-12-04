'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Tracker } = require('../src/core/tracker.js');

// A controllable clock starting at a minute boundary.
function rig(opts = {}) {
  let t = Date.UTC(2026, 11, 1, 4, 0, 0); // 09:30 IST
  let n = 0;
  const tr = new Tracker({ idleThresholdS: 300, now: () => t, newId: () => `id${n++}`, localDate: () => '2026-12-01', ...opts });
  const clock = {
    get t() {
      return t;
    },
    advance(ms) {
      t += ms;
    },
  };
  return { tr, clock };
}

const EXCEL = { app: 'EXCEL', title: 'Book1.xlsx' };
const CHROME = { app: 'chrome', title: 'GST Portal', url: 'https://services.gst.gov.in/x', domain: 'services.gst.gov.in' };

/** Run `seconds` one-second samples; idle() returns seconds-since-input for each step. */
function run(tr, clock, seconds, { window = EXCEL, idleAt = () => 0, keys = 1 } = {}) {
  for (let i = 0; i < seconds; i++) {
    clock.advance(1000);
    const idleS = idleAt(i);
    tr.sample({ idleS, keys: idleS === 0 ? keys : 0, mouse: 0, window });
  }
}

function totals(out) {
  return out.minutes.reduce(
    (a, m) => ({ tracked: a.tracked + m.tracked_s, idle: a.idle + m.idle_s, input: a.input + m.input_s }),
    { tracked: 0, idle: 0, input: 0 },
  );
}

test('counts every second exactly once into minute buckets', () => {
  const { tr, clock } = rig();
  tr.start();
  run(tr, clock, 600);
  tr.stop();
  const out = tr.drain();
  const t = totals(out);
  assert.equal(t.tracked, 600);
  assert.equal(t.idle, 0);
  assert.equal(t.input, 600);
  assert.ok(out.minutes.every((m) => m.tracked_s <= 60));
  assert.equal(out.minutes.length, 10);
});

test('idle beyond the threshold is reclassified retroactively from the last input', () => {
  const { tr, clock } = rig();
  tr.start();
  run(tr, clock, 120); // working
  // 420 s with no input: OS idle counter climbs 1..420
  run(tr, clock, 420, { idleAt: (i) => i + 1 });
  run(tr, clock, 60); // back at the desk
  tr.stop();
  const t = totals(tr.drain());
  assert.equal(t.tracked, 600);
  assert.equal(t.idle, 420, 'the whole no-input stretch is idle, not just the part after 5 min');
  assert.equal(t.input, 180);
});

test('a short pause below the threshold stays working time', () => {
  const { tr, clock } = rig();
  tr.start();
  run(tr, clock, 60);
  run(tr, clock, 200, { idleAt: (i) => i + 1 }); // reading a document for 200 s
  run(tr, clock, 60);
  tr.stop();
  const t = totals(tr.drain());
  assert.equal(t.idle, 0);
  assert.equal(t.tracked, 320);
  assert.equal(t.input, 120);
});

test('sleep / hibernate gaps are never counted', () => {
  const { tr, clock } = rig();
  tr.start();
  run(tr, clock, 60);
  clock.advance(45 * 60 * 1000); // laptop lid closed for 45 minutes
  run(tr, clock, 60);
  tr.stop();
  const t = totals(tr.drain());
  assert.equal(t.tracked, 120);
});

test('timer jitter (a late tick) fills the missed seconds', () => {
  const { tr, clock } = rig();
  tr.start();
  run(tr, clock, 10);
  clock.advance(4000); // event loop busy for 4 s
  tr.sample({ idleS: 0, keys: 1, window: EXCEL });
  run(tr, clock, 6);
  tr.stop();
  assert.equal(totals(tr.drain()).tracked, 20);
});

test('clock moving backwards does not create time', () => {
  const { tr, clock } = rig();
  tr.start();
  run(tr, clock, 30);
  clock.advance(-120000);
  run(tr, clock, 30);
  tr.stop();
  assert.equal(totals(tr.drain()).tracked, 59);
});

test('app segments: split on window change and idle, capped at 5 minutes', () => {
  const { tr, clock } = rig();
  tr.start();
  run(tr, clock, 400, { window: EXCEL }); // 400 s -> 300 + 100
  run(tr, clock, 50, { window: CHROME });
  run(tr, clock, 400, { window: CHROME, idleAt: (i) => i + 1 }); // idle: no segment time
  run(tr, clock, 30, { window: CHROME });
  tr.stop();
  const segs = tr.drain().segments;
  const dur = (s) => (s.end_ms - s.start_ms) / 1000;
  assert.deepEqual(
    segs.map((s) => [s.app, dur(s)]),
    [
      ['EXCEL', 300],
      ['EXCEL', 100],
      ['chrome', 50],
      ['chrome', 30],
    ],
  );
  assert.equal(segs[2].domain, 'services.gst.gov.in');
  // Segments never overlap and never include idle time.
  const totalSeg = segs.reduce((a, s) => a + dur(s), 0);
  assert.equal(totalSeg, 480);
});

test('lock after a no-input stretch marks that stretch idle', () => {
  const { tr, clock } = rig();
  tr.start();
  run(tr, clock, 100);
  run(tr, clock, 120, { idleAt: (i) => i + 1 }); // walked away; screen auto-locks at 2 min
  tr.markTrailingIdle();
  tr.stop('locked');
  const out = tr.drain();
  const t = totals(out);
  assert.equal(t.tracked, 220);
  assert.equal(t.idle, 120);
  assert.equal(out.sessions.at(-1).end_reason, 'locked');
});

test('sessions: start and stop are both reported', () => {
  const { tr, clock } = rig();
  const id = tr.start();
  run(tr, clock, 5);
  tr.stop('quit');
  const s = tr.drain().sessions;
  assert.equal(s.length, 2);
  assert.equal(s[0].id, id);
  assert.equal(s[0].ended_at, null);
  assert.equal(s[1].end_reason, 'quit');
  assert.ok(s[1].ended_at > s[1].started_at);
});

test('today() includes held-back seconds and recentActivityPct is sane', () => {
  const { tr, clock } = rig();
  tr.start();
  run(tr, clock, 100, { idleAt: (i) => (i % 2 ? 1 : 0) });
  const d = tr.today();
  assert.equal(d.tracked_s, 100);
  assert.equal(d.worked_s, 100);
  const pct = tr.recentActivityPct();
  assert.ok(pct >= 45 && pct <= 55, String(pct));
});

test('periodic drains (uploads) never lose, duplicate or pre-empt idle seconds', () => {
  const { tr, clock } = rig();
  tr.start();
  let sum = { tracked: 0, idle: 0 };
  const take = () => {
    const t = totals(tr.drain());
    sum = { tracked: sum.tracked + t.tracked, idle: sum.idle + t.idle };
  };
  for (let k = 0; k < 12; k++) {
    // minutes 4-10 have no input at all: 7 x 60 s = 420 s idle
    run(tr, clock, 60, { idleAt: (i) => (k >= 4 && k < 11 ? (k - 4) * 60 + i + 1 : 0) });
    take(); // the uploader drains every minute
  }
  tr.stop();
  take();
  assert.equal(sum.tracked, 720);
  assert.equal(sum.idle, 420);
});
