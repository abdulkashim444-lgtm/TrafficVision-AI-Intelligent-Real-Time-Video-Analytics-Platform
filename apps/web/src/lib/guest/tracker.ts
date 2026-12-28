/**
 * Guest-mode tracking, counting-line and speed-estimation logic.
 *
 * Pure functions/classes with no DOM or model dependencies so they can be
 * unit-tested directly. Coordinates are in video pixels; time is video time
 * in seconds.
 *
 * Speed is an ESTIMATE: it is only as good as the user's calibration
 * (the real-world distance between the two counting lines). It is not
 * enforcement-grade and the UI labels it as an estimate everywhere.
 */

export interface RawDetection {
  className: string;
  score: number;
  /** [x, y, width, height] in video pixels */
  bbox: [number, number, number, number];
}

export type Direction = 'northbound' | 'southbound' | 'unknown';

export interface TrackPoint { t: number; cx: number; cy: number }

export interface Track {
  id: number;
  className: string;
  confidence: number;
  bbox: [number, number, number, number];
  history: TrackPoint[];
  firstSeen: number;
  lastSeen: number;
  misses: number;
  direction: Direction;
  /** Estimated speed in km/h, null until enough movement is observed. */
  speedKmh: number | null;
  /** 'lines' = measured between the two counting lines, 'calibrated' = pixels-per-meter. */
  speedSource: 'lines' | 'calibrated' | null;
  countedNorth: boolean;
  countedSouth: boolean;
  /** Video time when the track centre crossed each line (for line-to-line speed). */
  crossedLineAAt: number | null;
  crossedLineBAt: number | null;
}

export interface Calibration {
  /** Y position of the upper counting line, fraction of frame height (0-1). */
  lineAFrac: number;
  /** Y position of the lower counting line, fraction of frame height (0-1). */
  lineBFrac: number;
  /** Real-world distance between the two lines, in meters (user calibration). */
  distanceMeters: number;
  frameHeight: number;
}

export const DEFAULT_CALIBRATION: Omit<Calibration, 'frameHeight'> = {
  lineAFrac: 0.35,
  lineBFrac: 0.65,
  distanceMeters: 25,
};

export function iou(a: [number, number, number, number], b: [number, number, number, number]): number {
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  if (inter <= 0) return 0;
  const union = a[2] * a[3] + b[2] * b[3] - inter;
  return union > 0 ? inter / union : 0;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((p, q) => p - q);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Estimate speed (km/h) from a track's centre history.
 *
 * Pixels-per-meter comes from the calibration: the two counting lines are
 * `distanceMeters` apart in the real world and |lineB-lineA| pixels apart
 * in the frame. Segment speeds over the recent window are median-smoothed
 * so one jittery detection does not spike the reading. Vertical (road-axis)
 * displacement is used, matching the line-to-line geometry.
 */
export function estimateSpeedKmh(
  history: TrackPoint[],
  calibration: Calibration,
  windowSeconds = 1.2,
): number | null {
  if (history.length < 2) return null;
  const lineGapPx = Math.abs(calibration.lineBFrac - calibration.lineAFrac) * calibration.frameHeight;
  if (lineGapPx < 4 || calibration.distanceMeters <= 0) return null;
  const pxPerMeter = lineGapPx / calibration.distanceMeters;
  const latest = history[history.length - 1];
  const pts = history.filter(p => p.t >= latest.t - windowSeconds);
  if (pts.length < 2 || pts[pts.length - 1].t - pts[0].t < 0.15) return null;
  // Least-squares slope of cy vs t (px/s): one jittery box among many
  // barely moves the fit, unlike per-segment speeds.
  const n = pts.length;
  const meanT = pts.reduce((a, p) => a + p.t, 0) / n;
  const meanY = pts.reduce((a, p) => a + p.cy, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of pts) {
    num += (p.t - meanT) * (p.cy - meanY);
    den += (p.t - meanT) ** 2;
  }
  if (den <= 0) return null;
  // Also compute median segment speed and take the smaller of the two as a
  // guard against a systematically drifting box.
  const segSpeeds: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const dt = pts[i].t - pts[i - 1].t;
    if (dt > 0.01) segSpeeds.push((Math.abs(pts[i].cy - pts[i - 1].cy) / pxPerMeter / dt) * 3.6);
  }
  const regressionKmh = (Math.abs(num / den) / pxPerMeter) * 3.6;
  const v = segSpeeds.length ? Math.min(regressionKmh, median(segSpeeds)) : regressionKmh;
  // Implausible readings (tracking glitch) are dropped rather than shown.
  return v > 250 ? null : v;
}

/** Speed from crossing both counting lines: distance / elapsed time. */
export function lineCrossingSpeedKmh(distanceMeters: number, tA: number, tB: number): number | null {
  const dt = Math.abs(tB - tA);
  if (dt < 0.05 || distanceMeters <= 0) return null;
  const v = (distanceMeters / dt) * 3.6;
  return v > 250 ? null : v;
}

export interface TrackerResult {
  /** Tracks visible in the latest frame. */
  active: Track[];
  /** Every track ever created (for the vehicle table / counts). */
  all: Track[];
  northbound: number;
  southbound: number;
}

export class GuestTracker {
  private tracks: Track[] = [];
  private nextId = 1;
  northbound = 0;
  southbound = 0;

  constructor(
    private iouThreshold = 0.25,
    private maxMisses = 12,
  ) {}

  reset() {
    this.tracks = [];
    this.nextId = 1;
    this.northbound = 0;
    this.southbound = 0;
  }

  update(detections: RawDetection[], t: number, calibration: Calibration): TrackerResult {
    const lineA = calibration.lineAFrac * calibration.frameHeight;
    const lineB = calibration.lineBFrac * calibration.frameHeight;

    // Greedy best-IoU assignment, same class preferred.
    const candidates: Array<{ same: number; score: number; track: Track; detIdx: number }> = [];
    for (const track of this.tracks) {
      if (track.misses > this.maxMisses) continue;
      detections.forEach((det, detIdx) => {
        const overlap = iou(track.bbox, det.bbox);
        // Fast vehicles at browser detection rates can move more than a box
        // height between frames (IoU = 0), so also gate on centre distance.
        const tcx = track.bbox[0] + track.bbox[2] / 2;
        const tcy = track.bbox[1] + track.bbox[3] / 2;
        const dcx = det.bbox[0] + det.bbox[2] / 2;
        const dcy = det.bbox[1] + det.bbox[3] / 2;
        const dist = Math.hypot(dcx - tcx, dcy - tcy);
        const gate = 2.2 * Math.max(track.bbox[2], track.bbox[3], det.bbox[2], det.bbox[3]);
        if (overlap >= this.iouThreshold || dist <= gate) {
          const score = overlap + (dist <= gate ? 0.1 * (1 - dist / gate) : 0);
          candidates.push({ same: track.className === det.className ? 1 : 0, score, track, detIdx });
        }
      });
    }
    candidates.sort((a, b) => b.same - a.same || b.score - a.score);
    const usedTracks = new Set<number>();
    const usedDets = new Set<number>();
    const assignment = new Map<number, Track>();
    for (const c of candidates) {
      if (usedTracks.has(c.track.id) || usedDets.has(c.detIdx)) continue;
      usedTracks.add(c.track.id);
      usedDets.add(c.detIdx);
      assignment.set(c.detIdx, c.track);
    }

    const active: Track[] = [];
    detections.forEach((det, detIdx) => {
      const cx = det.bbox[0] + det.bbox[2] / 2;
      const cy = det.bbox[1] + det.bbox[3] / 2;
      let track = assignment.get(detIdx);
      if (!track) {
        track = {
          id: this.nextId++, className: det.className, confidence: det.score,
          bbox: det.bbox, history: [], firstSeen: t, lastSeen: t, misses: 0,
          direction: 'unknown', speedKmh: null, speedSource: null,
          countedNorth: false, countedSouth: false,
          crossedLineAAt: null, crossedLineBAt: null,
        };
        this.tracks.push(track);
      }
      const prev = track.history[track.history.length - 1];
      track.className = det.className;
      track.confidence = det.score;
      track.bbox = det.bbox;
      track.lastSeen = t;
      track.misses = 0;
      track.history.push({ t, cx, cy });
      if (track.history.length > 240) track.history.splice(0, track.history.length - 240);

      if (prev && Math.abs(cy - prev.cy) > 1.5) {
        track.direction = cy > prev.cy ? 'southbound' : 'northbound';
      }

      // Counting-line crossings (centre crossing either line, once per direction).
      if (prev) {
        for (const [lineY, which] of [[lineA, 'A'], [lineB, 'B']] as const) {
          const crossedDown = prev.cy < lineY && cy >= lineY;
          const crossedUp = prev.cy > lineY && cy <= lineY;
          if (!crossedDown && !crossedUp) continue;
          if (which === 'A' && track.crossedLineAAt === null) track.crossedLineAAt = t;
          if (which === 'B' && track.crossedLineBAt === null) track.crossedLineBAt = t;
          if (crossedDown && !track.countedSouth) {
            track.countedSouth = true;
            track.direction = 'southbound';
            this.southbound += 1;
          }
          if (crossedUp && !track.countedNorth) {
            track.countedNorth = true;
            track.direction = 'northbound';
            this.northbound += 1;
          }
        }
      }

      // Speed: prefer the line-to-line measurement once both crossings exist.
      if (track.crossedLineAAt !== null && track.crossedLineBAt !== null) {
        const v = lineCrossingSpeedKmh(calibration.distanceMeters, track.crossedLineAAt, track.crossedLineBAt);
        if (v !== null) {
          track.speedKmh = v;
          track.speedSource = 'lines';
        }
      }
      if (track.speedSource !== 'lines') {
        const v = estimateSpeedKmh(track.history, calibration);
        if (v !== null) {
          track.speedKmh = v;
          track.speedSource = 'calibrated';
        }
      }
      active.push(track);
    });

    for (const track of this.tracks) {
      if (!active.includes(track)) track.misses += 1;
    }
    return { active, all: [...this.tracks], northbound: this.northbound, southbound: this.southbound };
  }
}

export const VEHICLE_CLASSES = ['car', 'truck', 'bus', 'motorcycle', 'bicycle', 'person'] as const;

export function countByClass(tracks: Track[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const c of VEHICLE_CLASSES) counts[c] = 0;
  for (const t of tracks) counts[t.className] = (counts[t.className] ?? 0) + 1;
  return counts;
}

export function averageSpeedKmh(tracks: Track[]): number | null {
  const speeds = tracks.map(t => t.speedKmh).filter((v): v is number => v !== null && v > 1);
  if (!speeds.length) return null;
  return speeds.reduce((a, b) => a + b, 0) / speeds.length;
}

/** Reference-style label: "ID 32 | car 0.54 · 62 km/h", plus "· OVERSPEED" over the limit. */
export function trackLabel(track: Track, limitKmh?: number): string {
  const base = `ID ${track.id} | ${track.className} ${track.confidence.toFixed(2)}`;
  if (track.speedKmh === null || track.speedKmh <= 1) return base;
  const withSpeed = `${base} · ${Math.round(track.speedKmh)} km/h`;
  return limitKmh !== undefined && classifySpeed(track.speedKmh, limitKmh).status === 'overspeed'
    ? `${withSpeed} · OVERSPEED`
    : withSpeed;
}

/** Selectable speed-limit zones (km/h). Custom limit is user-entered. */
export const SPEED_LIMIT_ZONES = [
  { id: 'city', label: 'City traffic', limitKmh: 40 },
  { id: 'highway', label: 'Highway', limitKmh: 80 },
] as const;

export type SpeedStatus = 'overspeed' | 'within-limit' | 'unknown';

export interface OverspeedInfo {
  status: SpeedStatus;
  /** km/h above the limit, 0 when within limit, null when speed unknown. */
  excessKmh: number | null;
}

/**
 * Classify an ESTIMATED speed against a limit. Overspeed here means
 * "estimated above the limit" — indicative only, never enforcement-grade,
 * because the speed itself depends on user calibration.
 */
export function classifySpeed(speedKmh: number | null, limitKmh: number): OverspeedInfo {
  if (speedKmh === null || speedKmh <= 1 || !(limitKmh > 0)) {
    return { status: 'unknown', excessKmh: null };
  }
  return speedKmh > limitKmh
    ? { status: 'overspeed', excessKmh: speedKmh - limitKmh }
    : { status: 'within-limit', excessKmh: 0 };
}

export function overspeedTracks(tracks: Track[], limitKmh: number): Track[] {
  return tracks.filter(t => classifySpeed(t.speedKmh, limitKmh).status === 'overspeed');
}
