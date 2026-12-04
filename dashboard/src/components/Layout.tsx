import { NavLink, Outlet } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useAuth } from '../auth';
import { Icon, type IconName } from './icons';
import { useApi } from '../hooks';

type Item = { to: string; label: string; icon: IconName; roles: string[]; badge?: number };

export function Layout() {
  const { me, signOut, companyName } = useAuth();
  const pending = useApi<{ leaves: unknown[] }>(me && me.role !== 'employee' ? '/api/leaves?status=pending' : null, { poll: 60000 });
  const pendingTime = useApi<{ requests: { can_review: boolean }[] }>(me && me.role !== 'employee' ? '/api/time-requests?status=pending' : null, { poll: 60000 });
  if (!me) return null;
  const approvals =
    ((pending.data?.leaves as { can_review: boolean }[] | undefined)?.filter((l) => l.can_review).length || 0) +
    (pendingTime.data?.requests.filter((r) => r.can_review).length || 0);

  const items: (Item | { group: string })[] = [
    { group: 'Monitor' },
    { to: '/', label: 'Overview', icon: 'overview', roles: ['admin', 'manager'] },
    { to: '/me', label: 'My day', icon: 'me', roles: ['admin', 'manager', 'employee'] },
    { to: '/team', label: 'Team', icon: 'team', roles: ['admin', 'manager'] },
    { to: '/screenshots', label: 'Screenshots', icon: 'camera', roles: ['admin', 'manager', 'employee'] },
    { to: '/apps', label: 'Apps & websites', icon: 'apps', roles: ['admin', 'manager', 'employee'] },
    { group: 'Time & attendance' },
    { to: '/attendance', label: 'Attendance', icon: 'calendar', roles: ['admin', 'manager', 'employee'] },
    { to: '/timesheets', label: 'Timesheets', icon: 'clock', roles: ['admin', 'manager', 'employee'] },
    { to: '/leaves', label: 'Leave & time off', icon: 'leave', roles: ['admin', 'manager', 'employee'], badge: approvals },
    { to: '/reports', label: 'Reports', icon: 'report', roles: ['admin', 'manager'] },
    { group: 'Admin' },
    { to: '/people', label: 'Employees & teams', icon: 'people', roles: ['admin'] },
    { to: '/settings', label: 'Settings', icon: 'settings', roles: ['admin'] },
    { to: '/install', label: 'Install agent', icon: 'download', roles: ['admin', 'manager', 'employee'] },
  ];
  const visible = items.filter((i) => 'group' in i || i.roles.includes(me.role));
  // Drop group headings that end up empty for this role.
  const cleaned = visible.filter((i, idx) => !('group' in i) || (visible[idx + 1] && !('group' in visible[idx + 1])));

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">
          <img src="/logo.png" alt="" />
          <div>
            <div className="lbl">{companyName}</div>
            <div className="name">WorkPulse</div>
          </div>
        </div>
        <nav className="nav" aria-label="Main">
          {cleaned.map((i) =>
            'group' in i ? (
              <div className="group" key={i.group}>
                {i.group}
              </div>
            ) : (
              <NavLink key={i.to} to={i.to} end={i.to === '/'}>
                <Icon name={i.icon} />
                {i.label}
                {!!i.badge && <span className="badge">{i.badge}</span>}
              </NavLink>
            ),
          )}
        </nav>
        <div className="side-foot">
          <div className="who">
            <b className="ellipsis">{me.name}</b>
            <span>{me.role === 'admin' ? 'Admin' : me.role === 'manager' ? 'Manager' : 'Employee'}</span>
          </div>
          <button onClick={signOut}>Sign out</button>
        </div>
      </aside>
      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}

export function Page({ title, sub, actions, children }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <>
      <header className="topbar">
        <div>
          <h1>{title}</h1>
          {sub && <div className="sub">{sub}</div>}
        </div>
        {actions && <div className="filters">{actions}</div>}
      </header>
      <div className="content">{children}</div>
    </>
  );
}
