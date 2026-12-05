import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { AttendanceStatus, Presence, Team, User } from '../api';
import { addDays, ago, initials, niceDate, today } from '../format';
import { Icon } from './icons';
import { useApi } from '../hooks';

export function Card({ title, label, actions, children, flush, className = '' }: { title?: ReactNode; label?: string; actions?: ReactNode; children: ReactNode; flush?: boolean; className?: string }) {
  return (
    <section className={`card ${flush ? 'flush' : ''} ${className}`}>
      {(title || actions || label) && (
        <div className="card-head">
          <div>
            {label && <div className="lbl" style={{ marginBottom: 4 }}>{label}</div>}
            {title && <h2>{title}</h2>}
          </div>
          {actions && <div className="filters">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, unit, detail }: { label: string; value: ReactNode; unit?: string; detail?: ReactNode }) {
  return (
    <div className="stat">
      <div className="lbl">{label}</div>
      <div className="v">
        {value}
        {unit && <small>{unit}</small>}
      </div>
      {detail && <div className="d">{detail}</div>}
    </div>
  );
}

export function Pill({ tone = 'quiet', children, dot }: { tone?: 'good' | 'warn' | 'bad' | 'info' | 'quiet'; children: ReactNode; dot?: boolean }) {
  return (
    <span className={`pill ${tone}`}>
      {dot && <span className="dot" />}
      {children}
    </span>
  );
}

export const STATUS_META: Record<AttendanceStatus, { label: string; short: string; tone: 'good' | 'warn' | 'bad' | 'info' | 'quiet' }> = {
  present: { label: 'Present', short: 'P', tone: 'good' },
  half_day: { label: 'Half day', short: 'H', tone: 'warn' },
  absent: { label: 'Absent', short: 'A', tone: 'bad' },
  leave: { label: 'On leave', short: 'L', tone: 'info' },
  holiday: { label: 'Holiday', short: 'HO', tone: 'quiet' },
  weekend: { label: 'Week off', short: 'W', tone: 'quiet' },
  upcoming: { label: '—', short: '', tone: 'quiet' },
  not_joined: { label: 'Not joined', short: '', tone: 'quiet' },
};

export function StatusPill({ status, late }: { status: AttendanceStatus; late?: boolean }) {
  const m = STATUS_META[status];
  return (
    <span style={{ display: 'inline-flex', gap: 6 }}>
      <Pill tone={m.tone}>{m.label}</Pill>
      {late && <Pill tone="warn">Late</Pill>}
    </span>
  );
}

export function PresencePill({ p }: { p?: Presence }) {
  const s = p?.state || 'offline';
  const map = {
    working: { t: 'good', l: 'Working' },
    idle: { t: 'warn', l: 'Idle' },
    paused: { t: 'quiet', l: 'Paused' },
    stopped: { t: 'quiet', l: 'Not tracking' },
    offline: { t: 'quiet', l: 'Offline' },
  } as const;
  const m = map[s];
  return (
    <Pill tone={m.t} dot>
      {m.l}
    </Pill>
  );
}

export function Person({ name, sub, presence }: { name: string; sub?: ReactNode; presence?: Presence['state'] }) {
  return (
    <div className="person">
      <div className="avatar">
        {initials(name)}
        {presence && <span className={`presence ${presence}`} />}
      </div>
      <div style={{ minWidth: 0 }}>
        <b className="ellipsis">{name}</b>
        {sub && <span className="ellipsis" style={{ display: 'block' }}>{sub}</span>}
      </div>
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <b>{title}</b>
      {children}
    </div>
  );
}

export function Loading({ h = 120 }: { h?: number }) {
  return <div className="skeleton" style={{ minHeight: h }} aria-busy="true" aria-label="Loading" />;
}

export function ErrorBox({ error }: { error: string | null }) {
  return error ? <div className="error-box" role="alert">{error}</div> : null;
}

export function Modal({ title, onClose, children, footer, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="x" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

// ---------- toasts ----------
type Toast = { id: number; text: string; bad?: boolean };
const ToastCtx = createContext<(text: string, bad?: boolean) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((text: string, bad?: boolean) => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, text, bad }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toast-wrap" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.bad ? 'bad' : ''}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---------- filters ----------
export function DateNav({ value, onChange }: { value: string; onChange: (d: string) => void }) {
  const t = today();
  return (
    <div className="filters" style={{ gap: 6 }}>
      <button className="btn secondary sm" onClick={() => onChange(addDays(value, -1))} aria-label="Previous day">
        <Icon name="left" />
      </button>
      <input className="input" type="date" value={value} max={t} onChange={(e) => e.target.value && onChange(e.target.value)} aria-label="Date" />
      <button className="btn secondary sm" onClick={() => onChange(addDays(value, 1))} disabled={value >= t} aria-label="Next day">
        <Icon name="right" />
      </button>
      {value !== t && (
        <button className="btn ghost sm" onClick={() => onChange(t)}>
          Today
        </button>
      )}
      <span className="muted small nowrap">{niceDate(value, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
    </div>
  );
}

export function RangePicker({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  const t = today();
  const presets: [string, () => [string, string]][] = [
    ['Today', () => [t, t]],
    ['Yesterday', () => [addDays(t, -1), addDays(t, -1)]],
    ['Last 7 days', () => [addDays(t, -6), t]],
    ['This month', () => [t.slice(0, 8) + '01', t]],
    [
      'Last month',
      () => {
        const first = t.slice(0, 8) + '01';
        const lastPrev = addDays(first, -1);
        return [lastPrev.slice(0, 8) + '01', lastPrev];
      },
    ],
  ];
  return (
    <div className="filters" style={{ gap: 6 }}>
      <select
        className="input"
        aria-label="Date range preset"
        value=""
        onChange={(e) => {
          const p = presets.find((x) => x[0] === e.target.value);
          if (p) onChange(...p[1]());
        }}
      >
        <option value="">Quick range…</option>
        {presets.map(([l]) => (
          <option key={l}>{l}</option>
        ))}
      </select>
      <input className="input" type="date" value={from} max={to} onChange={(e) => e.target.value && onChange(e.target.value, to)} aria-label="From" />
      <span className="muted">to</span>
      <input className="input" type="date" value={to} min={from} max={t} onChange={(e) => e.target.value && onChange(from, e.target.value)} aria-label="To" />
    </div>
  );
}

export function TeamPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { data } = useApi<{ teams: Team[] }>('/api/teams');
  if (!data?.teams.length) return null;
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Team">
      <option value="">All teams</option>
      {data.teams.map((t) => (
        <option key={t.id} value={t.id}>
          {t.name}
        </option>
      ))}
    </select>
  );
}

export function EmployeePicker({ value, onChange, allowAll = true, label = 'All employees' }: { value: string; onChange: (v: string) => void; allowAll?: boolean; label?: string }) {
  const { data } = useApi<{ users: User[] }>('/api/users');
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Employee">
      {allowAll && <option value="">{label}</option>}
      {data?.users.map((u) => (
        <option key={u.id} value={u.id}>
          {u.name}
        </option>
      ))}
    </select>
  );
}

export function LastSeen({ ms }: { ms?: number | null }) {
  return <span className="muted small">{ms ? `seen ${ago(ms)}` : 'never connected'}</span>;
}

export function CsvButton({ href }: { href: string }) {
  return (
    <a className="btn secondary sm" href={href} download>
      <Icon name="csv" /> Export CSV
    </a>
  );
}
