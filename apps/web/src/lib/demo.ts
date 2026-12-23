import type { AlertItem, Analysis, Detection, FrameMetrics, Summary, Zone } from './types';

export const DEMO_W = 1280;
export const DEMO_H = 720;

export interface DemoEntity {
  kind: 'car' | 'truck' | 'bus' | 'motorcycle' | 'person' | 'bicycle';
  trackId: number; x: number; y: number; w: number; h: number;
  color: string; dir: 1 | -1; confidence: number;
}
export interface DemoFrame {
  t: number; entities: DemoEntity[]; detections: Detection[];
  faces: Array<{ x: number; y: number; width: number; height: number }>;
  metrics: FrameMetrics;
}

const wrap = (v: number, span: number) => ((v % span) + span) % span;
const conf = (seed: number, t: number) => Math.min(0.99, Math.max(0.62, 0.86 + 0.1 * Math.sin(seed * 3.7 + t * 0.9)));

interface Spec { kind: DemoEntity['kind']; laneY: number; speed: number; offset: number; dir: 1 | -1; color: string; w: number; h: number }
const VEHICLES: Spec[] = [
  { kind: 'car', laneY: 470, speed: 150, offset: 60, dir: 1, color: '#38bdf8', w: 150, h: 62 },
  { kind: 'car', laneY: 470, speed: 150, offset: 520, dir: 1, color: '#f1f5f9', w: 150, h: 62 },
  { kind: 'truck', laneY: 545, speed: 105, offset: 900, dir: 1, color: '#f59e0b', w: 220, h: 84 },
  { kind: 'car', laneY: 545, speed: 105, offset: 300, dir: 1, color: '#f87171', w: 150, h: 62 },
  { kind: 'bus', laneY: 392, speed: 120, offset: 200, dir: -1, color: '#34d399', w: 240, h: 80 },
  { kind: 'car', laneY: 392, speed: 120, offset: 820, dir: -1, color: '#a78bfa', w: 140, h: 58 },
  { kind: 'motorcycle', laneY: 620, speed: 210, offset: 100, dir: 1, color: '#facc15', w: 84, h: 48 },
  { kind: 'car', laneY: 620, speed: 165, offset: 760, dir: 1, color: '#94a3b8', w: 155, h: 64 },
  { kind: 'bicycle', laneY: 330, speed: 55, offset: 400, dir: 1, color: '#2dd4bf', w: 70, h: 52 },
];
const PEOPLE = [
  { y: 300, speed: 42, offset: 120, dir: 1 as const, color: '#fda4af' },
  { y: 318, speed: 36, offset: 640, dir: -1 as const, color: '#93c5fd' },
  { y: 660, speed: 48, offset: 900, dir: -1 as const, color: '#fcd34d' },
  { y: 672, speed: 40, offset: 240, dir: 1 as const, color: '#6ee7b7' },
];

/** Deterministic synthetic scene at time t (seconds). Same t => same frame, always. */
export function demoFrameAt(t: number): DemoFrame {
  const entities: DemoEntity[] = [];
  VEHICLES.forEach((s, i) => {
    const span = DEMO_W + 520;
    const raw = s.dir === 1 ? s.offset + s.speed * t : s.offset - s.speed * t;
    const x = wrap(raw, span) - 260;
    const bob = Math.sin(t * 6 + i * 2) * 1.2;
    entities.push({ kind: s.kind, trackId: 11 + i * 3, x, y: s.laneY + bob, w: s.w, h: s.h, color: s.color, dir: s.dir, confidence: conf(i + 1, t) });
  });
  PEOPLE.forEach((p, i) => {
    const span = DEMO_W + 200;
    const raw = p.dir === 1 ? p.offset + p.speed * t : p.offset - p.speed * t;
    const x = wrap(raw, span) - 100;
    const step = Math.abs(Math.sin(t * 5 + i * 1.7)) * 4;
    entities.push({ kind: 'person', trackId: 41 + i * 2, x, y: p.y - step, w: 30, h: 74, color: p.color, dir: p.dir, confidence: conf(20 + i, t) });
  });
  const visible = entities.filter(e => e.x + e.w > 0 && e.x < DEMO_W);
  const detections: Detection[] = visible.map(e => ({
    class: e.kind, confidence: e.confidence, track_id: e.trackId,
    bbox: { x: e.x, y: e.y, width: e.w, height: e.h },
  }));
  const faces = visible.filter(e => e.kind === 'person')
    .map(e => ({ x: e.x + 7, y: e.y + 2, width: 16, height: 18 }));
  const vehicles = visible.filter(e => e.kind !== 'person' && e.kind !== 'bicycle').length;
  const people = visible.filter(e => e.kind === 'person').length;
  const densityScore = Math.min(1, vehicles / 9);
  const cleanlinessScore = Math.round(82 + 8 * Math.sin(t * 0.11));
  return {
    t, entities: visible, detections, faces,
    metrics: {
      fps: Math.round(24 + 3 * Math.sin(t * 0.7)),
      latency_ms: Math.round(38 + 9 * Math.abs(Math.sin(t * 0.5))),
      objects: visible.length, people, vehicles,
      density: { level: densityScore > 0.75 ? 'High' : densityScore > 0.45 ? 'Moderate' : 'Low', score: densityScore },
      avg_confidence: detections.length ? detections.reduce((a, d) => a + d.confidence, 0) / detections.length : 0,
      cleanliness: { score: cleanlinessScore, status: cleanlinessScore >= 80 ? 'Clean' : cleanlinessScore >= 60 ? 'Moderate litter' : 'Needs attention' },
    },
  };
}

export function pointInZone(px: number, py: number, zone: Zone): boolean {
  // px,py normalized 0-1
  if (zone.type === 'rectangle' && zone.points.length >= 2) {
    const [a, b] = zone.points;
    return px >= Math.min(a.x, b.x) && px <= Math.max(a.x, b.x) && py >= Math.min(a.y, b.y) && py <= Math.max(a.y, b.y);
  }
  if (zone.type === 'polygon' && zone.points.length >= 3) {
    let inside = false;
    for (let i = 0, j = zone.points.length - 1; i < zone.points.length; j = i++) {
      const xi = zone.points[i].x, yi = zone.points[i].y, xj = zone.points[j].x, yj = zone.points[j].y;
      if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  return false;
}

/** Evaluate zone rules against a demo frame; returns explainable alerts. */
export function evaluateZoneRules(frame: DemoFrame, zones: Zone[]): AlertItem[] {
  const alerts: AlertItem[] = [];
  for (const zone of zones) {
    const inside = frame.detections.filter(d => {
      const cx = (d.bbox.x + d.bbox.width / 2) / DEMO_W;
      const cy = (d.bbox.y + d.bbox.height / 2) / DEMO_H;
      return pointInZone(cx, cy, zone);
    });
    const vehicleCount = inside.filter(d => d.class !== 'person').length;
    const personCount = inside.filter(d => d.class === 'person').length;
    const limit = zone.rules?.vehicle_count_gt;
    if (typeof limit === 'number' && vehicleCount > limit) {
      alerts.push({
        id: `zone-${zone.name}-vehicles`, type: 'zone_vehicle_threshold', severity: 'high',
        timestamp: new Date().toISOString(), zone: zone.name,
        message: `Vehicle count exceeded threshold in ${zone.name}`,
        reason: `${vehicleCount} vehicles detected inside zone "${zone.name}", above the configured limit of ${limit}.`,
        detected: vehicleCount, threshold: limit,
        confidence: inside.length ? Math.max(...inside.map(d => d.confidence)) : 0,
      });
    }
    if (zone.rules?.person_detected && personCount > 0) {
      alerts.push({
        id: `zone-${zone.name}-person`, type: 'person_in_zone', severity: 'medium',
        timestamp: new Date().toISOString(), zone: zone.name,
        message: `Person detected in ${zone.name}`,
        reason: `${personCount} person(s) detected inside restricted zone "${zone.name}".`,
        detected: personCount, threshold: 0,
        confidence: Math.max(...inside.filter(d => d.class === 'person').map(d => d.confidence)),
      });
    }
  }
  return alerts;
}

export const DEMO_SUMMARY: Summary = {
  total_frames_processed: 4320, duration_seconds: 180, detection_count: 18452, unique_objects: 214,
  counts_by_class: { car: 128, truck: 24, bus: 11, motorcycle: 31, person: 46, bicycle: 14 },
  avg_confidence: 0.89, peak_vehicles: 14, peak_people: 9, alerts: 6,
  density_timeline: Array.from({ length: 24 }, (_, i) => ({ t: i * 7.5, value: Math.round(38 + 30 * Math.sin(i / 3.2) + (i % 5) * 3) })),
  model: { name: 'demo', mode: 'synthetic' },
  cleanliness: { score: 84, status: 'Clean' },
};

const now = Date.now();
export const DEMO_ANALYSES: Analysis[] = [
  { id: 'demo-001', name: 'MG Road Junction — Morning Peak', mode: 'traffic', source_type: 'demo', model: 'demo', model_mode: 'synthetic', status: 'COMPLETED', confidence_threshold: 0.5, inference_fps: 10, face_blur_enabled: true, zones: [], summary: DEMO_SUMMARY, created_at: new Date(now - 3600e3 * 5).toISOString() },
  { id: 'demo-002', name: 'Station Forecourt — Pedestrian Flow', mode: 'people', source_type: 'demo', model: 'demo', model_mode: 'synthetic', status: 'COMPLETED', confidence_threshold: 0.45, inference_fps: 8, face_blur_enabled: true, zones: [], summary: { ...DEMO_SUMMARY, detection_count: 9210, unique_objects: 132, peak_people: 17, peak_vehicles: 4, alerts: 2, avg_confidence: 0.87 }, created_at: new Date(now - 3600e3 * 26).toISOString() },
  { id: 'demo-003', name: 'Depot Gate — Safety Watch', mode: 'safety', source_type: 'demo', model: 'demo', model_mode: 'synthetic', status: 'PROCESSING', confidence_threshold: 0.55, inference_fps: 12, face_blur_enabled: true, zones: [], summary: null, created_at: new Date(now - 3600e3 * 1).toISOString() },
  { id: 'demo-004', name: 'Riverside Promenade — Cleanliness', mode: 'environmental', source_type: 'demo', model: 'demo', model_mode: 'synthetic', status: 'QUEUED', confidence_threshold: 0.5, inference_fps: 6, face_blur_enabled: true, zones: [], summary: null, created_at: new Date(now - 1800e3).toISOString() },
];

export const DEMO_ALERTS: AlertItem[] = [
  { id: 'da-1', type: 'congestion', severity: 'high', timestamp: new Date(now - 42 * 60e3).toISOString(), zone: 'North Approach', message: 'Congestion building on north approach', reason: 'Vehicle density stayed above 0.8 for 90 seconds with average speed proxy falling.', detected: 14, threshold: 10, confidence: 0.93, analysis_id: 'demo-001' },
  { id: 'da-2', type: 'person_in_zone', severity: 'medium', timestamp: new Date(now - 95 * 60e3).toISOString(), zone: 'Restricted Bay', message: 'Person detected in Restricted Bay', reason: 'A tracked person entered a zone configured with the person-detected rule.', detected: 1, threshold: 0, confidence: 0.91, analysis_id: 'demo-003' },
  { id: 'da-3', type: 'wrong_way', severity: 'critical', timestamp: new Date(now - 180 * 60e3).toISOString(), zone: 'Exit Lane', message: 'Possible wrong-way vehicle', reason: 'Track direction opposed the configured lane direction for 3.2 seconds.', detected: 'opposing', threshold: 'lane direction', confidence: 0.88, analysis_id: 'demo-001' },
  { id: 'da-4', type: 'cleanliness_drop', severity: 'low', timestamp: new Date(now - 300 * 60e3).toISOString(), zone: 'Promenade', message: 'Cleanliness estimate dropped', reason: 'AI cleanliness estimate fell below the configured floor (estimate, not a measurement).', detected: 58, threshold: 65, confidence: 0.76, analysis_id: 'demo-004' },
];

export const demoAnalytics = () => ({
  totals: { active_analyses: 2, vehicles_detected: 1284, people_detected: 463, alerts: 6, avg_confidence: 0.89, processing_fps: 24 },
  detections_over_time: Array.from({ length: 24 }, (_, i) => ({ label: `${String(i).padStart(2, '0')}:00`, value: Math.round(120 + 260 * Math.max(0, Math.sin((i - 5) / 3.6)) + (i % 4) * 18) })),
  vehicle_distribution: { car: 128, motorcycle: 31, truck: 24, bicycle: 14, bus: 11 },
  alert_frequency: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((label, i) => ({ label, value: [3, 5, 4, 7, 9, 6, 2][i] })),
});
