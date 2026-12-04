import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { qs, type SummaryRow } from '../api';
import { Page } from '../components/Layout';
import { Card, CsvButton, Empty, ErrorBox, Loading, RangePicker, Stat, TeamPicker } from '../components/ui';
import { DailyBars, Legend } from '../components/charts';
import { useApi, useParam } from '../hooks';
import { addDays, DAY_NAMES, dur, minToClock, niceDate, today, weekday } from '../format';
import { ActivityMeter } from './Overview';

type Daily = { days: { date: string; worked_s: number; idle_s: number; present: number; late: number; activity_pct: number | null }[] };
type SortKey = 'name' | 'worked_s' | 'idle_s' | 'activity_pct' | 'productivity_pct' | 'present_days' | 'late_days' | 'avg_first_in_min';

export function Reports() {
  const [from, setFrom] = useParam('from', addDays(today(), -29));
  const [to, setTo] = useParam('to', today());
  const [team, setTeam] = useParam('team', '');
  const [sort, setSort] = useState<{ k: SortKey; desc: boolean }>({ k: 'worked_s', desc: true });
  const query = qs({ from, to, team_id: team });
  const summary = useApi<{ rows: SummaryRow[] }>(`/api/reports/summary${query}`);
  const daily = useApi<Daily>(`/api/reports/daily${query}`);

  const rows = useMemo(() => {
    const r = [...(summary.data?.rows || [])];
    r.sort((a, b) => {
      const av = a[sort.k] ?? -1;
      const bv = b[sort.k] ?? -1;
      const c = typeof av === 'string' ? av.localeCompare(bv as string) : (av as number) - (bv as number);
      return sort.desc ? -c : c;
    });
    return r;
  }, [summary.data, sort]);

  const tot = useMemo(() => {
    const t = { worked: 0, idle: 0, manual: 0, input: 0, active: 0, productive: 0, apps: 0, present: 0, late: 0 };
    for (const r of summary.data?.rows || []) {
      t.worked += r.worked_s;
      t.idle += r.idle_s;
      t.manual += r.manual_s;
      t.input += r.input_s;
      t.active += r.worked_s - r.manual_s;
      t.productive += r.productive_s;
      t.apps += r.productive_s + r.neutral_s + r.unproductive_s;
      t.present += r.present_days + r.half_days * 0.5;
      t.late += r.late_days;
    }
    return t;
  }, [summary.data]);

  const head = (k: SortKey, label: string, right = true) => (
    <th className={right ? 'r' : ''}>
      <button
        onClick={() => setSort((s) => ({ k, desc: s.k === k ? !s.desc : k !== 'name' && k !== 'avg_first_in_min' }))}
        style={{ all: 'unset', cursor: 'pointer' }}
        aria-label={`Sort by ${label}`}
      >
        {label}
        {sort.k === k ? (sort.desc ? ' ↓' : ' ↑') : ''}
      </button>
    </th>
  );

  const days = (daily.data?.days || []).map((d) => ({ ...d, label: daily.data!.days.length > 14 ? String(Number(d.date.slice(8))) : `${DAY_NAMES[weekday(d.date)]} ${Number(d.date.slice(8))}` }));

  return (
    <Page
      title="Reports"
      sub={`${niceDate(from, { day: 'numeric', month: 'short', year: 'numeric' })} – ${niceDate(to, { day: 'numeric', month: 'short', year: 'numeric' })}`}
      actions={
        <>
          <RangePicker
            from={from}
            to={to}
            onChange={(f, t) => {
              setFrom(f);
              setTo(t);
            }}
          />
          <TeamPicker value={team} onChange={setTeam} />
        </>
      }
    >
      <ErrorBox error={summary.error || daily.error} />
      {summary.loading && !summary.data ? (
        <Loading h={420} />
      ) : (
        <>
          <div className="stats">
            <Stat label="Total worked" value={dur(tot.worked)} detail={tot.manual ? `${dur(tot.manual)} offline time` : undefined} />
            <Stat label="Total idle" value={dur(tot.idle)} />
            <Stat label="Activity" value={tot.active ? Math.round((tot.input / tot.active) * 100) : '—'} unit={tot.active ? '%' : undefined} />
            <Stat label="Productivity" value={tot.apps ? Math.round((tot.productive / tot.apps) * 100) : '—'} unit={tot.apps ? '%' : undefined} detail={`${dur(tot.productive)} productive`} />
            <Stat label="Present days" value={tot.present} detail={`${tot.late} late arrivals`} />
          </div>

          <Card title="Worked hours per day" label="Whole team" actions={<Legend items={[{ label: 'Worked', color: 'var(--series-working)' }, { label: 'Idle', color: 'var(--series-idle)' }]} />}>
            {days.some((d) => d.worked_s + d.idle_s > 0) ? <DailyBars days={days} /> : <Empty title="No tracked time in this range" />}
          </Card>

          <Card
            flush
            title="Employee summary"
            actions={
              <>
                <CsvButton href={`/api/reports/summary${query}&format=csv`} />
              </>
            }
          >
            {rows.length ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      {head('name', 'Employee', false)}
                      {head('present_days', 'Present')}
                      <th className="r">Absent</th>
                      <th className="r">Leave</th>
                      {head('late_days', 'Late')}
                      {head('avg_first_in_min', 'Avg in')}
                      <th className="r">Avg out</th>
                      {head('worked_s', 'Worked')}
                      {head('idle_s', 'Idle')}
                      {head('activity_pct', 'Activity', false)}
                      {head('productivity_pct', 'Productive')}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.user_id}>
                        <td>
                          <Link to={`/employees/${r.user_id}`}>
                            <b style={{ fontWeight: 600 }}>{r.name}</b>
                          </Link>
                          <span className="muted small" style={{ display: 'block' }}>{[r.employee_code, r.team_name].filter(Boolean).join(' · ')}</span>
                        </td>
                        <td className="r num">
                          {r.present_days}
                          {r.half_days ? <span className="muted"> · {r.half_days} half</span> : null}
                        </td>
                        <td className="r num">{r.absent_days}</td>
                        <td className="r num">{r.leave_days}</td>
                        <td className="r num">{r.late_days}</td>
                        <td className="r num nowrap">{minToClock(r.avg_first_in_min)}</td>
                        <td className="r num nowrap">{minToClock(r.avg_last_out_min)}</td>
                        <td className="r num nowrap">
                          <b>{dur(r.worked_s)}</b>
                        </td>
                        <td className="r num nowrap muted">{dur(r.idle_s)}</td>
                        <td>
                          <ActivityMeter pct={r.activity_pct} />
                        </td>
                        <td className="r num">{r.productivity_pct === null ? '—' : `${r.productivity_pct}%`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title="No employees in this view" />
            )}
          </Card>

          <Card title="More exports" label="CSV, opens in Excel">
            <div className="filters">
              <a className="btn secondary sm" href={`/api/attendance${query}&format=csv`} download>
                Attendance register
              </a>
              <a className="btn secondary sm" href={`/api/timesheets${query}&format=csv`} download>
                Timesheet
              </a>
              <a className="btn secondary sm" href={`/api/reports/apps${query}&format=csv`} download>
                Apps &amp; websites
              </a>
            </div>
            <p className="muted small" style={{ marginBottom: 0 }}>
              Attendance and timesheet exports cover at most 400 days per file.
            </p>
          </Card>
        </>
      )}
    </Page>
  );
}
