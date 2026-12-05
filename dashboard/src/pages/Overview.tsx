import { Link, useNavigate } from 'react-router-dom';
import { qs, type AppRow, type AttendanceStatus, type HourBucket, type Presence } from '../api';
import { Page } from '../components/Layout';
import { Card, DateNav, Empty, ErrorBox, Loading, Person, PresencePill, Stat, StatusPill, TeamPicker } from '../components/ui';
import { HourlyChart, Legend, ProductivityBar } from '../components/charts';
import { useApi, useParam } from '../hooks';
import { appLabel, clock, dur, today } from '../format';
import { Icon } from '../components/icons';

type LiveRow = {
  user_id: number;
  name: string;
  team_name: string | null;
  designation: string | null;
  presence: Presence;
  status: AttendanceStatus;
  late: boolean;
  first_in: number | null;
  last_out: number | null;
  worked_s: number;
  idle_s: number;
  activity_pct: number | null;
};
type Alert = { type: 'late' | 'low_activity' | 'idle_now' | 'not_started' | 'unproductive_site'; user_id?: number; name: string; at?: number; value?: number };
export type OverviewData = {
  date: string;
  kpis: {
    employees: number;
    online_now: number;
    present: number;
    half_day: number;
    absent: number;
    leave: number;
    holiday: number;
    weekend: number;
    upcoming: number;
    not_joined: number;
    late: number;
    worked_s: number;
    idle_s: number;
    avg_worked_s: number;
    activity_pct: number | null;
    productivity: { productive: number; neutral: number; unproductive: number };
  };
  live: LiveRow[];
  hourly: HourBucket[];
  top_apps: AppRow[];
  alerts: Alert[];
};

export function ActivityMeter({ pct }: { pct: number | null }) {
  if (pct === null) return <span className="muted">—</span>;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      <span className="meter" style={{ width: 64 }}>
        <i style={{ width: `${Math.min(100, pct)}%` }} />
      </span>
      <span className="num small">{pct}%</span>
    </span>
  );
}

function alertText(a: Alert) {
  switch (a.type) {
    case 'late':
      return `came in late at ${clock(a.at)}`;
    case 'low_activity':
      return `has low activity today (${a.value}%)`;
    case 'idle_now':
      return 'is idle right now';
    case 'not_started':
      return 'has not started work yet';
    case 'unproductive_site':
      return `used by the team for ${dur(a.value)} today`;
  }
}

export function Overview() {
  const [date, setDate] = useParam('date', today());
  const [team, setTeam] = useParam('team', '');
  const isToday = date === today();
  const { data, error, loading } = useApi<OverviewData>(`/api/dashboard/overview${qs({ date, team_id: team })}`, { poll: isToday ? 30000 : 0 });
  const nav = useNavigate();
  const k = data?.kpis;
  const present = k ? k.present + k.half_day : 0;
  const expected = k ? k.employees - k.holiday - k.weekend - k.leave - k.not_joined : 0;

  return (
    <Page
      title="Overview"
      sub={isToday ? 'Live view of today. Updates every 30 seconds.' : 'How the team worked on this day.'}
      actions={
        <>
          <DateNav value={date} onChange={setDate} />
          <TeamPicker value={team} onChange={setTeam} />
        </>
      }
    >
      <ErrorBox error={error} />
      {loading && !data ? (
        <Loading h={420} />
      ) : data && k ? (
        <>
          <div className="stats">
            <Stat label="Present" value={present} unit={expected > 0 ? `/ ${expected}` : undefined} detail={`${k.late} late · ${k.half_day} half day`} />
            {isToday && <Stat label="Online now" value={k.online_now} detail="Working or idle at the moment" />}
            <Stat label="Absent" value={k.absent} detail={`${k.leave} on leave`} />
            <Stat label="Avg. worked" value={dur(k.avg_worked_s)} detail="Per person who worked" />
            <Stat label="Team activity" value={k.activity_pct ?? '—'} unit={k.activity_pct !== null ? '%' : undefined} detail="Keyboard/mouse use while active" />
            <Stat label="Total worked" value={dur(k.worked_s)} detail={`${dur(k.idle_s)} idle`} />
          </div>

          <div className="grid g-main">
            <Card title="Activity by hour" label="Average per person" actions={<Legend items={[{ label: 'Working', color: 'var(--series-working)' }, { label: 'Idle', color: 'var(--series-idle)' }]} />}>
              <HourlyChart hours={data.hourly} team />
            </Card>
            <Card title="Needs attention" label="Alerts">
              {data.alerts.length ? (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
                  {data.alerts.slice(0, 12).map((a, i) => (
                    <li key={i} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                      <span style={{ marginTop: 2, color: a.type === 'low_activity' || a.type === 'unproductive_site' ? 'var(--bad)' : 'var(--warn)' }}>
                        <Icon name={a.type === 'late' ? 'clock' : a.type === 'unproductive_site' ? 'apps' : 'live'} />
                      </span>
                      <span>
                        {a.user_id ? <Link to={`/employees/${a.user_id}${qs({ date })}`}>{a.name}</Link> : <b>{a.type === 'unproductive_site' ? appLabel(a.name) : a.name}</b>} {alertText(a)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="All clear">Nothing unusual {isToday ? 'so far today' : 'on this day'}.</Empty>
              )}
            </Card>
          </div>

          <Card title="Team" label={isToday ? 'Right now' : 'On this day'} flush>
            {data.live.length ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Employee</th>
                      {isToday && <th>Now</th>}
                      <th>Attendance</th>
                      <th>First in</th>
                      <th>{isToday ? 'Last seen' : 'Last out'}</th>
                      <th className="r">Worked</th>
                      <th className="r">Idle</th>
                      <th>Activity</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.live.map((l) => (
                      <tr key={l.user_id} className="row-link" onClick={() => nav(`/employees/${l.user_id}${qs({ date })}`)}>
                        <td>
                          <Person name={l.name} sub={l.presence.state !== 'offline' && isToday && l.presence.app ? appLabel(l.presence.app) : l.designation || l.team_name || ''} presence={isToday ? l.presence.state : undefined} />
                        </td>
                        {isToday && (
                          <td>
                            <PresencePill p={l.presence} />
                          </td>
                        )}
                        <td>
                          <StatusPill status={l.status} late={l.late} />
                        </td>
                        <td className="num nowrap">{clock(l.first_in)}</td>
                        <td className="num nowrap">{clock(l.last_out)}</td>
                        <td className="r num nowrap">{dur(l.worked_s, { zero: '—' })}</td>
                        <td className="r num muted nowrap">{dur(l.idle_s, { zero: '—' })}</td>
                        <td>
                          <ActivityMeter pct={l.activity_pct} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title="No employees yet">
                <Link to="/people">Add your team</Link> and install the agent on their computers.
              </Empty>
            )}
          </Card>

          <Card title="Productivity" label="Apps & websites" actions={<Link to={`/apps${qs({ from: date, to: date, team })}`} className="small">See all apps &amp; websites →</Link>}>
            {k.productivity.productive + k.productivity.neutral + k.productivity.unproductive > 0 ? (
              <div className="grid g2" style={{ alignItems: 'start' }}>
                <ProductivityBar {...k.productivity} />
                <table>
                  <tbody>
                    {data.top_apps.slice(0, 6).map((a) => (
                      <tr key={a.key}>
                        <td style={{ paddingLeft: 0 }}>
                          <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                            <i style={{ width: 8, height: 8, borderRadius: 2, background: `var(--prod-${a.category})`, flex: 'none' }} title={a.category} />
                            <span className="ellipsis">{a.kind === 'website' ? a.name : appLabel(a.name)}</span>
                          </span>
                        </td>
                        <td className="r num">{dur(a.seconds)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title="No app data yet">It appears once the desktop agent sends activity.</Empty>
            )}
          </Card>
        </>
      ) : null}
    </Page>
  );
}
