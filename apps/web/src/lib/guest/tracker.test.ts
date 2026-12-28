import { describe, expect, it } from 'vitest';
import {
  GuestTracker, averageSpeedKmh, countByClass, estimateSpeedKmh, iou,
  classifySpeed, lineCrossingSpeedKmh, overspeedTracks, trackLabel,
  type Calibration, type RawDetection, type Track,
} from './tracker';

// Frame 1000px tall, lines at 350px and 650px => 300px apart = 25 m.
const CAL: Calibration = { lineAFrac: 0.35, lineBFrac: 0.65, distanceMeters: 25, frameHeight: 1000 };

const carAt = (cy: number, cx = 400): RawDetection => ({
  className: 'car', score: 0.9, bbox: [cx - 50, cy - 25, 100, 50],
});

describe('iou', () => {
  it('is 1 for identical boxes and 0 for disjoint boxes', () => {
    expect(iou([0, 0, 100, 100], [0, 0, 100, 100])).toBeCloseTo(1);
    expect(iou([0, 0, 100, 100], [500, 500, 100, 100])).toBe(0);
  });
});

describe('speed estimation', () => {
  it('calibrated speed: 300px in 1s with 300px = 25m is 90 km/h', () => {
    const history = [
      { t: 0, cx: 400, cy: 200 }, { t: 0.5, cx: 400, cy: 350 }, { t: 1, cx: 400, cy: 500 },
    ];
    expect(estimateSpeedKmh(history, CAL)).toBeCloseTo(90, 0);
  });

  it('returns null without enough history or calibration', () => {
    expect(estimateSpeedKmh([{ t: 0, cx: 0, cy: 0 }], CAL)).toBeNull();
    expect(estimateSpeedKmh(
      [{ t: 0, cx: 0, cy: 0 }, { t: 1, cx: 0, cy: 100 }],
      { ...CAL, distanceMeters: 0 },
    )).toBeNull();
  });

  it('line-crossing speed: 25 m in 1.25 s is 72 km/h', () => {
    expect(lineCrossingSpeedKmh(25, 2, 3.25)).toBeCloseTo(72, 5);
    expect(lineCrossingSpeedKmh(25, 2, 2)).toBeNull();
  });

  it('median smoothing ignores a single jittery jump', () => {
    // Steady 120px/s (=36 km/h) with one glitch point at t=0.5.
    const history = Array.from({ length: 9 }, (_, i) => ({
      t: i * 0.125, cx: 400, cy: i === 4 ? 560 : 100 + i * 15,
    }));
    const v = estimateSpeedKmh(history, CAL);
    expect(v).not.toBeNull();
    expect(v!).toBeLessThan(60);
  });
});

describe('GuestTracker', () => {
  it('keeps a persistent ID for a moving car and counts southbound once', () => {
    const tracker = new GuestTracker();
    let result = tracker.update([carAt(200)], 0, CAL);
    const id = result.active[0].id;
    // Move down through both lines (350, 650): 60px per 0.25s.
    for (let i = 1; i <= 10; i++) {
      result = tracker.update([carAt(200 + i * 60)], i * 0.25, CAL);
    }
    expect(result.active[0].id).toBe(id);
    expect(result.all).toHaveLength(1);
    expect(result.southbound).toBe(1);
    expect(result.northbound).toBe(0);
    expect(result.active[0].direction).toBe('southbound');
    // Crossed line A at t=0.75 (cy 380) and line B at t=2.0 (cy 680):
    // 25 m / 1.25 s = 72 km/h, measured between the lines.
    expect(result.active[0].speedSource).toBe('lines');
    expect(result.active[0].speedKmh).toBeCloseTo(72, 0);
  });

  it('counts northbound for upward movement', () => {
    const tracker = new GuestTracker();
    tracker.update([carAt(800)], 0, CAL);
    let result = tracker.update([carAt(740)], 0.25, CAL);
    for (let i = 2; i <= 10; i++) {
      result = tracker.update([carAt(800 - i * 60)], i * 0.25, CAL);
    }
    expect(result.northbound).toBe(1);
    expect(result.southbound).toBe(0);
    expect(result.active[0].direction).toBe('northbound');
  });

  it('assigns distinct IDs to separate vehicles and counts by class', () => {
    const tracker = new GuestTracker();
    const truck: RawDetection = { className: 'truck', score: 0.8, bbox: [650, 175, 160, 90] };
    const result = tracker.update([carAt(200), truck], 0, CAL);
    expect(result.all).toHaveLength(2);
    expect(new Set(result.all.map(t => t.id)).size).toBe(2);
    const counts = countByClass(result.all);
    expect(counts.car).toBe(1);
    expect(counts.truck).toBe(1);
    expect(counts.bus).toBe(0);
  });

  it('label matches the reference style', () => {
    const tracker = new GuestTracker();
    tracker.update([carAt(200)], 0, CAL);
    const result = tracker.update([carAt(260)], 0.25, CAL);
    expect(trackLabel(result.active[0])).toMatch(/^ID 1 \| car 0\.90 · \d+ km\/h$/);
  });

  it('average speed ignores stationary/unknown tracks', () => {
    const tracker = new GuestTracker();
    tracker.update([carAt(200), carAt(200, 800)], 0, CAL);
    const result = tracker.update([carAt(320), carAt(200, 800)], 0.5, CAL);
    const avg = averageSpeedKmh(result.all);
    expect(avg).not.toBeNull();
    expect(avg!).toBeGreaterThan(10);
  });
});

describe('speed limit / overspeed classification', () => {
  it('flags estimated speed above the city limit with excess', () => {
    expect(classifySpeed(62, 40)).toEqual({ status: 'overspeed', excessKmh: 22 });
  });
  it('same speed is within the highway limit', () => {
    expect(classifySpeed(62, 80)).toEqual({ status: 'within-limit', excessKmh: 0 });
  });
  it('exactly at the limit is not overspeed', () => {
    expect(classifySpeed(40, 40).status).toBe('within-limit');
    expect(classifySpeed(80, 80).status).toBe('within-limit');
  });
  it('unknown speed stays neutral', () => {
    expect(classifySpeed(null, 40)).toEqual({ status: 'unknown', excessKmh: null });
    expect(classifySpeed(0, 40).status).toBe('unknown');
  });
  it('label adds OVERSPEED only over the limit', () => {
    const tracker = new GuestTracker();
    tracker.update([carAt(200)], 0, CAL);
    const result = tracker.update([carAt(260)], 0.25, CAL);
    const speed = result.active[0].speedKmh!;
    expect(speed).toBeGreaterThan(40);
    expect(trackLabel(result.active[0], 40)).toContain('OVERSPEED');
    expect(trackLabel(result.active[0], 200)).not.toContain('OVERSPEED');
    expect(trackLabel(result.active[0])).not.toContain('OVERSPEED');
  });
  it('overspeedTracks filters only over-limit vehicles', () => {
    const mk = (id: number, speedKmh: number | null) => ({ id, speedKmh }) as Track;
    const tracks = [mk(1, 62), mk(2, 35), mk(3, null), mk(4, 95)];
    expect(overspeedTracks(tracks, 40).map(t => t.id)).toEqual([1, 4]);
    expect(overspeedTracks(tracks, 80).map(t => t.id)).toEqual([4]);
  });
});
