import { api } from './api';
import { downloadBlob } from './format';
import type { Analysis } from './types';

export type ReportFormat = 'json' | 'csv' | 'pdf';

/** Real backend report download. Throws with server message on failure. */
export async function exportReport(analysis: Analysis, format: ReportFormat) {
  const blob = await api.report(analysis.id, format);
  downloadBlob(blob, `trafficvision-${analysis.id}-report.${format}`);
}

/** Client-side demo export: real JSON/CSV generated from the (synthetic) summary. */
export function exportDemoReport(analysis: Analysis, format: 'json' | 'csv') {
  const payload = {
    demo: true,
    note: 'Demo Mode — synthetic results, not live inference',
    id: analysis.id, name: analysis.name, mode: analysis.mode, status: analysis.status,
    model: analysis.model, created_at: analysis.created_at, summary: analysis.summary ?? null,
  };
  if (format === 'json') {
    downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
      `trafficvision-${analysis.id}-demo-report.json`);
    return;
  }
  const s = analysis.summary;
  const rows: Array<[string, string]> = [
    ['demo', 'true — synthetic results, not live inference'],
    ['id', analysis.id], ['name', analysis.name], ['mode', analysis.mode], ['status', analysis.status],
    ['detection_count', String(s?.detection_count ?? '')], ['unique_objects', String(s?.unique_objects ?? '')],
    ['avg_confidence', String(s?.avg_confidence ?? '')], ['peak_vehicles', String(s?.peak_vehicles ?? '')],
    ['peak_people', String(s?.peak_people ?? '')], ['alerts', String(s?.alerts ?? '')],
    ...Object.entries(s?.counts_by_class ?? {}).map(([k, v]): [string, string] => [`count_${k}`, String(v)]),
  ];
  const csv = 'field,value\n' + rows.map(([k, v]) => `${k},"${v.replace(/"/g, '""')}"`).join('\n');
  downloadBlob(new Blob([csv], { type: 'text/csv' }), `trafficvision-${analysis.id}-demo-report.csv`);
}
