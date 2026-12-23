import { useState } from 'react';
import { DemoBadge, EmptyState, ErrorState, LoadingState, PageHeader } from '../components/ui';
import AlertPanel from '../components/AlertPanel';
import { useAlerts } from '../lib/hooks';
import { useAuth } from '../lib/auth';

const SEVERITIES = ['', 'critical', 'high', 'medium', 'low'];
export default function Alerts() {
  const { demo } = useAuth();
  const { data, loading, error, reload } = useAlerts();
  const [severity, setSeverity] = useState('');
  const rows = (data ?? []).filter(a => !severity || String(a.severity).toLowerCase() === severity);
  return (
    <div className="anim-slide-in mx-auto max-w-4xl">
      <PageHeader title="Alerts" sub="Every alert explains itself: reason, detected value, threshold and confidence."
        action={demo ? <DemoBadge /> : undefined} />
      <div className="mb-5 flex flex-wrap gap-2" role="group" aria-label="Filter by severity">
        {SEVERITIES.map(s => (
          <button key={s} aria-pressed={severity === s} onClick={() => setSeverity(s)}
            className={`btn-focus rounded-full border px-4 py-1.5 text-sm capitalize transition ${severity === s ? 'border-accent bg-accent/15 font-semibold text-accent' : 'border-line text-slate-300 hover:border-accent/40'}`}>
            {s || 'All severities'}
          </button>
        ))}
      </div>
      {loading ? <LoadingState label="Loading alerts…" />
        : error ? <ErrorState message={error} onRetry={reload} />
        : !rows.length ? <EmptyState title="No alerts" body="Zone and safety rules will appear here with their full explanation when they fire." />
        : <AlertPanel alerts={rows} />}
    </div>
  );
}
