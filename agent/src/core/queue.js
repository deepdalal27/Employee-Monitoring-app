'use strict';
/**
 * Durable outbox. Everything the agent records is written to disk first and only
 * deleted after the server confirms it, so nothing is lost when the network is
 * down, the server restarts, or the PC is switched off mid-upload. Uploads are
 * idempotent on the server (batch ids / screenshot ids), so a retry after a lost
 * response can never double count.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_SHOT_BYTES = 1024 * 1024 * 1024; // keep at most ~1 GB of unsent screenshots

class Outbox {
  constructor(dir) {
    this.dir = dir;
    this.failedDir = path.join(dir, 'failed');
    fs.mkdirSync(this.failedDir, { recursive: true });
    this.seq = 0;
    // Remove half-written temp files from a crash.
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.tmp')) fs.rmSync(path.join(dir, f), { force: true });
  }

  _name(kind) {
    const ts = String(Date.now()).padStart(15, '0');
    return `${ts}-${String(this.seq++).padStart(6, '0')}-${kind}-${crypto.randomUUID()}`;
  }

  _writeAtomic(file, data) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  }

  /** Activity batch (minutes/segments/sessions). */
  addBatch(payload) {
    const name = this._name('batch');
    const body = { batch_id: crypto.randomUUID(), ...payload };
    this._writeAtomic(path.join(this.dir, name + '.json'), JSON.stringify(body));
    return body.batch_id;
  }

  /** Screenshot: JPEG bytes + thumbnail + metadata. */
  addScreenshot(meta, image, thumb) {
    const name = this._name('shot');
    fs.writeFileSync(path.join(this.dir, name + '.jpg'), image);
    if (thumb) fs.writeFileSync(path.join(this.dir, name + '.t.jpg'), thumb);
    this._writeAtomic(path.join(this.dir, name + '.json'), JSON.stringify({ ...meta, _image: name + '.jpg', _thumb: thumb ? name + '.t.jpg' : null }));
    this._enforceCap();
  }

  /** Items in upload order (oldest first). Batches go before screenshots of the same age. */
  list() {
    return fs
      .readdirSync(this.dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => ({ file: f, kind: f.includes('-shot-') ? 'shot' : 'batch' }));
  }

  read(item) {
    const meta = JSON.parse(fs.readFileSync(path.join(this.dir, item.file), 'utf8'));
    if (item.kind === 'shot') {
      return {
        meta,
        image: fs.readFileSync(path.join(this.dir, meta._image)),
        thumb: meta._thumb && fs.existsSync(path.join(this.dir, meta._thumb)) ? fs.readFileSync(path.join(this.dir, meta._thumb)) : null,
      };
    }
    return { meta };
  }

  remove(item) {
    const base = item.file.replace(/\.json$/, '');
    for (const f of [item.file, base + '.jpg', base + '.t.jpg']) fs.rmSync(path.join(this.dir, f), { force: true });
  }

  /** Server rejected the item as invalid: keep it aside for diagnosis, never retry forever. */
  quarantine(item, reason) {
    const base = item.file.replace(/\.json$/, '');
    for (const f of [item.file, base + '.jpg', base + '.t.jpg']) {
      const src = path.join(this.dir, f);
      if (fs.existsSync(src)) fs.renameSync(src, path.join(this.failedDir, f));
    }
    fs.writeFileSync(path.join(this.failedDir, base + '.reason.txt'), String(reason));
  }

  count() {
    const items = this.list();
    return { total: items.length, shots: items.filter((i) => i.kind === 'shot').length };
  }

  _enforceCap() {
    const shots = fs.readdirSync(this.dir).filter((f) => f.endsWith('.jpg')).sort();
    let total = shots.reduce((a, f) => a + fs.statSync(path.join(this.dir, f)).size, 0);
    // Drop the oldest unsent screenshots (never activity data) if the cap is exceeded.
    for (const f of shots) {
      if (total <= MAX_SHOT_BYTES) break;
      if (f.endsWith('.t.jpg')) continue;
      const base = f.replace(/\.jpg$/, '');
      total -= fs.statSync(path.join(this.dir, f)).size;
      this.remove({ file: base + '.json' });
    }
  }
}

module.exports = { Outbox };
