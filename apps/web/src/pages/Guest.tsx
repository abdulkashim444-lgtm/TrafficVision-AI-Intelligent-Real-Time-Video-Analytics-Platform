import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Logo } from '../components/ui';
import { downloadBlob, fmtBytes, fmtClock } from '../lib/format';
import {
  DEFAULT_CALIBRATION, GuestTracker, SPEED_LIMIT_ZONES, VEHICLE_CLASSES, averageSpeedKmh,
  classifySpeed, countByClass, overspeedTracks, trackLabel,
  type Calibration, type RawDetection, type Track,
} from '../lib/guest/tracker';

type ModelState = 'idle' | 'loading' | 'ready' | 'error';
interface CocoModel {
  detect: (img: HTMLVideoElement, maxNumBoxes?: number, minScore?: number) =>
    Promise<Array<{ bbox: [number, number, number, number]; class: string; score: number }>>;
}

interface Stats {
  active: Track[]; all: Track[]; northbound: number; southbound: number;
}
const EMPTY_STATS: Stats = { active: [], all: [], northbound: 0, southbound: 0 };

export default function Guest() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modelRef = useRef<CocoModel | null>(null);
  const trackerRef = useRef(new GuestTracker());
  const loopRef = useRef(0);
  const lastTimeRef = useRef(0);
  const lastStatsRef = useRef(0);

  const [modelState, setModelState] = useState<ModelState>('idle');
  const [modelError, setModelError] = useState('');
  const [fileName, setFileName] = useState('');
  const [fileSize, setFileSize] = useState(0);
  const [videoUrl, setVideoUrl] = useState('');
  const [playing, setPlaying] = useState(false);
  const [threshold, setThreshold] = useState(0.35);
  const [lineA, setLineA] = useState(DEFAULT_CALIBRATION.lineAFrac);
  const [lineB, setLineB] = useState(DEFAULT_CALIBRATION.lineBFrac);
  const [distance, setDistance] = useState(DEFAULT_CALIBRATION.distanceMeters);
  const [stats, setStats] = useState<Stats>(EMPTY_STATS);
  const [zone, setZone] = useState<'city' | 'highway' | 'custom'>('city');
  const [customLimit, setCustomLimit] = useState(50);
  const speedLimit = zone === 'custom'
    ? Math.max(1, customLimit || 1)
    : SPEED_LIMIT_ZONES.find(z => z.id === zone)!.limitKmh;
  const speedLimitRef = useRef(speedLimit);
  speedLimitRef.current = speedLimit;

  const calibRef = useRef<Calibration>({ ...DEFAULT_CALIBRATION, frameHeight: 720 });
  calibRef.current = { lineAFrac: lineA, lineBFrac: lineB, distanceMeters: distance, frameHeight: videoRef.current?.videoHeight || 720 };
  const thresholdRef = useRef(threshold);
  thresholdRef.current = threshold;

  const loadModel = useCallback(async () => {
    setModelState('loading');
    setModelError('');
    try {
      const tf = await import('@tensorflow/tfjs');
      try { await tf.setBackend('webgl'); } catch { await tf.setBackend('cpu'); }
      await tf.ready();
      const cocoSsd = await import('@tensorflow-models/coco-ssd');
      modelRef.current = await cocoSsd.load({ base: 'lite_mobilenet_v2' }) as CocoModel;
      setModelState('ready');
    } catch (err) {
      setModelState('error');
      setModelError(err instanceof Error ? err.message : 'Model failed to load');
    }
  }, []);

  useEffect(() => { void loadModel(); }, [loadModel]);
  // Recolour boxes immediately when the limit changes (even while paused).
  useEffect(() => { if (!playing) draw(stats.active); }, [speedLimit, lineA, lineB]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { cancelAnimationFrame(loopRef.current); if (videoUrl) URL.revokeObjectURL(videoUrl); }, [videoUrl]);

  const draw = useCallback((active: Track[]) => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !video.videoWidth) return;
    if (canvas.width !== video.videoWidth) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    const fontPx = Math.max(13, W / 64);

    // Counting lines (reference style: yellow, labelled at the left edge).
    const lines: Array<[number, string]> = [
      [calibRef.current.lineAFrac * H, 'Northbound'],
      [calibRef.current.lineBFrac * H, 'Southbound'],
    ];
    for (const [y, label] of lines) {
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = Math.max(2, W / 480);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      ctx.font = `700 ${fontPx}px system-ui, sans-serif`;
      ctx.fillStyle = '#facc15';
      ctx.fillText(label, 8, y - 6);
    }

    for (const track of active) {
      const [x, y, w, h] = track.bbox;
      const status = classifySpeed(track.speedKmh, speedLimitRef.current).status;
      ctx.strokeStyle = status === 'overspeed' ? '#ef4444' : status === 'within-limit' ? '#22c55e' : '#94a3b8';
      ctx.lineWidth = Math.max(2, W / 420);
      ctx.strokeRect(x, y, w, h);
      const label = trackLabel(track, speedLimitRef.current);
      ctx.font = `600 ${fontPx}px system-ui, sans-serif`;
      const tw = ctx.measureText(label).width + 12;
      const ly = Math.max(0, y - fontPx - 8);
      ctx.fillStyle = status === 'overspeed' ? 'rgba(185,28,28,0.92)' : 'rgba(0,0,0,0.72)';
      ctx.fillRect(x, ly, tw, fontPx + 8);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, x + 6, ly + fontPx + 1);
    }
  }, []);

  const detectLoop = useCallback(async () => {
    const video = videoRef.current;
    const model = modelRef.current;
    if (!video || !model || video.paused || video.ended) return;
    try {
      const predictions = await model.detect(video, 100, thresholdRef.current);
      const detections: RawDetection[] = predictions
        .filter(p => (VEHICLE_CLASSES as readonly string[]).includes(p.class))
        .map(p => ({ className: p.class, score: p.score, bbox: p.bbox }));
      if (video.currentTime < lastTimeRef.current - 1) trackerRef.current.reset();
      lastTimeRef.current = video.currentTime;
      const result = trackerRef.current.update(detections, video.currentTime, calibRef.current);
      draw(result.active);
      const now = performance.now();
      if (now - lastStatsRef.current > 400) {
        lastStatsRef.current = now;
        setStats(result);
      }
    } catch {
      // A single failed frame must not kill the loop; next frame retries.
    }
    loopRef.current = requestAnimationFrame(() => { void detectLoop(); });
  }, [draw]);

  const onPlay = () => {
    setPlaying(true);
    cancelAnimationFrame(loopRef.current);
    void detectLoop();
  };
  const onPause = () => {
    setPlaying(false);
    cancelAnimationFrame(loopRef.current);
    setStats(prev => ({ ...prev, all: [...prev.all] }));
  };

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      if (video.ended) video.currentTime = 0;
      void video.play().catch(() => { /* native controls remain available */ });
    } else {
      video.pause();
    }
  };

  const pickFile = (file: File | undefined) => {
    if (!file) return;
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    trackerRef.current.reset();
    setStats(EMPTY_STATS);
    lastTimeRef.current = 0;
    setFileName(file.name);
    setFileSize(file.size);
    setVideoUrl(URL.createObjectURL(file));
  };

  const resetCounts = () => {
    trackerRef.current.reset();
    setStats(EMPTY_STATS);
    draw([]);
  };

  const exportResults = (format: 'json' | 'csv') => {
    const rows = stats.all.map(t => ({
      id: t.id, class: t.className, confidence: Number(t.confidence.toFixed(2)),
      estimated_speed_kmh: t.speedKmh !== null ? Math.round(t.speedKmh) : null,
      speed_limit_kmh: speedLimit,
      overspeed: classifySpeed(t.speedKmh, speedLimit).status === 'overspeed',
      excess_kmh: (() => { const e = classifySpeed(t.speedKmh, speedLimit).excessKmh; return e === null ? null : Math.round(e); })(),
      speed_source: t.speedSource, direction: t.direction,
      first_seen_s: Number(t.firstSeen.toFixed(1)), last_seen_s: Number(t.lastSeen.toFixed(1)),
    }));
    const meta = {
      guest_mode: true, processed_in_browser: true, uploaded_to_server: false,
      model: 'COCO-SSD (lite_mobilenet_v2) via TensorFlow.js',
      speed_note: `Estimated speed only — calibrated on ${distance} m between counting lines; not enforcement-grade. Overspeed means estimated above the selected ${speedLimit} km/h limit; indicative only, not for challan/enforcement.`,
      speed_limit_kmh: speedLimit,
      speed_limit_zone: zone,
      overspeed_count: overspeedTracks(stats.all, speedLimit).length,
      counts: countByClass(stats.all), northbound: stats.northbound, southbound: stats.southbound,
      calibration: { line_a_frac: lineA, line_b_frac: lineB, distance_meters: distance },
    };
    if (format === 'json') {
      downloadBlob(new Blob([JSON.stringify({ ...meta, vehicles: rows }, null, 2)], { type: 'application/json' }),
        'trafficvision-guest-results.json');
    } else {
      const head = 'id,class,confidence,estimated_speed_kmh,speed_limit_kmh,overspeed,excess_kmh,speed_source,direction,first_seen_s,last_seen_s';
      const body = rows.map(r => [r.id, r.class, r.confidence, r.estimated_speed_kmh ?? '', r.speed_limit_kmh, r.overspeed, r.excess_kmh ?? '', r.speed_source ?? '', r.direction, r.first_seen_s, r.last_seen_s].join(','));
      downloadBlob(new Blob([[head, ...body].join('\n')], { type: 'text/csv' }), 'trafficvision-guest-results.csv');
    }
  };

  // Counting lines are positioned with the sliders in Calibration & settings.
  // The detection canvas is pointer-events-none so it can never block the
  // video's native controls (play/pause/seek/volume/fullscreen).

  const counts = countByClass(stats.all);
  const avgSpeed = averageSpeedKmh(stats.all);
  const overspeed = overspeedTracks(stats.all, speedLimit);

  return (
    <div className="min-h-screen">
      <header className="border-b border-line bg-ink/85">
        <nav className="mx-auto flex max-w-7xl items-center justify-between px-5 py-3.5" aria-label="Guest">
          <Link to="/" aria-label="TrafficVision AI home"><Logo /></Link>
          <div className="flex items-center gap-2.5 text-sm">
            <span className="rounded-full border border-emerald-400/40 bg-emerald-400/10 px-3 py-1 text-xs font-semibold text-emerald-300">
              Guest mode — no login
            </span>
            <Link to="/register" className="btn-focus rounded-xl px-3.5 py-2 text-slate-200 hover:text-accent">Create account</Link>
          </div>
        </nav>
      </header>

      <main className="mx-auto max-w-7xl px-5 py-8">
        <h1 className="text-3xl font-extrabold tracking-tight">Try TrafficVision AI as a guest</h1>
        <p className="mt-2 max-w-3xl text-slate-400">
          Upload a traffic video and watch vehicles detected live with ID numbers, class names,
          confidence and estimated speed — plus northbound / southbound counting lines.
          <strong className="text-slate-200"> Your video never leaves this device:</strong> detection
          runs entirely in your browser with a pretrained COCO-SSD model. Nothing is uploaded to a server.
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          {modelState === 'loading' && <span className="text-amber-300">Loading detection model… (first visit downloads a few MB)</span>}
          {modelState === 'ready' && <span className="text-emerald-300">● Model ready — COCO-SSD in your browser</span>}
          {modelState === 'error' && (
            <span className="flex items-center gap-3 text-red-300">
              Model failed to load ({modelError}). Check your connection.
              <Button variant="ghost" onClick={() => { void loadModel(); }}>Retry</Button>
            </span>
          )}
        </div>

        <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_340px]">
          <section>
            <div
              className="relative overflow-hidden rounded-3xl border border-line bg-black"
              onDragOver={e => e.preventDefault()}
              onDrop={e => { e.preventDefault(); pickFile(e.dataTransfer.files?.[0]); }}
            >
              {videoUrl ? (
                <>
                  <video
                    ref={videoRef} src={videoUrl} controls playsInline className="block w-full"
                    onPlay={onPlay} onPause={onPause} onEnded={onPause}
                    onLoadedMetadata={e => {
                      draw([]);
                      // Best-effort autoplay after the user picks a file;
                      // if the browser blocks it, the Play button below works.
                      void e.currentTarget.play().catch(() => { /* use Play button */ });
                    }}
                  />
                  <canvas
                    ref={canvasRef}
                    className="pointer-events-none absolute inset-0 h-full w-full"
                    aria-hidden="true"
                  />
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="btn-focus flex min-h-[340px] w-full flex-col items-center justify-center gap-3 px-6 text-center"
                >
                  <span className="text-4xl" aria-hidden>🎬</span>
                  <span className="text-lg font-semibold">Drop a traffic video here, or click to choose</span>
                  <span className="max-w-md text-sm text-slate-400">
                    MP4 / WebM / MOV that your browser can play. Processing is on-device,
                    so there is no server upload limit — very large files may still be slow.
                  </span>
                </button>
              )}
            </div>
            <input
              ref={fileInputRef} type="file" accept="video/*" className="hidden"
              aria-label="Choose a video file"
              onChange={e => pickFile(e.target.files?.[0])}
            />
            <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
              {videoUrl && (
                <button
                  type="button" onClick={togglePlay}
                  aria-label={playing ? 'Pause video' : 'Play video'}
                  className="btn-focus rounded-2xl bg-emerald-500 px-6 py-3 text-base font-bold text-black hover:bg-emerald-400"
                >
                  {playing ? '⏸ Pause' : '▶ Play video'}
                </button>
              )}
              <Button variant="ghost" onClick={() => fileInputRef.current?.click()}>
                {videoUrl ? 'Choose another video' : 'Choose video'}
              </Button>
              {fileName && <span className="text-slate-400">{fileName} · {fmtBytes(fileSize)}</span>}
              {fileSize > 150 * 1024 * 1024 && (
                <span className="text-amber-300">Large file — browser playback/detection may be slow.</span>
              )}
              <Button variant="subtle" onClick={resetCounts}>Reset counts</Button>
              <span className="ml-auto flex gap-2">
                <Button variant="subtle" disabled={!stats.all.length} onClick={() => exportResults('json')}>Export JSON</Button>
                <Button variant="subtle" disabled={!stats.all.length} onClick={() => exportResults('csv')}>Export CSV</Button>
              </span>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-slate-500">
              Speed is an <strong>estimate</strong> based on your calibration below (assumed{' '}
              {distance} m between the yellow lines) — it depends on camera angle and calibration
              accuracy and is not enforcement-grade. A red OVERSPEED box only means the
              <em> estimated</em> speed is above your selected {speedLimit} km/h limit — indicative,
              not a challan. License-plate reading is intentionally not
              included (unreliable from typical footage, and a privacy risk). Position the
              yellow lines with the Northbound / Southbound sliders to match your road.
            </p>
          </section>

          <aside className="space-y-4">
            <section className="card p-5" aria-label="Live counts">
              <h2 className="font-bold">Live counts</h2>
              <dl className="mt-3 grid grid-cols-2 gap-3 text-center">
                <div><dt className="text-[11px] uppercase tracking-widest text-slate-400">Total vehicles</dt>
                  <dd className="text-3xl font-bold">{stats.all.length}</dd></div>
                <div><dt className="text-[11px] uppercase tracking-widest text-slate-400">Avg est. speed</dt>
                  <dd className="text-3xl font-bold">{avgSpeed !== null ? `${Math.round(avgSpeed)}` : '—'}
                    <span className="text-sm text-slate-400"> km/h</span></dd></div>
                <div><dt className="text-[11px] uppercase tracking-widest text-yellow-300">↑ Northbound</dt>
                  <dd className="text-2xl font-bold">{stats.northbound}</dd></div>
                <div><dt className="text-[11px] uppercase tracking-widest text-yellow-300">↓ Southbound</dt>
                  <dd className="text-2xl font-bold">{stats.southbound}</dd></div>
              </dl>
              <ul className="mt-4 space-y-1.5 border-t border-line pt-3 text-sm">
                {VEHICLE_CLASSES.map(c => (
                  <li key={c} className="flex justify-between">
                    <span className="capitalize text-slate-300">{c}</span>
                    <span className="font-mono font-semibold">{counts[c] ?? 0}</span>
                  </li>
                ))}
              </ul>
            </section>

            <section className="card space-y-3 p-5" aria-label="Speed limit zone">
              <h2 className="font-bold">Speed limit zone</h2>
              <div className="grid grid-cols-3 gap-2" role="group" aria-label="Choose speed limit">
                {SPEED_LIMIT_ZONES.map(z => (
                  <button key={z.id} type="button" onClick={() => setZone(z.id)}
                    aria-pressed={zone === z.id}
                    className={`btn-focus rounded-xl border px-2 py-2 text-sm ${zone === z.id ? 'border-red-400 bg-red-400/15 font-bold text-red-200' : 'border-line text-slate-300 hover:text-accent'}`}>
                    {z.label}<br /><span className="font-mono">{z.limitKmh} km/h</span>
                  </button>
                ))}
                <button type="button" onClick={() => setZone('custom')} aria-pressed={zone === 'custom'}
                  className={`btn-focus rounded-xl border px-2 py-2 text-sm ${zone === 'custom' ? 'border-red-400 bg-red-400/15 font-bold text-red-200' : 'border-line text-slate-300 hover:text-accent'}`}>
                  Custom<br /><span className="font-mono">{customLimit} km/h</span>
                </button>
              </div>
              {zone === 'custom' && (
                <label className="block text-sm">
                  <span className="text-slate-300">Custom limit (km/h)</span>
                  <input type="number" min={1} max={200} value={customLimit}
                    onChange={e => setCustomLimit(Math.max(1, Number(e.target.value) || 1))}
                    className="btn-focus mt-1 w-full rounded-xl border border-line bg-panel2 px-3 py-2" />
                </label>
              )}
              <p className="text-sm text-slate-300">
                Selected limit: <strong className="text-red-300">{speedLimit} km/h</strong> —
                vehicles estimated above it get a red <strong>OVERSPEED</strong> box.
              </p>
              <div className="border-t border-line pt-3">
                <h3 className="text-sm font-bold text-red-300">
                  Overspeed (estimated): {overspeed.length}
                </h3>
                {overspeed.length === 0 ? (
                  <p className="mt-1 text-xs text-slate-500">No vehicle estimated above {speedLimit} km/h yet.</p>
                ) : (
                  <ul className="mt-2 space-y-1.5 text-sm">
                    {[...overspeed].reverse().slice(0, 20).map(tr => (
                      <li key={tr.id} className="flex justify-between gap-2 text-red-200">
                        <span className="capitalize">ID {tr.id} · {tr.className}</span>
                        <span className="font-mono">~{Math.round(tr.speedKmh!)} km/h (+{Math.round(classifySpeed(tr.speedKmh, speedLimit).excessKmh!)})</span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-2 text-xs text-slate-500">
                  Indicative only — depends on calibration distance; not enforcement/challan grade.
                </p>
              </div>
            </section>

            <section className="card space-y-4 p-5" aria-label="Calibration">
              <h2 className="font-bold">Calibration & settings</h2>
              <label className="block text-sm">
                <span className="text-slate-300">Confidence threshold: {threshold.toFixed(2)}</span>
                <input type="range" min={0.2} max={0.9} step={0.05} value={threshold}
                  onChange={e => setThreshold(Number(e.target.value))} className="mt-1 w-full" />
              </label>
              <label className="block text-sm">
                <span className="text-slate-300">Northbound line position</span>
                <input type="range" min={0.05} max={0.9} step={0.01} value={lineA}
                  onChange={e => setLineA(Math.min(Number(e.target.value), lineB - 0.05))} className="mt-1 w-full" />
              </label>
              <label className="block text-sm">
                <span className="text-slate-300">Southbound line position</span>
                <input type="range" min={0.1} max={0.95} step={0.01} value={lineB}
                  onChange={e => setLineB(Math.max(Number(e.target.value), lineA + 0.05))} className="mt-1 w-full" />
              </label>
              <label className="block text-sm">
                <span className="text-slate-300">Distance between lines (meters)</span>
                <input type="number" min={1} max={500} value={distance}
                  onChange={e => setDistance(Math.max(1, Number(e.target.value) || 1))}
                  className="btn-focus mt-1 w-full rounded-xl border border-line bg-panel2 px-3 py-2" />
                <span className="mt-1 block text-xs text-slate-500">
                  Measure the real road distance the two yellow lines cover. Speed estimates
                  scale directly with this number.
                </span>
              </label>
            </section>
          </aside>
        </div>

        <section className="card mt-6 overflow-x-auto p-5" aria-label="Detected vehicles">
          <h2 className="font-bold">Vehicles detected ({stats.all.length})</h2>
          {stats.all.length === 0 ? (
            <p className="mt-2 text-sm text-slate-400">
              No vehicles yet — choose a video and press play. Detections appear here with ID
              number, class name, confidence, estimated speed and direction.
            </p>
          ) : (
            <table className="mt-3 w-full min-w-[640px] text-left text-sm">
              <thead>
                <tr className="border-b border-line text-[11px] uppercase tracking-widest text-slate-400">
                  <th className="py-2 pr-3">ID</th><th className="py-2 pr-3">Vehicle</th>
                  <th className="py-2 pr-3">Confidence</th><th className="py-2 pr-3">Est. speed</th>
                  <th className="py-2 pr-3">Limit {speedLimit} km/h</th>
                  <th className="py-2 pr-3">Direction</th><th className="py-2">First seen</th>
                </tr>
              </thead>
              <tbody>
                {[...stats.all].reverse().slice(0, 60).map(t => (
                  <tr key={t.id} className={`border-b border-line/50 ${classifySpeed(t.speedKmh, speedLimit).status === 'overspeed' ? 'bg-red-500/10 text-red-200' : ''}`}>
                    <td className="py-2 pr-3 font-mono">ID {t.id}</td>
                    <td className="py-2 pr-3 capitalize">{t.className}</td>
                    <td className="py-2 pr-3 font-mono">{t.confidence.toFixed(2)}</td>
                    <td className="py-2 pr-3 font-mono">
                      {t.speedKmh !== null && t.speedKmh > 1 ? `~${Math.round(t.speedKmh)} km/h` : '—'}
                    </td>
                    <td className="py-2 pr-3">
                      {classifySpeed(t.speedKmh, speedLimit).status === 'overspeed'
                        ? <span className="rounded-full bg-red-500/20 px-2 py-0.5 text-xs font-bold text-red-300">OVERSPEED +{Math.round(classifySpeed(t.speedKmh, speedLimit).excessKmh!)}</span>
                        : classifySpeed(t.speedKmh, speedLimit).status === 'within-limit'
                          ? <span className="text-emerald-300">Within limit</span>
                          : <span className="text-slate-500">—</span>}
                    </td>
                    <td className="py-2 pr-3 capitalize">{t.direction}</td>
                    <td className="py-2 font-mono">{fmtClock(t.firstSeen)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </main>
    </div>
  );
}
