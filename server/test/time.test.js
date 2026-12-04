import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayRangeUtc, localDate, localMinuteOfDay, zonedTimeToUtc, addDays, weekday, eachDate } from '../src/lib/time.js';

test('IST day boundaries are 18:30 UTC the previous evening', () => {
  const [s, e] = dayRangeUtc('2026-12-01', 'Asia/Kolkata');
  assert.equal(new Date(s).toISOString(), '2026-11-30T18:30:00.000Z');
  assert.equal(new Date(e).toISOString(), '2026-12-01T18:30:00.000Z');
});

test('wall clock conversion round-trips', () => {
  const t = zonedTimeToUtc('2026-12-01', '09:45', 'Asia/Kolkata');
  assert.equal(localDate(t, 'Asia/Kolkata'), '2026-12-01');
  assert.equal(localMinuteOfDay(t, 'Asia/Kolkata'), 9 * 60 + 45);
});

test('DST-observing zones get 23- and 25-hour days', () => {
  const [s1, e1] = dayRangeUtc('2026-03-08', 'America/New_York');
  assert.equal((e1 - s1) / 3600_000, 23);
  const [s2, e2] = dayRangeUtc('2026-11-01', 'America/New_York');
  assert.equal((e2 - s2) / 3600_000, 25);
});

test('date helpers', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(weekday('2026-12-06'), 0); // Sunday
  assert.deepEqual(eachDate('2026-12-30', '2027-01-02'), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
});
