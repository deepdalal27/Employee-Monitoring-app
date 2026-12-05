import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Role, type Team, type User } from '../api';
import { useAuth } from '../auth';
import { Page } from '../components/Layout';
import { Card, Empty, ErrorBox, LastSeen, Loading, Modal, Person, Pill, PresencePill, useToast } from '../components/ui';
import { useApi, useParam } from '../hooks';
import { ago, niceDateTime } from '../format';
import { Icon } from '../components/icons';

type Device = { id: string; hostname: string; os: string; os_version: string | null; agent_version: string | null; created_at: number; last_seen_at: number | null; clock_offset_ms: number | null; user_id: number; user_name: string };

export function People() {
  const [tab, setTab] = useParam('tab', 'employees');
  return (
    <Page title="Employees & teams" sub="Add people, set their role and team, and manage the computers running the agent.">
      <div className="tabs" role="tablist">
        {[
          ['employees', 'Employees'],
          ['teams', 'Teams'],
          ['devices', 'Devices'],
        ].map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'employees' && <Employees />}
      {tab === 'teams' && <Teams />}
      {tab === 'devices' && <Devices />}
    </Page>
  );
}

const ROLE_LABEL: Record<Role, string> = { admin: 'Admin', manager: 'Manager', employee: 'Employee' };

function Employees() {
  const [showDisabled, setShowDisabled] = useState(false);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<User | 'new' | null>(null);
  const { data, error, loading, reload } = useApi<{ users: User[] }>(`/api/users${showDisabled ? '?include_disabled=1' : ''}`);
  const rows = (data?.users || []).filter((u) => !q || `${u.name} ${u.email} ${u.employee_code || ''} ${u.team_name || ''}`.toLowerCase().includes(q.toLowerCase()));

  return (
    <Card
      flush
      title={`${data?.users.filter((u) => u.status !== 'disabled').length ?? '…'} active employees`}
      actions={
        <>
          <input className="input" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search employees" />
          <label className="check" style={{ alignItems: 'center' }}>
            <input type="checkbox" checked={showDisabled} onChange={(e) => setShowDisabled(e.target.checked)} />
            Show disabled
          </label>
          <button className="btn sm" onClick={() => setEdit('new')}>
            <Icon name="plus" /> Add employee
          </button>
        </>
      }
    >
      <ErrorBox error={error} />
      {loading && !data ? (
        <Loading />
      ) : rows.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Employee</th>
                <th>Code</th>
                <th>Team</th>
                <th>Role</th>
                <th>Agent</th>
                <th>Last sign-in</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <tr key={u.id} style={u.status === 'disabled' ? { opacity: 0.55 } : undefined}>
                  <td>
                    <Link to={`/employees/${u.id}`} style={{ color: 'inherit' }}>
                      <Person name={u.name} sub={u.email} presence={u.presence?.state} />
                    </Link>
                  </td>
                  <td className="num">{u.employee_code || <span className="muted">—</span>}</td>
                  <td>{u.team_name || <span className="muted">No team</span>}</td>
                  <td>
                    <Pill tone={u.role === 'admin' ? 'info' : 'quiet'}>{ROLE_LABEL[u.role]}</Pill>
                    {u.status === 'disabled' && <Pill tone="bad">Disabled</Pill>}
                    {u.tracking_enabled === false && <Pill tone="warn">Not tracked</Pill>}
                  </td>
                  <td>
                    {u.devices ? (
                      <>
                        <PresencePill p={u.presence} />
                        <span style={{ display: 'block' }}>
                          <LastSeen ms={u.presence?.last_seen} />
                        </span>
                      </>
                    ) : (
                      <span className="muted small">Not installed</span>
                    )}
                  </td>
                  <td className="muted small">{u.last_login_at ? ago(u.last_login_at) : 'never'}</td>
                  <td className="r">
                    <button className="btn ghost sm" onClick={() => setEdit(u)} aria-label={`Edit ${u.name}`}>
                      <Icon name="edit" /> Edit
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title={q ? 'Nobody matches' : 'No employees yet'}>{!q && 'Add your first employee, then install the agent on their computer.'}</Empty>
      )}
      {edit && <EmployeeModal user={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={reload} />}
    </Card>
  );
}

function EmployeeModal({ user, onClose, onSaved }: { user: User | null; onClose: () => void; onSaved: () => void }) {
  const { me } = useAuth();
  const toast = useToast();
  const teams = useApi<{ teams: Team[] }>('/api/teams');
  const [f, setF] = useState({
    name: user?.name || '',
    email: user?.email || '',
    role: (user?.role || 'employee') as Role,
    team_id: user?.team_id ? String(user.team_id) : '',
    employee_code: user?.employee_code || '',
    designation: user?.designation || '',
    phone: user?.phone || '',
    joined_on: user?.joined_on || '',
    password: '',
    managed_team_ids: user?.managed_team_ids || [],
    tracking_enabled: user?.tracking_enabled !== false,
  });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const self = user?.id === me?.id;

  async function save() {
    setBusy(true);
    setErr(null);
    const body: Record<string, unknown> = {
      name: f.name,
      email: f.email,
      role: f.role,
      team_id: f.team_id ? Number(f.team_id) : null,
      employee_code: f.employee_code,
      designation: f.designation,
      phone: f.phone,
      joined_on: f.joined_on,
      managed_team_ids: f.role === 'manager' ? f.managed_team_ids : [],
      tracking_enabled: f.tracking_enabled,
    };
    if (f.password) body.password = f.password;
    try {
      if (user) await api(`/api/users/${user.id}`, { method: 'PATCH', body });
      else await api('/api/users', { body });
      toast(user ? 'Saved' : `${f.name} added. Share their email and password so they can sign in to the agent.`);
      onSaved();
      onClose();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(status: 'active' | 'disabled') {
    if (status === 'disabled' && !window.confirm(`Disable ${user!.name}? They are signed out everywhere, their computers stop tracking, and their data is kept.`)) return;
    try {
      await api(`/api/users/${user!.id}`, { method: 'PATCH', body: { status } });
      toast(status === 'disabled' ? 'Employee disabled' : 'Employee re-enabled');
      onSaved();
      onClose();
    } catch (e: any) {
      setErr(e.message);
    }
  }

  async function erase() {
    const typed = window.prompt(
      `Permanently delete ${user!.name} and all of their data: time, attendance, leave, apps and screenshots? This cannot be undone.\n\nType their name to confirm.`,
    );
    if (typed === null) return;
    if (typed.trim() !== user!.name) return setErr('The name did not match, so nothing was deleted.');
    try {
      await api(`/api/users/${user!.id}`, { method: 'DELETE' });
      toast(`${user!.name} and their data were deleted`);
      onSaved();
      onClose();
    } catch (e: any) {
      setErr(e.message);
    }
  }

  return (
    <Modal
      wide
      title={user ? `Edit ${user.name}` : 'Add employee'}
      onClose={onClose}
      footer={
        <>
          {user && !self && (
            <span className="filters" style={{ marginRight: 'auto', gap: 8 }}>
              <button className={`btn ${user.status === 'disabled' ? 'secondary' : 'danger'} sm`} onClick={() => setStatus(user.status === 'disabled' ? 'active' : 'disabled')}>
                {user.status === 'disabled' ? 'Re-enable' : 'Disable employee'}
              </button>
              {user.status === 'disabled' && (
                <button className="btn danger sm" onClick={erase} title="Erase this person and all of their data">
                  Delete permanently
                </button>
              )}
            </span>
          )}
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" onClick={save} disabled={busy || !f.name || !f.email || (!user && f.password.length < 8)}>
            {busy ? 'Saving…' : user ? 'Save changes' : 'Add employee'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label className="field">
          Full name
          <input className="input" value={f.name} onChange={set('name')} autoFocus />
        </label>
        <label className="field">
          Work email <span className="hint">Used to sign in to the dashboard and the agent.</span>
          <input className="input" type="email" value={f.email} onChange={set('email')} />
        </label>
        <label className="field">
          Employee code
          <input className="input" value={f.employee_code} onChange={set('employee_code')} placeholder="FD-014" />
        </label>
        <label className="field">
          Designation
          <input className="input" value={f.designation} onChange={set('designation')} placeholder="Relationship Manager" />
        </label>
        <label className="field">
          Team
          <select className="input" value={f.team_id} onChange={set('team_id')}>
            <option value="">No team</option>
            {teams.data?.teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Role
          <select className="input" value={f.role} onChange={set('role')} disabled={self}>
            <option value="employee">Employee: sees only their own data</option>
            <option value="manager">Manager: sees the teams they manage</option>
            <option value="admin">Admin: sees and manages everything</option>
          </select>
        </label>
        <label className="field">
          Phone
          <input className="input" value={f.phone} onChange={set('phone')} />
        </label>
        <label className="field">
          Joined on <span className="hint">Days before this are not marked absent.</span>
          <input className="input" type="date" value={f.joined_on} onChange={set('joined_on')} />
        </label>
        <label className="field">
          {user ? 'Reset password' : 'Password'} <span className="hint">{user ? 'Leave empty to keep the current one. Resetting signs them out.' : 'At least 8 characters with letters and numbers.'}</span>
          <input className="input" type="text" autoComplete="new-password" value={f.password} onChange={set('password')} />
        </label>
      </div>
      {f.role === 'manager' && (
        <div style={{ marginTop: 16 }}>
          <div className="lbl" style={{ marginBottom: 8 }}>Teams this manager oversees</div>
          <div className="filters">
            {teams.data?.teams.length ? (
              teams.data.teams.map((t) => (
                <label key={t.id} className="check">
                  <input
                    type="checkbox"
                    checked={f.managed_team_ids.includes(t.id)}
                    onChange={(e) => setF({ ...f, managed_team_ids: e.target.checked ? [...f.managed_team_ids, t.id] : f.managed_team_ids.filter((x) => x !== t.id) })}
                  />
                  {t.name}
                </label>
              ))
            ) : (
              <span className="muted small">Create teams first, under the Teams tab.</span>
            )}
          </div>
        </div>
      )}
      <label className="check" style={{ marginTop: 16 }}>
        <input type="checkbox" checked={f.tracking_enabled} onChange={(e) => setF({ ...f, tracking_enabled: e.target.checked })} />
        <span>
          Track this person's computer
          <span className="muted small" style={{ display: 'block', fontWeight: 400 }}>Turn off for people who use the dashboard only, such as the owner or HR.</span>
        </span>
      </label>
      <ErrorBox error={err} />
    </Modal>
  );
}

function Teams() {
  const toast = useToast();
  const { data, error, loading, reload } = useApi<{ teams: Team[] }>('/api/teams');
  const [name, setName] = useState('');
  async function add() {
    try {
      await api('/api/teams', { body: { name } });
      setName('');
      toast('Team created');
      reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  }
  async function rename(t: Team) {
    const n = window.prompt('Team name', t.name);
    if (!n || n === t.name) return;
    try {
      await api(`/api/teams/${t.id}`, { method: 'PATCH', body: { name: n } });
      reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  }
  async function del(t: Team) {
    if (!window.confirm(`Delete team "${t.name}"? Its ${t.members} member(s) stay, with no team.`)) return;
    try {
      await api(`/api/teams/${t.id}`, { method: 'DELETE' });
      reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  }
  return (
    <Card
      flush
      title="Teams"
      actions={
        <form
          className="filters"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) add();
          }}
        >
          <input className="input" placeholder="New team name" value={name} onChange={(e) => setName(e.target.value)} aria-label="New team name" />
          <button className="btn sm" disabled={!name.trim()}>
            <Icon name="plus" /> Add team
          </button>
        </form>
      }
    >
      <ErrorBox error={error} />
      {loading && !data ? (
        <Loading />
      ) : data?.teams.length ? (
        <table>
          <thead>
            <tr>
              <th>Team</th>
              <th className="r">Members</th>
              <th>Managers</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.teams.map((t) => (
              <tr key={t.id}>
                <td>
                  <b style={{ fontWeight: 600 }}>{t.name}</b>
                </td>
                <td className="r num">{t.members}</td>
                <td>{t.managers || <span className="muted">None. Set one by editing an employee with the Manager role.</span>}</td>
                <td className="r nowrap">
                  <button className="btn ghost sm" onClick={() => rename(t)}>
                    Rename
                  </button>
                  <button className="btn ghost sm" onClick={() => del(t)} aria-label={`Delete ${t.name}`}>
                    <Icon name="trash" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty title="No teams yet">Teams group people for reports and decide what managers can see.</Empty>
      )}
    </Card>
  );
}

function Devices() {
  const toast = useToast();
  const { data, error, loading, reload } = useApi<{ devices: Device[] }>('/api/devices');
  async function revoke(d: Device) {
    if (!window.confirm(`Sign out the agent on ${d.hostname}? It stops sending data until someone signs in again.`)) return;
    try {
      await api(`/api/devices/${d.id}`, { method: 'DELETE' });
      toast('Device signed out');
      reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  }
  return (
    <Card flush title="Computers running the agent">
      <ErrorBox error={error} />
      {loading && !data ? (
        <Loading />
      ) : data?.devices.length ? (
        <table>
          <thead>
            <tr>
              <th>Computer</th>
              <th>Employee</th>
              <th>System</th>
              <th>Agent</th>
              <th>Clock</th>
              <th>Last seen</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.devices.map((d) => {
              // offset = server clock − computer clock, so positive means the computer is behind.
              const skew = d.clock_offset_ms ? Math.round(d.clock_offset_ms / 1000) : 0;
              return (
                <tr key={d.id}>
                  <td>
                    <b style={{ fontWeight: 600 }}>{d.hostname}</b>
                    <span className="muted small" style={{ display: 'block' }}>added {niceDateTime(d.created_at)}</span>
                  </td>
                  <td>{d.user_name}</td>
                  <td>
                    {d.os} {d.os_version || ''}
                  </td>
                  <td className="num">{d.agent_version || '—'}</td>
                  <td>{Math.abs(skew) > 30 ? <Pill tone="warn">{skew > 0 ? `${skew}s slow` : `${-skew}s fast`}, corrected</Pill> : <span className="muted small">In sync</span>}</td>
                  <td className="muted small">{ago(d.last_seen_at)}</td>
                  <td className="r">
                    <button className="btn ghost sm" onClick={() => revoke(d)}>
                      Sign out
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <Empty title="No computers yet">
          <Link to="/install">Install the agent</Link> on an employee's computer and sign in with their work email.
        </Empty>
      )}
    </Card>
  );
}
