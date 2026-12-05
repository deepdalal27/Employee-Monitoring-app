'use strict';
/**
 * Uploads the outbox to the server, oldest first, one item at a time.
 *  - 2xx       -> delete the item
 *  - 401 / 403 -> stop; the device was signed out or the account disabled
 *  - other 4xx -> quarantine (never retried forever, never blocks the queue)
 *  - network / 5xx -> exponential backoff (5 s ... 5 min), keep the item
 * Every request carries sent_at so the server can correct a wrong PC clock.
 */

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

class Api {
  constructor({ getServerUrl, getToken, fetchImpl = fetch, version }) {
    this.getServerUrl = getServerUrl;
    this.getToken = getToken;
    this.fetch = fetchImpl;
    this.version = version;
  }

  url(p) {
    return this.getServerUrl().replace(/\/+$/, '') + p;
  }

  async request(method, p, { json, form, auth = true, timeoutMs = 30000 } = {}) {
    const headers = { 'User-Agent': `WorkPulseAgent/${this.version}` };
    if (auth) headers.Authorization = `Bearer ${this.getToken()}`;
    let body;
    if (json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(json);
    } else if (form) body = form;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await this.fetch(this.url(p), { method, headers, body, signal: ctrl.signal });
    } catch (e) {
      throw new ApiError(0, e.name === 'AbortError' ? 'Server did not respond' : 'Cannot reach the server');
    } finally {
      clearTimeout(timer);
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* non-JSON */
    }
    if (!res.ok) throw new ApiError(res.status, data?.error || `HTTP ${res.status}`);
    return data;
  }
}

class Uploader {
  constructor({ api, outbox, onAuthLost, onStatus, log }) {
    this.api = api;
    this.outbox = outbox;
    this.onAuthLost = onAuthLost;
    this.onStatus = onStatus || (() => {});
    this.log = log || console;
    this.backoffMs = 0;
    this.busy = false;
    this.lastSyncAt = null;
    this.lastError = null;
    this.timer = null;
    this.stopped = false;
  }

  start() {
    this.stopped = false;
    this.kick();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  /** Try to upload now (if not already running / backing off). */
  kick() {
    if (this.busy || this.stopped) return;
    if (this.backoffMs && this.timer) return;
    this._run();
  }

  async _run() {
    this.busy = true;
    clearTimeout(this.timer);
    this.timer = null;
    try {
      for (const item of this.outbox.list()) {
        if (this.stopped) break;
        await this._send(item);
      }
      this.backoffMs = 0;
      this.lastSyncAt = Date.now();
      this.lastError = null;
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        this.lastError = e.message;
        this.stopped = true;
        this.onAuthLost?.(e.message);
      } else {
        this.lastError = e.message;
        this.backoffMs = Math.min(300_000, this.backoffMs ? this.backoffMs * 2 : 5_000);
        this.timer = setTimeout(() => {
          this.timer = null;
          this._run();
        }, this.backoffMs);
      }
    } finally {
      this.busy = false;
      this.onStatus(this.status());
    }
  }

  async _send(item) {
    let data;
    try {
      data = this.outbox.read(item);
    } catch (e) {
      this.outbox.quarantine(item, 'unreadable: ' + e.message);
      return;
    }
    try {
      if (item.kind === 'batch') {
        await this.api.request('POST', '/api/agent/ingest', { json: { ...data.meta, sent_at: Date.now() } });
      } else {
        const { _image, _thumb, ...meta } = data.meta;
        const form = new FormData();
        form.append('meta', JSON.stringify({ ...meta, sent_at: Date.now() }));
        form.append('image', new Blob([data.image], { type: 'image/jpeg' }), 'screen.jpg');
        if (data.thumb) form.append('thumb', new Blob([data.thumb], { type: 'image/jpeg' }), 'thumb.jpg');
        await this.api.request('POST', '/api/agent/screenshots', { form, timeoutMs: 60000 });
      }
      this.outbox.remove(item);
    } catch (e) {
      if (e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 403 && e.status !== 408 && e.status !== 429) {
        this.log.warn?.(`server rejected ${item.file}: ${e.message}`);
        this.outbox.quarantine(item, `HTTP ${e.status}: ${e.message}`);
        return;
      }
      throw e;
    }
  }

  status() {
    const c = this.outbox.count();
    return { pending: c.total, pendingShots: c.shots, lastSyncAt: this.lastSyncAt, lastError: this.lastError, retryInMs: this.timer ? this.backoffMs : 0 };
  }
}

module.exports = { Api, ApiError, Uploader };
