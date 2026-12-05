'use strict';
/**
 * Foreground window + browser URL, per OS, without native modules:
 *  - Windows: one persistent PowerShell process (Win32 + UI Automation)
 *  - macOS:   osascript (JXA) via System Events; browser URL via AppleScript
 *  - Linux:   xprop (X11)
 * Every provider resolves { app, title, url } or null and never throws.
 */
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

class WindowsProvider {
  constructor(scriptDir) {
    // Copy the script out of the asar archive so powershell.exe can read it.
    const src = path.join(__dirname, 'win-foreground.ps1');
    this.script = path.join(scriptDir, 'win-foreground.ps1');
    fs.mkdirSync(scriptDir, { recursive: true });
    fs.writeFileSync(this.script, fs.readFileSync(src));
    this.pending = [];
    this.proc = null;
    this.restarts = 0;
  }

  _spawn() {
    this.proc = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.script],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
    );
    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on('line', (line) => {
      const p = this.pending.shift();
      if (!p) return;
      clearTimeout(p.timer);
      try {
        p.resolve(JSON.parse(line));
      } catch {
        p.resolve(null);
      }
    });
    this.proc.on('exit', () => {
      for (const p of this.pending.splice(0)) {
        clearTimeout(p.timer);
        p.resolve(null);
      }
      this.proc = null;
    });
  }

  get(wantUrl) {
    if (!this.proc) {
      if (this.restarts++ > 50) return Promise.resolve(null);
      this._spawn();
    }
    if (this.pending.length > 2) return Promise.resolve(null); // probe is stuck; skip this tick
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        // No answer in time: restart the probe.
        this.proc?.kill();
        resolve(null);
      }, 5000);
      this.pending.push({ resolve, timer });
      this.proc.stdin.write(wantUrl ? 'url\n' : 'win\n');
    }).then((r) => (r && r.ok && r.app ? { app: r.app, label: r.desc || null, title: r.title || '', url: r.url || null } : null));
  }

  stop() {
    try {
      this.proc?.stdin.write('exit\n');
      this.proc?.kill();
    } catch {
      /* already gone */
    }
  }
}

const MAC_SCRIPT = `
const se = Application('System Events');
const procs = se.applicationProcesses.whose({ frontmost: true });
let out = { app: null };
if (procs.length) {
  const p = procs[0];
  const name = p.name();
  let title = '';
  try { title = p.windows[0].name() || ''; } catch (e) {}
  let url = null;
  const wantUrl = $WANT_URL;
  if (wantUrl) {
    try {
      if (['Google Chrome', 'Brave Browser', 'Microsoft Edge', 'Arc', 'Vivaldi', 'Opera', 'Chromium'].includes(name)) {
        url = Application(name).windows[0].activeTab.url();
      } else if (name === 'Safari') {
        url = Application('Safari').documents[0].url();
      }
    } catch (e) {}
  }
  out = { app: name, title, url };
}
JSON.stringify(out);
`;

class MacProvider {
  get(wantUrl) {
    return new Promise((resolve) => {
      execFile('osascript', ['-l', 'JavaScript', '-e', MAC_SCRIPT.replace('$WANT_URL', wantUrl ? 'true' : 'false')], { timeout: 4000 }, (err, stdout) => {
        if (err) return resolve(null);
        try {
          const r = JSON.parse(stdout.trim());
          resolve(r.app ? { app: r.app, title: r.title || '', url: r.url || null } : null);
        } catch {
          resolve(null);
        }
      });
    });
  }
  stop() {}
}

class LinuxProvider {
  _run(args) {
    return new Promise((resolve) => {
      execFile('xprop', args, { timeout: 2000 }, (err, stdout) => resolve(err ? '' : stdout));
    });
  }
  async get() {
    const root = await this._run(['-root', '_NET_ACTIVE_WINDOW']);
    const id = (root.match(/window id # (0x[0-9a-f]+)/i) || [])[1];
    if (!id || id === '0x0') return null;
    const info = await this._run(['-id', id, 'WM_CLASS', '_NET_WM_NAME', 'WM_NAME']);
    const cls = info.match(/WM_CLASS\(STRING\) = "([^"]*)", "([^"]*)"/);
    const name = info.match(/_NET_WM_NAME\(UTF8_STRING\) = "(.*)"/) || info.match(/WM_NAME\(\w+\) = "(.*)"/);
    const app = cls ? cls[2] || cls[1] : null;
    if (!app) return null;
    return { app, title: name ? name[1].replace(/\\"/g, '"') : '', url: null };
  }
  stop() {}
}

function createActiveWindowProvider({ scriptDir }) {
  if (process.platform === 'win32') return new WindowsProvider(scriptDir);
  if (process.platform === 'darwin') return new MacProvider();
  return new LinuxProvider();
}

module.exports = { createActiveWindowProvider };
