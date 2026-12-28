import { describe, expect, it } from 'vitest';
import { filterPlausible, mapTileDetection, mergeDetections, tileRects } from './browserDetection';
import type { RawDetection } from './guest/tracker';

const det = (className: string, score: number, bbox: RawDetection['bbox']): RawDetection =>
  ({ className, score, bbox });

describe('tileRects', () => {
  it('covers the whole frame with 4 overlapping tiles', () => {
    const tiles = tileRects(1280, 720);
    expect(tiles).toHaveLength(4);
    for (const t of tiles) {
      expect(t.x).toBeGreaterThanOrEqual(0);
      expect(t.y).toBeGreaterThanOrEqual(0);
      expect(t.x + t.w).toBeLessThanOrEqual(1280);
      expect(t.y + t.h).toBeLessThanOrEqual(720);
      expect(t.w).toBeGreaterThan(640); // overlap makes tiles bigger than a cell
    }
  });
});

describe('mapTileDetection', () => {
  it('offsets tile-local boxes into frame coordinates', () => {
    const mapped = mapTileDetection(det('motorcycle', 0.8, [10, 20, 30, 40]), { x: 600, y: 300, w: 680, h: 420 });
    expect(mapped.bbox).toEqual([610, 320, 30, 40]);
  });
});

describe('filterPlausible', () => {
  it('drops the junction-sized mega-box and non-vehicle classes', () => {
    const dets = [
      det('truck', 0.65, [100, 100, 1100, 600]), // covers most of frame: merged blob
      det('car', 0.9, [200, 300, 120, 70]),
      det('motorcycle', 0.7, [400, 350, 45, 60]),
      det('dog', 0.9, [10, 10, 40, 40]),
    ];
    const kept = filterPlausible(dets, 1280, 720);
    expect(kept.map(d => d.className)).toEqual(['car', 'motorcycle']);
  });
});

describe('mergeDetections', () => {
  it('NMS keeps the higher-score duplicate, keeps rider person+motorcycle', () => {
    const dets = [
      det('car', 0.9, [100, 100, 120, 70]),
      det('car', 0.6, [105, 102, 118, 69]), // duplicate from another tile
      det('motorcycle', 0.8, [400, 300, 50, 70]),
      det('person', 0.75, [405, 280, 40, 80]), // rider overlaps bike, different class
      det('car', 0.55, [700, 200, 110, 65]),
    ];
    const merged = mergeDetections(dets);
    expect(merged).toHaveLength(4);
    expect(merged.find(d => d.bbox[0] === 100)?.score).toBe(0.9);
  });

  it('keeps many distinct small vehicles in a dense scene', () => {
    const dets: RawDetection[] = [];
    for (let i = 0; i < 30; i++) {
      dets.push(det(i % 2 ? 'motorcycle' : 'car', 0.5 + (i % 5) * 0.08,
        [(i % 10) * 120, Math.floor(i / 10) * 180 + 50, 60, 50]));
    }
    expect(mergeDetections(dets)).toHaveLength(30);
  });
});
