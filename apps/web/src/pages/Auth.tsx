import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, Logo } from '../components/ui';
import { useAuth } from '../lib/auth';
import { api, ApiError, API_URL, SESSION_EXPIRED_MESSAGE, sessionExpiredStore } from '../lib/api';

export default function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const { login, register, enterDemo } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [backendDown, setBackendDown] = useState(false);
  const [ephemeralDemo, setEphemeralDemo] = useState(false);
  const [sessionExpired] = useState<string | null>(() =>
    mode === 'login' ? sessionExpiredStore.consume() : null);
  const [loginFailed, setLoginFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    api.health()
      .then(h => { if (alive && h.persistence === 'ephemeral-demo') setEphemeralDemo(true); })
      .catch(() => { if (alive) setBackendDown(true); });
    return () => { alive = false; };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null); setLoginFailed(false);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setError('Please enter a valid email address.'); return; }
    if (password.length < 8) { setError('Password must be at least 8 characters.'); return; }
    if (mode === 'register' && name.trim().length < 2) { setError('Please enter your name.'); return; }
    setBusy(true);
    try {
      if (mode === 'login') await login(email, password);
      else await register(email, password, name.trim());
      navigate('/app');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'network_error') setBackendDown(true);
      const raw = err instanceof Error ? err.message : 'Authentication failed.';
      setError(/invalid or expired token/i.test(raw) ? SESSION_EXPIRED_MESSAGE : raw);
      if (mode === 'login') setLoginFailed(true);
    } finally { setBusy(false); }
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-12">
      <div className="anim-slide-in w-full max-w-md">
        <div className="mb-8 flex justify-center"><Link to="/" aria-label="TrafficVision AI home"><Logo /></Link></div>
        <div className="card p-8">
          <h1 className="text-2xl font-bold tracking-tight">{mode === 'login' ? 'Welcome back' : 'Create your account'}</h1>
          <p className="mt-1.5 text-sm text-slate-400">
            {mode === 'login' ? 'Sign in to your TrafficVision AI workspace.' : 'Start analyzing video in minutes. No GPU required.'}
          </p>
          {sessionExpired && (
            <div role="alert" className="mt-5 rounded-xl border border-amber-400/30 bg-amber-400/[0.07] p-4 text-sm text-amber-200">
              <p className="font-semibold">{sessionExpired}</p>
              <p className="mt-1 text-amber-200/80">Your previous session ended, so we signed you out. Sign in again to continue where you left off.</p>
            </div>
          )}
          {ephemeralDemo && (
            <div role="note" className="mt-5 rounded-xl border border-amber-400/30 bg-amber-400/[0.07] p-4 text-sm text-amber-200">
              Demo workspace: accounts/data reset when the server redeploys. For a permanent account, database setup is needed.
            </div>
          )}
          {backendDown && (
            <div role="alert" className="mt-5 rounded-xl border border-amber-400/30 bg-amber-400/[0.07] p-4 text-sm text-amber-200">
              <p className="font-semibold">Backend unreachable</p>
              <p className="mt-1 text-amber-200/80">We could not reach the API at <span className="font-mono text-xs">{API_URL}</span>. Start the backend, or explore the product in Demo Mode — synthetic data, clearly badged.</p>
              <Button variant="ghost" className="mt-3 w-full" onClick={() => { enterDemo(); navigate('/app'); }}>
                Continue in Demo Mode
              </Button>
            </div>
          )}
          <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
            {mode === 'register' && (
              <div><label htmlFor="name" className="label">Full name</label>
                <input id="name" className="input" autoComplete="name" value={name} onChange={e => setName(e.target.value)} placeholder="Asha Verma" required /></div>
            )}
            <div><label htmlFor="email" className="label">Email</label>
              <input id="email" type="email" className="input" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@city.gov" required /></div>
            <div><label htmlFor="password" className="label">Password</label>
              <input id="password" type="password" className="input" autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password} onChange={e => setPassword(e.target.value)} placeholder="Minimum 8 characters" required /></div>
            {error && (
              <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/[0.07] px-4 py-3 text-sm text-red-300">
                <p>{error}</p>
                {loginFailed && (
                  <p className="mt-1.5 text-red-300/80">
                    Double-check your email and password. If you created this account earlier on the demo
                    workspace, it may have been reset by a redeploy —{' '}
                    <Link className="font-semibold text-accent hover:underline" to="/register">create an account</Link>{' '}
                    again with the same email to continue.
                  </p>
                )}
              </div>
            )}
            <Button type="submit" className="w-full py-3" disabled={busy}>
              {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
            </Button>
          </form>
          <p className="mt-5 text-center text-sm text-slate-400">
            {mode === 'login'
              ? <>New here? <Link className="font-semibold text-accent hover:underline" to="/register">Create an account</Link></>
              : <>Already have an account? <Link className="font-semibold text-accent hover:underline" to="/login">Sign in</Link></>}
          </p>
          {!backendDown && (
            <button onClick={() => { enterDemo(); navigate('/app'); }}
              className="btn-focus mt-4 w-full rounded-xl px-3 py-2 text-sm text-slate-400 transition hover:text-amber-300">
              Just looking? Continue in Demo Mode →
            </button>
          )}
        </div>
        <p className="mt-5 text-center text-xs text-slate-600">Face blur is on by default. No identity recognition, ever.</p>
      </div>
    </main>
  );
}
