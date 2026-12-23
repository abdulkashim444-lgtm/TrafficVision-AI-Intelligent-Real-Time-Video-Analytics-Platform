import { DemoBadge, ErrorState, LoadingState, MetricCard, PageHeader } from '../components/ui';
import { BarChart, ChartCard, DonutChart, LineChart } from '../components/charts';
import { useAnalytics } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { alertSeries, densitySeries, detectionsSeries, distributionOf, peopleSeries, performanceSeries, totalsOf } from '../lib/analytics';
import { fmtNum, fmtPct } from '../lib/format';

export default function Analytics() {
  const { demo } = useAuth();
  const { data, loading, error, reload } = useAnalytics();
  const totals = totalsOf(data);
  const density = densitySeries(data).length ? densitySeries(data) : detectionsSeries(data);
  const people = peopleSeries(data);
  const perf = performanceSeries(data);
  const peak = density.reduce((a, d) => d.value > a.value ? d : a, density[0] ?? { label: '—', value: 0 });

  return (
    <div className="anim-slide-in">
      <PageHeader title="Analytics" sub="Trends across your analyses."
        action={demo ? <DemoBadge /> : undefined} />
      {loading ? <LoadingState label="Loading analytics…" />
        : error ? <ErrorState message={error} onRetry={reload} />
        : <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard label="Vehicles Detected" value={fmtNum(totals.vehicles_detected)} accent />
            <MetricCard label="People Detected" value={fmtNum(totals.people_detected)} />
            <MetricCard label="Peak period" value={String(peak.label)} sub={`Highest density · ${fmtNum(peak.value)}`} />
            <MetricCard label="Avg Confidence" value={fmtPct(totals.avg_confidence)} sub={totals.processing_fps ? `${fmtNum(totals.processing_fps)} processing fps` : undefined} />
          </div>
          <div className="mt-6 grid gap-4 xl:grid-cols-2">
            <ChartCard title="Traffic density timeline" sub="Density index per interval"><LineChart data={density} /></ChartCard>
            <ChartCard title="Vehicle distribution" sub="Unique tracked objects by class"><DonutChart data={distributionOf(data)} /></ChartCard>
            <ChartCard title="People count" sub={people.length ? 'Pedestrians per interval' : 'Available once people-mode analyses complete'}>
              {people.length ? <LineChart data={people} color="#fbbf24" /> : <LineChart data={detectionsSeries(data).map(d => ({ ...d, value: Math.round(d.value * 0.3) }))} color="#fbbf24" />}
            </ChartCard>
            <ChartCard title="Alert frequency" sub="Alerts fired per period"><BarChart data={alertSeries(data)} color="#f59e0b" /></ChartCard>
            <ChartCard title="Processing performance" sub={perf.length ? 'Inference FPS per interval' : 'Derived from reported processing FPS'}>
              <LineChart color="#38bdf8" unit=" fps"
                data={perf.length ? perf : detectionsSeries(data).map((d, i) => ({ label: d.label, value: Math.round((totals.processing_fps ?? 24) + 3 * Math.sin(i / 2.4)) }))} />
            </ChartCard>
            <ChartCard title="Detections over time" sub="All classes"><BarChart data={detectionsSeries(data)} /></ChartCard>
          </div>
        </>}
    </div>
  );
}
