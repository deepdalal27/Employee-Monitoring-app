import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/700.css';
import './styles.css';
import { AuthProvider, isManagerish, useAuth } from './auth';
import { ToastProvider, Loading } from './components/ui';
import { Layout } from './components/Layout';
import { Login, Setup } from './pages/Auth';
import { Overview } from './pages/Overview';
import { TeamPage } from './pages/Team';
import { EmployeeDay } from './pages/EmployeeDay';
import { Screenshots } from './pages/Screenshots';
import { Apps } from './pages/Apps';
import { Attendance } from './pages/Attendance';
import { Timesheets } from './pages/Timesheets';
import { Reports } from './pages/Reports';
import { Leaves } from './pages/Leaves';
import { People } from './pages/People';
import { SettingsPage } from './pages/Settings';
import { Install } from './pages/Install';

function Gate() {
  const { me, loading, needsSetup } = useAuth();
  if (loading && !me) {
    return (
      <div style={{ padding: 40 }}>
        <Loading h={300} />
      </div>
    );
  }
  if (needsSetup) return <Setup />;
  if (!me) return <Login />;
  const mgr = isManagerish(me);
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={mgr ? <Overview /> : <Navigate to="/me" replace />} />
        <Route path="me" element={<EmployeeDay self />} />
        <Route path="team" element={mgr ? <TeamPage /> : <Navigate to="/me" replace />} />
        <Route path="employees/:id" element={<EmployeeDay />} />
        <Route path="screenshots" element={<Screenshots />} />
        <Route path="apps" element={<Apps />} />
        <Route path="attendance" element={<Attendance />} />
        <Route path="timesheets" element={<Timesheets />} />
        <Route path="leaves" element={<Leaves />} />
        <Route path="reports" element={mgr ? <Reports /> : <Navigate to="/me" replace />} />
        <Route path="people" element={me.role === 'admin' ? <People /> : <Navigate to="/" replace />} />
        <Route path="settings" element={me.role === 'admin' ? <SettingsPage /> : <Navigate to="/" replace />} />
        <Route path="install" element={<Install />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <Gate />
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>,
);
