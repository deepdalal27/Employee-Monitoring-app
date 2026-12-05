import { useNavigate } from 'react-router-dom';
import { qs, type AttendanceStatus } from '../api';
import { isManagerish, useAuth } from '../auth';
import { Page } from '../components/Layout';
import { Card, CsvButton, Empty, ErrorBox, Loading, TeamPicker } from '../components/ui';
import { useApi, useParam } from '../hooks';
import { addDays, DAY_NAMES, dur, niceDate, startOfWeek, today, weekday } from '../format';
import { Icon } from '../components/icons';

type Day = { worked_s: number; idle_s: number; manual_s: number; status: AttendanceStatus };
type TsData = {
  from: string;
  to: string;
  dates: string[];
  rows: { user_id: number; name: string; employee_code: string | null; team_name: string | null; days: Record<string, Day>; total_worked_s: number; total_idle_s: number }[];
};

export function Timesheets() {
  const { me, settings } = useAuth();
  const mgr = isManagerish(me);
  const nav = useNavigate();
  const [week, setWeek] = useParam('week', startOfWeek(today()));
  const [team, setTeam] = useParam('team', '');
  const from = startOfWeek(week);
  const to = addDays(from, 6);
  const query = qs({ from, to, team_id: team, user_id: mgr ? undefined : me!.id });
  const { data, error, loading } = useApi<TsData>(`/api/timesheets${query}`);
  const t = today();
  const target = (settings?.full_day_hours || 8) * 3600;

  const dayTotals = (data?.dates || []).map((d) => (data?.rows || []).reduce((a, r) => a + (r.days[d]?.worked_s || 0), 0));
  const grand = (data?.rows || []).reduce((a, r) => a + r.total_worked_s, 0);

  return (
    <Page
      title="Timesheets"
      sub={`Worked time per day (active time plus approved offline time). A full day is ${settings?.full_day_hours ?? 8} h.`}
      actions={
        <>
          <div className="filters" style={{ gap: 6 }}>
            <button className="btn secondary sm" onClick={() => setWeek(addDays(from, -7))} aria-label="Previous week">
              <Icon name="left" />
            </button>
            <b style={{ minWidth: 170, textAlign: 'center' }}>
              {niceDate(from, { day: 'numeric', month: 'short' })} – {niceDate(to, { day: 'numeric', month: 'short', year: 'numeric' })}
            </b>
            <button className="btn secondary sm" onClick={() => setWeek(addDays(from, 7))} disabled={addDays(from, 7) > t} aria-label="Next week">
              <Icon name="right" />
            </button>
          </div>
          {mgr && <TeamPicker value={team} onChange={setTeam} />}
          <CsvButton href={`/api/timesheets${query}&format=csv`} />
        </>
      }
    >
      <ErrorBox error={error} />
      {loading && !data ? (
        <Loading h={360} />
      ) : data && data.rows.length ? (
        <Card flush>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Employee</th>
                  {data.dates.map((d) => (
                    <th key={d} className="r" style={d === t ? { color: 'var(--green-ink)' } : undefined}>
                      {DAY_NAMES[weekday(d)]} {Number(d.slice(8))}
                    </th>
                  ))}
                  <th className="r">Total</th>
                  <th className="r">Idle</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.user_id}>
                    <td>
                      <b style={{ fontWeight: 600 }}>{r.name}</b>
                      <span className="muted small" style={{ display: 'block' }}>{r.employee_code || r.team_name || ''}</span>
                    </td>
                    {data.dates.map((d) => {
                      const x = r.days[d];
                      const off = x && (x.status === 'weekend' || x.status === 'holiday' || x.status === 'leave');
                      return (
                        <td
                          key={d}
                          className="r num row-link"
                          onClick={() => nav(r.user_id === me!.id ? `/me?date=${d}` : `/employees/${r.user_id}?date=${d}`)}
                          title={x ? `Worked ${dur(x.worked_s)}, idle ${dur(x.idle_s)}${x.manual_s ? `, offline ${dur(x.manual_s)}` : ''}` : ''}
                        >
                          {x && x.worked_s > 0 ? (
                            <span style={{ color: x.worked_s >= target ? 'var(--green-ink)' : undefined, fontWeight: 600 }}>{dur(x.worked_s)}</span>
                          ) : (
                            <span className="muted">{off ? (x.status === 'leave' ? 'Leave' : x.status === 'holiday' ? 'Holiday' : 'Off') : '—'}</span>
                          )}
                        </td>
                      );
                    })}
                    <td className="r num">
                      <b>{dur(r.total_worked_s)}</b>
                    </td>
                    <td className="r num muted">{dur(r.total_idle_s)}</td>
                  </tr>
                ))}
              </tbody>
              {data.rows.length > 1 && (
                <tfoot>
                  <tr>
                    <td>
                      <b>Team total</b>
                    </td>
                    {dayTotals.map((v, i) => (
                      <td key={i} className="r num">
                        {dur(v, { zero: '—' })}
                      </td>
                    ))}
                    <td className="r num">
                      <b>{dur(grand)}</b>
                    </td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </Card>
      ) : (
        <Card>
          <Empty title="No employees in this view" />
        </Card>
      )}
    </Page>
  );
}
