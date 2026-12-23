import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, DemoBadge, EmptyState, ErrorState, LoadingState, PageHeader } from '../components/ui';
import { useAsync } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import type { Zone } from '../lib/types';

const DEMO_ZONES: Zone[] = [
  { id: 'dz-1', name: 'Junction A', type: 'rectangle', color: '#fbbf24', points: [{ x: 0.55, y: 0.48 }, { x: 0.92, y: 0.88 }], rules: { vehicle_count_gt: 3 } },
  { id: 'dz-2', name: 'Restricted Bay', type: 'polygon', color: '#f87171', points: [{ x: 0.05, y: 0.35 }, { x: 0.3, y: 0.35 }, { x: 0.3, y: 0.6 }, { x: 0.05, y: 0.6 }], rules: { person_detected: true } },
];

export default function Zones() {
  const { demo } = useAuth();
  const [localZones, setLocalZones] = useState<Zone[] | null>(null);
  const { data, loading, error, reload } = useAsync<Zone[]>(
    async () => demo ? DEMO_ZONES : (await api.listZones()).items, [demo]);
  const zones = localZones ?? data ?? [];
  const [name, setName] = useState('');
  const [type, setType] = useState<Zone['type']>('rectangle');
  const [color, setColor] = useState('#2dd4bf');
  const [vehicleLimit, setVehicleLimit] = useState('');
  const [personRule, setPersonRule] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(e: FormEvent) {
    e.preventDefault(); setNotice(null);
    const zone: Zone = {
      name: name.trim() || 'Untitled zone', type, color,
      // Default placement; refine by drawing in Live Monitoring.
      points: type === 'line' ? [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }]
        : [{ x: 0.25, y: 0.25 }, { x: 0.75, y: 0.75 }],
      rules: {
        ...(vehicleLimit !== '' ? { vehicle_count_gt: Number(vehicleLimit) } : {}),
        ...(personRule ? { person_detected: true } : {}),
      },
    };
    setBusy(true);
    try {
      if (demo) { setLocalZones([...zones, { ...zone, id: `dz-${Date.now()}` }]); setNotice('Demo zone added locally (synthetic workspace).'); }
      else { await api.createZone(zone); setLocalZones(null); reload(); setNotice(`Zone "${zone.name}" created.`); }
      setName(''); setVehicleLimit(''); setPersonRule(false);
    } catch (err) { setNotice(err instanceof Error ? err.message : 'Could not create zone'); }
    finally { setBusy(false); }
  }
  async function remove(z: Zone, i: number) {
    setNotice(null);
    try {
      if (!demo && z.id) await api.deleteZone(z.id);
      setLocalZones(zones.filter((_, j) => j !== i));
      if (!demo) reload();
    } catch (err) { setNotice(err instanceof Error ? err.message : 'Delete failed'); }
  }

  return (
    <div className="anim-slide-in">
      <PageHeader title="Zones" sub="Geofenced regions with alert rules."
        action={demo ? <DemoBadge /> : undefined} />
      <p className="mb-5 max-w-3xl text-sm leading-relaxed text-slate-400">
        Tip: zones are easiest to place by <Link to="/app/live/demo" className="font-semibold text-accent hover:underline">drawing them directly on the video in Live Monitoring</Link> —
        rectangle (drag), polygon (click points, Enter to close) or line (two clicks). Zones created here start centered; redraw in Live view to position precisely.
      </p>
      {notice && <p role="status" className="mb-4 rounded-xl border border-accent/30 bg-accent/[0.07] px-4 py-3 text-sm text-teal-200">{notice}</p>}
      <div className="grid items-start gap-5 lg:grid-cols-[380px_1fr]">
        <Card className="p-5">
          <h2 className="text-sm font-bold tracking-wide">Create zone</h2>
          <form onSubmit={create} className="mt-4 space-y-4">
            <div><label htmlFor="z-name" className="label">Name</label>
              <input id="z-name" className="input" value={name} onChange={e => setName(e.target.value)} placeholder="North Approach" required /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><label htmlFor="z-type" className="label">Type</label>
                <select id="z-type" className="input capitalize" value={type} onChange={e => setType(e.target.value as Zone['type'])}>
                  <option value="rectangle">Rectangle</option><option value="polygon">Polygon</option><option value="line">Line</option>
                </select></div>
              <div><label htmlFor="z-color" className="label">Color</label>
                <input id="z-color" type="color" value={color} onChange={e => setColor(e.target.value)}
                  className="h-[42px] w-full cursor-pointer rounded-xl border border-line bg-panel2 p-1" /></div>
            </div>
            <div><label htmlFor="z-vehicles" className="label">Alert if vehicles &gt;</label>
              <input id="z-vehicles" type="number" min={0} className="input" value={vehicleLimit}
                onChange={e => setVehicleLimit(e.target.value)} placeholder="Leave empty for no rule" /></div>
            <label className="flex cursor-pointer items-center gap-2.5 text-sm">
              <input type="checkbox" checked={personRule} onChange={e => setPersonRule(e.target.checked)} className="h-4 w-4 accent-teal-400" />
              Alert when a person is detected
            </label>
            <Button type="submit" className="w-full" disabled={busy}>{busy ? 'Creating…' : 'Create zone'}</Button>
          </form>
        </Card>
        <div>
          {loading ? <LoadingState label="Loading zones…" />
            : error ? <ErrorState message={error} onRetry={reload} />
            : !zones.length ? <EmptyState title="No zones yet" body="Create one here, or draw it on the video in Live Monitoring." />
            : <ul className="space-y-3">{zones.map((z, i) => (
                <li key={(z.id ?? z.name) + i} className="card flex flex-wrap items-center gap-3 p-4">
                  <span aria-hidden className="h-4 w-4 rounded" style={{ background: z.color }} />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{z.name}{demo && <span className="ml-2 text-[10px] font-bold uppercase text-amber-300">demo</span>}</p>
                    <p className="text-xs capitalize text-slate-500">
                      {z.type} · {z.points?.length ?? 0} points
                      {z.rules?.vehicle_count_gt !== undefined && ` · alert if vehicles > ${String(z.rules.vehicle_count_gt)}`}
                      {z.rules?.person_detected ? ' · person rule' : ''}
                    </p>
                  </div>
                  <Link to="/app/live/demo" className="btn-focus rounded-lg bg-white/[0.05] px-3 py-1.5 text-xs font-semibold hover:bg-white/[0.1]">Open in Live</Link>
                  <button onClick={() => remove(z, i)} aria-label={`Delete zone ${z.name}`}
                    className="btn-focus rounded-lg bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-500/20">Delete</button>
                </li>))}
              </ul>}
        </div>
      </div>
    </div>
  );
}
