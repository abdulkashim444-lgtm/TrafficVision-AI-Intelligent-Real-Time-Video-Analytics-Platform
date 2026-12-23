import type { SeriesPoint } from '../components/charts';
import type { AnalyticsSummary } from './types';

const num = (v: unknown): number | undefined => typeof v === 'number' && !Number.isNaN(v) ? v : undefined;

export function totalsOf(s: AnalyticsSummary | null): Record<string, number> {
  if (!s) return {};
  const t: Record<string, number> = {};
  if (s.totals) for (const [k, v] of Object.entries(s.totals)) { const n = num(v); if (n !== undefined) t[k] = n; }
  // Tolerate flat shapes too.
  for (const k of ['active_analyses', 'vehicles_detected', 'people_detected', 'alerts', 'total_alerts', 'avg_confidence', 'processing_fps', 'total_analyses', 'detections']) {
    const n = num(s[k]); if (n !== undefined && t[k] === undefined) t[k] = n;
  }
  return t;
}
function series(raw: unknown): SeriesPoint[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((p, i) => {
    const o = (p ?? {}) as Record<string, unknown>;
    return {
      label: String(o.label ?? o.t ?? o.timestamp ?? o.hour ?? o.day ?? i + 1),
      value: num(o.value) ?? num(o.count) ?? num(o.detections) ?? num(o.density) ?? 0,
    };
  });
}
export function distributionOf(s: AnalyticsSummary | null): SeriesPoint[] {
  const raw = s?.vehicle_distribution;
  if (Array.isArray(raw)) return raw.map(d => ({ label: d.label, value: d.value }));
  if (raw && typeof raw === 'object') return Object.entries(raw).map(([label, value]) => ({ label, value: Number(value) || 0 })).sort((a, b) => b.value - a.value);
  const counts = (s?.counts_by_class ?? s?.class_distribution) as Record<string, number> | undefined;
  if (counts) return Object.entries(counts).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  return [];
}
export const detectionsSeries = (s: AnalyticsSummary | null) => series(s?.detections_over_time);
export const alertSeries = (s: AnalyticsSummary | null) => series(s?.alert_frequency);
export const densitySeries = (s: AnalyticsSummary | null) => series(s?.density_timeline ?? s?.traffic_density);
export const peopleSeries = (s: AnalyticsSummary | null) => series(s?.people_over_time ?? s?.people_count);
export const performanceSeries = (s: AnalyticsSummary | null) => series(s?.processing_performance ?? s?.performance);
