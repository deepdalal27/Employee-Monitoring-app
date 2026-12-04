'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ScreenshotScheduler } = require('../src/core/scheduler.js');
const { Outbox } = require('../src/core/queue.js');
const { domainOf, cleanUrl, cleanTitle, isBrowser } = require('../src/core/url.js');

test('scheduler: exactly N screenshots per clock hour at unpredictable times', () => {
  for (const perHour of [12, 6, 4, 1, 30]) {
    let t = Date.UTC(2026, 11, 1, 4, 0, 0);
    const s = new ScreenshotScheduler({ perHour, now: () => t });
    const shots = [];
    // One tick past the end: a capture planned in the final second carries over to it.
    for (let i = 0; i <= 3 * 3600; i++) {
      if (s.due()) shots.push(t);
      t += 1000;
    }
    assert.equal(shots.length, perHour * 3, `perHour=${perHour}`);
    const slot = 3600_000 / perHour;
    // Every slot window holds its own capture (plus at most one carried from the
    // previous slot's final second), and captures are never two slots apart.
    const base = Date.UTC(2026, 11, 1, 4);
    const perSlot = new Map();
    for (const x of shots) perSlot.set(Math.floor((x - base) / slot), (perSlot.get(Math.floor((x - base) / slot)) || 0) + 1);
    assert.ok([...perSlot.values()].every((n) => n <= 2));
    for (let i = 1; i < shots.length; i++) assert.ok(shots[i] - shots[i - 1] <= 2 * slot);
  }
});

test('scheduler: disabled at 0 per hour', () => {
  const s = new ScreenshotScheduler({ perHour: 0 });
  assert.equal(s.due(), false);
});

test('outbox: persists, orders, removes and quarantines', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outbox-'));
  const box = new Outbox(dir);
  const id1 = box.addBatch({ minutes: [{ minute: 1 }] });
  box.addScreenshot({ id: 'shot-1234567' }, Buffer.from([0xff, 0xd8, 0xff]), Buffer.from([0xff, 0xd8]));
  box.addBatch({ minutes: [{ minute: 2 }] });

  // A new instance (agent restart) sees the same items.
  const box2 = new Outbox(dir);
  const items = box2.list();
  assert.deepEqual(items.map((i) => i.kind), ['batch', 'shot', 'batch']);
  assert.equal(box2.read(items[0]).meta.batch_id, id1);
  const shot = box2.read(items[1]);
  assert.equal(shot.image[0], 0xff);
  assert.equal(shot.thumb.length, 2);

  box2.remove(items[0]);
  box2.quarantine(items[2], 'HTTP 400');
  assert.equal(box2.count().total, 1);
  assert.ok(fs.readdirSync(path.join(dir, 'failed')).some((f) => f.endsWith('.reason.txt')));
  box2.remove(items[1]);
  assert.equal(fs.readdirSync(dir).filter((f) => f !== 'failed').length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('url helpers', () => {
  assert.equal(domainOf('https://www.youtube.com/watch?v=1'), 'youtube.com');
  assert.equal(domainOf('services.gst.gov.in/services/login'), 'services.gst.gov.in');
  assert.equal(domainOf('how to file gst'), null);
  assert.equal(domainOf('chrome://settings'), null);
  assert.equal(cleanUrl('https://mail.google.com/mail/u/0/?token=secret#inbox'), 'https://mail.google.com/mail/u/0/');
  assert.equal(cleanTitle('GST Portal - Google Chrome', 'chrome'), 'GST Portal');
  assert.equal(isBrowser('MSEDGE.EXE'), true);
  assert.equal(isBrowser('EXCEL'), false);
});
