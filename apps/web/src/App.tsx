import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import Landing from './pages/Landing';
import AuthPage from './pages/Auth';
import AppShell from './components/AppShell';
import Overview from './pages/Overview';
import NewAnalysis from './pages/NewAnalysis';
import LivePage from './pages/LivePage';
import Analyses from './pages/Analyses';
import Alerts from './pages/Alerts';
import Zones from './pages/Zones';
import Analytics from './pages/Analytics';
import Reports from './pages/Reports';
import ApiPage from './pages/ApiPage';
import Settings from './pages/Settings';
import { LinkButton } from './components/ui';

const Guest = lazy(() => import('./pages/Guest'));

function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-4 text-center">
      <p className="font-mono text-sm text-accent">404</p>
      <h1 className="text-3xl font-bold tracking-tight">This road leads nowhere</h1>
      <p className="text-slate-400">The page you are looking for does not exist.</p>
      <div className="flex gap-3">
        <LinkButton to="/">Home</LinkButton>
        <LinkButton to="/app/live/demo" variant="ghost">Explore Demo</LinkButton>
      </div>
    </main>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/guest" element={<Suspense fallback={<main className="flex min-h-screen items-center justify-center text-slate-400">Loading guest mode…</main>}><Guest /></Suspense>} />
      <Route path="/login" element={<AuthPage mode="login" />} />
      <Route path="/register" element={<AuthPage mode="register" />} />
      <Route path="/app" element={<AppShell />}>
        <Route index element={<Overview />} />
        <Route path="new" element={<NewAnalysis />} />
        <Route path="live/:id" element={<LivePage />} />
        <Route path="analyses" element={<Analyses />} />
        <Route path="alerts" element={<Alerts />} />
        <Route path="zones" element={<Zones />} />
        <Route path="analytics" element={<Analytics />} />
        <Route path="reports" element={<Reports />} />
        <Route path="api" element={<ApiPage />} />
        <Route path="settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/app" replace />} />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
