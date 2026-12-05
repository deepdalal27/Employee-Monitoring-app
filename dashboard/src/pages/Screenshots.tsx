import { useEffect, useMemo, useState } from 'react';
import { api, qs, type Screenshot } from '../api';
import { isManagerish, useAuth } from '../auth';
import { Page } from '../components/Layout';
import { Card, DateNav, Empty, EmployeePicker, ErrorBox, Loading, Modal, Person, TeamPicker, useToast } from '../components/ui';
import { useApi, useParam } from '../hooks';
import { appLabel, clock, clockSec, hourLabel, orgHour, today } from '../format';
import { Icon } from '../components/icons';

/** Screens captured together share `taken_at`; show them as one capture. */
type Capture = { key: string; taken_at: number; user_id?: number; name?: string; shots: Screenshot[] };

function group(shots: Screenshot[]): Capture[] {
  const map = new Map<string, Capture>();
  for (const s of shots) {
    const key = `${s.user_id ?? ''}:${s.taken_at}`;
    let c = map.get(key);
    if (!c) {
      c = { key, taken_at: s.taken_at, user_id: s.user_id, name: s.name, shots: [] };
      map.set(key, c);
    }
    c.shots.push(s);
  }
  for (const c of map.values()) c.shots.sort((a, b) => a.screen - b.screen);
  return [...map.values()].sort((a, b) => a.taken_at - b.taken_at);
}

function activityTone(p: number | null) {
  if (p === null) return 'quiet';
  return p >= 60 ? 'good' : p >= 30 ? 'warn' : 'bad';
}

export function ShotGrid({ shots, onDeleted, showNames }: { shots: Screenshot[]; onDeleted?: () => void; showNames?: boolean }) {
  const caps = useMemo(() => group(shots), [shots]);
  const [open, setOpen] = useState<number | null>(null);
  const byHour = useMemo(() => {
    const m = new Map<number, { cap: Capture; idx: number }[]>();
    caps.forEach((cap, idx) => {
      const h = orgHour(cap.taken_at);
      if (!m.has(h)) m.set(h, []);
      m.get(h)!.push({ cap, idx });
    });
    return [...m.entries()].sort((a, b) => a[0] - b[0]);
  }, [caps]);

  return (
    <>
      {byHour.map(([h, items]) => (
        <div className="hour-group" key={h}>
          <div className="lbl">
            {hourLabel(h)} – {hourLabel((h + 1) % 24)} · {items.length} capture{items.length === 1 ? '' : 's'}
          </div>
          <div className="shots">
            {items.map(({ cap, idx }) => {
              const s = cap.shots[0];
              return (
                <button key={cap.key} className="shot" onClick={() => setOpen(idx)} aria-label={`Screenshot at ${clock(cap.taken_at)}`}>
                  <img src={`/api/screenshots/${s.id}/thumb`} alt="" loading="lazy" />
                  <div className="meta">
                    <div className="top">
                      <b className="num">{clock(cap.taken_at)}</b>
                      <span className={`pill ${activityTone(s.activity_pct)}`}>{s.activity_pct === null ? 'idle' : `${s.activity_pct}%`}</span>
                    </div>
                    {showNames && cap.name && <span className="ellipsis" style={{ fontWeight: 600 }}>{cap.name}</span>}
                    <span className="muted ellipsis">{s.domain || appLabel(s.app)}</span>
                    {cap.shots.length > 1 && <span className="muted small">{cap.shots.length} screens</span>}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ))}
      {open !== null && caps[open] && (
        <Lightbox
          cap={caps[open]}
          index={open}
          count={caps.length}
          onNav={(d) => setOpen((i) => (i === null ? null : Math.max(0, Math.min(caps.length - 1, i + d))))}
          onClose={() => setOpen(null)}
          onDeleted={() => {
            setOpen(null);
            onDeleted?.();
          }}
        />
      )}
    </>
  );
}


function Lightbox({ cap, index, count, onNav, onClose, onDeleted }: { cap: Capture; index: number; count: number; onNav: (d: number) => void; onClose: () => void; onDeleted: () => void }) {
  const { me } = useAuth();
  const toast = useToast();
  const [screen, setScreen] = useState(0);
  const s = cap.shots[Math.min(screen, cap.shots.length - 1)];
  useEffect(() => setScreen(0), [cap.key]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') onNav(-1);
      if (e.key === 'ArrowRight') onNav(1);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onNav]);

  async function del() {
    if (!window.confirm('Delete this screenshot permanently? This is recorded in the audit log.')) return;
    try {
      for (const x of cap.shots) await api(`/api/screenshots/${x.id}`, { method: 'DELETE' });
      toast('Screenshot deleted');
      onDeleted();
    } catch (e: any) {
      toast(e.message, true);
    }
  }

  return (
    <Modal
      wide
      title={
        <span>
          {cap.name ? `${cap.name} · ` : ''}
          <span className="num">{clockSec(cap.taken_at)}</span>
        </span>
      }
      onClose={onClose}
      footer={
        <>
          {me?.role === 'admin' && (
            <button className="btn danger sm" onClick={del} style={{ marginRight: 'auto' }}>
              <Icon name="trash" /> Delete
            </button>
          )}
          <span className="muted small">
            {index + 1} of {count} · use ← → keys
          </span>
          <button className="btn secondary sm" onClick={() => onNav(-1)} disabled={index === 0} aria-label="Previous">
            <Icon name="left" />
          </button>
          <button className="btn secondary sm" onClick={() => onNav(1)} disabled={index === count - 1} aria-label="Next">
            <Icon name="right" />
          </button>
        </>
      }
    >
      <div className="lightbox">
        {cap.shots.length > 1 && (
          <div className="seg" style={{ marginBottom: 10 }}>
            {cap.shots.map((x, i) => (
              <button key={x.id} className={i === screen ? 'on' : ''} onClick={() => setScreen(i)}>
                Screen {x.screen + 1}
              </button>
            ))}
          </div>
        )}
        <a href={`/api/screenshots/${s.id}/image`} target="_blank" rel="noreferrer">
          <img src={`/api/screenshots/${s.id}/image`} alt={`Screen at ${clock(cap.taken_at)}`} />
        </a>
        <dl className="kv" style={{ marginTop: 14 }}>
          <dt>Application</dt>
          <dd>{appLabel(s.app)}</dd>
          {s.domain && (
            <>
              <dt>Website</dt>
              <dd>{s.domain}</dd>
            </>
          )}
          {s.title && (
            <>
              <dt>Window</dt>
              <dd style={{ fontWeight: 400 }}>{s.title}</dd>
            </>
          )}
          <dt>Activity</dt>
          <dd>{s.activity_pct === null ? 'Idle at capture' : `${s.activity_pct}% in the minutes before capture`}</dd>
          {!!s.blurred && (
            <>
              <dt>Privacy</dt>
              <dd>Blurred on the employee's computer</dd>
            </>
          )}
        </dl>
      </div>
    </Modal>
  );
}

export function Screenshots() {
  const { me } = useAuth();
  const mgr = isManagerish(me);
  const [date, setDate] = useParam('date', today());
  const [team, setTeam] = useParam('team', '');
  const [user, setUser] = useParam('user', '');
  const { data, error, loading, reload } = useApi<{ screenshots: Screenshot[] }>(`/api/screenshots${qs({ date, team_id: team, user_id: user })}`);

  const byUser = useMemo(() => {
    const m = new Map<number, { name: string; shots: Screenshot[] }>();
    for (const s of data?.screenshots || []) {
      if (!m.has(s.user_id!)) m.set(s.user_id!, { name: s.name!, shots: [] });
      m.get(s.user_id!)!.shots.push(s);
    }
    return [...m.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));
  }, [data]);

  return (
    <Page
      title="Screenshots"
      sub="Captured at random moments, a set number per hour. The percentage is the keyboard/mouse activity just before each capture."
      actions={
        <>
          <DateNav value={date} onChange={setDate} />
          {mgr && <TeamPicker value={team} onChange={setTeam} />}
          {mgr && <EmployeePicker value={user} onChange={setUser} />}
        </>
      }
    >
      <ErrorBox error={error} />
      {loading && !data ? (
        <Loading h={400} />
      ) : byUser.length ? (
        byUser.map(([uid, g]) => (
          <Card key={uid} title={mgr ? <Person name={g.name} sub={`${group(g.shots).length} captures`} /> : undefined}>
            <ShotGrid shots={g.shots} onDeleted={reload} />
          </Card>
        ))
      ) : (
        <Card>
          <Empty title="No screenshots on this day">Pick another date, or check that the agent is running and screenshots are on in Settings.</Empty>
        </Card>
      )}
    </Page>
  );
}
