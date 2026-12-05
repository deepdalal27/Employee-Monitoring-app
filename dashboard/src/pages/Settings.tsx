import { useEffect, useState, type ReactNode } from 'react';
import { api, type Category, type LeaveType, type Settings } from '../api';
import { useAuth } from '../auth';
import { Page } from '../components/Layout';
import { Card, Empty, ErrorBox, Loading, Pill, useToast } from '../components/ui';
import { useApi, useParam } from '../hooks';
import { DAY_NAMES, niceDate, niceDateTime, today } from '../format';
import { Icon } from '../components/icons';

const TABS: [string, string][] = [
  ['general', 'Company'],
  ['hours', 'Work hours'],
  ['tracking', 'Tracking & privacy'],
  ['leave', 'Leave types'],
  ['holidays', 'Holidays'],
  ['rules', 'Productivity rules'],
  ['audit', 'Audit log'],
];

export function SettingsPage() {
  const [tab, setTab] = useParam('tab', 'general');
  return (
    <Page title="Settings" sub="Changes apply to every computer within a minute; the agents pick them up on their next check-in.">
      <div className="tabs" role="tablist">
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {(tab === 'general' || tab === 'hours' || tab === 'tracking' || tab === 'leave') && <SettingsForm tab={tab} />}
      {tab === 'holidays' && <HolidaysAdmin />}
      {tab === 'rules' && <Rules />}
      {tab === 'audit' && <Audit />}
    </Page>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      {label} {hint && <span className="hint">{hint}</span>}
      {children}
    </label>
  );
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        {hint && <span className="muted small" style={{ display: 'block', fontWeight: 400 }}>{hint}</span>}
      </span>
    </label>
  );
}

const TIMEZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'Australia/Sydney', 'UTC'];

function SettingsForm({ tab }: { tab: string }) {
  const { settings, reloadSettings } = useAuth();
  const toast = useToast();
  const [f, setF] = useState<Settings | null>(settings);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setF(settings), [settings]);
  if (!f) return <Loading />;
  const cur: Settings = f;
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setF({ ...f, [k]: v });
  const num = (k: keyof Settings) => (e: React.ChangeEvent<HTMLInputElement>) => set(k, (e.target.value === '' ? 0 : Number(e.target.value)) as never);
  const dirty = JSON.stringify(f) !== JSON.stringify(settings);

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const changed: Partial<Settings> = {};
      for (const k of Object.keys(cur) as (keyof Settings)[]) if (JSON.stringify(cur[k]) !== JSON.stringify(settings![k])) (changed as any)[k] = cur[k];
      await api('/api/settings', { method: 'PATCH', body: changed });
      await reloadSettings();
      toast('Settings saved');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      {tab === 'general' && (
        <div className="form-grid">
          <Field label="Company name">
            <input className="input" value={f.company_name} onChange={(e) => set('company_name', e.target.value)} />
          </Field>
          <Field label="Office time zone" hint="Days, late marks and reports use this zone.">
            <select className="input" value={f.timezone} onChange={(e) => set('timezone', e.target.value)}>
              {[...new Set([f.timezone, ...TIMEZONES])].map((z) => (
                <option key={z}>{z}</option>
              ))}
            </select>
          </Field>
          <Field label="Agent download link" hint="Optional. Where employees download the installer, e.g. your GitHub Releases page.">
            <input className="input" value={f.agent_download_url} onChange={(e) => set('agent_download_url', e.target.value)} placeholder="https://github.com/…/releases/latest" />
          </Field>
        </div>
      )}

      {tab === 'hours' && (
        <div style={{ display: 'grid', gap: 18 }}>
          <div className="form-grid">
            <Field label="Office starts">
              <input className="input" type="time" value={f.work_start} onChange={(e) => set('work_start', e.target.value)} />
            </Field>
            <Field label="Office ends">
              <input className="input" type="time" value={f.work_end} onChange={(e) => set('work_end', e.target.value)} />
            </Field>
            <Field label="Late after (grace, minutes)" hint={`Late if first activity is after ${addMin(f.work_start, f.late_grace_min)}.`}>
              <input className="input" type="number" min={0} max={240} value={f.late_grace_min} onChange={num('late_grace_min')} />
            </Field>
            <Field label="Early leave grace (minutes)" hint={`Early if last activity is before ${addMin(f.work_end, -f.early_leave_grace_min)}.`}>
              <input className="input" type="number" min={0} max={240} value={f.early_leave_grace_min} onChange={num('early_leave_grace_min')} />
            </Field>
            <Field label="Full day = at least (hours)">
              <input className="input" type="number" min={0.5} max={24} step={0.25} value={f.full_day_hours} onChange={num('full_day_hours')} />
            </Field>
            <Field label="Half day = at least (hours)" hint="Less than this is absent.">
              <input className="input" type="number" min={0} max={24} step={0.25} value={f.half_day_hours} onChange={num('half_day_hours')} />
            </Field>
          </div>
          <div>
            <div className="lbl" style={{ marginBottom: 8 }}>Working days</div>
            <div className="filters">
              {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                <label key={d} className="check">
                  <input
                    type="checkbox"
                    checked={f.working_days.includes(d)}
                    onChange={(e) => set('working_days', e.target.checked ? [...f.working_days, d].sort() : f.working_days.filter((x) => x !== d))}
                  />
                  {DAY_NAMES[d]}
                </label>
              ))}
            </div>
          </div>
          <div>
            <div className="lbl" style={{ marginBottom: 8 }}>Count towards a full day</div>
            <div className="seg">
              <button className={f.attendance_basis === 'tracked' ? 'on' : ''} onClick={() => set('attendance_basis', 'tracked')}>
                All clocked-in time
              </button>
              <button className={f.attendance_basis === 'active' ? 'on' : ''} onClick={() => set('attendance_basis', 'active')}>
                Active time only (excl. idle)
              </button>
            </div>
            <p className="muted small">Applies to past days too, since attendance is recalculated from the raw minutes.</p>
          </div>
        </div>
      )}

      {tab === 'tracking' && (
        <div style={{ display: 'grid', gap: 18 }}>
          <div className="form-grid">
            <Field label="Idle after (minutes without input)" hint="That time is moved from working to idle.">
              <input className="input" type="number" min={1} max={60} value={f.idle_threshold_min} onChange={num('idle_threshold_min')} />
            </Field>
            <Field label="Screenshots per hour" hint="0 turns screenshots off. Taken at random moments.">
              <input className="input" type="number" min={0} max={60} value={f.screenshots_per_hour} onChange={num('screenshots_per_hour')} />
            </Field>
            <Field label="Low activity alert below (%)">
              <input className="input" type="number" min={0} max={100} value={f.low_activity_pct} onChange={num('low_activity_pct')} />
            </Field>
            <Field label="Keep screenshots for (days)">
              <input className="input" type="number" min={1} max={3650} value={f.screenshot_retention_days} onChange={num('screenshot_retention_days')} />
            </Field>
            <Field label="Keep activity data for (days)" hint="At least 30.">
              <input className="input" type="number" min={30} max={3650} value={f.activity_retention_days} onChange={num('activity_retention_days')} />
            </Field>
          </div>
          <div style={{ display: 'grid', gap: 12 }}>
            <Toggle checked={f.blur_screenshots} onChange={(v) => set('blur_screenshots', v)} label="Blur screenshots" hint="Blurred on the employee's computer before upload; shows what kind of work, not the details." />
            <Toggle checked={f.track_urls} onChange={(v) => set('track_urls', v)} label="Record websites" hint="Only the site name (e.g. mail.google.com), never the full address or page content." />
            <Toggle checked={f.track_titles} onChange={(v) => set('track_titles', v)} label="Record window titles" hint="e.g. the document name in Excel. Turn off if titles may contain client data." />
            <Toggle checked={f.auto_start_tracking} onChange={(v) => set('auto_start_tracking', v)} label="Start tracking automatically" hint="The agent starts the clock when the computer starts, instead of waiting for the employee to press Start." />
            <Toggle checked={f.allow_pause} onChange={(v) => set('allow_pause', v)} label="Employees can stop tracking" hint="For breaks and personal time. Time while stopped is not recorded at all." />
          </div>
          <div className="notice small">
            Keystroke contents are never recorded, only whether a key or the mouse was used in each second. Employees see a notice explaining what is captured before tracking begins.
          </div>
        </div>
      )}

      {tab === 'leave' && <LeaveTypesEditor value={f.leave_types} onChange={(v) => set('leave_types', v)} />}

      <ErrorBox error={err} />
      <div className="filters" style={{ marginTop: 20, justifyContent: 'flex-end' }}>
        {dirty && (
          <button className="btn ghost" onClick={() => setF(settings)}>
            Discard
          </button>
        )}
        <button className="btn" onClick={save} disabled={!dirty || busy}>
          {busy ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </Card>
  );
}

function addMin(hhmm: string, m: number) {
  const [h, mi] = hhmm.split(':').map(Number);
  const t = (((h * 60 + mi + m) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

function LeaveTypesEditor({ value, onChange }: { value: LeaveType[]; onChange: (v: LeaveType[]) => void }) {
  const upd = (i: number, patch: Partial<LeaveType>) => onChange(value.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  return (
    <div>
      <table>
        <thead>
          <tr>
            <th>Code</th>
            <th>Name</th>
            <th>Days per year</th>
            <th>Paid</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {value.map((t, i) => (
            <tr key={i}>
              <td style={{ width: 100 }}>
                <input className="input" value={t.code} maxLength={8} onChange={(e) => upd(i, { code: e.target.value.toUpperCase() })} aria-label="Code" />
              </td>
              <td>
                <input className="input" value={t.name} onChange={(e) => upd(i, { name: e.target.value })} aria-label="Name" />
              </td>
              <td style={{ width: 170 }}>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={365}
                  placeholder="Unlimited"
                  value={t.quota ?? ''}
                  onChange={(e) => upd(i, { quota: e.target.value === '' ? null : Number(e.target.value) })}
                  aria-label="Days per year"
                />
              </td>
              <td>
                <input type="checkbox" checked={t.paid} onChange={(e) => upd(i, { paid: e.target.checked })} aria-label="Paid" />
              </td>
              <td className="r">
                <button className="btn ghost sm" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label={`Remove ${t.name}`}>
                  <Icon name="trash" />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="btn secondary sm" style={{ marginTop: 12 }} onClick={() => onChange([...value, { code: '', name: '', quota: null, paid: true }])}>
        <Icon name="plus" /> Add leave type
      </button>
      <p className="muted small">Leave the days empty for unlimited (e.g. leave without pay). Existing requests keep their code.</p>
    </div>
  );
}

function HolidaysAdmin() {
  const toast = useToast();
  const [year, setYear] = useState(today().slice(0, 4));
  const { data, error, loading, reload } = useApi<{ holidays: { date: string; name: string }[] }>(`/api/holidays?year=${year}`);
  const [f, setF] = useState({ date: '', name: '' });
  async function add() {
    try {
      await api('/api/holidays', { body: f });
      setF({ date: '', name: '' });
      toast('Holiday saved');
      reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  }
  async function del(date: string) {
    try {
      await api(`/api/holidays/${date}`, { method: 'DELETE' });
      reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  }
  return (
    <Card
      flush
      title="Holidays"
      actions={
        <select className="input" value={year} onChange={(e) => setYear(e.target.value)} aria-label="Year">
          {[-1, 0, 1].map((d) => {
            const y = String(Number(today().slice(0, 4)) + d);
            return <option key={y}>{y}</option>;
          })}
        </select>
      }
    >
      <form
        className="filters"
        style={{ padding: '14px 16px', borderBottom: '1px solid var(--line)' }}
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input className="input" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} aria-label="Date" required />
        <input className="input" placeholder="e.g. Diwali" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} aria-label="Holiday name" required />
        <button className="btn sm">
          <Icon name="plus" /> Add holiday
        </button>
      </form>
      <ErrorBox error={error} />
      {loading && !data ? (
        <Loading />
      ) : data?.holidays.length ? (
        <table>
          <tbody>
            {data.holidays.map((h) => (
              <tr key={h.date}>
                <td style={{ width: 220 }}>{niceDate(h.date, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })}</td>
                <td>
                  <b style={{ fontWeight: 600 }}>{h.name}</b>
                </td>
                <td className="r">
                  <button className="btn ghost sm" onClick={() => del(h.date)} aria-label={`Delete ${h.name}`}>
                    <Icon name="trash" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty title={`No holidays for ${year}`}>Holidays are not counted as absent and do not use up leave.</Empty>
      )}
    </Card>
  );
}

type Rule = { id: number; match_type: 'app' | 'domain'; pattern: string; category: Category; team_id: number | null; team_name: string | null };

function Rules() {
  const toast = useToast();
  const { data, error, loading, reload } = useApi<{ rules: Rule[] }>('/api/rules');
  const teams = useApi<{ teams: { id: number; name: string }[] }>('/api/teams');
  const [f, setF] = useState({ match_type: 'domain' as 'app' | 'domain', pattern: '', category: 'productive' as Category, team_id: '' });
  const [q, setQ] = useState('');
  async function add() {
    try {
      await api('/api/rules', { body: { ...f, team_id: f.team_id ? Number(f.team_id) : null } });
      setF({ ...f, pattern: '' });
      toast('Rule saved');
      reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  }
  async function del(r: Rule) {
    try {
      await api(`/api/rules/${r.id}`, { method: 'DELETE' });
      reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  }
  const rows = (data?.rules || []).filter((r) => !q || r.pattern.includes(q.toLowerCase()));
  return (
    <Card flush title="Productivity rules" label="Anything without a rule is neutral" actions={<input className="input" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search rules" />}>
      <form
        className="filters"
        style={{ padding: '14px 16px', borderBottom: '1px solid var(--line)' }}
        onSubmit={(e) => {
          e.preventDefault();
          if (f.pattern.trim()) add();
        }}
      >
        <select className="input" value={f.match_type} onChange={(e) => setF({ ...f, match_type: e.target.value as any })} aria-label="Match">
          <option value="domain">Website</option>
          <option value="app">App</option>
        </select>
        <input className="input" placeholder={f.match_type === 'domain' ? 'e.g. zerodha.com' : 'e.g. excel or tally*'} value={f.pattern} onChange={(e) => setF({ ...f, pattern: e.target.value })} aria-label="Pattern" />
        <select className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as Category })} aria-label="Category">
          <option value="productive">Productive</option>
          <option value="neutral">Neutral</option>
          <option value="unproductive">Unproductive</option>
        </select>
        <select className="input" value={f.team_id} onChange={(e) => setF({ ...f, team_id: e.target.value })} aria-label="Applies to">
          <option value="">All teams</option>
          {teams.data?.teams.map((t) => (
            <option key={t.id} value={t.id}>
              Only {t.name}
            </option>
          ))}
        </select>
        <button className="btn sm">
          <Icon name="plus" /> Add rule
        </button>
      </form>
      <ErrorBox error={error} />
      {loading && !data ? (
        <Loading />
      ) : rows.length ? (
        <div className="table-wrap" style={{ maxHeight: 560, overflowY: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Type</th>
                <th>Matches</th>
                <th>Category</th>
                <th>Applies to</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="muted">{r.match_type === 'domain' ? 'Website' : 'App'}</td>
                  <td className="num">{r.pattern}</td>
                  <td>
                    <Pill tone={r.category === 'productive' ? 'good' : r.category === 'unproductive' ? 'bad' : 'quiet'}>{r.category}</Pill>
                  </td>
                  <td>{r.team_name || <span className="muted">All teams</span>}</td>
                  <td className="r">
                    <button className="btn ghost sm" onClick={() => del(r)} aria-label={`Delete rule ${r.pattern}`}>
                      <Icon name="trash" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title="No rules match" />
      )}
    </Card>
  );
}

type AuditEntry = { id: number; at: number; user_name: string | null; action: string; target: string | null; meta: unknown };

function Audit() {
  const { data, error, loading } = useApi<{ entries: AuditEntry[] }>('/api/audit?limit=300');
  return (
    <Card flush title="Audit log" label="Who changed what">
      <ErrorBox error={error} />
      {loading && !data ? (
        <Loading />
      ) : data?.entries.length ? (
        <div className="table-wrap" style={{ maxHeight: 620, overflowY: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>Action</th>
                <th>Target</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {data.entries.map((e) => (
                <tr key={e.id}>
                  <td className="nowrap num small">{niceDateTime(e.at)}</td>
                  <td>{e.user_name || <span className="muted">system</span>}</td>
                  <td className="num small">{e.action}</td>
                  <td className="num small muted">{e.target || ''}</td>
                  <td className="small muted" style={{ maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={e.meta ? JSON.stringify(e.meta) : ''}>
                    {e.meta ? JSON.stringify(e.meta) : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title="Nothing logged yet" />
      )}
    </Card>
  );
}
