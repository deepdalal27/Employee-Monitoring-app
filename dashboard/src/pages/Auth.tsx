import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';

function Art({ company }: { company: string }) {
  return (
    <div className="auth-art">
      <div>
        <img className="logo" src="/logo.png" alt={`${company} logo`} />
        <div className="lbl" style={{ color: 'var(--teal-light)', marginTop: 28 }}>
          {company} · WorkPulse
        </div>
        <h1>Know where the work day goes.</h1>
        <p>Accurate time, attendance and activity for your office team, captured by a light desktop agent and shown in one dashboard.</p>
        <ul>
          <li>Clock-in to clock-out time, to the second</li>
          <li>Idle detection, apps &amp; websites, activity levels</li>
          <li>Screenshots, attendance, timesheets and leave</li>
        </ul>
      </div>
      <p className="small" style={{ opacity: 0.6 }}>Employees can see everything recorded about them.</p>
    </div>
  );
}

export function Login() {
  const { refresh, companyName } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/api/auth/login', { body: { email, password } });
      await refresh();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <Art company={companyName} />
      <div className="auth-form">
        <form onSubmit={submit}>
          <div>
            <div className="lbl">Welcome back</div>
            <h1 style={{ marginTop: 6 }}>Sign in</h1>
          </div>
          <label className="field">
            Work email
            <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </label>
          <label className="field">
            Password
            <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          {error && <div className="error-box" role="alert">{error}</div>}
          <button className="btn" disabled={busy} type="submit">
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          <p className="muted small">Forgot your password? Ask your admin to reset it from Employees &amp; teams.</p>
        </form>
      </div>
    </div>
  );
}

export function Setup() {
  const { refresh } = useAuth();
  const tzGuess = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
  const [f, setF] = useState({ company_name: 'FinDeependence', name: '', email: '', password: '', timezone: tzGuess });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/api/auth/setup', { body: f });
      await refresh();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <Art company={f.company_name || 'FinDeependence'} />
      <div className="auth-form">
        <form onSubmit={submit}>
          <div>
            <div className="lbl">First-time setup</div>
            <h1 style={{ marginTop: 6 }}>Create the owner account</h1>
            <p className="muted">This account can add employees, change settings and see all data.</p>
          </div>
          <label className="field">
            Company name
            <input className="input" value={f.company_name} onChange={set('company_name')} required />
          </label>
          <label className="field">
            Your name
            <input className="input" value={f.name} onChange={set('name')} required autoFocus />
          </label>
          <label className="field">
            Email
            <input className="input" type="email" value={f.email} onChange={set('email')} required />
          </label>
          <label className="field">
            Password <span className="hint">At least 8 characters with letters and numbers.</span>
            <input className="input" type="password" autoComplete="new-password" value={f.password} onChange={set('password')} required minLength={8} />
          </label>
          <label className="field">
            Office time zone
            <input className="input" value={f.timezone} onChange={set('timezone')} required />
          </label>
          {error && <div className="error-box" role="alert">{error}</div>}
          <button className="btn" disabled={busy}>
            {busy ? 'Creating…' : 'Create account'}
          </button>
        </form>
      </div>
    </div>
  );
}
