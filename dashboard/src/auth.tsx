import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, type Role, type Settings } from './api';
import { setOrgTimezone } from './format';

export type Me = {
  id: number;
  name: string;
  email: string;
  role: Role;
  team_id: number | null;
  employee_code?: string | null;
  designation?: string | null;
  managed_team_ids: number[];
};

type AuthState = {
  me: Me | null;
  settings: Settings | null;
  loading: boolean;
  needsSetup: boolean;
  companyName: string;
  refresh: () => Promise<void>;
  reloadSettings: () => Promise<void>;
  signOut: () => Promise<void>;
};

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [companyName, setCompanyName] = useState('FinDeependence');

  const reloadSettings = useCallback(async () => {
    const s = await api<{ settings: Settings }>('/api/settings');
    setOrgTimezone(s.settings.timezone);
    setSettings(s.settings);
    setCompanyName(s.settings.company_name);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const setup = await api<{ needs_setup: boolean; company_name: string }>('/api/auth/setup');
      setNeedsSetup(setup.needs_setup);
      setCompanyName(setup.company_name);
      if (setup.needs_setup) {
        setMe(null);
        return;
      }
      try {
        const r = await api<{ user: Me }>('/api/auth/me');
        setMe(r.user);
        await reloadSettings();
      } catch {
        setMe(null);
      }
    } finally {
      setLoading(false);
    }
  }, [reloadSettings]);

  const signOut = useCallback(async () => {
    await api('/api/auth/logout', { method: 'POST', body: {} }).catch(() => {});
    setMe(null);
  }, []);

  useEffect(() => {
    refresh();
    const onOut = () => setMe(null);
    window.addEventListener('fd:signed-out', onOut);
    return () => window.removeEventListener('fd:signed-out', onOut);
  }, [refresh]);

  return <Ctx.Provider value={{ me, settings, loading, needsSetup, companyName, refresh, reloadSettings, signOut }}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth outside provider');
  return c;
}

export const isManagerish = (me: Me | null) => me?.role === 'admin' || me?.role === 'manager';
