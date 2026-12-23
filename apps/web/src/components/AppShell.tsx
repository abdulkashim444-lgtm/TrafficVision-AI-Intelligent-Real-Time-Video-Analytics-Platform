import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { DemoBadge, Logo } from './ui';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { DEMO_ALERTS } from '../lib/demo';
import type { Health } from '../lib/types';

const NAV = [
  { to: '/app', label: 'Overview', icon: '▦', end: true },
  { to: '/app/new', label: 'New Analysis', icon: '＋' },
  { to: '/app/live/demo', label: 'Live Monitoring', icon: '◉' },
  { to: '/app/analyses', label: 'Analyses', icon: '▤' },
  { to: '/app/alerts', label: 'Alerts', icon: '⚠' },
  { to: '/app/zones', label: 'Zones', icon: '⬡' },
  { to: '/app/analytics', label: 'Analytics', icon: '↗' },
  { to: '/app/reports', label: 'Reports', icon: '⎙' },
  { to: '/app/api', label: 'API', icon: '⌘' },
  { to: '/app/settings', label: 'Settings', icon: '⚙' },
];

export default function AppShell() {
  const { user, demo, ready, logout, enterDemo } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [health, setHealth] = useState<Health | null>(null);
  const [healthDown, setHealthDown] = useState(false);
  const [alertCount, setAlertCount] = useState(0);
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (!ready || user || demo) return;
    // "Explore Demo" is public: entering the demo live view auto-enables the
    // clearly-badged synthetic demo workspace instead of bouncing to login.
    if (location.pathname === '/app/live/demo') { enterDemo(); return; }
    navigate('/login', { replace: true });
  }, [ready, user, demo, navigate, location.pathname, enterDemo]);

  useEffect(() => {
    if (demo) { setAlertCount(DEMO_ALERTS.length); return; }
    if (!user) return;
    let alive = true;
    api.health().then(h => { if (alive) { setHealth(h); setHealthDown(false); } })
      .catch(() => { if (alive) setHealthDown(true); });
    api.listAlerts().then(r => { if (alive) setAlertCount(r.total); }).catch(() => undefined);
    return () => { alive = false; };
  }, [user, demo, location.pathname]);

  if (!ready) return <div role="status" className="flex min-h-screen items-center justify-center text-slate-400">Loading workspace…</div>;
  if (!user && !demo) return null;

  const linkCls = ({ isActive }: { isActive: boolean }) =>
    `btn-focus flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm transition ${isActive ? 'bg-accent/12 font-semibold text-accent' : 'text-slate-300 hover:bg-white/[0.04] hover:text-white'}`;

  return (
    <div className="min-h-screen lg:flex">
      <a href="#app-main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-accent focus:px-3 focus:py-2 focus:text-slate-950">Skip to content</a>
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-line bg-panel/60 p-4 lg:flex">
        <Link to="/" className="px-2 py-2" aria-label="TrafficVision AI home"><Logo /></Link>
        <nav aria-label="Workspace" className="mt-6 flex-1 space-y-1 overflow-y-auto">
          {NAV.map(n => (
            <NavLink key={n.to + n.label} to={n.to} end={n.end} className={linkCls}>
              <span aria-hidden className="w-5 text-center">{n.icon}</span>{n.label}
              {n.label === 'Alerts' && alertCount > 0 && (
                <span className="ml-auto rounded-full bg-red-500/20 px-2 py-0.5 text-[11px] font-bold text-red-300">{alertCount}</span>
              )}
            </NavLink>
          ))}
        </nav>
        {demo && <DemoBadge className="mb-3 justify-center text-center" />}
        <div className="rounded-2xl border border-line bg-panel2 p-4">
          <p className="truncate text-sm font-semibold">{demo ? 'Demo workspace' : user?.name}</p>
          <p className="truncate text-xs text-slate-500">{demo ? 'Synthetic data only' : user?.email}</p>
          <button onClick={() => { logout(); navigate('/'); }} className="btn-focus mt-3 w-full rounded-lg bg-white/[0.05] px-3 py-2 text-sm text-slate-200 transition hover:bg-white/[0.1]">
            {demo ? 'Exit demo' : 'Log out'}
          </button>
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <header className="glass sticky top-0 z-40 flex items-center gap-3 border-b border-line px-4 py-3 sm:px-6">
          <Link to="/" className="lg:hidden" aria-label="TrafficVision AI home"><Logo compact /></Link>
          <form className="hidden max-w-md flex-1 sm:block" onSubmit={e => { e.preventDefault(); navigate(`/app/analyses?q=${encodeURIComponent(search)}`); }}>
            <label htmlFor="global-search" className="sr-only">Search analyses</label>
            <input id="global-search" value={search} onChange={e => setSearch(e.target.value)}
              placeholder="Search analyses…" className="input py-2" />
          </form>
          <div className="ml-auto flex items-center gap-3">
            {demo ? <DemoBadge className="hidden sm:inline-flex" />
              : healthDown ? <span className="rounded-full border border-red-500/40 bg-red-500/10 px-3 py-1 text-[11px] font-semibold text-red-300">Backend unreachable</span>
              : <span className="hidden items-center gap-2 rounded-full border border-line bg-panel2 px-3 py-1 text-[11px] font-semibold text-slate-300 sm:inline-flex">
                  <span className={`h-2 w-2 rounded-full ${health ? 'bg-emerald-400' : 'bg-slate-500'}`} />
                  {health ? `System ${String(health.status ?? 'online')}${health.ai_available === false ? ' · AI unavailable' : ''}` : 'Checking system…'}
                </span>}
            <Link to="/app/alerts" aria-label={`Alerts, ${alertCount} total`} className="btn-focus relative rounded-xl border border-line bg-panel2 p-2.5 text-slate-200 hover:text-accent">
              <span aria-hidden>🔔</span>
              {alertCount > 0 && <span className="absolute -right-1.5 -top-1.5 rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] font-bold text-white">{alertCount}</span>}
            </Link>
            <div className="hidden items-center gap-2.5 md:flex">
              <span aria-hidden className="flex h-9 w-9 items-center justify-center rounded-full bg-accent/15 font-bold text-accent">
                {(demo ? 'D' : user?.name?.[0] ?? 'U').toUpperCase()}
              </span>
              <div className="leading-tight">
                <p className="max-w-[140px] truncate text-sm font-semibold">{demo ? 'Demo user' : user?.name}</p>
                <p className="text-[11px] capitalize text-slate-500">{demo ? 'demo mode' : user?.role}</p>
              </div>
            </div>
          </div>
        </header>

        <main id="app-main" className="mx-auto max-w-[1400px] px-4 pb-28 pt-6 sm:px-6 lg:pb-10">
          <Outlet />
        </main>
      </div>

      <nav aria-label="Workspace" className="glass fixed inset-x-0 bottom-0 z-40 flex justify-around border-t border-line px-1 py-2 lg:hidden">
        {NAV.slice(0, 5).concat(NAV[9]).map(n => (
          <NavLink key={n.to + n.label} to={n.to} end={n.end}
            className={({ isActive }) => `btn-focus flex flex-col items-center gap-0.5 rounded-lg px-2 py-1 text-[10px] ${isActive ? 'font-bold text-accent' : 'text-slate-400'}`}>
            <span aria-hidden className="text-base leading-none">{n.icon}</span>
            {n.label.replace(' Monitoring', '').replace('New Analysis', 'New')}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
