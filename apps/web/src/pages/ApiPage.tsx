import { useState, type FormEvent } from 'react';
import { Button, Card, DemoBadge, EmptyState, ErrorState, LoadingState, PageHeader } from '../components/ui';
import { useAsync } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { api, API_URL } from '../lib/api';
import { fmtDate } from '../lib/format';
import type { ApiKeyItem } from '../lib/types';

const ENDPOINTS: Array<[string, string, string]> = [
  ['POST', '/api/v1/auth/register', 'Create account, returns JWT'],
  ['POST', '/api/v1/auth/login', 'Sign in, returns JWT'],
  ['GET', '/api/v1/auth/me', 'Current user'],
  ['GET', '/health', 'System & model status'],
  ['POST', '/api/v1/videos', 'Upload video (multipart)'],
  ['POST', '/api/v1/videos/from-url', 'Register a direct video URL'],
  ['POST', '/api/v1/analyses', 'Create analysis'],
  ['GET', '/api/v1/analyses', 'List analyses (?status, ?limit, ?offset)'],
  ['POST', '/api/v1/analyses/{id}/start', 'Start processing'],
  ['POST', '/api/v1/analyses/{id}/cancel', 'Cancel processing'],
  ['GET', '/api/v1/analyses/{id}/detections', 'Stored detections'],
  ['GET', '/api/v1/analyses/{id}/alerts', 'Alerts for an analysis'],
  ['GET', '/api/v1/analyses/{id}/report?format=json|csv|pdf', 'Download report'],
  ['GET/POST', '/api/v1/zones', 'Zone CRUD'],
  ['GET', '/api/v1/alerts', 'All alerts'],
  ['GET', '/api/v1/analytics/summary', 'Aggregated analytics'],
  ['WS', '/ws/analyses/{id}?token=JWT', 'Live frame / alert / completion events'],
];
const METHOD_COLOR: Record<string, string> = {
  GET: 'text-sky-300', POST: 'text-emerald-300', 'GET/POST': 'text-teal-300', WS: 'text-amber-300',
};

export default function ApiPage() {
  const { demo } = useAuth();
  const [localKeys, setLocalKeys] = useState<ApiKeyItem[] | null>(null);
  const { data, loading, error, reload } = useAsync<ApiKeyItem[]>(
    async () => demo ? [] : (await api.listApiKeys()).items, [demo]);
  const keys = localKeys ?? data ?? [];
  const [name, setName] = useState('');
  const [revealed, setRevealed] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(e: FormEvent) {
    e.preventDefault(); setNotice(null); setRevealed(null);
    if (demo) { setNotice('API keys need a real workspace — Demo Mode has no backend account. Register or sign in to create keys.'); return; }
    setBusy(true);
    try {
      const key = await api.createApiKey(name.trim() || 'Untitled key');
      setRevealed(key.api_key ?? null);
      setName(''); setLocalKeys(null); reload();
    } catch (err) { setNotice(err instanceof Error ? err.message : 'Could not create API key'); }
    finally { setBusy(false); }
  }
  async function revoke(k: ApiKeyItem) {
    setNotice(null);
    try {
      await api.deleteApiKey(k.id);
      setLocalKeys(keys.filter(x => x.id !== k.id)); reload();
      setNotice(`Revoked key "${k.name}".`);
    } catch (err) { setNotice(err instanceof Error ? err.message : 'Revoke failed'); }
  }

  const curl = `curl -X POST ${API_URL}/api/v1/analyses \\
  -H "Authorization: Bearer <YOUR_JWT_OR_API_KEY>" \\
  -H "Content-Type: application/json" \\
  -d '{
    "name": "MG Road Junction",
    "mode": "traffic",
    "source_type": "demo",
    "model": "opencv-motion",
    "confidence_threshold": 0.5,
    "inference_fps": 10,
    "face_blur_enabled": true,
    "zones": []
  }'`;

  return (
    <div className="anim-slide-in">
      <PageHeader title="API" sub="Keys, endpoints and a quickstart for developers."
        action={demo ? <DemoBadge /> : undefined} />
      {notice && <p role="status" className="mb-4 rounded-xl border border-accent/30 bg-accent/[0.07] px-4 py-3 text-sm text-teal-200">{notice}</p>}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <div className="space-y-5">
          <Card className="p-5">
            <h2 className="text-sm font-bold tracking-wide">API keys</h2>
            <form onSubmit={create} className="mt-4 flex gap-2.5">
              <div className="flex-1">
                <label htmlFor="key-name" className="sr-only">Key name</label>
                <input id="key-name" className="input" value={name} onChange={e => setName(e.target.value)} placeholder="Key name, e.g. city-dashboard" />
              </div>
              <Button type="submit" disabled={busy}>{busy ? 'Creating…' : 'Create key'}</Button>
            </form>
            {revealed && (
              <div role="alert" className="mt-4 rounded-xl border border-amber-400/40 bg-amber-400/[0.07] p-4">
                <p className="text-sm font-semibold text-amber-200">Copy your key now — it is shown only once.</p>
                <code className="mt-2 block break-all rounded-lg bg-black/50 px-3 py-2.5 font-mono text-xs text-accent">{revealed}</code>
                <Button variant="ghost" className="mt-3 py-2" onClick={() => { void navigator.clipboard?.writeText(revealed); setNotice('API key copied to clipboard.'); }}>Copy key</Button>
              </div>
            )}
            <div className="mt-4">
              {loading && !demo ? <LoadingState label="Loading keys…" />
                : error && !demo ? <ErrorState message={error} onRetry={reload} />
                : !keys.length ? <EmptyState title="No API keys" body={demo ? 'Demo Mode has no backend account, so keys cannot be created here.' : 'Create a key to call the API from your own systems.'} />
                : <ul className="space-y-2.5">{keys.map(k => (
                    <li key={k.id} className="flex flex-wrap items-center gap-3 rounded-xl bg-panel2 px-4 py-3 text-sm">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold">{k.name}</p>
                        <p className="font-mono text-xs text-slate-500">{k.prefix ?? 'tv_'}•••••••• · created {fmtDate(k.created_at)}</p>
                      </div>
                      <button onClick={() => revoke(k)} aria-label={`Revoke key ${k.name}`}
                        className="btn-focus rounded-lg bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-500/20">Revoke</button>
                    </li>))}
                  </ul>}
            </div>
          </Card>
          <Card className="p-5">
            <h2 className="text-sm font-bold tracking-wide">Quickstart</h2>
            <pre className="mt-3 overflow-x-auto rounded-xl bg-black/50 p-4 font-mono text-xs leading-relaxed text-slate-300">{curl}</pre>
            <p className="mt-3 text-sm text-slate-400">
              Interactive OpenAPI docs: <a href={`${API_URL}/docs`} target="_blank" rel="noreferrer" className="font-semibold text-accent hover:underline">{API_URL}/docs</a>
            </p>
          </Card>
        </div>
        <Card className="overflow-hidden">
          <h2 className="p-5 pb-3 text-sm font-bold tracking-wide">Endpoint reference</h2>
          <div className="overflow-x-auto"><table className="w-full min-w-[520px] text-left text-sm">
            <thead><tr className="border-y border-line text-[11px] uppercase tracking-wider text-slate-500">
              <th className="px-5 py-3 font-semibold">Method</th><th className="px-5 py-3 font-semibold">Path</th><th className="px-5 py-3 font-semibold">Description</th>
            </tr></thead>
            <tbody>{ENDPOINTS.map(([m, p, d]) => (
              <tr key={m + p} className="border-b border-line/60">
                <td className={`px-5 py-2.5 font-mono text-xs font-bold ${METHOD_COLOR[m] ?? ''}`}>{m}</td>
                <td className="px-5 py-2.5 font-mono text-xs text-slate-300">{p}</td>
                <td className="px-5 py-2.5 text-slate-400">{d}</td>
              </tr>))}
            </tbody></table></div>
          <p className="p-5 pt-3 text-xs leading-relaxed text-slate-500">
            Errors return <code className="font-mono text-slate-300">{'{"error":{"code","message"}}'}</code>. Live events stream over
            WebSocket as <code className="font-mono text-slate-300">analysis.frame</code>, <code className="font-mono text-slate-300">analysis.alert</code> and
            <code className="font-mono text-slate-300"> analysis.completed</code>.
          </p>
        </Card>
      </div>
    </div>
  );
}
