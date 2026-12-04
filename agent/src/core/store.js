'use strict';
/** Small JSON settings store with atomic writes. Secrets are encrypted by the caller. */
const fs = require('node:fs');
const path = require('node:path');

class Store {
  constructor(file, defaults = {}) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      this.data = { ...defaults, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch {
      this.data = { ...defaults };
    }
  }
  get(k) {
    return this.data[k];
  }
  set(patch) {
    Object.assign(this.data, patch);
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
  delete(...keys) {
    for (const k of keys) delete this.data[k];
    this.set({});
  }
}

module.exports = { Store };
