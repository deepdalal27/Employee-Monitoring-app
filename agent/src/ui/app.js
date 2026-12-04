'use strict';
/* global workpulse */
const $ = (id) => document.getElementById(id);
let current = null;
let busy = false;

function show(view) {
  for (const v of ['login', 'consent', 'main']) $(`view-${v}`).hidden = v !== view;
}

function timeAgo(ms) {
  if (!ms) return '';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function sinceClock(ms) {
  if (!ms) return '—';
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function render(s) {
  current = s;
  $('version').textContent = `v${s.version}`;
  if (!s.signedIn) {
    show('login');
    if (!$('server').value) $('server').value = s.serverUrl || '';
    if (s.error && !$('login-error').textContent) {
      $('login-error').textContent = s.error;
      $('login-error').hidden = false;
    }
    return;
  }
  if (!s.consented) {
    show('consent');
    $('company-name').textContent = s.settings.company_name || 'Your company';
    $('consent-shots').textContent =
      s.settings.screenshots_per_hour > 0
        ? `${s.settings.screenshots_per_hour} per hour${s.settings.blur_screenshots ? ' (blurred)' : ''}`
        : 'turned off';
    $('consent-urls').textContent = s.settings.track_urls ? 'page address without search terms' : 'website addresses are not recorded';
    return;
  }
  show('main');
  $('user-name').textContent = s.user?.name || '';
  $('user-email').textContent = s.user?.email || '';
  const pill = $('status-pill');
  const labels = { working: 'Working', idle: 'Idle', paused: 'Paused', stopped: 'Not tracking' };
  pill.textContent = s.pausedReason ? `Paused · ${s.pausedReason}` : labels[s.state] || s.state;
  pill.className = `pill ${s.state}`;
  $('worked').textContent = s.today.worked;
  $('idle').textContent = s.today.idle;
  $('activity').textContent = s.tracking ? `${s.activityPct}%` : '—';
  $('session').textContent = s.tracking ? `since ${sinceClock(s.sessionStartedAt)}` : '—';
  $('now-app').textContent = s.tracking && s.currentApp ? [s.currentApp.app, s.currentApp.domain || s.currentApp.title].filter(Boolean).join(' · ') : '—';

  const toggle = $('toggle');
  const disabledByAdmin = s.user?.tracking_enabled === false;
  if (s.tracking) {
    toggle.textContent = 'Stop tracking';
    toggle.className = 'btn stop big-btn';
    toggle.hidden = !s.settings.allow_pause;
    $('pause-note').hidden = s.settings.allow_pause;
  } else {
    toggle.hidden = false;
    toggle.className = 'btn primary big-btn';
    toggle.textContent = disabledByAdmin ? 'Tracking turned off by admin' : 'Start tracking';
    toggle.disabled = disabledByAdmin || !!s.pausedReason;
    $('pause-note').hidden = true;
  }
  if (!busy && !disabledByAdmin && !s.pausedReason) toggle.disabled = false;

  const dot = $('sync-dot');
  if (s.sync.lastError && s.sync.pending) {
    dot.className = 'dot error';
    $('sync-text').textContent = `${s.sync.pending} item(s) waiting · offline, will retry`;
  } else if (s.sync.pending) {
    dot.className = 'dot pending';
    $('sync-text').textContent = `Uploading ${s.sync.pending} item(s)…`;
  } else {
    dot.className = 'dot';
    $('sync-text').textContent = s.sync.lastSyncAt ? `All data uploaded · ${timeAgo(s.sync.lastSyncAt)}` : 'Connected';
  }
  $('shot-text').textContent = s.lastShotAt ? `Last screenshot ${timeAgo(s.lastShotAt)}` : '';
  const err = s.error && !s.sync.pending ? s.error : null;
  $('main-error').hidden = !err;
  $('main-error').textContent = err || '';
}

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('login-btn');
  btn.disabled = true;
  btn.textContent = 'Signing in…';
  $('login-error').hidden = true;
  const r = await workpulse.login({ serverUrl: $('server').value, email: $('email').value, password: $('password').value });
  btn.disabled = false;
  btn.textContent = 'Sign in';
  if (!r.ok) {
    $('login-error').textContent = r.error;
    $('login-error').hidden = false;
    return;
  }
  $('password').value = '';
  $('login-error').textContent = '';
  render(r.state);
});

$('consent-btn').addEventListener('click', async () => render(await workpulse.acceptConsent()));

$('toggle').addEventListener('click', async () => {
  busy = true;
  $('toggle').disabled = true;
  render(current?.tracking ? await workpulse.stop() : await workpulse.start());
  busy = false;
});

$('dash-btn').addEventListener('click', () => workpulse.openDashboard());
$('logout-btn').addEventListener('click', async () => render(await workpulse.logout()));

workpulse.onState(render);
workpulse.getState().then(render);
