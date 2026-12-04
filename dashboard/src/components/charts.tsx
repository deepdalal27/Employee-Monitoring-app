import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { HourBucket } from '../api';
import { clock, dur, hourLabel, hhmmToMin } from '../chartutil';

type Tip = { x: number; y: number; body: ReactNode } | null;

function Tooltip({ tip }: { tip: Tip }) {
  if (!tip) return null;
  return (
    <div className="tip" style={{ left: tip.x, top: tip.y }}>
      {tip.body}
    </div>
  );
}

export function Legend({ items }: { items: { label: string; color: string; value?: string }[] }) {
  return (
    <div className="legend">
      {items.map((i) => (
        <span key={i.label}>
          <i style={{ background: i.color }} />
          {i.label}
          {i.value && <b style={{ color: 'var(--ink)' }}>{i.value}</b>}
        </span>
      ))}
    </div>
  );
}

/** Stacked working/idle minutes per hour of the day. */
/**
 * Working vs idle time per hour of the day. For one person the scale is 0–60 min.
 * With `team`, each bar is the average per person who worked in that hour, so the
 * same 0–60 min scale still reads as "minutes of the hour"; totals are in the tooltip.
 */
export function HourlyChart({ hours, height = 220, team = false }: { hours: HourBucket[]; height?: number; team?: boolean }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<Tip>(null);
  const [hover, setHover] = useState<number | null>(null);
  const used = hours.filter((h) => h.tracked_s > 0).map((h) => h.hour);
  const start = Math.max(0, Math.min(8, ...(used.length ? used : [8])) - 0);
  const end = Math.min(23, Math.max(20, ...(used.length ? used : [20])));
  const data = hours.slice(start, end + 1).map((h) => {
    const n = team && h.users > 1 ? h.users : 1;
    return { ...h, a: h.active_s / n, i: h.idle_s / n };
  });
  const W = 720;
  const H = height;
  const pad = { l: 40, r: 8, t: 10, b: 26 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const niceMax = 3600;
  const bw = plotW / data.length;
  const barW = Math.max(6, Math.min(34, bw * 0.62));
  const y = (s: number) => pad.t + plotH - (s / niceMax) * plotH;
  const ticks = [0, 0.5, 1].map((f) => f * niceMax);

  return (
    <div className="chart" ref={wrap} onMouseLeave={() => (setTip(null), setHover(null))}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Working and idle time by hour">
        <g className="grid">
          {ticks.map((t) => (
            <line key={t} x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} />
          ))}
        </g>
        <g className="axis">
          {ticks.map((t) => (
            <text key={t} x={pad.l - 8} y={y(t) + 3.5} textAnchor="end">
              {t === 0 ? '0' : dur(t)}
            </text>
          ))}
          {data.map((d, i) => (
            <text key={d.hour} x={pad.l + bw * i + bw / 2} y={H - 8} textAnchor="middle">
              {hourLabel(d.hour)}
            </text>
          ))}
        </g>
        {data.map((d, i) => {
          const x = pad.l + bw * i + (bw - barW) / 2;
          const wTop = y(d.a);
          const iTop = y(d.a + d.i);
          const gap = d.a > 0 && d.i > 0 ? 2 : 0;
          const r = Math.min(4, barW / 2);
          return (
            <g key={d.hour} opacity={hover === null || hover === i ? 1 : 0.45}>
              {d.a > 0 && <path d={roundedTop(x, wTop, barW, y(0) - wTop, d.i > 0 ? 0 : r)} fill="var(--series-working)" />}
              {d.i > 0 && <path d={roundedTop(x, iTop, barW, Math.max(1, wTop - iTop - gap), r)} fill="var(--series-idle)" />}
              {/* generous hit target */}
              <rect
                x={pad.l + bw * i}
                y={pad.t}
                width={bw}
                height={plotH}
                fill="transparent"
                onMouseMove={(e) => {
                  const box = wrap.current!.getBoundingClientRect();
                  setHover(i);
                  setTip({
                    x: e.clientX - box.left,
                    y: ((iTop / H) * box.height),
                    body: (
                      <>
                        <b>
                          {hourLabel(d.hour)}–{hourLabel((d.hour + 1) % 24)}
                        </b>
                        <br />
                        {team && d.users > 1 && (
                          <>
                            Average per person
                            <br />
                          </>
                        )}
                        <span className="k" style={{ background: 'var(--series-working)' }} />
                        Working {dur(d.a)}
                        <br />
                        <span className="k" style={{ background: 'var(--series-idle)' }} />
                        Idle {dur(d.i)}
                        {d.activity_pct !== null && (
                          <>
                            <br />
                            Activity {d.activity_pct}%
                          </>
                        )}
                        {team && d.users > 0 && (
                          <>
                            <br />
                            {d.users} {d.users === 1 ? 'person' : 'people'} · {dur(d.active_s)} worked in total
                          </>
                        )}
                      </>
                    ),
                  });
                }}
              />
            </g>
          );
        })}
        <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} stroke="var(--line-strong)" />
      </svg>
      <Tooltip tip={tip} />
    </div>
  );
}

function roundedTop(x: number, yTop: number, w: number, h: number, r: number) {
  if (h <= 0) return '';
  const rr = Math.min(r, h, w / 2);
  return `M${x},${yTop + h} V${yTop + rr} Q${x},${yTop} ${x + rr},${yTop} H${x + w - rr} Q${x + w},${yTop} ${x + w},${yTop + rr} V${yTop + h} Z`;
}

type Span = { state: 'working' | 'idle' | 'offline' | 'manual'; start: number; end: number };

/** A day as a horizontal strip: working / idle / manual spans over office hours. */
export function DayTimeline({ dayStart, spans, workStart, workEnd }: { dayStart: number; spans: Span[]; workStart: string; workEnd: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<Tip>(null);
  const firstH = spans.length ? Math.floor((spans[0].start - dayStart) / 3600000) : 24;
  const lastH = spans.length ? Math.ceil((spans[spans.length - 1].end - dayStart) / 3600000) : 0;
  const ws = hhmmToMin(workStart) / 60;
  const we = hhmmToMin(workEnd) / 60;
  const fromH = Math.max(0, Math.min(Math.floor(ws) - 1, firstH));
  const toH = Math.min(24, Math.max(Math.ceil(we) + 1, lastH));
  const span = (toH - fromH) * 3600000;
  const x0 = dayStart + fromH * 3600000;
  const pct = (ms: number) => ((ms - x0) / span) * 100;
  const color = { working: 'var(--series-working)', idle: 'var(--series-idle)', manual: 'var(--series-manual)', offline: 'transparent' };
  const labels = { working: 'Working', idle: 'Idle', manual: 'Manual time', offline: 'Offline' };
  const ticks = [];
  for (let h = fromH; h <= toH; h += toH - fromH > 12 ? 2 : 1) ticks.push(h);

  return (
    <div className="chart" ref={wrap} onMouseLeave={() => setTip(null)}>
      <div className="timeline" role="img" aria-label="Day timeline">
        <div className="work-hours" style={{ left: `${((ws - fromH) / (toH - fromH)) * 100}%`, width: `${((we - ws) / (toH - fromH)) * 100}%` }} title="Office hours" />
        {spans
          .filter((s) => s.state !== 'offline')
          .map((s, i) => (
            <div
              key={i}
              className="seg"
              style={{ left: `${pct(s.start)}%`, width: `max(2px, calc(${pct(s.end) - pct(s.start)}% - 1px))`, background: color[s.state] }}
              onMouseMove={(e) => {
                const box = wrap.current!.getBoundingClientRect();
                setTip({
                  x: e.clientX - box.left,
                  y: 0,
                  body: (
                    <>
                      <b>{labels[s.state]}</b>
                      <br />
                      {clock(s.start)} – {clock(s.end)} · {dur((s.end - s.start) / 1000)}
                    </>
                  ),
                });
              }}
            />
          ))}
      </div>
      <div className="tl-axis">
        {ticks.map((h) => (
          <span key={h}>{hourLabel(h % 24)}</span>
        ))}
      </div>
      <Tooltip tip={tip} />
    </div>
  );
}

/** Productive / neutral / unproductive split as one track (diverging around neutral grey). */
export function ProductivityBar({ productive, neutral, unproductive }: { productive: number; neutral: number; unproductive: number }) {
  const total = productive + neutral + unproductive;
  const items = [
    { label: 'Productive', v: productive, color: 'var(--prod-productive)' },
    { label: 'Neutral', v: neutral, color: 'var(--prod-neutral)' },
    { label: 'Unproductive', v: unproductive, color: 'var(--prod-unproductive)' },
  ];
  const pct = (v: number) => (total ? Math.round((v / total) * 100) : 0);
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div className="bar-track" role="img" aria-label={items.map((i) => `${i.label} ${pct(i.v)}%`).join(', ')}>
        {total > 0 && items.map((i) => (i.v > 0 ? <i key={i.label} style={{ width: `${(i.v / total) * 100}%`, background: i.color }} title={`${i.label}: ${dur(i.v)} (${pct(i.v)}%)`} /> : null))}
      </div>
      <Legend items={items.map((i) => ({ label: i.label, color: i.color, value: `${pct(i.v)}% · ${dur(i.v)}` }))} />
    </div>
  );
}

/** Worked hours per day (reports). */
export function DailyBars({ days }: { days: { date: string; worked_s: number; idle_s: number; label: string }[] }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<Tip>(null);
  const W = 720;
  const H = 200;
  const pad = { l: 40, r: 8, t: 10, b: 26 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const max = useMemo(() => Math.max(3600, ...days.map((d) => d.worked_s + d.idle_s)), [days]);
  const niceMax = Math.ceil(max / 3600) * 3600;
  const bw = plotW / Math.max(1, days.length);
  const barW = Math.max(4, Math.min(30, bw * 0.6));
  const y = (s: number) => pad.t + plotH - (s / niceMax) * plotH;
  const ticks = [0, 0.5, 1].map((f) => Math.round((f * niceMax) / 60) * 60);
  const every = Math.ceil(days.length / 12);
  return (
    <div className="chart" ref={wrap} onMouseLeave={() => setTip(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Worked and idle hours per day">
        <g className="grid">{ticks.map((t) => <line key={t} x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} />)}</g>
        <g className="axis">
          {ticks.map((t) => (
            <text key={t} x={pad.l - 8} y={y(t) + 3.5} textAnchor="end">
              {t === 0 ? '0' : `${Math.round(t / 360) / 10}h`}
            </text>
          ))}
          {days.map((d, i) =>
            i % every === 0 ? (
              <text key={d.date} x={pad.l + bw * i + bw / 2} y={H - 8} textAnchor="middle">
                {d.label}
              </text>
            ) : null,
          )}
        </g>
        {days.map((d, i) => {
          const x = pad.l + bw * i + (bw - barW) / 2;
          const wTop = y(d.worked_s);
          const iTop = y(d.worked_s + d.idle_s);
          return (
            <g key={d.date}>
              {d.worked_s > 0 && <path d={roundedTop(x, wTop, barW, y(0) - wTop, d.idle_s > 0 ? 0 : 4)} fill="var(--series-working)" />}
              {d.idle_s > 0 && <path d={roundedTop(x, iTop, barW, Math.max(1, wTop - iTop - (d.worked_s > 0 ? 2 : 0)), 4)} fill="var(--series-idle)" />}
              <rect
                x={pad.l + bw * i}
                y={pad.t}
                width={bw}
                height={plotH}
                fill="transparent"
                onMouseMove={(e) => {
                  const box = wrap.current!.getBoundingClientRect();
                  setTip({ x: e.clientX - box.left, y: (iTop / H) * box.height, body: (<><b>{d.label}</b><br />Worked {dur(d.worked_s)}<br />Idle {dur(d.idle_s)}</>) });
                }}
              />
            </g>
          );
        })}
        <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} stroke="var(--line-strong)" />
      </svg>
      <Tooltip tip={tip} />
    </div>
  );
}
