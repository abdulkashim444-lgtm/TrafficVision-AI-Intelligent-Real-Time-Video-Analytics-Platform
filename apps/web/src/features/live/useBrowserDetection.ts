import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  filterPlausible, mapTileDetection, mergeDetections, tileRects,
} from '../../lib/browserDetection';
import {
  GuestTracker, type Calibration, type RawDetection, type Track,
} from '../../lib/guest/tracker';

export type BrowserModelState = 'idle' | 'loading' | 'ready' | 'error';

interface CocoModel {
  detect: (img: HTMLVideoElement | HTMLCanvasElement, maxNumBoxes?: number, minScore?: number) =>
    Promise<Array<{ bbox: [number, number, number, number]; class: string; score: number }>>;
}

export interface BrowserDetectionStats {
  active: Track[];
  all: Track[];
  northbound: number;
  southbound: number;
  fps: number;
  latencyMs: number;
}

const EMPTY: BrowserDetectionStats = { active: [], all: [], northbound: 0, southbound: 0, fps: 0, latencyMs: 0 };

/**
 * In-browser COCO-SSD detection for the logged-in live view.
 *
 * Why: the backend OpenCV motion detector merges dense traffic into a few
 * huge blobs (one "truck" box over a whole junction). COCO-SSD recognises
 * each vehicle semantically. To catch small/distant bikes and cars we
 * alternate full-frame inference with 2x2 tiled inference and merge with
 * NMS. Tracking/speed reuse the Guest Mode tracker, so IDs, estimated
 * speed and overspeed behave identically in both modes.
 *
 * Model: mobilenet_v2 (more accurate than guest's lite_mobilenet_v2).
 */
export function useBrowserDetection(
  videoRef: RefObject<HTMLVideoElement>,
  enabled: boolean,
  threshold: number,
  calibration: Omit<Calibration, 'frameHeight'>,
) {
  const [modelState, setModelState] = useState<BrowserModelState>('idle');
  const [modelError, setModelError] = useState('');
  const [stats, setStats] = useState<BrowserDetectionStats>(EMPTY);
  const modelRef = useRef<CocoModel | null>(null);
  const trackerRef = useRef(new GuestTracker());
  const activeRef = useRef<Track[]>([]);
  const loopRef = useRef(0);
  const runningRef = useRef(false);
  const passRef = useRef(0);
  const lastTimeRef = useRef(0);
  const lastStatsRef = useRef(0);
  const thresholdRef = useRef(threshold);
  thresholdRef.current = threshold;
  const calibRef = useRef(calibration);
  calibRef.current = calibration;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const loadModel = useCallback(async () => {
    if (modelRef.current) { setModelState('ready'); return; }
    setModelState('loading');
    setModelError('');
    try {
      const tf = await import('@tensorflow/tfjs');
      try { await tf.setBackend('webgl'); } catch { await tf.setBackend('cpu'); }
      await tf.ready();
      const cocoSsd = await import('@tensorflow-models/coco-ssd');
      modelRef.current = await cocoSsd.load({ base: 'mobilenet_v2' }) as CocoModel;
      setModelState('ready');
    } catch (err) {
      setModelState('error');
      setModelError(err instanceof Error ? err.message : 'Model failed to load');
    }
  }, []);

  useEffect(() => { if (enabled) void loadModel(); }, [enabled, loadModel]);

  const detectOnce = useCallback(async (): Promise<RawDetection[]> => {
    const video = videoRef.current;
    const model = modelRef.current;
    if (!video || !model || !video.videoWidth) return [];
    const W = video.videoWidth;
    const H = video.videoHeight;
    const minScore = thresholdRef.current;
    const toRaw = (preds: Array<{ bbox: [number, number, number, number]; class: string; score: number }>): RawDetection[] =>
      preds.map(p => ({ className: p.class, score: p.score, bbox: p.bbox }));

    passRef.current += 1;
    let raw: RawDetection[];
    if (passRef.current % 2 === 1) {
      // Full-frame pass: catches large/near vehicles accurately.
      raw = toRaw(await model.detect(video, 100, minScore));
    } else {
      // Tiled pass: each quadrant crop is upscaled by the model, so small
      // distant bikes/cars become detectable. Results mapped back + NMS.
      const crop = document.createElement('canvas');
      const ctx = crop.getContext('2d');
      if (!ctx) return [];
      const all: RawDetection[] = [];
      for (const tile of tileRects(W, H)) {
        crop.width = Math.round(tile.w);
        crop.height = Math.round(tile.h);
        ctx.drawImage(video, tile.x, tile.y, tile.w, tile.h, 0, 0, crop.width, crop.height);
        const preds = toRaw(await model.detect(crop, 60, minScore));
        all.push(...preds.map(d => mapTileDetection(d, tile)));
      }
      raw = mergeDetections(all);
    }
    return filterPlausible(raw, W, H);
  }, [videoRef]);

  const loop = useCallback(async () => {
    const video = videoRef.current;
    if (!enabledRef.current || !video || video.paused || video.ended || !modelRef.current) {
      runningRef.current = false;
      return;
    }
    runningRef.current = true;
    const started = performance.now();
    try {
      const detections = await detectOnce();
      const calib: Calibration = { ...calibRef.current, frameHeight: video.videoHeight || 720 };
      if (video.currentTime < lastTimeRef.current - 1) trackerRef.current.reset();
      lastTimeRef.current = video.currentTime;
      const result = trackerRef.current.update(detections, video.currentTime, calib);
      activeRef.current = result.active;
      const latencyMs = performance.now() - started;
      const now = performance.now();
      if (now - lastStatsRef.current > 400) {
        lastStatsRef.current = now;
        setStats({
          ...result,
          fps: latencyMs > 0 ? Math.min(60, 1000 / latencyMs) : 0,
          latencyMs,
        });
      }
    } catch {
      // One failed frame must not kill detection; next pass retries.
    }
    loopRef.current = requestAnimationFrame(() => { void loop(); });
  }, [detectOnce, videoRef]);

  /** Call on video play / when enabling; safe to call repeatedly. */
  const start = useCallback(() => {
    if (runningRef.current) return;
    cancelAnimationFrame(loopRef.current);
    void loop();
  }, [loop]);

  const stop = useCallback(() => {
    cancelAnimationFrame(loopRef.current);
    runningRef.current = false;
  }, []);

  useEffect(() => {
    if (enabled && modelState === 'ready') start();
    if (!enabled) { stop(); activeRef.current = []; }
  }, [enabled, modelState, start, stop]);

  useEffect(() => () => cancelAnimationFrame(loopRef.current), []);

  return { modelState, modelError, stats, activeRef, start, stop, retryLoad: loadModel };
}
