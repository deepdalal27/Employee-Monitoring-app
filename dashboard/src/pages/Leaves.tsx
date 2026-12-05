import { useState } from 'react';
import { api, qs } from '../api';
import { isManagerish, useAuth } from '../auth';
import { Page } from '../components/Layout';
import { Card, Empty, EmployeePicker, ErrorBox, Loading, Modal, Pill, useToast } from '../components/ui';
import { useApi, useParam } from '../hooks';
import { clock, dur, niceDate, niceDateTime, today } from '../format';
import { Icon } from '../components/icons';
import { ManualTimeModal } from './EmployeeDay';

type Leave = {
  id: number;
  user_id: number;
  name: string;
  employee_code: string | null;
  leave_type: string;
  start_date: string;
  end_date: string;
  half_day: boolean;
  days: number;
  reason: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  reviewer_name: string | null;
  reviewed_at: number | null;
  review_note: string | null;
  created_at: number;
  can_review: boolean;
};
type TimeReq = {
  id: number;
  user_id: number;
  name: string;
  start_ms: number;
  end_ms: number;
  reason: string;
  status: Leave['status'];
  reviewer_name: string | null;
  review_note: string | null;
  can_review: boolean;
};
type Balance = { code: string; name: string; quota: number | null; paid: boolean; used: number; pending: number; remaining: number | null };

const TONE = { pending: 'warn', approved: 'good', rejected: 'bad', cancelled: 'quiet' } as const;

function range(l: Leave) {
  if (l.start_date === l.end_date) return `${niceDate(l.start_date, { day: 'numeric', month: 'short', year: 'numeric' })}${l.half_day ? ' (half day)' : ''}`;
  return `${niceDate(l.start_date, { day: 'numeric', month: 'short' })} – ${niceDate(l.end_date, { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

export function Leaves() {
  const { me, settings } = useAuth();
  const mgr = isManagerish(me);
  const [tab, setTab] = useParam('tab', mgr ? 'approvals' : 'mine');
  const [apply, setApply] = useState(false);
  const [manual, setManual] = useState(false);

  const tabs: [string, string][] = [
    ...(mgr ? ([['approvals', 'Approvals']] as [string, string][]) : []),
    ['mine', 'My leave'],
    ['time', 'Offline time'],
    ...(mgr ? ([['all', 'All requests']] as [string, string][]) : []),
    ['holidays', 'Holidays'],
  ];

  return (
    <Page
      title="Leave & time off"
      sub="Apply for leave, log offline work, and approve your team's requests."
      actions={
        <>
          <button className="btn secondary sm" onClick={() => setManual(true)}>
            <Icon name="clock" /> Add offline time
          </button>
          <button className="btn sm" onClick={() => setApply(true)}>
            <Icon name="plus" /> Apply for leave
          </button>
        </>
      }
    >
      <div className="tabs" role="tablist">
        {tabs.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'approvals' && mgr && <Approvals />}
      {tab === 'mine' && <MyLeave key={String(apply)} />}
      {tab === 'time' && <TimeRequests key={String(manual)} />}
      {tab === 'all' && mgr && <AllLeave />}
      {tab === 'holidays' && <Holidays />}
      {apply && settings && <ApplyLeave onClose={() => setApply(false)} />}
      {manual && <ManualTimeModal date={today()} onClose={() => setManual(false)} onSaved={() => setTab('time')} />}
    </Page>
  );
}

function ReviewButtons({ onDecide }: { onDecide: (d: 'approved' | 'rejected', note?: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const go = async (d: 'approved' | 'rejected') => {
    let note: string | undefined;
    if (d === 'rejected') {
      const n = window.prompt('Reason for rejecting (optional, shown to the employee):');
      if (n === null) return;
      note = n || undefined;
    }
    setBusy(true);
    try {
      await onDecide(d, note);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span style={{ display: 'inline-flex', gap: 6 }}>
      <button className="btn sm" disabled={busy} onClick={() => go('approved')}>
        <Icon name="check" /> Approve
      </button>
      <button className="btn secondary sm" disabled={busy} onClick={() => go('rejected')}>
        <Icon name="x" /> Reject
      </button>
    </span>
  );
}

function Approvals() {
  const toast = useToast();
  const leaves = useApi<{ leaves: Leave[] }>('/api/leaves?status=pending');
  const times = useApi<{ requests: TimeReq[] }>('/api/time-requests?status=pending');
  const pl = (leaves.data?.leaves || []).filter((l) => l.can_review);
  const pt = (times.data?.requests || []).filter((t) => t.can_review);

  async function decide(kind: 'leaves' | 'time-requests', id: number, decision: 'approved' | 'rejected', note?: string) {
    try {
      await api(`/api/${kind}/${id}/review`, { body: { decision, note } });
      toast(decision === 'approved' ? 'Approved' : 'Rejected');
      leaves.reload();
      times.reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  }

  if (leaves.loading && !leaves.data) return <Loading h={240} />;
  return (
    <>
      <ErrorBox error={leaves.error || times.error} />
      <Card title="Leave requests" label={`${pl.length} waiting`} flush>
        {pl.length ? (
          <table>
            <thead>
              <tr>
                <th>Employee</th>
                <th>Type</th>
                <th>Dates</th>
                <th className="r">Days</th>
                <th>Reason</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {pl.map((l) => (
                <tr key={l.id}>
                  <td>
                    <b style={{ fontWeight: 600 }}>{l.name}</b>
                    <span className="muted small" style={{ display: 'block' }}>applied {niceDateTime(l.created_at)}</span>
                  </td>
                  <td>{l.leave_type}</td>
                  <td className="nowrap">{range(l)}</td>
                  <td className="r num">{l.days}</td>
                  <td style={{ maxWidth: 280 }}>{l.reason || <span className="muted">—</span>}</td>
                  <td className="r">
                    <ReviewButtons onDecide={(d, n) => decide('leaves', l.id, d, n)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty title="No leave requests waiting" />
        )}
      </Card>
      <Card title="Offline time requests" label={`${pt.length} waiting`} flush>
        {pt.length ? (
          <table>
            <thead>
              <tr>
                <th>Employee</th>
                <th>When</th>
                <th className="r">Duration</th>
                <th>Work done</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {pt.map((t) => (
                <tr key={t.id}>
                  <td>
                    <b style={{ fontWeight: 600 }}>{t.name}</b>
                  </td>
                  <td className="nowrap num">
                    {niceDateTime(t.start_ms)} – {clock(t.end_ms)}
                  </td>
                  <td className="r num">{dur((t.end_ms - t.start_ms) / 1000)}</td>
                  <td style={{ maxWidth: 320 }}>{t.reason}</td>
                  <td className="r">
                    <ReviewButtons onDecide={(d, n) => decide('time-requests', t.id, d, n)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty title="No offline time waiting" />
        )}
      </Card>
    </>
  );
}

function LeaveTable({ rows, showName, onChanged }: { rows: Leave[]; showName?: boolean; onChanged: () => void }) {
  const { me } = useAuth();
  const toast = useToast();
  async function cancel(l: Leave) {
    if (!window.confirm('Cancel this leave request?')) return;
    try {
      await api(`/api/leaves/${l.id}/cancel`, { body: {} });
      toast('Leave cancelled');
      onChanged();
    } catch (e: any) {
      toast(e.message, true);
    }
  }
  if (!rows.length) return <Empty title="No leave requests" />;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {showName && <th>Employee</th>}
            <th>Type</th>
            <th>Dates</th>
            <th className="r">Days</th>
            <th>Reason</th>
            <th>Status</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((l) => (
            <tr key={l.id}>
              {showName && <td>{l.name}</td>}
              <td>{l.leave_type}</td>
              <td className="nowrap">{range(l)}</td>
              <td className="r num">{l.days}</td>
              <td style={{ maxWidth: 280 }}>{l.reason || <span className="muted">—</span>}</td>
              <td>
                <Pill tone={TONE[l.status]}>{l.status}</Pill>
                {l.reviewer_name && (
                  <span className="muted small" style={{ display: 'block' }}>
                    by {l.reviewer_name}
                    {l.review_note ? `: ${l.review_note}` : ''}
                  </span>
                )}
              </td>
              <td className="r">
                {(l.status === 'pending' || (me?.role === 'admin' && l.status === 'approved')) && (l.user_id === me?.id || me?.role === 'admin') && (
                  <button className="btn ghost sm" onClick={() => cancel(l)}>
                    Cancel
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MyLeave() {
  const bal = useApi<{ year: string; balance: Balance[] }>('/api/leaves/balance');
  const list = useApi<{ leaves: Leave[] }>('/api/leaves?mine=1');
  return (
    <>
      <ErrorBox error={bal.error || list.error} />
      <div className="stats">
        {(bal.data?.balance || []).map((b) => (
          <div className="stat" key={b.code}>
            <div className="lbl">
              {b.name} · {b.code}
            </div>
            <div className="v">
              {b.remaining === null ? '∞' : b.remaining}
              <small>{b.quota === null ? ' unlimited' : ` of ${b.quota} left`}</small>
            </div>
            <div className="d">
              {b.used} used{b.pending ? ` · ${b.pending} pending` : ''}
              {!b.paid ? ' · unpaid' : ''}
            </div>
          </div>
        ))}
      </div>
      <Card title="My requests" label={bal.data ? `Year ${bal.data.year}` : undefined} flush>
        {list.loading && !list.data ? <Loading /> : <LeaveTable rows={list.data?.leaves || []} onChanged={() => (list.reload(), bal.reload())} />}
      </Card>
    </>
  );
}

function AllLeave() {
  const [status, setStatus] = useParam('status', '');
  const [user, setUser] = useParam('user', '');
  const list = useApi<{ leaves: Leave[] }>(`/api/leaves${qs({ status, user_id: user })}`);
  return (
    <Card
      flush
      title="All leave"
      actions={
        <>
          <EmployeePicker value={user} onChange={setUser} />
          <select className="input" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
            <option value="">Any status</option>
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </>
      }
    >
      <ErrorBox error={list.error} />
      {list.loading && !list.data ? <Loading /> : <LeaveTable rows={list.data?.leaves || []} showName onChanged={list.reload} />}
    </Card>
  );
}

function TimeRequests() {
  const { me } = useAuth();
  const toast = useToast();
  const mgr = isManagerish(me);
  const list = useApi<{ requests: TimeReq[] }>(`/api/time-requests${mgr ? '' : '?mine=1'}`);
  async function cancel(t: TimeReq) {
    if (!window.confirm('Cancel this offline time entry?')) return;
    try {
      await api(`/api/time-requests/${t.id}/cancel`, { body: {} });
      toast('Cancelled');
      list.reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  }
  const rows = list.data?.requests || [];
  return (
    <Card flush title="Offline time" label="Work done away from the computer">
      <ErrorBox error={list.error} />
      {list.loading && !list.data ? (
        <Loading />
      ) : rows.length ? (
        <table>
          <thead>
            <tr>
              {mgr && <th>Employee</th>}
              <th>When</th>
              <th className="r">Duration</th>
              <th>Work done</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => (
              <tr key={t.id}>
                {mgr && <td>{t.name}</td>}
                <td className="nowrap num">
                  {niceDateTime(t.start_ms)} – {clock(t.end_ms)}
                </td>
                <td className="r num">{dur((t.end_ms - t.start_ms) / 1000)}</td>
                <td style={{ maxWidth: 320 }}>{t.reason}</td>
                <td>
                  <Pill tone={TONE[t.status]}>{t.status}</Pill>
                  {t.reviewer_name && <span className="muted small" style={{ display: 'block' }}>by {t.reviewer_name}{t.review_note ? `: ${t.review_note}` : ''}</span>}
                </td>
                <td className="r">
                  {(t.status === 'pending' && t.user_id === me?.id) || (me?.role === 'admin' && t.status !== 'cancelled') ? (
                    <button className="btn ghost sm" onClick={() => cancel(t)}>
                      Cancel
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty title="No offline time logged" />
      )}
    </Card>
  );
}

function Holidays() {
  const year = today().slice(0, 4);
  const { data, error, loading } = useApi<{ holidays: { date: string; name: string }[] }>(`/api/holidays?year=${year}`);
  return (
    <Card title={`Holidays ${year}`} flush>
      <ErrorBox error={error} />
      {loading && !data ? (
        <Loading />
      ) : data?.holidays.length ? (
        <table>
          <tbody>
            {data.holidays.map((h) => (
              <tr key={h.date} style={h.date < today() ? { opacity: 0.55 } : undefined}>
                <td className="nowrap" style={{ width: 200 }}>
                  {niceDate(h.date, { weekday: 'short', day: 'numeric', month: 'long' })}
                </td>
                <td>
                  <b style={{ fontWeight: 600 }}>{h.name}</b>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty title="No holidays added">Admins add them under Settings → Holidays.</Empty>
      )}
    </Card>
  );
}

function ApplyLeave({ onClose }: { onClose: () => void }) {
  const { me, settings } = useAuth();
  const toast = useToast();
  const types = settings!.leave_types;
  const [f, setF] = useState({ leave_type: types[0]?.code || '', start_date: today(), end_date: today(), half_day: false, reason: '', user_id: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ status: string }>('/api/leaves', {
        body: {
          leave_type: f.leave_type,
          start_date: f.start_date,
          end_date: f.half_day ? f.start_date : f.end_date,
          half_day: f.half_day,
          reason: f.reason || undefined,
          user_id: f.user_id ? Number(f.user_id) : undefined,
        },
      });
      toast(r.status === 'approved' ? 'Leave recorded' : 'Leave request sent for approval');
      onClose();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Apply for leave"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" onClick={save} disabled={busy || !f.leave_type}>
            {busy ? 'Sending…' : me?.role === 'admin' ? 'Save leave' : 'Send request'}
          </button>
        </>
      }
    >
      <div style={{ display: 'grid', gap: 14 }}>
        {me?.role === 'admin' && (
          <label className="field">
            Employee <span className="hint">Admins can record leave for anyone; it is approved straight away.</span>
            <EmployeePicker value={f.user_id} onChange={(v) => setF({ ...f, user_id: v })} label="Myself" />
          </label>
        )}
        <label className="field">
          Leave type
          <select className="input" value={f.leave_type} onChange={(e) => setF({ ...f, leave_type: e.target.value })}>
            {types.map((t) => (
              <option key={t.code} value={t.code}>
                {t.name} ({t.code})
              </option>
            ))}
          </select>
        </label>
        <div className="form-grid">
          <label className="field">
            {f.half_day ? 'Date' : 'From'}
            <input className="input" type="date" value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value, end_date: e.target.value > f.end_date ? e.target.value : f.end_date })} />
          </label>
          {!f.half_day && (
            <label className="field">
              To
              <input className="input" type="date" min={f.start_date} value={f.end_date} onChange={(e) => setF({ ...f, end_date: e.target.value })} />
            </label>
          )}
        </div>
        <label className="check">
          <input type="checkbox" checked={f.half_day} onChange={(e) => setF({ ...f, half_day: e.target.checked })} />
          Half day
        </label>
        <label className="field">
          Reason
          <textarea className="input" rows={3} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
        </label>
        <p className="muted small" style={{ margin: 0 }}>Weekly offs and holidays inside the range are not counted.</p>
        <ErrorBox error={err} />
      </div>
    </Modal>
  );
}
