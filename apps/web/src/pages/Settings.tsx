import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, DemoBadge, Modal, PageHeader, Toggle } from '../components/ui';
import { prefsStore, useAuth, type Prefs } from '../lib/auth';
import { api, API_URL } from '../lib/api';
import type { Health } from '../lib/types';

export default function Settings() {
  const { user, demo, logout } = useAuth();
  const navigate = useNavigate();
  const [prefs, setPrefs] = useState<Prefs>(prefsStore.get());
  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (demo) return;
    api.health().then(setHealth).catch(e => setHealthError(e instanceof Error ? e.message : 'Backend unreachable'));
  }, [demo]);

  function update(p: Prefs) { setPrefs(p); prefsStore.set(p); setNotice('Preferences saved — they apply to new analyses.'); }

  async function deleteMyData() {
    setDeleting(true); setNotice(null);
    try {
      if (demo) {
        localStorage.removeItem('tv_prefs');
        setNotice('Demo preferences cleared. Sample data is synthetic and resets automatically.');
      } else {
        const { items } = await api.listAnalyses({ limit: 100 });
        for (const a of items) await api.deleteAnalysis(a.id);
        setNotice(`Deleted ${items.length} ${items.length === 1 ? 'analysis' : 'analyses'} and their detections, alerts and reports.`);
      }
      setConfirmDelete(false);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Delete failed');
      setConfirmDelete(false);
    } finally { setDeleting(false); }
  }

  return (
    <div className="anim-slide-in mx-auto max-w-3xl">
      <PageHeader title="Settings" sub="Profile, privacy and defaults."
        action={demo ? <DemoBadge /> : undefined} />
      {notice && <p role="status" className="mb-4 rounded-xl border border-accent/30 bg-accent/[0.07] px-4 py-3 text-sm text-teal-200">{notice}</p>}
      <div className="space-y-5">
        <Card className="p-6">
          <h2 className="text-sm font-bold tracking-wide">Profile</h2>
          <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-3">
            <div><dt className="text-xs text-slate-500">Name</dt><dd className="mt-0.5 font-medium">{demo ? 'Demo user' : user?.name}</dd></div>
            <div><dt className="text-xs text-slate-500">Email</dt><dd className="mt-0.5 break-all font-medium">{demo ? '— (synthetic workspace)' : user?.email}</dd></div>
            <div><dt className="text-xs text-slate-500">Role</dt><dd className="mt-0.5 font-medium capitalize">{demo ? 'demo' : user?.role}</dd></div>
          </dl>
          <Button variant="ghost" className="mt-5" onClick={() => { logout(); navigate('/'); }}>
            {demo ? 'Exit Demo Mode' : 'Log out'}
          </Button>
        </Card>

        <Card className="p-6">
          <h2 className="text-sm font-bold tracking-wide">Privacy center</h2>
          <ul className="mt-4 space-y-3 text-sm leading-relaxed text-slate-300">
            <li><strong className="text-slate-50">What the AI detects:</strong> vehicles, pedestrians and movement patterns — classes, bounding boxes, track IDs and counts. It does <em>not</em> identify people; there is no facial recognition.</li>
            <li><strong className="text-slate-50">Face blur:</strong> on by default for every analysis. Faces are pixelated in live overlays, screenshots and exports.</li>
            <li><strong className="text-slate-50">What is stored:</strong> videos you upload, plus derived detections, alerts, zones and reports, tied to your account on your backend.</li>
            <li><strong className="text-slate-50">Retention:</strong> data stays until you delete it. Deleting an analysis removes its detections, alerts and report.</li>
          </ul>
          <div className="mt-5 rounded-xl border border-line bg-panel2 p-4">
            <Toggle checked={prefs.faceBlur} onChange={v => update({ ...prefs, faceBlur: v })}
              label="Face blur by default"
              description={prefs.faceBlur ? 'Privacy protection enabled for new analyses.' : 'New analyses will show faces. Not recommended.'} />
          </div>
          <Button variant="danger" className="mt-5" onClick={() => setConfirmDelete(true)}>
            Delete my data
          </Button>
        </Card>

        <Card className="p-6">
          <h2 className="text-sm font-bold tracking-wide">Analysis defaults</h2>
          <div className="mt-4 grid gap-5 sm:grid-cols-3">
            <div>
              <label htmlFor="pref-model" className="label">Default model</label>
              <select id="pref-model" className="input" value={prefs.defaultModel}
                onChange={e => update({ ...prefs, defaultModel: e.target.value })}>
                <option value="opencv-motion">OpenCV Motion — live, no GPU</option>
                <option value="yolo">YOLO — requires model</option>
                <option value="demo">Demo — synthetic</option>
              </select>
            </div>
            <div>
              <label htmlFor="pref-confidence" className="label">Confidence · {prefs.confidence.toFixed(2)}</label>
              <input id="pref-confidence" type="range" min={0.1} max={0.95} step={0.05} value={prefs.confidence}
                onChange={e => update({ ...prefs, confidence: Number(e.target.value) })} className="mt-2.5 w-full" />
            </div>
            <div>
              <label htmlFor="pref-fps" className="label">Inference FPS · {prefs.inferenceFps}</label>
              <input id="pref-fps" type="range" min={1} max={30} step={1} value={prefs.inferenceFps}
                onChange={e => update({ ...prefs, inferenceFps: Number(e.target.value) })} className="mt-2.5 w-full" />
            </div>
          </div>
        </Card>

        <Card className="p-6">
          <h2 className="text-sm font-bold tracking-wide">System status</h2>
          {demo ? <p className="mt-3 text-sm text-slate-400">Demo Mode — no backend connection. Synthetic scene only.</p>
            : healthError ? <p role="alert" className="mt-3 text-sm text-red-300">{healthError}</p>
            : !health ? <p className="mt-3 text-sm text-slate-400">Checking {API_URL}…</p>
            : <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
                <div><dt className="text-xs text-slate-500">Status</dt><dd className="mt-0.5 font-medium capitalize">{String(health.status)}</dd></div>
                <div><dt className="text-xs text-slate-500">Version</dt><dd className="mt-0.5 font-medium">{health.version ?? '—'}</dd></div>
                <div><dt className="text-xs text-slate-500">AI available</dt><dd className="mt-0.5 font-medium">{health.ai_available === undefined ? '—' : health.ai_available ? 'Yes' : 'No'}</dd></div>
                <div><dt className="text-xs text-slate-500">Queue mode</dt><dd className="mt-0.5 font-medium">{health.queue_mode ?? '—'}</dd></div>
                <div><dt className="text-xs text-slate-500">Gemini AI insights</dt>
                  <dd className="mt-0.5 font-medium">
                    {health.gemini ? `${health.gemini.status}${health.gemini.configured && health.gemini.model ? ` · ${health.gemini.model}` : ''}` : 'Not configured'}
                  </dd>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {health.gemini?.configured
                      ? 'Optional scene summaries from sampled keyframes. Key stays on the backend.'
                      : 'Optional. Set GEMINI_API_KEY in the backend .env — the app runs fully without it.'}
                  </p>
                </div>
                <div><dt className="text-xs text-slate-500">API base</dt><dd className="mt-0.5 break-all font-mono text-xs">{API_URL}</dd></div>
                <div><dt className="text-xs text-slate-500">Models</dt><dd className="mt-0.5 break-all font-mono text-xs">{JSON.stringify(health.models ?? '—')}</dd></div>
              </dl>}
        </Card>
      </div>

      <Modal open={confirmDelete} title="Delete my data?" onClose={() => setConfirmDelete(false)}>
        <p className="text-sm leading-relaxed text-slate-300">
          {demo
            ? 'Clear your saved demo preferences? Sample data is synthetic and will reset.'
            : 'This permanently deletes all your analyses with their detections, alerts and reports. Your account stays active. This cannot be undone.'}
        </p>
        <div className="mt-5 flex gap-2.5">
          <Button variant="danger" className="flex-1" disabled={deleting} onClick={deleteMyData}>
            {deleting ? 'Deleting…' : 'Yes, delete'}
          </Button>
          <Button variant="ghost" className="flex-1" onClick={() => setConfirmDelete(false)}>Cancel</Button>
        </div>
      </Modal>
    </div>
  );
}
