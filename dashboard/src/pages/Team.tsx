import { useState } from 'react';
import { Link } from 'react-router-dom';
import { qs } from '../api';
import { Page } from '../components/Layout';
import { Card, Empty, ErrorBox, Loading, Person, PresencePill, StatusPill, TeamPicker } from '../components/ui';
import { useApi, useParam } from '../hooks';
import { ago, appLabel, clock, dur } from '../format';
import type { OverviewData } from './Overview';
import { ActivityMeter } from './Overview';

const ORDER = { working: 0, idle: 1, paused: 2, stopped: 3, offline: 4 } as const;

/** Live board: who is working on what, right now. */
export function TeamPage() {
  const [team, setTeam] = useParam('team', '');
  const [q, setQ] = useState('');
  const [state, setState] = useState<'all' | 'online' | 'offline'>('all');
  const { data, error, loading } = useApi<OverviewData>(`/api/dashboard/overview${qs({ team_id: team })}`, { poll: 15000 });

  const rows = (data?.live || [])
    .filter((l) => !q || l.name.toLowerCase().includes(q.toLowerCase()))
    .filter((l) => {
      const on = l.presence.state === 'working' || l.presence.state === 'idle';
      return state === 'all' || (state === 'online' ? on : !on);
    })
    .sort((a, b) => ORDER[a.presence.state] - ORDER[b.presence.state] || a.name.localeCompare(b.name));

  const counts = { working: 0, idle: 0, other: 0 };
  for (const l of data?.live || []) {
    if (l.presence.state === 'working') counts.working++;
    else if (l.presence.state === 'idle') counts.idle++;
    else counts.other++;
  }

  return (
    <Page
      title="Team"
      sub={`${counts.working} working · ${counts.idle} idle · ${counts.other} not tracking. Refreshes every 15 seconds.`}
      actions={
        <>
          <input className="input" placeholder="Search name…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search employees" />
          <div className="seg" role="group" aria-label="Filter by state">
            {(['all', 'online', 'offline'] as const).map((s) => (
              <button key={s} className={state === s ? 'on' : ''} onClick={() => setState(s)}>
                {s === 'all' ? 'All' : s === 'online' ? 'Online' : 'Offline'}
              </button>
            ))}
          </div>
          <TeamPicker value={team} onChange={setTeam} />
        </>
      }
    >
      <ErrorBox error={error} />
      {loading && !data ? (
        <Loading h={360} />
      ) : rows.length ? (
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))' }}>
          {rows.map((l) => {
            const p = l.presence;
            const on = p.state === 'working' || p.state === 'idle';
            return (
              <Link key={l.user_id} to={`/employees/${l.user_id}`} style={{ color: 'inherit', textDecoration: 'none' }}>
                <Card className="live-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'flex-start' }}>
                    <Person name={l.name} sub={l.designation || l.team_name || ''} presence={p.state} />
                    <PresencePill p={p} />
                  </div>
                  <div style={{ margin: '14px 0', minHeight: 40 }}>
                    {on && p.app ? (
                      <>
                        <div className="lbl" style={{ marginBottom: 3 }}>{p.state === 'idle' ? 'Last used' : 'Using now'}</div>
                        <b className="ellipsis" style={{ display: 'block' }}>{p.domain || appLabel(p.app)}</b>
                        {p.title && <span className="muted small ellipsis" style={{ display: 'block' }}>{p.title}</span>}
                      </>
                    ) : (
                      <span className="muted small">{p.last_seen ? `Last seen ${ago(p.last_seen)}` : 'Agent not connected yet'}</span>
                    )}
                  </div>
                  <dl className="kv">
                    <dt>Attendance</dt>
                    <dd>
                      <StatusPill status={l.status} late={l.late} />
                    </dd>
                    <dt>First in</dt>
                    <dd className="num">{clock(l.first_in)}</dd>
                    <dt>Worked today</dt>
                    <dd className="num">
                      {dur(l.worked_s, { zero: '—' })} <span className="muted" style={{ fontWeight: 400 }}>· {dur(l.idle_s)} idle</span>
                    </dd>
                    <dt>Activity</dt>
                    <dd>
                      <ActivityMeter pct={l.activity_pct} />
                    </dd>
                  </dl>
                </Card>
              </Link>
            );
          })}
        </div>
      ) : (
        <Card>
          <Empty title={data?.live.length ? 'Nobody matches' : 'No employees yet'}>{data?.live.length ? 'Try a different filter.' : 'Add employees from Employees & teams.'}</Empty>
        </Card>
      )}
    </Page>
  );
}
