import { DEMO_H, DEMO_W, type DemoEntity, type DemoFrame } from '../../lib/demo';
import type { BBox, Detection, Zone, ZonePoint } from '../../lib/types';

export const CLASS_COLORS: Record<string, string> = {
  car: '#2dd4bf', truck: '#f59e0b', bus: '#38bdf8', motorcycle: '#facc15',
  person: '#fbbf24', bicycle: '#a78bfa', vehicle: '#2dd4bf', motion: '#94a3b8',
};

/** Draw the synthetic demo scene (road, buildings, vehicles, people). */
export function drawDemoScene(ctx: CanvasRenderingContext2D, frame: DemoFrame) {
  const W = DEMO_W, H = DEMO_H;
  const sky = ctx.createLinearGradient(0, 0, 0, 360);
  sky.addColorStop(0, '#0a1521'); sky.addColorStop(1, '#122334');
  ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
  // buildings
  const buildings: Array<[number, number, number]> = [[20, 90, 150], [190, 60, 120], [330, 110, 170], [760, 70, 140], [920, 100, 160], [1100, 55, 150]];
  for (const [x, y, w] of buildings) {
    ctx.fillStyle = '#0d1a28'; ctx.fillRect(x, y, w, 270 - y);
    ctx.strokeStyle = 'rgba(148,184,214,.16)'; ctx.strokeRect(x, y, w, 270 - y);
    for (let r = 0; r < 5; r++) for (let c = 0; c < Math.floor(w / 34); c++) {
      ctx.fillStyle = (r * 7 + c * 3 + x) % 5 === 0 ? 'rgba(251,191,36,.85)' : '#1b3049';
      ctx.fillRect(x + 12 + c * 34, y + 16 + r * 34, 16, 20);
    }
  }
  // sidewalks + road
  ctx.fillStyle = '#182630'; ctx.fillRect(0, 270, W, 90);
  ctx.fillStyle = '#0a1119'; ctx.fillRect(0, 360, W, 300);
  ctx.fillStyle = '#182630'; ctx.fillRect(0, 660, W, 60);
  ctx.fillStyle = 'rgba(226,232,240,.5)';
  for (const y of [448, 532, 612]) for (let x = 0; x < W; x += 90) ctx.fillRect(x, y, 52, 5);
  // crosswalk
  ctx.fillStyle = 'rgba(226,232,240,.28)';
  for (let y = 372; y < 650; y += 42) ctx.fillRect(596, y, 88, 22);
  // street lights
  for (const x of [140, 460, 820, 1140]) {
    ctx.strokeStyle = '#334155'; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.moveTo(x, 360); ctx.lineTo(x, 268); ctx.lineTo(x + 34, 268); ctx.stroke();
    ctx.fillStyle = '#fde68a'; ctx.beginPath(); ctx.arc(x + 38, 272, 7, 0, Math.PI * 2); ctx.fill();
    const glow = ctx.createRadialGradient(x + 38, 272, 4, x + 38, 272, 90);
    glow.addColorStop(0, 'rgba(253,230,138,.20)'); glow.addColorStop(1, 'rgba(253,230,138,0)');
    ctx.fillStyle = glow; ctx.fillRect(x - 60, 180, 200, 190);
  }
  for (const e of frame.entities) drawEntity(ctx, e);
}

function drawEntity(ctx: CanvasRenderingContext2D, e: DemoEntity) {
  const { x, y, w, h } = e;
  ctx.save();
  if (e.kind === 'person') {
    ctx.fillStyle = '#fcd9b8'; ctx.beginPath(); ctx.arc(x + w / 2, y + 11, 9, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = e.color; roundRect(ctx, x + 6, y + 21, w - 12, 30, 7); ctx.fill();
    ctx.strokeStyle = '#1e293b'; ctx.lineWidth = 6; ctx.lineCap = 'round';
    const swing = Math.sin(performance.now() / 160 + e.trackId) * 7 * e.dir;
    ctx.beginPath(); ctx.moveTo(x + w / 2, y + 50); ctx.lineTo(x + w / 2 + swing, y + h - 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + w / 2, y + 50); ctx.lineTo(x + w / 2 - swing, y + h - 2); ctx.stroke();
  } else if (e.kind === 'bicycle' || e.kind === 'motorcycle') {
    ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 5;
    for (const wx of [x + 14, x + w - 14]) { ctx.beginPath(); ctx.arc(wx, y + h - 12, 12, 0, Math.PI * 2); ctx.stroke(); }
    ctx.strokeStyle = e.color; ctx.lineWidth = 5; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x + 14, y + h - 12); ctx.lineTo(x + w / 2, y + 14); ctx.lineTo(x + w - 14, y + h - 12); ctx.stroke();
    ctx.fillStyle = '#fcd9b8'; ctx.beginPath(); ctx.arc(x + w / 2 + 4, y + 2, 8, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = e.color; ctx.beginPath(); ctx.moveTo(x + w / 2, y + 10); ctx.lineTo(x + w / 2 - 4, y + 30); ctx.stroke();
  } else {
    ctx.fillStyle = 'rgba(0,0,0,.35)'; roundRect(ctx, x + 4, y + h - 8, w - 8, 12, 6); ctx.fill();
    ctx.fillStyle = e.color; roundRect(ctx, x, y + h * 0.32, w, h * 0.6, 10); ctx.fill();
    ctx.fillStyle = shade(e.color);
    if (e.kind === 'bus' || e.kind === 'truck') { roundRect(ctx, x + 6, y, w - 12, h * 0.72, 8); ctx.fill(); }
    else { roundRect(ctx, x + w * 0.2, y, w * 0.56, h * 0.45, 10); ctx.fill(); }
    ctx.fillStyle = 'rgba(15,23,42,.85)';
    if (e.kind === 'bus') { for (let i = 0; i < 5; i++) ctx.fillRect(x + 14 + i * (w / 5), y + 10, w / 5 - 14, h * 0.3); }
    else if (e.kind !== 'truck') { roundRect(ctx, x + w * 0.26, y + 6, w * 0.44, h * 0.3, 6); ctx.fill(); }
    ctx.fillStyle = '#fde68a';
    ctx.fillRect(e.dir === 1 ? x + w - 8 : x + 2, y + h * 0.55, 6, 9);
    ctx.fillStyle = '#0f172a'; ctx.strokeStyle = '#475569'; ctx.lineWidth = 3;
    for (const wx of [x + w * 0.22, x + w * 0.78]) {
      ctx.beginPath(); ctx.arc(wx, y + h - 6, Math.min(15, h * 0.22), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
  }
  ctx.restore();
}
function shade(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.max(0, (n >> 16) - 45), g = Math.max(0, ((n >> 8) & 255) - 45), b = Math.max(0, (n & 255) - 45);
  return `rgb(${r},${g},${b})`;
}
export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

export interface OverlayOptions {
  detections: Detection[]; faces: BBox[]; zones: Zone[];
  draft: ZonePoint[]; draftType: Zone['type'] | null; hover: ZonePoint | null;
  showDetections: boolean; showLabels: boolean; showZones: boolean; faceBlur: boolean;
  frameW: number; frameH: number; video?: HTMLVideoElement | null;
  /** Yellow counting lines (fractions of frame height) for speed calibration. */
  countingLines?: { lineAFrac: number; lineBFrac: number } | null;
}

export function drawOverlay(ctx: CanvasRenderingContext2D, o: OverlayOptions) {
  const { frameW: W, frameH: H } = o;
  ctx.clearRect(0, 0, W, H);
  const fontPx = Math.max(13, W / 72);
  if (o.showZones) for (const z of o.zones) drawZone(ctx, z, W, H, fontPx);
  if (o.countingLines) {
    const lines: Array<[number, string]> = [
      [o.countingLines.lineAFrac * H, 'Northbound'],
      [o.countingLines.lineBFrac * H, 'Southbound'],
    ];
    for (const [y, label] of lines) {
      ctx.strokeStyle = '#facc15'; ctx.lineWidth = Math.max(2, W / 480);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      ctx.font = `700 ${fontPx}px system-ui, sans-serif`; ctx.fillStyle = '#facc15';
      ctx.fillText(label, 8, y - 6);
    }
  }
  if (o.draftType && o.draft.length) {
    const pts = o.hover && o.draftType !== 'rectangle' ? [...o.draft, o.hover] : o.draft;
    ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 2; ctx.setLineDash([7, 5]);
    ctx.beginPath();
    if (o.draftType === 'rectangle' && o.hover) {
      const a = o.draft[0];
      ctx.rect(Math.min(a.x, o.hover.x) * W, Math.min(a.y, o.hover.y) * H,
        Math.abs(o.hover.x - a.x) * W, Math.abs(o.hover.y - a.y) * H);
    } else {
      pts.forEach((p, i) => i === 0 ? ctx.moveTo(p.x * W, p.y * H) : ctx.lineTo(p.x * W, p.y * H));
      if (o.draftType === 'polygon' && pts.length > 2) ctx.closePath();
    }
    ctx.stroke(); ctx.setLineDash([]);
    for (const p of o.draft) { ctx.fillStyle = '#fbbf24'; ctx.beginPath(); ctx.arc(p.x * W, p.y * H, 5, 0, Math.PI * 2); ctx.fill(); }
  }
  if (o.showDetections) for (const d of o.detections) {
    const { x, y, width: w, height: h } = d.bbox;
    if (x + w < 0 || x > W) continue;
    const color = d.overspeed ? '#ef4444' : d.class.toLowerCase() === 'person' ? '#fbbf24' : '#22c55e';
    ctx.strokeStyle = color; ctx.lineWidth = 2.5;
    ctx.strokeRect(x, y, w, h);
    // corner accents
    ctx.lineWidth = 4; const c = Math.min(16, w / 4, h / 4);
    ctx.beginPath();
    ctx.moveTo(x, y + c); ctx.lineTo(x, y); ctx.lineTo(x + c, y);
    ctx.moveTo(x + w - c, y + h); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w, y + h - c);
    ctx.stroke();
    if (o.showLabels) {
      const label = `${d.track_id !== undefined ? `ID ${d.track_id} | ` : ''}${d.class.toLowerCase()} ${d.confidence.toFixed(2)}${d.speed_kmh != null && d.speed_kmh > 1 ? ` · ${Math.round(d.speed_kmh)} km/h` : ''}${d.overspeed ? ' · OVERSPEED' : ''}`;
      ctx.font = `700 ${fontPx}px ui-monospace, monospace`;
      const tw = ctx.measureText(label).width + 14;
      const ly = Math.max(0, y - fontPx - 10);
      ctx.fillStyle = d.overspeed ? 'rgba(185,28,28,0.92)' : 'rgba(0,0,0,0.72)'; ctx.fillRect(x, ly, tw, fontPx + 9);
      ctx.fillStyle = '#ffffff'; ctx.fillText(label, x + 7, ly + fontPx + 1);
    }
  }
  if (o.faceBlur) for (const f of o.faces) pixelate(ctx, f, o.video ?? null, W, H);
}

function drawZone(ctx: CanvasRenderingContext2D, z: Zone, W: number, H: number, fontPx: number) {
  if (!z.points.length) return;
  ctx.strokeStyle = z.color; ctx.lineWidth = 2.5; ctx.setLineDash(z.type === 'line' ? [] : [8, 6]);
  ctx.beginPath();
  if (z.type === 'rectangle' && z.points.length >= 2) {
    const [a, b] = z.points;
    ctx.rect(Math.min(a.x, b.x) * W, Math.min(a.y, b.y) * H, Math.abs(b.x - a.x) * W, Math.abs(b.y - a.y) * H);
  } else {
    z.points.forEach((p, i) => i === 0 ? ctx.moveTo(p.x * W, p.y * H) : ctx.lineTo(p.x * W, p.y * H));
    if (z.type === 'polygon') ctx.closePath();
  }
  ctx.stroke(); ctx.setLineDash([]);
  if (z.type !== 'line') {
    ctx.fillStyle = z.color + '22';
    if (z.type === 'rectangle' && z.points.length >= 2) {
      const [a, b] = z.points;
      ctx.fillRect(Math.min(a.x, b.x) * W, Math.min(a.y, b.y) * H, Math.abs(b.x - a.x) * W, Math.abs(b.y - a.y) * H);
    } else ctx.fill();
  }
  const p0 = z.points[0];
  ctx.font = `700 ${fontPx - 1}px ui-monospace, monospace`;
  const label = `ZONE · ${z.name.toUpperCase()}`;
  const tw = ctx.measureText(label).width + 12;
  ctx.fillStyle = z.color; roundRect(ctx, p0.x * W, Math.max(0, p0.y * H - fontPx - 8), tw, fontPx + 7, 4); ctx.fill();
  ctx.fillStyle = '#070b10'; ctx.fillText(label, p0.x * W + 6, Math.max(fontPx, p0.y * H - 4));
}

function pixelate(ctx: CanvasRenderingContext2D, f: BBox, video: HTMLVideoElement | null, W: number, H: number) {
  const x = Math.max(0, f.x - 3), y = Math.max(0, f.y - 3);
  const w = Math.min(W - x, f.width + 6), h = Math.min(H - y, f.height + 6);
  if (w <= 0 || h <= 0) return;
  if (video && video.readyState >= 2 && video.videoWidth) {
    // Real pixelation: sample the video region down to a few pixels and scale back up.
    const sx = (x / W) * video.videoWidth, sy = (y / H) * video.videoHeight;
    const sw = (w / W) * video.videoWidth, sh = (h / H) * video.videoHeight;
    const tmp = document.createElement('canvas'); tmp.width = 6; tmp.height = 6;
    const tctx = tmp.getContext('2d');
    if (tctx) {
      tctx.drawImage(video, sx, sy, sw, sh, 0, 0, 6, 6);
      ctx.save(); ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tmp, 0, 0, 6, 6, x, y, w, h); ctx.restore();
    }
  } else {
    // Demo scene lives on another canvas: mosaic blocks read clearly as face blur.
    const cells = 5, cw = w / cells, ch = h / cells;
    for (let i = 0; i < cells; i++) for (let j = 0; j < cells; j++) {
      ctx.fillStyle = (i + j) % 2 ? 'rgba(148,163,184,.92)' : 'rgba(71,85,105,.92)';
      ctx.fillRect(x + i * cw, y + j * ch, cw + 0.5, ch + 0.5);
    }
  }
  ctx.strokeStyle = 'rgba(45,212,191,.8)'; ctx.lineWidth = 1.5; ctx.strokeRect(x, y, w, h);
}
