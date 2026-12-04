'use strict';
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  powerMonitor,
  ipcMain,
  safeStorage,
  shell,
  Notification,
} = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Tracker } = require('./core/tracker');
const { ScreenshotScheduler } = require('./core/scheduler');
const { Outbox } = require('./core/queue');
const { Store } = require('./core/store');
const { Api, Uploader } = require('./core/sync');
const { domainOf, cleanTitle, isBrowser } = require('./core/url');
const { createActiveWindowProvider } = require('./providers/active-window');
const { startInputCounter, takeInputCounts, stopInputCounter } = require('./providers/input');
const { captureAllScreens } = require('./providers/screenshot');

const VERSION = app.getVersion();
const PRODUCT = 'FinDeependence WorkPulse';

// ---------------------------------------------------------------- bootstrap
if (process.env.WORKPULSE_USER_DATA) app.setPath('userData', process.env.WORKPULSE_USER_DATA);
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const userData = app.getPath('userData');
const log = createLogger(path.join(userData, 'logs'));
const buildConfig = readJson(path.join(__dirname, '..', 'config.json')) || {};
const store = new Store(path.join(userData, 'workpulse.json'), {
  serverUrl: process.env.WORKPULSE_SERVER_URL || buildConfig.serverUrl || '',
  deviceId: null,
  user: null,
  settings: null,
  consentAt: null,
  wantTracking: true,
  day: null,
});
if (!store.get('deviceId')) store.set({ deviceId: crypto.randomUUID() });

const DEFAULT_SETTINGS = {
  idle_threshold_min: 5,
  screenshots_per_hour: 12,
  blur_screenshots: false,
  track_urls: true,
  track_titles: true,
  auto_start_tracking: true,
  allow_pause: true,
  company_name: 'FinDeependence',
};
const settings = () => ({ ...DEFAULT_SETTINGS, ...(store.get('settings') || {}) });

// ---------------------------------------------------------------- token (encrypted at rest)
function saveToken(token) {
  if (!token) return store.delete('tokenEnc', 'tokenPlain');
  if (safeStorage.isEncryptionAvailable()) store.set({ tokenEnc: safeStorage.encryptString(token).toString('base64'), tokenPlain: undefined });
  else store.set({ tokenPlain: token });
}
function loadToken() {
  const enc = store.get('tokenEnc');
  if (enc) {
    try {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'));
    } catch {
      return null;
    }
  }
  return store.get('tokenPlain') || null;
}

// ---------------------------------------------------------------- engine
const outbox = new Outbox(path.join(userData, 'outbox'));
const tracker = new Tracker({ idleThresholdS: settings().idle_threshold_min * 60 });
tracker.restoreDay(store.get('day'));
const scheduler = new ScreenshotScheduler({ perHour: settings().screenshots_per_hour });
const api = new Api({ getServerUrl: () => store.get('serverUrl'), getToken: loadToken, version: VERSION });
const uploader = new Uploader({
  api,
  outbox,
  log,
  onAuthLost: (msg) => signOutLocal(`Signed out: ${msg}`),
  onStatus: () => pushState(),
});

let windowProvider = null;
let currentWindow = null; // latest foreground window sample
let pausedReason = null; // 'locked' | 'suspended' | null
let lastShotAt = null;
let lastError = null;
let ui = null;
let tray = null;
let quitting = false;
let heartbeatTimer = null;

function signedIn() {
  return !!loadToken() && !!store.get('user');
}

function applySettings(s) {
  store.set({ settings: { ...settings(), ...s } });
  const cur = settings();
  tracker.setIdleThreshold(cur.idle_threshold_min * 60);
  scheduler.setRate(cur.screenshots_per_hour);
}

function canTrack() {
  const u = store.get('user');
  return signedIn() && store.get('consentAt') && u?.tracking_enabled !== false && !pausedReason;
}

function startTracking(origin = 'user') {
  if (origin === 'user') store.set({ wantTracking: true });
  if (!canTrack() || tracker.running) return pushState();
  tracker.start();
  log.info(`tracking started (${origin})`);
  sendHeartbeat();
  pushState();
}

function stopTracking(reason = 'stopped', origin = 'user') {
  if (origin === 'user') store.set({ wantTracking: false });
  if (!tracker.running) return pushState();
  if (reason === 'locked' || reason === 'suspended') tracker.markTrailingIdle();
  tracker.stop(reason);
  log.info(`tracking stopped (${reason})`);
  persistData();
  sendHeartbeat();
  pushState();
}

/** Move finalised data into the durable outbox and try to upload. */
function persistData() {
  const out = tracker.drain();
  if (out.minutes.length || out.segments.length || out.sessions.length) outbox.addBatch(out);
  store.set({ day: tracker.day });
  if (signedIn()) uploader.kick();
}

// One-second heartbeat of the engine. Timers can drift; the tracker uses the wall
// clock, so a late tick never loses or duplicates time.
function tick() {
  if (!tracker.running) return;
  const idleS = powerMonitor.getSystemIdleTime();
  const counts = takeInputCounts();
  tracker.sample({ idleS, keys: counts.keys, mouse: counts.mouse, window: currentWindow });
  if (scheduler.due()) takeScreenshot();
}

async function pollWindowLoop() {
  const s = settings();
  try {
    const w = await windowProvider.get(s.track_urls);
    if (w) {
      // Only the site name leaves this computer, never the page address.
      const domain = s.track_urls && isBrowser(w.app) ? domainOf(w.url) : null;
      currentWindow = {
        app: w.app,
        title: s.track_titles ? cleanTitle(w.title, w.app) : null,
        domain,
      };
    } else currentWindow = null;
  } catch (e) {
    lastError = 'window probe: ' + e.message;
  }
  setTimeout(pollWindowLoop, process.platform === 'win32' ? 1000 : 2000);
}

async function takeScreenshot() {
  const s = settings();
  const takenAt = Date.now();
  try {
    const shots = await captureAllScreens({ blur: s.blur_screenshots });
    const base = crypto.randomUUID();
    for (const shot of shots) {
      outbox.addScreenshot(
        {
          id: `${base}-${shot.screen}`,
          taken_at: takenAt,
          screen: shot.screen,
          screens: shots.length,
          width: shot.width,
          height: shot.height,
          activity_pct: tracker.recentActivityPct(),
          app: currentWindow?.app || null,
          title: currentWindow?.title || null,
          domain: currentWindow?.domain || null,
          blurred: !!s.blur_screenshots,
        },
        shot.image,
        shot.thumb,
      );
    }
    lastShotAt = takenAt;
    uploader.kick();
    pushState();
  } catch (e) {
    log.warn('screenshot failed: ' + e.message);
    lastError = 'screenshot: ' + e.message;
  }
}

async function sendHeartbeat() {
  if (!signedIn()) return;
  try {
    const res = await api.request('POST', '/api/agent/heartbeat', {
      json: {
        sent_at: Date.now(),
        state: tracker.running ? tracker.state() : pausedReason ? 'paused' : 'stopped',
        app: currentWindow?.app || null,
        title: currentWindow?.title || null,
        domain: currentWindow?.domain || null,
        session_id: tracker.session?.id || null,
      },
      timeoutMs: 15000,
    });
    lastError = null;
    store.set({ user: { ...store.get('user'), ...res.user } });
    applySettings(res.settings);
    if (res.user.tracking_enabled === false && tracker.running) stopTracking('disabled_by_admin', 'system');
    if (res.user.tracking_enabled !== false && store.get('wantTracking') && !tracker.running) startTracking('system');
  } catch (e) {
    if (e.status === 401 || e.status === 403) signOutLocal(`Signed out: ${e.message}`);
    else lastError = e.message;
  }
  pushState();
}

// ---------------------------------------------------------------- sign in / out
async function login({ serverUrl, email, password }) {
  const url = String(serverUrl || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/.+/i.test(url)) throw new Error('Enter the server address, e.g. https://workpulse.yourcompany.com');
  store.set({ serverUrl: url });
  const res = await api.request('POST', '/api/agent/login', {
    auth: false,
    json: {
      email,
      password,
      device: { id: store.get('deviceId'), hostname: os.hostname(), os: process.platform, os_version: os.release(), agent_version: VERSION },
    },
  });
  saveToken(res.device_token);
  store.set({ user: res.user, deviceId: res.device_id });
  applySettings(res.settings);
  lastError = null;
  log.info(`signed in as ${res.user.email}`);
  uploader.start();
  if (store.get('consentAt') && settings().auto_start_tracking) startTracking('system');
  sendHeartbeat();
  return state();
}

async function logout() {
  stopTracking('signed_out', 'system');
  persistData();
  // Push what we have before revoking the token.
  await new Promise((r) => setTimeout(r, 300));
  try {
    await api.request('POST', '/api/agent/logout', { timeoutMs: 5000 });
  } catch {
    /* offline: token is dropped locally anyway */
  }
  signOutLocal(null);
}

function signOutLocal(message) {
  if (tracker.running) stopTracking('signed_out', 'system');
  saveToken(null);
  store.set({ user: null });
  uploader.stop();
  lastError = message;
  pushState();
}

// ---------------------------------------------------------------- UI state
function fmtDuration(s) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

function state() {
  const today = tracker.today();
  const s = settings();
  const up = uploader.status();
  return {
    version: VERSION,
    product: PRODUCT,
    platform: process.platform,
    serverUrl: store.get('serverUrl'),
    signedIn: signedIn(),
    user: store.get('user'),
    consented: !!store.get('consentAt'),
    tracking: tracker.running,
    state: tracker.running ? tracker.state() : pausedReason ? 'paused' : 'stopped',
    pausedReason,
    sessionStartedAt: tracker.session?.started_at || null,
    today: { ...today, worked: fmtDuration(today.worked_s), idle: fmtDuration(today.idle_s) },
    activityPct: tracker.recentActivityPct(),
    currentApp: currentWindow ? { app: currentWindow.app, title: currentWindow.title, domain: currentWindow.domain } : null,
    lastShotAt,
    sync: up,
    settings: s,
    error: lastError || up.lastError,
  };
}

let lastPush = 0;
function pushState(force = false) {
  const now = Date.now();
  if (!force && now - lastPush < 500) return;
  lastPush = now;
  const st = state();
  if (ui && !ui.isDestroyed()) ui.webContents.send('state', st);
  updateTray(st);
}

// ---------------------------------------------------------------- window & tray
function iconPath(name) {
  return path.join(__dirname, '..', 'build', name);
}

function createUi() {
  ui = new BrowserWindow({
    width: 420,
    height: 680,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: PRODUCT,
    icon: iconPath('icon.png'),
    backgroundColor: '#F6F2E8',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  ui.removeMenu();
  ui.loadFile(path.join(__dirname, 'ui', 'index.html'));
  ui.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      ui.hide();
    }
  });
  ui.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  ui.webContents.on('will-navigate', (e) => e.preventDefault());
}

function showUi() {
  if (!ui || ui.isDestroyed()) createUi();
  ui.show();
  ui.focus();
  pushState(true);
}

function updateTray(st) {
  if (!tray) return;
  const label = !st.signedIn
    ? 'Not signed in'
    : st.tracking
      ? st.state === 'idle'
        ? `Idle · today ${st.today.worked}`
        : `Working · today ${st.today.worked}`
      : st.pausedReason
        ? `Paused (${st.pausedReason})`
        : 'Not tracking';
  tray.setToolTip(`${PRODUCT}\n${label}`);
  tray.setImage(trayIcon(st.tracking));
  const s = st.settings;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label, enabled: false },
      { type: 'separator' },
      { label: 'Open WorkPulse', click: showUi },
      st.signedIn && !st.tracking && st.consented ? { label: 'Start tracking', click: () => startTracking('user') } : null,
      st.signedIn && st.tracking && s.allow_pause ? { label: 'Stop tracking', click: () => stopTracking('stopped', 'user') } : null,
      st.signedIn ? { label: 'Open dashboard', click: () => shell.openExternal(st.serverUrl) } : null,
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ].filter(Boolean)),
  );
}

const trayCache = {};
function trayIcon(active) {
  const key = active ? 'on' : 'off';
  if (!trayCache[key]) {
    const file = iconPath(active ? 'tray.png' : 'tray-paused.png');
    let img = nativeImage.createFromPath(file);
    if (process.platform === 'darwin') img = img.resize({ width: 18, height: 18 });
    trayCache[key] = img;
  }
  return trayCache[key];
}

// ---------------------------------------------------------------- IPC
ipcMain.handle('state:get', () => state());
ipcMain.handle('auth:login', async (_e, body) => {
  try {
    return { ok: true, state: await login(body) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
ipcMain.handle('auth:logout', async () => {
  await logout();
  return state();
});
ipcMain.handle('consent:accept', () => {
  store.set({ consentAt: Date.now() });
  if (settings().auto_start_tracking || store.get('wantTracking')) startTracking('system');
  return state();
});
ipcMain.handle('tracking:start', () => {
  startTracking('user');
  return state();
});
ipcMain.handle('tracking:stop', () => {
  if (settings().allow_pause) stopTracking('stopped', 'user');
  return state();
});
ipcMain.handle('open:dashboard', () => {
  if (store.get('serverUrl')) shell.openExternal(store.get('serverUrl'));
});

// ---------------------------------------------------------------- lifecycle
app.on('second-instance', showUi);
app.on('window-all-closed', (e) => e.preventDefault()); // live in the tray

app.whenReady().then(() => {
  if (process.platform === 'darwin') app.dock?.hide();
  tray = new Tray(trayIcon(false));
  tray.on('click', showUi);
  createUi();

  windowProvider = createActiveWindowProvider({ scriptDir: path.join(userData, 'bin') });
  startInputCounter(log);
  pollWindowLoop();
  setInterval(tick, 1000);
  setInterval(() => pushState(), 1000);
  setInterval(persistData, 30_000);
  heartbeatTimer = setInterval(sendHeartbeat, 30_000);

  // Sleep / lock: stop the clock; resume where the person left off.
  const pause = (reason) => {
    if (!tracker.running && !store.get('wantTracking')) return;
    pausedReason = reason; // set first so the heartbeat reports "paused"
    if (tracker.running) stopTracking(reason, 'system');
    pushState(true);
  };
  const resume = () => {
    if (!pausedReason) return;
    pausedReason = null;
    if (store.get('wantTracking')) startTracking('system');
    pushState(true);
  };
  powerMonitor.on('suspend', () => pause('suspended'));
  powerMonitor.on('lock-screen', () => pause('locked'));
  powerMonitor.on('resume', resume);
  powerMonitor.on('unlock-screen', resume);
  powerMonitor.on('shutdown', () => {
    stopTracking('shutdown', 'system');
    persistData();
  });

  enableAutoLaunch();
  if (signedIn()) {
    uploader.start();
    if (store.get('consentAt') && (settings().auto_start_tracking || store.get('wantTracking'))) startTracking('system');
    sendHeartbeat();
  } else {
    showUi();
  }
  if (!store.get('consentAt') && signedIn()) showUi();
  setupAutoUpdate();
  log.info(`${PRODUCT} ${VERSION} started on ${process.platform} ${os.release()}`);
});

app.on('before-quit', () => {
  quitting = true;
  if (tracker.running) {
    tracker.stop('quit');
    log.info('tracking stopped (quit)');
  }
  persistData();
  clearInterval(heartbeatTimer);
  windowProvider?.stop();
  stopInputCounter();
});

// ---------------------------------------------------------------- OS integration
function enableAutoLaunch() {
  if (!app.isPackaged) return;
  if (process.platform === 'win32' || process.platform === 'darwin') {
    app.setLoginItemSettings({ openAtLogin: true, openAsHidden: true, args: ['--hidden'] });
  } else if (process.env.APPIMAGE) {
    const dir = path.join(os.homedir(), '.config', 'autostart');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'findeependence-workpulse.desktop'),
      `[Desktop Entry]\nType=Application\nName=${PRODUCT}\nExec="${process.env.APPIMAGE}" --hidden\nX-GNOME-Autostart-enabled=true\n`,
    );
  }
}

function setupAutoUpdate() {
  if (!app.isPackaged || !store.get('serverUrl')) return;
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.logger = { info: (m) => log.info(String(m)), warn: (m) => log.warn(String(m)), error: (m) => log.warn(String(m)), debug: () => {} };
    // Updates are served by your own WorkPulse server from <DATA_DIR>/downloads.
    autoUpdater.setFeedURL({ provider: 'generic', url: store.get('serverUrl').replace(/\/+$/, '') + '/downloads' });
    autoUpdater.autoInstallOnAppQuit = true;
    const check = () => autoUpdater.checkForUpdates().catch((e) => log.warn('update check: ' + e.message));
    autoUpdater.on('update-downloaded', () => {
      if (Notification.isSupported()) new Notification({ title: PRODUCT, body: 'An update is ready and will install when the PC restarts.' }).show();
    });
    setTimeout(check, 60_000);
    setInterval(check, 6 * 3600_000);
  } catch (e) {
    log.warn('auto-update unavailable: ' + e.message);
  }
}

// ---------------------------------------------------------------- utils
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function createLogger(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'agent.log');
  try {
    if (fs.statSync(file).size > 5 * 1024 * 1024) fs.renameSync(file, file + '.1');
  } catch {
    /* no log yet */
  }
  const write = (lvl) => (msg) => {
    const line = `${new Date().toISOString()} ${lvl} ${msg}\n`;
    fs.appendFile(file, line, () => {});
    if (!app.isPackaged) process.stdout.write(line);
  };
  return { info: write('INFO'), warn: write('WARN'), error: write('ERROR') };
}
