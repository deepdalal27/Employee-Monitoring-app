import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs, type AttendanceRecord, type AttendanceStatus } from '../api';
import { isManagerish, useAuth } from '../auth';
import { Page } from '../components/Layout';
import { Card, CsvButton, Empty, ErrorBox, Loading, Modal, Stat, STATUS_META, StatusPill, TeamPicker, useToast } from '../components/ui';
import { useApi, useParam } from '../hooks';
import { addDays, clock, DAY_NAMES, dur, endOfMonth, niceDate, startOfMonth, today, weekday } from '../format';
import { Icon } from '../components/icons';

type AttData = { from: string; to: string; users: { id: number; name: string; team_name: string | null; employee_code: string | null }[]; records: AttendanceRecord[] };

const CELL_CLASS: Partial<Record<AttendanceStatus, string>> = {
  present: 'att-present',
  half_day: 'att-half_day',
  absent: 'att-absent',
  leave: 'att-leave',
  holiday: 'att-holiday',
  weekend: 'att-weekend',
};

function monthLabel(m: string) {
  return niceDate(m + '-01', { month: 'long', year: 'numeric' });
}

export function Attendance() {
  const { me } = useAuth();
  const mgr = isManagerish(me);
  const [month, setMonth] = useParam('month', today().slice(0, 7));
  const [team, setTeam] = useParam('team', '');
  const [sel, setSel] = useState<{ rec: AttendanceRecord; name: string } | null>(null);
  const from = startOfMonth(month + '-01');
  const to = endOfMonth(from);
  const query = qs({ from, to, team_id: team, user_id: mgr ? undefined : me!.id });
  const { data, error, loading, reload } = useApi<AttData>(`/api/attendance${query}`);

  const dates = useMemo(() => {
    const out: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
    return out;
  }, [from, to]);
  const byUser = useMemo(() => {
    const m = new Map<number, Map<string, AttendanceRecord>>();
    for (const r of data?.records || []) {
      if (!m.has(r.user_id)) m.set(r.user_id, new Map());
      m.get(r.user_id)!.set(r.date, r);
    }
    return m;
  }, [data]);

  const t = today();
  const shift = (n: number) => {
    const [y, mo] = month.split('-').map(Number);
    const d = new Date(Date.UTC(y, mo - 1 + n, 1));
    setMonth(d.toISOString().slice(0, 7));
  };

  // My own month summary (employees see a personal summary instead of a team grid header).
  const mine = (data?.records || []).filter((r) => r.user_id === me!.id);
  const count = (recs: AttendanceRecord[], s: AttendanceStatus) => recs.filter((r) => r.status === s).length;

  return (
    <Page
      title="Attendance"
      sub="Worked out automatically from the agent: first activity is clock-in, last activity is clock-out. Admins can correct any day."
      actions={
        <>
          <div className="filters" style={{ gap: 6 }}>
            <button className="btn secondary sm" onClick={() => shift(-1)} aria-label="Previous month">
              <Icon name="left" />
            </button>
            <b style={{ minWidth: 130, textAlign: 'center' }}>{monthLabel(month)}</b>
            <button className="btn secondary sm" onClick={() => shift(1)} disabled={month >= t.slice(0, 7)} aria-label="Next month">
              <Icon name="right" />
            </button>
          </div>
          {mgr && <TeamPicker value={team} onChange={setTeam} />}
          <CsvButton href={`/api/attendance${query}&format=csv`} />
        </>
      }
    >
      <ErrorBox error={error} />
      {!mgr && data && (
        <div className="stats">
          <Stat label="Present" value={count(mine, 'present')} detail={`${count(mine, 'half_day')} half days`} />
          <Stat label="Late arrivals" value={mine.filter((r) => r.late).length} />
          <Stat label="Absent" value={count(mine, 'absent')} />
          <Stat label="On leave" value={count(mine, 'leave')} />
          <Stat label="Worked this month" value={dur(mine.reduce((a, r) => a + r.worked_s, 0))} />
        </div>
      )}
      {loading && !data ? (
        <Loading h={400} />
      ) : data && data.users.length ? (
        <Card flush>
          <div className="table-wrap">
            <table className="att-grid">
              <thead>
                <tr>
                  <th style={{ minWidth: 180 }}>Employee</th>
                  {dates.map((d) => (
                    <th key={d} className="day" style={d === t ? { color: 'var(--green-ink)' } : undefined}>
                      {DAY_NAMES[weekday(d)].slice(0, 2)}
                      <br />
                      {Number(d.slice(8))}
                    </th>
                  ))}
                  <th className="c">P</th>
                  <th className="c">H</th>
                  <th className="c">A</th>
                  <th className="c">L</th>
                  <th className="c">Late</th>
                </tr>
              </thead>
              <tbody>
                {data.users.map((u) => {
                  const recs = byUser.get(u.id) || new Map<string, AttendanceRecord>();
                  const list = [...recs.values()];
                  return (
                    <tr key={u.id}>
                      <td style={{ textAlign: 'left', padding: '6px 12px' }}>
                        {mgr ? <Link to={`/employees/${u.id}`}>{u.name}</Link> : <b>{u.name}</b>}
                        <span className="muted small" style={{ display: 'block' }}>{u.employee_code || u.team_name || ''}</span>
                      </td>
                      {dates.map((d) => {
                        const r = recs.get(d);
                        if (!r) return <td key={d} />;
                        const m = STATUS_META[r.status];
                        const title = `${niceDate(d)} · ${m.label}${r.late ? ' · late' : ''}${r.first_in ? ` · ${clock(r.first_in)}–${clock(r.last_out)}` : ''}${r.worked_s ? ` · ${dur(r.worked_s)}` : ''}`;
                        return (
                          <td key={d}>
                            <button
                              className={`att-cell ${CELL_CLASS[r.status] || ''} ${r.late ? 'late' : ''} ${r.overridden ? 'overridden' : ''}`}
                              title={title}
                              aria-label={title}
                              onClick={() => setSel({ rec: r, name: u.name })}
                              style={{ border: 0, cursor: 'pointer', background: CELL_CLASS[r.status] ? undefined : 'transparent' }}
                            >
                              {m.short}
                            </button>
                          </td>
                        );
                      })}
                      <td className="c num">{list.filter((r) => r.status === 'present').length}</td>
                      <td className="c num">{list.filter((r) => r.status === 'half_day').length}</td>
                      <td className="c num">{list.filter((r) => r.status === 'absent').length}</td>
                      <td className="c num">{list.filter((r) => r.status === 'leave').length}</td>
                      <td className="c num">{list.filter((r) => r.late).length}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="legend" style={{ padding: '12px 16px', borderTop: '1px solid var(--line)' }}>
            {(['present', 'half_day', 'absent', 'leave', 'holiday', 'weekend'] as const).map((s) => (
              <span key={s}>
                <span className={`att-cell ${CELL_CLASS[s]}`} style={{ width: 24, height: 20, fontSize: 9, margin: 0 }}>
                  {STATUS_META[s].short}
                </span>
                {STATUS_META[s].label}
              </span>
            ))}
            <span>
              <span className="att-cell att-present late" style={{ width: 24, height: 20, fontSize: 9, margin: 0 }}>P</span>
              Late arrival
            </span>
            <span>
              <span className="att-cell att-present overridden" style={{ width: 24, height: 20, fontSize: 9, margin: 0 }}>P</span>
              Corrected by admin
            </span>
          </div>
        </Card>
      ) : (
        <Card>
          <Empty title="No employees in this view" />
        </Card>
      )}
      {sel && <DayModal sel={sel} onClose={() => setSel(null)} onSaved={reload} />}
    </Page>
  );
}

function DayModal({ sel, onClose, onSaved }: { sel: { rec: AttendanceRecord; name: string }; onClose: () => void; onSaved: () => void }) {
  const { me } = useAuth();
  const toast = useToast();
  const r = sel.rec;
  const [status, setStatus] = useState<string>(r.overridden ? r.status : '');
  const [note, setNote] = useState(r.override_note || '');
  const [busy, setBusy] = useState(false);
  const admin = me?.role === 'admin';

  async function save() {
    setBusy(true);
    try {
      await api('/api/attendance/override', { method: 'PUT', body: { user_id: r.user_id, date: r.date, status: status || null, note: note || undefined } });
      toast(status ? 'Attendance corrected' : 'Correction removed; back to the automatic status');
      onSaved();
      onClose();
    } catch (e: any) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`${sel.name} · ${niceDate(r.date, { weekday: 'long', day: 'numeric', month: 'long' })}`}
      onClose={onClose}
      footer={
        <>
          {(me?.role !== 'employee' || r.user_id === me?.id) && (
            <Link className="btn ghost" to={r.user_id === me?.id ? `/me?date=${r.date}` : `/employees/${r.user_id}?date=${r.date}`} style={{ marginRight: 'auto' }}>
              Open day detail
            </Link>
          )}
          {admin && (
            <button className="btn" onClick={save} disabled={busy}>
              {busy ? 'Saving…' : 'Save correction'}
            </button>
          )}
        </>
      }
    >
      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        <StatusPill status={r.status} late={r.late} />
        {r.early_leave && <span className="pill warn">Left early</span>}
        {r.overridden && <span className="pill info">Corrected</span>}
      </div>
      <dl className="kv">
        <dt>First in</dt>
        <dd className="num">{clock(r.first_in)}</dd>
        <dt>Last out</dt>
        <dd className="num">{clock(r.last_out)}</dd>
        <dt>Total tracked</dt>
        <dd className="num">{dur(r.tracked_s)}</dd>
        <dt>Worked</dt>
        <dd className="num">{dur(r.worked_s)}</dd>
        <dt>Idle</dt>
        <dd className="num">{dur(r.idle_s)}</dd>
        {r.manual_s > 0 && (
          <>
            <dt>Offline time</dt>
            <dd className="num">{dur(r.manual_s)}</dd>
          </>
        )}
        <dt>Activity</dt>
        <dd>{r.activity_pct === null ? '—' : `${r.activity_pct}%`}</dd>
        {r.leave_type && (
          <>
            <dt>Leave</dt>
            <dd>{r.leave_type}</dd>
          </>
        )}
        {r.holiday && (
          <>
            <dt>Holiday</dt>
            <dd>{r.holiday}</dd>
          </>
        )}
        {r.override_note && (
          <>
            <dt>Admin note</dt>
            <dd style={{ fontWeight: 400 }}>{r.override_note}</dd>
          </>
        )}
      </dl>
      {admin && (
        <div style={{ marginTop: 18, display: 'grid', gap: 12 }}>
          <div className="lbl">Correct this day</div>
          <label className="field">
            Status
            <select className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Automatic (from tracked time)</option>
              <option value="present">Present</option>
              <option value="half_day">Half day</option>
              <option value="absent">Absent</option>
              <option value="leave">On leave</option>
              <option value="holiday">Holiday</option>
            </select>
          </label>
          <label className="field">
            Note <span className="hint">Shown to the employee and kept in the audit log.</span>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Was at client site, agent not running" />
          </label>
        </div>
      )}
    </Modal>
  );
}
