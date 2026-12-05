import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, qs, type AppRow, type AttendanceRecord, type HourBucket, type Presence, type Screenshot, type SummaryRow, type User } from '../api';
import { isManagerish, useAuth } from '../auth';
import { Page } from '../components/Layout';
import { Card, DateNav, Empty, EmployeePicker, ErrorBox, Loading, Modal, Person, PresencePill, Stat, StatusPill, useToast } from '../components/ui';
import { DayTimeline, HourlyChart, Legend, ProductivityBar } from '../components/charts';
import { useApi, useParam } from '../hooks';
import { appLabel, clock, clockSec, dur, getOrgTimezone, niceDate, today } from '../format';
import { ShotGrid } from './Screenshots';
import { Icon } from '../components/icons';

type DayData = {
  date: string;
  user: User;
  presence: Presence;
  attendance: AttendanceRecord;
  summary: SummaryRow;
  timeline: { day_start: number; day_end: number; spans: { state: 'working' | 'idle' | 'offline'; start: number; end: number }[] };
  hourly: HourBucket[];
  apps: AppRow[];
  screenshots: Screenshot[];
  sessions: { id: string; started_at: number; ended_at: number | null; end_reason: string | null }[];
  manual: { id: number; start_ms: number; end_ms: number; reason: string; status: string }[];
};

const CAT_COLOR = { productive: 'var(--prod-productive)', neutral: 'var(--prod-neutral)', unproductive: 'var(--prod-unproductive)' };

export function EmployeeDay({ self }: { self?: boolean }) {
  const { me, settings } = useAuth();
  const params = useParams();
  const nav = useNavigate();
  const id = self ? me!.id : Number(params.id);
  const [date, setDate] = useParam('date', today());
  const [showManual, setShowManual] = useState(false);
  const { data, error, loading, reload } = useApi<DayData>(`/api/employees/${id}/day${qs({ date })}`, { poll: date === today() ? 30000 : 0 });
  const isToday = date === today();

  const spans = useMemo(() => {
    if (!data) return [];
    const manual = data.manual
      .filter((m) => m.status === 'approved')
      .map((m) => ({ state: 'manual' as const, start: Math.max(m.start_ms, data.timeline.day_start), end: Math.min(m.end_ms, data.timeline.day_end) }));
    return [...data.timeline.spans.filter((s) => s.state !== 'offline'), ...manual].sort((a, b) => a.start - b.start);
  }, [data]);

  const a = data?.attendance;
  const s = data?.summary;
  const appsOnly = data?.apps.filter((x) => x.kind === 'app') || [];
  const sites = data?.apps.filter((x) => x.kind === 'website') || [];
  const appTotal = (data?.apps || []).reduce((t, x) => t + x.seconds, 0);

  return (
    <Page
      title={self ? 'My day' : data?.user.name || 'Employee'}
      sub={self ? 'Everything the agent recorded about your work. Only you, your manager and admins can see this.' : data?.user.designation || data?.user.team_name || undefined}
      actions={
        <>
          {!self && isManagerish(me) && <EmployeePicker value={String(id)} allowAll={false} onChange={(v) => nav(`/employees/${v}${qs({ date })}`)} />}
          <DateNav value={date} onChange={setDate} />
          {self && (
            <button className="btn secondary sm" onClick={() => setShowManual(true)}>
              <Icon name="plus" /> Add offline time
            </button>
          )}
        </>
      }
    >
      <ErrorBox error={error} />
      {loading && !data ? (
        <Loading h={420} />
      ) : data && a && s ? (
        <>
          <Card>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <Person name={data.user.name} sub={[data.user.employee_code, data.user.team_name].filter(Boolean).join(' · ') || data.user.email} presence={isToday ? data.presence.state : undefined} />
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                {isToday && <PresencePill p={data.presence} />}
                <StatusPill status={a.status} late={a.late} />
                {a.early_leave && <span className="pill warn">Left early</span>}
                {a.overridden && <span className="pill info" title={a.override_note || ''}>Corrected by admin</span>}
                {a.leave_type && <span className="pill info">{a.leave_type}</span>}
                {a.holiday && <span className="pill quiet">{a.holiday}</span>}
              </div>
            </div>
            {isToday && data.presence.app && (data.presence.state === 'working' || data.presence.state === 'idle') && (
              <p className="muted small" style={{ margin: '12px 0 0' }}>
                Now: <b style={{ color: 'var(--ink)' }}>{data.presence.domain || appLabel(data.presence.app)}</b>
                {data.presence.title ? ` — ${data.presence.title}` : ''}
              </p>
            )}
          </Card>

          <div className="stats">
            <Stat label="First in" value={clock(a.first_in)} detail={settings ? `Office starts ${settings.work_start}` : undefined} />
            <Stat label={isToday ? 'Last activity' : 'Last out'} value={clock(a.last_out)} detail={settings ? `Office ends ${settings.work_end}` : undefined} />
            <Stat label="Worked" value={dur(a.worked_s)} detail={a.manual_s ? `incl. ${dur(a.manual_s)} offline time` : 'Active time at the computer'} />
            <Stat label="Idle" value={dur(a.idle_s)} detail={`No input for ${settings?.idle_threshold_min ?? 5}+ min`} />
            <Stat label="Activity" value={a.activity_pct ?? '—'} unit={a.activity_pct !== null ? '%' : undefined} detail="Seconds with keyboard/mouse input" />
            <Stat label="Productivity" value={s.productivity_pct ?? '—'} unit={s.productivity_pct !== null ? '%' : undefined} detail={`${dur(s.productive_s)} productive`} />
          </div>

          <Card title="Timeline" label={niceDate(date, { weekday: 'long', day: 'numeric', month: 'long' })} actions={<Legend items={[{ label: 'Working', color: 'var(--series-working)' }, { label: 'Idle', color: 'var(--series-idle)' }, { label: 'Offline time', color: 'var(--series-manual)' }]} />}>
            {spans.length ? (
              <DayTimeline dayStart={data.timeline.day_start} spans={spans} workStart={settings?.work_start || '09:30'} workEnd={settings?.work_end || '18:30'} />
            ) : (
              <Empty title="Nothing tracked">No activity was recorded on this day.</Empty>
            )}
          </Card>

          <div className="grid g-main">
            <Card title="Hour by hour" label="Activity">
              <HourlyChart hours={data.hourly} />
            </Card>
            <Card title="Productivity" label="Apps & websites">
              {appTotal > 0 ? <ProductivityBar productive={s.productive_s} neutral={s.neutral_s} unproductive={s.unproductive_s} /> : <Empty title="No app data">Nothing recorded yet.</Empty>}
              {data.sessions.length > 0 && (
                <div style={{ marginTop: 18 }}>
                  <div className="lbl" style={{ marginBottom: 8 }}>Tracking sessions</div>
                  <table>
                    <tbody>
                      {data.sessions.map((x) => (
                        <tr key={x.id}>
                          <td style={{ paddingLeft: 0 }} className="num">
                            {clockSec(x.started_at)} – {x.ended_at ? clockSec(x.ended_at) : <span className="pill good">running</span>}
                          </td>
                          <td className="r muted small">{x.ended_at ? endReason(x.end_reason) : ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>

          <div className="grid g2">
            <AppTable title="Applications" rows={appsOnly} total={appTotal} />
            <AppTable title="Websites" rows={sites} total={appTotal} />
          </div>

          {data.manual.length > 0 && (
            <Card title="Offline time" label="Manual entries" flush>
              <table>
                <thead>
                  <tr>
                    <th>Window</th>
                    <th>Reason</th>
                    <th className="r">Duration</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.manual.map((m) => (
                    <tr key={m.id}>
                      <td className="num nowrap">
                        {clock(m.start_ms)} – {clock(m.end_ms)}
                      </td>
                      <td>{m.reason}</td>
                      <td className="r num">{dur((m.end_ms - m.start_ms) / 1000)}</td>
                      <td>
                        <span className={`pill ${m.status === 'approved' ? 'good' : m.status === 'rejected' ? 'bad' : 'warn'}`}>{m.status}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}

          <Card title="Screenshots" label={`${new Set(data.screenshots.map((x) => x.taken_at)).size} captured`}>
            {data.screenshots.length ? <ShotGrid shots={data.screenshots} onDeleted={reload} /> : <Empty title="No screenshots">{settings?.screenshots_per_hour === 0 ? 'Screenshots are turned off in Settings.' : 'None were taken on this day.'}</Empty>}
          </Card>
        </>
      ) : null}
      {showManual && <ManualTimeModal date={date} onClose={() => setShowManual(false)} onSaved={reload} />}
    </Page>
  );
}

function endReason(r: string | null) {
  const map: Record<string, string> = {
    stopped: 'Stopped by employee',
    quit: 'Agent closed',
    suspended: 'Computer slept',
    locked: 'Screen locked',
    shutdown: 'Shut down',
    signed_out: 'Signed out',
    disabled_by_admin: 'Tracking turned off by admin',
  };
  return r ? map[r] || r : '';
}

function AppTable({ title, rows, total }: { title: string; rows: AppRow[]; total: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, 8);
  return (
    <Card title={title} flush>
      {rows.length ? (
        <>
          <table>
            <tbody>
              {shown.map((r) => (
                <tr key={r.key}>
                  <td>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <i style={{ width: 8, height: 8, borderRadius: 2, background: CAT_COLOR[r.category], flex: 'none' }} title={r.category} />
                      <div style={{ minWidth: 0 }}>
                        <b className="ellipsis" style={{ display: 'block', fontWeight: 600 }}>{r.kind === 'website' ? r.name : appLabel(r.name)}</b>
                        {r.sample_title && <span className="muted small ellipsis" style={{ display: 'block', maxWidth: 360 }}>{r.sample_title}</span>}
                      </div>
                    </div>
                  </td>
                  <td className="r num nowrap" style={{ width: 130 }}>
                    {dur(r.seconds)}
                    <span className="meter" style={{ display: 'block', marginTop: 5 }}>
                      <i style={{ width: `${total ? (r.seconds / total) * 100 : 0}%`, background: CAT_COLOR[r.category] }} />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > 8 && (
            <div style={{ padding: '10px 16px' }}>
              <button className="btn ghost sm" onClick={() => setAll(!all)}>
                {all ? 'Show fewer' : `Show all ${rows.length}`}
              </button>
            </div>
          )}
        </>
      ) : (
        <Empty title={`No ${title.toLowerCase()}`} />
      )}
    </Card>
  );
}

/** Convert a wall-clock date + time in the org time zone to epoch ms. */
export function zonedToMs(date: string, time: string) {
  const tz = getOrgTimezone();
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const offset = (ms: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
        .formatToParts(ms)
        .map((x) => [x.type, x.value]),
    );
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
  };
  let t = guess - offset(guess);
  t = guess - offset(t);
  return t;
}

export function ManualTimeModal({ date, onClose, onSaved, userId }: { date: string; onClose: () => void; onSaved: () => void; userId?: number }) {
  const toast = useToast();
  const [f, setF] = useState({ date, start: '10:00', end: '11:00', reason: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const start = zonedToMs(f.date, f.start);
  const end = zonedToMs(f.date, f.end);
  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ status: string }>('/api/time-requests', { body: { start_ms: start, end_ms: end, reason: f.reason, user_id: userId } });
      toast(r.status === 'approved' ? 'Offline time added' : 'Sent to your manager for approval');
      onSaved();
      onClose();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Add offline time"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" onClick={save} disabled={busy || f.reason.trim().length < 3 || end <= start}>
            {busy ? 'Saving…' : 'Submit'}
          </button>
        </>
      }
    >
      <p className="muted" style={{ marginTop: 0 }}>
        For work done away from the computer: client visits, meetings, calls. It must not overlap time the agent already tracked, and your manager approves it.
      </p>
      <div className="form-grid">
        <label className="field">
          Date
          <input className="input" type="date" max={today()} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
        </label>
        <label className="field">
          From
          <input className="input" type="time" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} />
        </label>
        <label className="field">
          To
          <input className="input" type="time" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} />
        </label>
      </div>
      <label className="field" style={{ marginTop: 14 }}>
        What did you work on?
        <textarea className="input" rows={3} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="e.g. Client meeting at Andheri office for KYC documents" />
      </label>
      {end > start && <p className="small muted">Duration: {dur((end - start) / 1000)}</p>}
      <ErrorBox error={err} />
    </Modal>
  );
}
