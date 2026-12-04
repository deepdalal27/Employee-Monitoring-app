'use strict';
/**
 * Keyboard / mouse event COUNTS (never which keys, never text). Uses the optional
 * uiohook-napi native hook. If it cannot load (missing permission on macOS,
 * unusual Linux setup) the agent still measures activity accurately from the OS
 * idle timer; only the keyboard-vs-mouse split is lost.
 */
let hook = null;
let counts = { keys: 0, mouse: 0 };
let lastMove = 0;

function startInputCounter(log) {
  try {
    const { uIOhook } = require('uiohook-napi');
    uIOhook.on('keydown', () => counts.keys++);
    uIOhook.on('mousedown', () => counts.mouse++);
    uIOhook.on('wheel', () => counts.mouse++);
    uIOhook.on('mousemove', () => {
      // Count movement at most 10x a second so a jiggling mouse cannot inflate numbers.
      const now = Date.now();
      if (now - lastMove >= 100) {
        lastMove = now;
        counts.mouse++;
      }
    });
    uIOhook.start();
    hook = uIOhook;
    return true;
  } catch (e) {
    log?.warn?.('input hook unavailable, using OS idle timer only: ' + (e && e.message));
    return false;
  }
}

/** Counts since the previous call. */
function takeInputCounts() {
  const c = counts;
  counts = { keys: 0, mouse: 0 };
  return c;
}

function stopInputCounter() {
  try {
    hook?.stop();
  } catch {
    /* ignore */
  }
  hook = null;
}

module.exports = { startInputCounter, takeInputCounts, stopInputCounter };
