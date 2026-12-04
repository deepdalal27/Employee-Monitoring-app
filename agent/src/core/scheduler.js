'use strict';
/**
 * Screenshot timing: N per hour, one at a random moment inside each equal slot
 * aligned to the clock (12/hour -> one random time in every 5-minute window:
 * 09:00-09:05, 09:05-09:10, ...). Nobody can predict the moment, yet the count
 * per hour is exact and a slot never gets two captures (even across pause/resume).
 */
class ScreenshotScheduler {
  constructor({ perHour, now = Date.now, random = Math.random }) {
    this.now = now;
    this.random = random;
    this.perHour = null;
    this.setRate(perHour);
  }

  setRate(perHour) {
    if (perHour === this.perHour) return;
    this.perHour = perHour;
    this.slotStart = null;
  }

  get slotMs() {
    return this.perHour > 0 ? Math.floor(3600_000 / this.perHour) : null;
  }

  /** Call about once a second while tracking. True when a capture is due now. */
  due() {
    if (!this.perHour) return false;
    const t = this.now();
    const slot = this.slotMs;
    const start = Math.floor(t / slot) * slot;
    if (start !== this.slotStart) {
      // Ticks are ~1 s apart, so a capture planned for the last instant of the
      // previous slot may not have fired yet: take it now rather than lose it.
      const carry = this.slotStart === start - slot && !this.taken;
      this.slotStart = start;
      this.next = start + Math.floor(this.random() * slot);
      this.taken = false;
      if (carry) return true;
    }
    if (!this.taken && t >= this.next) {
      this.taken = true;
      return true;
    }
    return false;
  }
}

module.exports = { ScreenshotScheduler };
