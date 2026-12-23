import { Link } from 'react-router-dom';
import { DemoBadge, EmptyState, ErrorState, LinkButton, LoadingState, MetricCard, PageHeader, StatusBadge } from '../components/ui';
import { BarChart, ChartCard, LineChart } from '../components/charts';
import AlertPanel from '../components/AlertPanel';
import { useAlerts, useAnalyses, useAnalytics } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { alertSeries, detectionsSeries, distributionOf, totalsOf } from '../lib/analytics';
import { fmtDate, fmtNum, fmtPct, titleCase } from '../lib/format';

export default function Overview() {
  const { demo } = useAuth();
  const analytics = useAnalytics();
  const analyses = useAnalyses();
  const alerts = useAlerts();
  const totals = totalsOf(analytics.data);
  const active = totals.active_analyses ?? (analyses.data ?? []).filter(a => a.status === 'PROCESSING' || a.status === 'QUEUED').length;

  return (
    <div className="anim-slide-in">
      <PageHeader title="Overview" sub="Your video intelligence at a glance."
        action={<div className="flex items-center gap-3">{demo && <DemoBadge />}<LinkButton to="/app/new" className="py-2.5">＋ New Analysis</LinkButton></div>} />
      {analytics.error && !demo && <div className="mb-6"><ErrorState message={analytics.error} onRetry={analytics.reload} /></div>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <MetricCard label="Active Analyses" value={fmtNum(active)} sub="Processing or queued right now" accent />
        <MetricCard label="Vehicles Detected" value={fmtNum(totals.vehicles_detected)} sub="Across completed analyses" />
        <MetricCard label="People Detected" value={fmtNum(totals.people_detected)} sub="Counted, never identified" />
        <MetricCard label="Alerts" value={fmtNum(totals.alerts ?? totals.total_alerts ?? alerts.data?.length)} sub="Zone & safety rules fired" />
        <MetricCard label="Avg Confidence" value={fmtPct(totals.avg_confidence)} sub="Mean detection confidence" />
        <MetricCard label="Processing FPS" value={totals.processing_fps ? `${fmtNum(totals.processing_fps)} fps` : '—'} sub="Inference throughput" />
      </div>

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        <ChartCard title="Detections over time" sub={demo ? 'Synthetic demo series' : 'All classes, per interval'}>
          <LineChart data={detectionsSeries(analytics.data)} />
        </ChartCard>
        <ChartCard title="Vehicle distribution" sub="Unique tracked objects by class">
          <BarChart data={distributionOf(analytics.data)} />
        </ChartCard>
        <ChartCard title="Alert frequency" sub="Alerts fired per period">
          <BarChart data={alertSeries(analytics.data)} color="#f59e0b" />
        </ChartCard>
        <section className="card p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold">Active alerts</h3>
            <Link to="/app/alerts" className="text-xs font-semibold text-accent hover:underline">View all →</Link>
          </div>
          {alerts.loading ? <LoadingState label="Loading alerts…" /> : <AlertPanel alerts={(alerts.data ?? []).slice(0, 2)} />}
        </section>
      </div>

      <section className="card mt-6 overflow-hidden">
        <div className="flex items-center justify-between p-5 pb-3">
          <h3 className="text-sm font-semibold">Recent analyses</h3>
          <Link to="/app/analyses" className="text-xs font-semibold text-accent hover:underline">View all →</Link>
        </div>
        {analyses.loading ? <LoadingState label="Loading analyses…" />
          : analyses.error ? <div className="p-5 pt-0"><ErrorState message={analyses.error} onRetry={analyses.reload} /></div>
          : !analyses.data?.length ? <div className="p-5 pt-0"><EmptyState title="No analyses yet" body="Upload a video, paste a direct video URL, use your camera, or explore the demo scene." action={<LinkButton to="/app/new" className="mt-3 py-2.5">Start your first analysis</LinkButton>} /></div>
          : <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-left text-sm">
              <thead><tr className="border-y border-line text-[11px] uppercase tracking-wider text-slate-500">
                <th className="px-5 py-3 font-semibold">Name</th><th className="px-5 py-3 font-semibold">Mode</th>
                <th className="px-5 py-3 font-semibold">Model</th><th className="px-5 py-3 font-semibold">Created</th>
                <th className="px-5 py-3 font-semibold">Status</th><th className="px-5 py-3" /></tr></thead>
              <tbody>{analyses.data.slice(0, 6).map(a => (
                <tr key={a.id} className="border-b border-line/60 transition hover:bg-white/[0.02]">
                  <td className="px-5 py-3.5 font-medium">{a.name}{demo && <span className="ml-2 text-[10px] font-bold uppercase text-amber-300">demo</span>}</td>
                  <td className="px-5 py-3.5 capitalize text-slate-400">{a.mode}</td>
                  <td className="px-5 py-3.5 text-slate-400">{titleCase(String(a.model))}</td>
                  <td className="px-5 py-3.5 text-slate-400">{fmtDate(a.created_at)}</td>
                  <td className="px-5 py-3.5"><StatusBadge status={a.status} /></td>
                  <td className="px-5 py-3.5 text-right"><Link className="font-semibold text-accent hover:underline" to={demo ? '/app/live/demo' : `/app/live/${a.id}`}>Open →</Link></td>
                </tr>))}
              </tbody></table></div>}
      </section>
    </div>
  );
}
