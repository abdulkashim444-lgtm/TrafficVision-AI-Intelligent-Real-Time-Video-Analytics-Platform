/**
 * Pure helpers for in-browser COCO-SSD detection (login live view).
 *
 * Dense scenes (e.g. Delhi junction footage) contain many small vehicles.
 * A single full-frame COCO-SSD pass at 300x300 input misses most of them,
 * so the live view alternates full-frame inference with 2x2 tiled
 * inference (each tile upscaled by the model, making small bikes/cars
 * detectable) and merges results with NMS. These helpers are DOM-free
 * and unit-tested.
 */
import { iou, VEHICLE_CLASSES, type RawDetection } from './guest/tracker';

export interface TileRect { x: number; y: number; w: number; h: number }

/** 2x2 tiles with overlap so vehicles on a seam are seen whole in one tile. */
export function tileRects(frameW: number, frameH: number, cols = 2, rows = 2, overlap = 0.2): TileRect[] {
  const tw = frameW / cols;
  const th = frameH / rows;
  const ox = tw * overlap;
  const oy = th * overlap;
  const tiles: TileRect[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = Math.max(0, c * tw - (c > 0 ? ox : 0));
      const y = Math.max(0, r * th - (r > 0 ? oy : 0));
      tiles.push({
        x, y,
        w: Math.min(frameW - x, tw + ox * 2),
        h: Math.min(frameH - y, th + oy * 2),
      });
    }
  }
  return tiles;
}

/** Map a detection made inside a tile crop back to full-frame pixels. */
export function mapTileDetection(det: RawDetection, tile: TileRect): RawDetection {
  return {
    ...det,
    bbox: [det.bbox[0] + tile.x, det.bbox[1] + tile.y, det.bbox[2], det.bbox[3]],
  };
}

/**
 * Drop implausible mega-boxes. The old backend motion detector merged a
 * whole junction into one "truck" box covering most of the frame; a real
 * single vehicle essentially never covers >55% of the frame area in
 * traffic-camera footage, so such boxes are discarded rather than shown.
 */
export function filterPlausible(dets: RawDetection[], frameW: number, frameH: number): RawDetection[] {
  const frameArea = frameW * frameH;
  return dets.filter(d => {
    const [x, y, w, h] = d.bbox;
    if (w < 4 || h < 4) return false;
    if ((w * h) / frameArea > 0.55) return false;
    if (x + w < 0 || y + h < 0 || x > frameW || y > frameH) return false;
    return (VEHICLE_CLASSES as readonly string[]).includes(d.className);
  });
}

/**
 * Merge detections from multiple passes (full frame + tiles) with
 * class-aware NMS: highest score wins, near-duplicates (IoU > 0.45,
 * same class) are suppressed. Different classes at the same spot
 * (rider = person + motorcycle) are both kept.
 */
export function mergeDetections(dets: RawDetection[], iouThreshold = 0.45): RawDetection[] {
  const sorted = [...dets].sort((a, b) => b.score - a.score);
  const kept: RawDetection[] = [];
  for (const det of sorted) {
    const dup = kept.some(k => k.className === det.className && iou(k.bbox, det.bbox) > iouThreshold);
    if (!dup) kept.push(det);
  }
  return kept;
}
