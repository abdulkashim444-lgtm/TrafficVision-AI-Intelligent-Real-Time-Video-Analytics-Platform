import { useState, type FormEvent } from 'react';
import { Button, ProgressBar, Toggle } from '../../components/ui';
import AlertPanel from '../../components/AlertPanel';
import { fmtNum, fmtPct } from '../../lib/format';
import type { AlertItem, FrameMetrics, Zone } from '../../lib/types';

export function MetricsPanel({ metrics, alerts, modelLabel, threshold, status }: {
  metrics: FrameMetrics; alerts: AlertItem[]; modelLabel: string; threshold: number; status: string;
}) {
  const density = metrics.density;
  const clean = metrics.cleanliness;
  const rows: Array<[string, string]> = [
    ['Processing FPS', metrics.fps !== undefined ? `${fmtNum(metrics.fps)} fps` : '—'],
    ['Latency', metrics.latency_ms !== undefined ? `${fmtNum(metrics.latency_ms)} ms` : '—'],
    ['Objects', fmtNum(metrics.objects)],
    ['People', fmtNum(metrics.people)],
    ['Vehicles', fmtNum(metrics.vehicles)],
    ['Avg confidence', fmtPct(metrics.avg_confidence)],
  ];
  return (
    <div className="space-y-4">
      <section className="card p-5" aria-label="Live AI analysis metrics">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-sm font-bold tracking-wide">
            <span className="live-dot h-2 w-2 rounded-full bg-red-400" /> LIVE AI ANALYSIS
          </h2>
          <span className="rounded-full border border-line bg-panel2 px-2.5 py-0.5 text-[11px] font-semibold text-slate-300">{status}</span>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-3">
          {rows.map(([k, v]) => (
            <div key={k} className="rounded-xl bg-panel2 p-3">
              <dt className="text-[10px] font-semibold uppercase tracking-widest text-slate-500">{k}</dt>
              <dd className="mt-1 text-xl font-bold">{v}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-4 space-y-4">
          <div>
            <div className="mb-1.5 flex items-center justify-between text-sm">
              <span className="text-slate-400">Traffic density</span>
              <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${density?.level === 'High' ? 'bg-red-500/15 text-red-300' : density?.level === 'Moderate' ? 'bg-amber-400/15 text-amber-300' : 'bg-emerald-400/15 text-emerald-300'}`}>
                {density ? `${density.level} · ${Math.round(density.score * 100)}%` : '—'}
              </span>
            </div>
            <ProgressBar value={(density?.score ?? 0) * 100} />
          </div>
          <div>
            <div className="mb-1.5 flex items-center justify-between text-sm">
              <span className="text-slate-400">Cleanliness <span className="text-[11px] text-slate-500">(AI estimate)</span></span>
              <span className="font-bold text-accent">{clean ? `${Math.round(clean.score)}/100${clean.status ? ` · ${clean.status}` : ''}` : '—'}</span>
            </div>
            <ProgressBar value={clean?.score ?? 0} />
          </div>
        </div>
        <dl className="mt-4 space-y-1.5 border-t border-line pt-4 text-xs">
          <div className="flex justify-between"><dt className="text-slate-500">Model</dt><dd className="font-semibold">{modelLabel}</dd></div>
          <div className="flex justify-between"><dt className="text-slate-500">Confidence threshold</dt><dd className="font-semibold">{threshold.toFixed(2)}</dd></div>
        </dl>
      </section>
      <section aria-label="Active alerts">
        <h2 className="mb-3 text-sm font-bold tracking-wide">Active alerts</h2>
        <AlertPanel alerts={alerts} />
      </section>
    </div>
  );
}

export interface OverlayToggles { detections: boolean; labels: boolean; zones: boolean; faceBlur: boolean }
export function OverlayControls({ value, onChange }: { value: OverlayToggles; onChange: (v: OverlayToggles) => void }) {
  return (
    <section className="card space-y-4 p-5" aria-label="Overlay options">
      <h2 className="text-sm font-bold tracking-wide">Overlay</h2>
      <Toggle checked={value.detections} onChange={v => onChange({ ...value, detections: v })} label="Detections" />
      <Toggle checked={value.labels} onChange={v => onChange({ ...value, labels: v })} label="Tracking labels" description="Class, track ID and confidence" />
      <Toggle checked={value.zones} onChange={v => onChange({ ...value, zones: v })} label="Zones" />
      <Toggle checked={value.faceBlur} onChange={v => onChange({ ...value, faceBlur: v })} label="Face blur"
        description={value.faceBlur ? 'Privacy protection enabled.' : 'Faces visible — not recommended.'} />
    </section>
  );
}

export type DrawMode = 'none' | Zone['type'];
export function ZoneEditor({ zones, drawMode, setDrawMode, pending, onSave, onDelete, onCancelDraft }: {
  zones: Zone[]; drawMode: DrawMode; setDrawMode: (m: DrawMode) => void;
  pending: { type: Zone['type']; points: Zone['points'] } | null;
  onSave: (z: Zone) => void; onDelete: (index: number) => void; onCancelDraft: () => void;
}) {
  const [name, setName] = useState('');
  const [color, setColor] = useState('#fbbf24');
  const [vehicleLimit, setVehicleLimit] = useState('');
  const [personRule, setPersonRule] = useState(false);

  function save(e: FormEvent) {
    e.preventDefault();
    if (!pending) return;
    onSave({
      name: name.trim() || `Zone ${zones.length + 1}`, type: pending.type, points: pending.points, color,
      rules: {
        ...(vehicleLimit !== '' ? { vehicle_count_gt: Number(vehicleLimit) } : {}),
        ...(personRule ? { person_detected: true } : {}),
      },
    });
    setName(''); setVehicleLimit(''); setPersonRule(false);
  }
  const hint = drawMode === 'rectangle' ? 'Drag on the video to draw the rectangle.'
    : drawMode === 'polygon' ? 'Click to add points. Double-click or press Enter to close. Esc cancels.'
    : drawMode === 'line' ? 'Click two points to place the counting line. Esc cancels.' : null;

  return (
    <section className="card p-5" aria-label="Zone editor">
      <h2 className="text-sm font-bold tracking-wide">Zones & rules</h2>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Draw zone">
        {(['rectangle', 'polygon', 'line'] as const).map(t => (
          <Button key={t} variant={drawMode === t ? 'primary' : 'ghost'} className="px-3 py-2 capitalize"
            aria-pressed={drawMode === t} onClick={() => setDrawMode(drawMode === t ? 'none' : t)}>
            {t === 'rectangle' ? '▭ Rectangle' : t === 'polygon' ? '⬡ Polygon' : '╱ Line'}
          </Button>
        ))}
      </div>
      {hint && <p className="mt-2.5 text-xs text-amber-300" role="status">{hint}</p>}

      {pending && (
        <form onSubmit={save} className="mt-4 space-y-3 rounded-xl border border-amber-400/30 bg-amber-400/[0.05] p-4">
          <p className="text-sm font-semibold">New {pending.type} zone</p>
          <div>
            <label htmlFor="zone-name" className="label">Zone name</label>
            <input id="zone-name" className="input" value={name} onChange={e => setName(e.target.value)} placeholder="Junction A" autoFocus />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="zone-color" className="label">Color</label>
              <input id="zone-color" type="color" value={color} onChange={e => setColor(e.target.value)}
                className="h-10 w-full cursor-pointer rounded-xl border border-line bg-panel2 p-1" />
            </div>
            <div>
              <label htmlFor="zone-vehicles" className="label">Alert if vehicles &gt;</label>
              <input id="zone-vehicles" type="number" min={0} className="input" value={vehicleLimit}
                onChange={e => setVehicleLimit(e.target.value)} placeholder="e.g. 3" />
            </div>
          </div>
          <label className="flex cursor-pointer items-center gap-2.5 text-sm">
            <input type="checkbox" checked={personRule} onChange={e => setPersonRule(e.target.checked)} className="h-4 w-4 accent-teal-400" />
            Alert when a person is detected in this zone
          </label>
          <div className="flex gap-2">
            <Button type="submit" className="flex-1">Save zone</Button>
            <Button type="button" variant="ghost" onClick={onCancelDraft}>Discard</Button>
          </div>
        </form>
      )}

      {zones.length > 0 && (
        <ul className="mt-4 space-y-2">
          {zones.map((z, i) => (
            <li key={(z.id ?? z.name) + i} className="flex items-center gap-2.5 rounded-xl bg-panel2 px-3.5 py-2.5 text-sm">
              <span aria-hidden className="h-3 w-3 shrink-0 rounded-sm" style={{ background: z.color }} />
              <span className="min-w-0 flex-1 truncate font-medium">{z.name}</span>
              <span className="text-[11px] capitalize text-slate-500">{z.type}</span>
              {z.rules?.vehicle_count_gt !== undefined && <span className="text-[11px] text-slate-400">vehicles &gt; {String(z.rules.vehicle_count_gt)}</span>}
              {z.rules?.person_detected ? <span className="text-[11px] text-slate-400">person rule</span> : null}
              <button onClick={() => onDelete(i)} aria-label={`Delete zone ${z.name}`}
                className="btn-focus rounded-lg px-2 py-1 text-slate-400 transition hover:text-red-300">✕</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
