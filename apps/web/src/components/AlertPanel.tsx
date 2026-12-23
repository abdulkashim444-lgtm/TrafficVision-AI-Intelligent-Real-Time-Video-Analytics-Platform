import { SeverityBadge } from './ui';
import { fmtDate, fmtPct, titleCase } from '../lib/format';
import type { AlertItem } from '../lib/types';

export function AlertCard({ alert }: { alert: AlertItem }) {
  return (
    <article className="card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <SeverityBadge severity={String(alert.severity)} />
        <h3 className="text-sm font-semibold text-slate-50">{alert.message ?? titleCase(alert.type)}</h3>
        <time className="ml-auto text-xs text-slate-500">{fmtDate(alert.timestamp)}</time>
      </div>
      {alert.reason && <p className="mt-2 text-sm leading-relaxed text-slate-400"><span className="font-semibold text-slate-300">Why: </span>{alert.reason}</p>}
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-4">
        {alert.zone && <div><dt className="text-slate-500">Zone</dt><dd className="font-medium text-slate-200">{alert.zone}</dd></div>}
        {alert.detected !== undefined && <div><dt className="text-slate-500">Detected</dt><dd className="font-medium text-slate-200">{String(alert.detected)}</dd></div>}
        {alert.threshold !== undefined && <div><dt className="text-slate-500">Threshold</dt><dd className="font-medium text-slate-200">{String(alert.threshold)}</dd></div>}
        {alert.confidence !== undefined && <div><dt className="text-slate-500">Confidence</dt><dd className="font-medium text-accent">{fmtPct(alert.confidence)}</dd></div>}
      </dl>
    </article>
  );
}
export default function AlertPanel({ alerts }: { alerts: AlertItem[] }) {
  if (!alerts.length) return <p className="card p-5 text-sm text-slate-400">No active alerts. Zone rules will appear here with their reason, detected value and threshold when they fire.</p>;
  return <div className="space-y-3" aria-live="polite">{alerts.map((a, i) => <AlertCard key={a.id ?? i} alert={a} />)}</div>;
}
