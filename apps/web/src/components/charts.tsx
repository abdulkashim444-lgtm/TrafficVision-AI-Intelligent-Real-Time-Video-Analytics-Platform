import type { ReactNode } from 'react';

export interface SeriesPoint { label: string; value: number }
const W = 560, H = 190, PAD = 28;

export function ChartCard({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return <section className="card p-5">
    <h3 className="text-sm font-semibold text-slate-100">{title}</h3>
    {sub && <p className="mb-3 mt-0.5 text-xs text-slate-500">{sub}</p>}
    <div className={sub ? '' : 'mt-3'}>{children}</div>
  </section>;
}

export function LineChart({ data, color = '#2dd4bf', unit = '' }: { data: SeriesPoint[]; color?: string; unit?: string }) {
  if (!data.length) return <p className="py-10 text-center text-sm text-slate-500">No data yet</p>;
  const max = Math.max(...data.map(d => d.value), 1) * 1.15;
  const x = (i: number) => PAD + (i / Math.max(1, data.length - 1)) * (W - PAD * 2);
  const y = (v: number) => H - PAD - (v / max) * (H - PAD * 2);
  const line = data.map((d, i) => `${x(i)},${y(d.value)}`).join(' ');
  const peak = data.reduce((a, d) => d.value > a.value ? d : a, data[0]);
  return <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Line chart, peak ${peak.value}${unit} at ${peak.label}`}>
    {[0.25, 0.5, 0.75, 1].map(f => <line key={f} x1={PAD} x2={W - PAD} y1={y(max * f / 1.15)} y2={y(max * f / 1.15)} stroke="rgba(148,184,214,.12)" />)}
    <polygon points={`${PAD},${H - PAD} ${line} ${W - PAD},${H - PAD}`} fill={color} opacity="0.12" />
    <polyline points={line} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
    {data.map((d, i) => i % Math.ceil(data.length / 8) === 0
      ? <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize="10" fill="#64748b">{d.label}</text> : null)}
    <circle cx={x(data.indexOf(peak))} cy={y(peak.value)} r="4" fill={color} />
    <text x={x(data.indexOf(peak))} y={y(peak.value) - 10} textAnchor="middle" fontSize="11" fontWeight="600" fill="#e2e8f0">{peak.value}{unit}</text>
  </svg>;
}

export function BarChart({ data, color = '#38bdf8' }: { data: SeriesPoint[]; color?: string }) {
  if (!data.length) return <p className="py-10 text-center text-sm text-slate-500">No data yet</p>;
  const max = Math.max(...data.map(d => d.value), 1);
  const bw = (W - PAD * 2) / data.length;
  return <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Bar chart: ${data.map(d => `${d.label} ${d.value}`).join(', ')}`}>
    {data.map((d, i) => {
      const h = (d.value / max) * (H - PAD * 2);
      return <g key={d.label + i}>
        <rect x={PAD + i * bw + bw * 0.18} y={H - PAD - h} width={bw * 0.64} height={h} rx="4" fill={color} opacity={0.55 + 0.45 * (d.value / max)} />
        <text x={PAD + i * bw + bw / 2} y={H - PAD - h - 6} textAnchor="middle" fontSize="11" fontWeight="600" fill="#e2e8f0">{d.value}</text>
        <text x={PAD + i * bw + bw / 2} y={H - 8} textAnchor="middle" fontSize="10" fill="#64748b">{d.label}</text>
      </g>;
    })}
  </svg>;
}

const DONUT_COLORS = ['#2dd4bf', '#38bdf8', '#f59e0b', '#a78bfa', '#f87171', '#94a3b8'];
export function DonutChart({ data }: { data: SeriesPoint[] }) {
  const total = data.reduce((a, d) => a + d.value, 0);
  if (!total) return <p className="py-10 text-center text-sm text-slate-500">No data yet</p>;
  const R = 70, C = 2 * Math.PI * R;
  let acc = 0;
  return <div className="flex flex-wrap items-center gap-6">
    <svg viewBox="0 0 190 190" className="h-44 w-44" role="img" aria-label={`Distribution: ${data.map(d => `${d.label} ${d.value}`).join(', ')}`}>
      {data.map((d, i) => {
        const frac = d.value / total; const dash = `${frac * C} ${C}`;
        const offset = -acc * C; acc += frac;
        return <circle key={d.label} cx="95" cy="95" r={R} fill="none" strokeWidth="24"
          stroke={DONUT_COLORS[i % DONUT_COLORS.length]} strokeDasharray={dash} strokeDashoffset={offset}
          transform="rotate(-90 95 95)" />;
      })}
      <text x="95" y="92" textAnchor="middle" fontSize="24" fontWeight="700" fill="#f1f5f9">{total}</text>
      <text x="95" y="112" textAnchor="middle" fontSize="10" fill="#64748b">TOTAL</text>
    </svg>
    <ul className="space-y-2 text-sm">
      {data.map((d, i) => <li key={d.label} className="flex items-center gap-2">
        <span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: DONUT_COLORS[i % DONUT_COLORS.length] }} />
        <span className="capitalize text-slate-300">{d.label}</span>
        <span className="ml-auto pl-6 font-semibold text-slate-100">{d.value}</span>
        <span className="text-xs text-slate-500">({Math.round((d.value / total) * 100)}%)</span>
      </li>)}
    </ul>
  </div>;
}
