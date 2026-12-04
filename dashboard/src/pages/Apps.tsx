import { useMemo, useState } from 'react';
import { api, qs, type AppRow, type Category } from '../api';
import { isManagerish, useAuth } from '../auth';
import { Page } from '../components/Layout';
import { Card, CsvButton, Empty, EmployeePicker, ErrorBox, Loading, RangePicker, TeamPicker, useToast } from '../components/ui';
import { ProductivityBar } from '../components/charts';
import { useApi, useParam } from '../hooks';
import { addDays, appLabel, dur, today } from '../format';

const CAT: Record<Category, { label: string; color: string }> = {
  productive: { label: 'Productive', color: 'var(--prod-productive)' },
  neutral: { label: 'Neutral', color: 'var(--prod-neutral)' },
  unproductive: { label: 'Unproductive', color: 'var(--prod-unproductive)' },
};

export function Apps() {
  const { me } = useAuth();
  const mgr = isManagerish(me);
  const toast = useToast();
  const [from, setFrom] = useParam('from', addDays(today(), -6));
  const [to, setTo] = useParam('to', today());
  const [team, setTeam] = useParam('team', '');
  const [user, setUser] = useParam('user', '');
  const [kind, setKind] = useState<'all' | 'app' | 'website'>('all');
  const [cat, setCat] = useState<'all' | Category>('all');
  const [q, setQ] = useState('');
  const query = qs({ from, to, team_id: team, user_id: user });
  const { data, error, loading, setData, reload } = useApi<{ rows: AppRow[] }>(`/api/reports/apps${query}`);

  const totals = useMemo(() => {
    const t = { productive: 0, neutral: 0, unproductive: 0 };
    for (const r of data?.rows || []) {
      if (r.split) for (const c of Object.keys(t) as Category[]) t[c] += r.split[c];
      else t[r.category] += r.seconds;
    }
    return t;
  }, [data]);
  const total = totals.productive + totals.neutral + totals.unproductive;
  const rows = (data?.rows || []).filter(
    (r) => (kind === 'all' || r.kind === kind) && (cat === 'all' || r.category === cat) && (!q || `${r.name} ${r.sample_title || ''}`.toLowerCase().includes(q.toLowerCase())),
  );
  const max = Math.max(1, ...rows.map((r) => r.seconds));

  async function recategorize(r: AppRow, category: Category) {
    const prev = data;
    // Optimistic: every row that shares this app/domain changes together.
    setData((d) => (d ? { rows: d.rows.map((x) => (x.key === r.key ? { ...x, category, mixed: false, split: { productive: 0, neutral: 0, unproductive: 0, [category]: x.seconds } } : x)) } : d));
    try {
      await api('/api/rules', { body: { match_type: r.kind === 'website' ? 'domain' : 'app', pattern: r.kind === 'website' ? r.domain || r.name : r.app || r.name, category } });
      toast(`${r.kind === 'website' ? r.name : appLabel(r.name)} is now ${CAT[category].label.toLowerCase()}, for past and future reports`);
      reload(); // team-specific rules still win for their teams, so fetch the true split

    } catch (e: any) {
      setData(prev);
      toast(e.message, true);
    }
  }

  return (
    <Page
      title="Apps & websites"
      sub="Time spent in the foreground, per application and website. Productivity categories apply to past data too."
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
          {mgr && <TeamPicker value={team} onChange={setTeam} />}
          {mgr && <EmployeePicker value={user} onChange={setUser} />}
          <CsvButton href={`/api/reports/apps${query}${query ? '&' : '?'}format=csv`} />
        </>
      }
    >
      <ErrorBox error={error} />
      {loading && !data ? (
        <Loading h={400} />
      ) : (
        <>
          <Card title="Productivity split" label={`${dur(total)} in apps & websites`}>
            {total > 0 ? <ProductivityBar {...totals} /> : <Empty title="No activity in this range" />}
          </Card>
          <Card
            flush
            title="Breakdown"
            actions={
              <>
                <input className="input" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search apps" />
                <div className="seg" role="group" aria-label="Type">
                  {(['all', 'app', 'website'] as const).map((k) => (
                    <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
                      {k === 'all' ? 'All' : k === 'app' ? 'Apps' : 'Websites'}
                    </button>
                  ))}
                </div>
                <select className="input" value={cat} onChange={(e) => setCat(e.target.value as any)} aria-label="Category">
                  <option value="all">All categories</option>
                  <option value="productive">Productive</option>
                  <option value="neutral">Neutral</option>
                  <option value="unproductive">Unproductive</option>
                </select>
              </>
            }
          >
            {rows.length ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Type</th>
                      <th>Category</th>
                      <th className="r">Time</th>
                      <th style={{ width: '24%' }}></th>
                      {mgr && <th className="r">People</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.key}>
                        <td>
                          <b style={{ fontWeight: 600 }}>{r.kind === 'website' ? r.name : appLabel(r.name)}</b>
                          {r.sample_title && <span className="muted small ellipsis" style={{ display: 'block', maxWidth: 380 }}>{r.sample_title}</span>}
                        </td>
                        <td className="muted">{r.kind === 'website' ? `Website · ${appLabel(r.app)}` : 'App'}</td>
                        <td>
                          {r.mixed && r.split && (
                            <span className="small muted" style={{ display: 'block', marginBottom: 4 }} title="A team-specific rule applies to some people">
                              Varies by team · {(['productive', 'neutral', 'unproductive'] as const).filter((c) => r.split![c] > 0).map((c) => `${CAT[c].label} ${dur(r.split![c])}`).join(' · ')}
                            </span>
                          )}
                          {me?.role === 'admin' ? (
                            <select className="input" value={r.category} onChange={(e) => recategorize(r, e.target.value as Category)} aria-label={`Category for ${r.name}`} style={{ padding: '5px 8px' }}>
                              <option value="productive">Productive</option>
                              <option value="neutral">Neutral</option>
                              <option value="unproductive">Unproductive</option>
                            </select>
                          ) : (
                            <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                              <i style={{ width: 8, height: 8, borderRadius: 2, background: CAT[r.category].color }} />
                              {CAT[r.category].label}
                            </span>
                          )}
                        </td>
                        <td className="r num nowrap">{dur(r.seconds)}</td>
                        <td>
                          <span className="meter" style={{ display: 'block' }}>
                            <i style={{ width: `${(r.seconds / max) * 100}%`, background: CAT[r.category].color }} />
                          </span>
                        </td>
                        {mgr && <td className="r num">{r.users}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title="Nothing to show">No apps or websites match these filters.</Empty>
            )}
          </Card>
        </>
      )}
    </Page>
  );
}
