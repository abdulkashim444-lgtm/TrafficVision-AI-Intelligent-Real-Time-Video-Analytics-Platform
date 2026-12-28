import { useCallback, useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Button, DemoBadge, ErrorState, LoadingState, StatusBadge } from '../components/ui';
import { MetricsPanel, OverlayControls, ZoneEditor, type DrawMode, type OverlayToggles } from '../features/live/LivePanels';
import { InsightsPanel } from '../features/live/InsightsPanel';
import { drawDemoScene, drawOverlay } from '../features/live/draw';
import { useBrowserDetection } from '../features/live/useBrowserDetection';
import {
  DEFAULT_CALIBRATION, SPEED_LIMIT_ZONES, classifySpeed, overspeedTracks,
} from '../lib/guest/tracker';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { DEMO_H, DEMO_SUMMARY, DEMO_W, demoFrameAt, evaluateZoneRules } from '../lib/demo';
import { downloadBlob, fmtClock, fmtDuration, fmtNum, fmtPct, titleCase } from '../lib/format';
import type { AlertItem, Analysis, BBox, Detection, FrameMetrics, Summary, WsEvent, Zone, ZonePoint } from '../lib/types';

const DEFAULT_ZONE: Zone = {
  name: 'Junction A', type: 'rectangle', color: '#fbbf24',
  points: [{ x: 0.55, y: 0.48 }, { x: 0.92, y: 0.88 }], rules: { vehicle_count_gt: 3 },
};

export default function LivePage() {
  const { id } = useParams();
  const isDemo = id === 'demo';
  const { demo: demoMode } = useAuth();
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [wsState, setWsState] = useState<'idle' | 'connecting' | 'open' | 'closed'>('idle');
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [elapsed, setElapsed] = useState(0);
  const [duration, setDuration] = useState(0);
  const [metrics, setMetrics] = useState<FrameMetrics>({});
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [summary, setSummary] = useState<Summary | null>(isDemo ? DEMO_SUMMARY : null);
  const [zones, setZones] = useState<Zone[]>(isDemo ? [DEFAULT_ZONE] : []);
  const [drawMode, setDrawModeState] = useState<DrawMode>('none');
  const [pending, setPending] = useState<{ type: Zone['type']; points: ZonePoint[] } | null>(null);
  const [toggles, setToggles] = useState<OverlayToggles>({ detections: true, labels: true, zones: true, faceBlur: true });
  const [notice, setNotice] = useState<string | null>(null);
  // Browser COCO-SSD detection (every vehicle) — replaces backend motion
  // blobs in the live overlay. Backend still produces report/insights.
  const [browserAi, setBrowserAi] = useState(true);
  const [threshold, setThreshold] = useState(0.3);
  const [zone, setZone] = useState<'city' | 'highway' | 'custom'>('city');
  const [customLimit, setCustomLimit] = useState(50);
  const [distance, setDistance] = useState(DEFAULT_CALIBRATION.distanceMeters);
  const speedLimit = zone === 'custom'
    ? Math.max(1, customLimit || 1)
    : SPEED_LIMIT_ZONES.find(z => z.id === zone)!.limitKmh;

  const stageRef = useRef<HTMLDivElement>(null);
  const baseCanvas = useRef<HTMLCanvasElement>(null);
  const overlayCanvas = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const frameRef = useRef<{ detections: Detection[]; faces: BBox[]; w: number; h: number }>({ detections: [], faces: [], w: DEMO_W, h: DEMO_H });
  const demoT = useRef(0);
  const playingRef = useRef(playing); playingRef.current = playing;
  const speedRef = useRef(speed); speedRef.current = speed;
  const zonesRef = useRef(zones); zonesRef.current = zones;
  const togglesRef = useRef(toggles); togglesRef.current = toggles;
  const draftRef = useRef<ZonePoint[]>([]);
  const hoverRef = useRef<ZonePoint | null>(null);
  const drawModeRef = useRef(drawMode); drawModeRef.current = drawMode;
  const alertIdsRef = useRef('');
  const browserEnabled = !isDemo && browserAi && !!analysis?.video_id;
  const browser = useBrowserDetection(videoRef, browserEnabled, threshold, {
    lineAFrac: DEFAULT_CALIBRATION.lineAFrac,
    lineBFrac: DEFAULT_CALIBRATION.lineBFrac,
    distanceMeters: distance,
  });
  const browserRef = useRef(browser);
  browserRef.current = browser;
  const speedLimitRef = useRef(speedLimit);
  speedLimitRef.current = speedLimit;
  const browserOnRef = useRef(false);
  browserOnRef.current = browserEnabled && browser.modelState === 'ready';

  // ---- load real analysis ----
  useEffect(() => {
    if (isDemo) return;
    let alive = true;
    api.getAnalysis(id!).then(a => {
      if (!alive) return;
      setAnalysis(a);
      if (a.zones?.length) setZones(a.zones);
      if (a.summary) setSummary(a.summary);
      if (a.face_blur_enabled !== undefined) setToggles(t => ({ ...t, faceBlur: a.face_blur_enabled! }));
    }).catch(e => { if (alive) setLoadError(e instanceof Error ? e.message : 'Could not load analysis'); });
    return () => { alive = false; };
  }, [id, isDemo]);

  // ---- websocket for real analysis ----
  useEffect(() => {
    if (isDemo || !analysis) return;
    if (analysis.status === 'COMPLETED' || analysis.status === 'FAILED' || analysis.status === 'CANCELLED') return;
    setWsState('connecting');
    const ws = new WebSocket(api.wsUrl(analysis.id));
    ws.onopen = () => setWsState('open');
    ws.onclose = () => setWsState('closed');
    ws.onerror = () => setWsState('closed');
    ws.onmessage = ev => {
      let msg: WsEvent; try { msg = JSON.parse(ev.data as string) as WsEvent; } catch { return; }
      if (msg.type === 'analysis.frame') {
        frameRef.current = {
          detections: msg.detections ?? [], faces: msg.faces ?? [],
          w: msg.frame_width ?? frameRef.current.w, h: msg.frame_height ?? frameRef.current.h,
        };
        if (msg.metrics) setMetricsThrottled(msg.metrics);
        if (typeof msg.timestamp === 'number') setElapsedThrottled(msg.timestamp);
      } else if (msg.type === 'analysis.alert' && msg.alert) {
        setAlerts(prev => [msg.alert!, ...prev].slice(0, 20));
      } else if (msg.type === 'analysis.completed') {
        if (msg.summary) setSummary(msg.summary);
        setAnalysis(a => a ? { ...a, status: 'COMPLETED', summary: msg.summary ?? a.summary } : a);
        api.getAnalysis(analysis.id).then(a => { setAnalysis(a); if (a.summary) setSummary(a.summary); }).catch(() => undefined);
      } else if (msg.type === 'analysis.failed') {
        setAnalysis(a => a ? { ...a, status: 'FAILED', error: msg.message ?? a.error } : a);
      } else if (msg.type === 'analysis.started') {
        setAnalysis(a => a ? { ...a, status: 'PROCESSING' } : a);
      }
    };
    return () => ws.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDemo, analysis?.id, analysis?.status === 'COMPLETED']);

  // ---- polling fallback (serverless hosts have no WebSockets) ----
  // When the socket is not open, poll status/alerts/metrics; once the
  // analysis is terminal, load stored detections so the overlay still
  // shows the final frame's boxes (sync processing completes inline).
  useEffect(() => {
    if (isDemo || !analysis) return;
    const terminal = ['COMPLETED', 'FAILED', 'CANCELLED'].includes(analysis.status);
    let alive = true;
    const loadStored = () => {
      api.analysisAlerts(analysis.id).then(r => { if (alive) setAlerts(r.items.slice(0, 20)); }).catch(() => undefined);
      api.metrics(analysis.id).then(m => {
        const items = (m as { items?: Array<{ metrics?: FrameMetrics }> }).items;
        const last = items?.[items.length - 1]?.metrics;
        if (alive && last) setMetrics(last);
      }).catch(() => undefined);
      api.detections(analysis.id).then(r => {
        if (!alive || !r.items.length) return;
        const dets = r.items as unknown as Detection[];
        const lastFrame = Math.max(...dets.map(d => d.frame_index ?? 0));
        frameRef.current = {
          detections: dets.filter(d => (d.frame_index ?? 0) === lastFrame),
          faces: [], w: frameRef.current.w || 640, h: frameRef.current.h || 360,
        };
      }).catch(() => undefined);
    };
    if (terminal) { loadStored(); return () => { alive = false; }; }
    if (wsState === 'open') return () => { alive = false; };
    const timer = setInterval(() => {
      api.getAnalysis(analysis.id).then(a => {
        if (!alive) return;
        setAnalysis(a);
        if (a.summary) setSummary(a.summary);
      }).catch(() => undefined);
      loadStored();
    }, 2500);
    return () => { alive = false; clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDemo, analysis?.id, analysis?.status, wsState]);

  const lastMetricAt = useRef(0);
  const setMetricsThrottled = useCallback((m: FrameMetrics) => {
    const now = performance.now();
    if (now - lastMetricAt.current > 250) { lastMetricAt.current = now; setMetrics(m); }
  }, []);
  const lastElapsedAt = useRef(0);
  const setElapsedThrottled = useCallback((s: number) => {
    const now = performance.now();
    if (now - lastElapsedAt.current > 250) { lastElapsedAt.current = now; setElapsed(s); }
  }, []);

  // ---- render loop: canvas only, no React state per frame ----
  useEffect(() => {
    let raf = 0; let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      const overlay = overlayCanvas.current;
      if (overlay) {
        const ctx = overlay.getContext('2d');
        if (ctx) {
          if (isDemo) {
            if (playingRef.current) demoT.current += dt * speedRef.current;
            const frame = demoFrameAt(demoT.current);
            frameRef.current = { detections: frame.detections, faces: frame.faces, w: DEMO_W, h: DEMO_H };
            const base = baseCanvas.current?.getContext('2d');
            if (base) drawDemoScene(base, frame);
            setMetricsThrottled(frame.metrics);
            setElapsedThrottled(demoT.current % 3600);
            const zoneAlerts = evaluateZoneRules(frame, zonesRef.current);
            const key = zoneAlerts.map(a => a.id).join(',');
            if (key !== alertIdsRef.current) { alertIdsRef.current = key; setAlerts(zoneAlerts); }
          }
          const useBrowser = browserOnRef.current && browserRef.current.activeRef.current.length >= 0
            && videoRef.current && videoRef.current.videoWidth > 0;
          const browserDets: Detection[] = useBrowser
            ? browserRef.current.activeRef.current.map(tr => ({
                class: tr.className, confidence: tr.confidence,
                bbox: { x: tr.bbox[0], y: tr.bbox[1], width: tr.bbox[2], height: tr.bbox[3] },
                track_id: tr.id, speed_kmh: tr.speedKmh,
                overspeed: classifySpeed(tr.speedKmh, speedLimitRef.current).status === 'overspeed',
              }))
            : [];
          const { faces } = frameRef.current;
          const detections = useBrowser ? browserDets : frameRef.current.detections;
          const w = useBrowser ? videoRef.current!.videoWidth : frameRef.current.w;
          const h = useBrowser ? videoRef.current!.videoHeight : frameRef.current.h;
          if (overlay.width !== w || overlay.height !== h) { overlay.width = w; overlay.height = h; }
          const t = togglesRef.current;
          drawOverlay(ctx, {
            detections, faces, zones: zonesRef.current,
            draft: draftRef.current, draftType: drawModeRef.current === 'none' ? null : drawModeRef.current,
            hover: hoverRef.current,
            showDetections: t.detections, showLabels: t.labels, showZones: t.zones, faceBlur: t.faceBlur,
            frameW: w, frameH: h, video: isDemo ? null : videoRef.current,
            countingLines: useBrowser ? DEFAULT_CALIBRATION : null,
          });
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isDemo, setMetricsThrottled, setElapsedThrottled]);

  // ---- zone drawing ----
  const toNorm = (e: RPointerEvent): ZonePoint => {
    const rect = stageRef.current!.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  };
  const finishDraft = useCallback((type: Zone['type'], points: ZonePoint[]) => {
    draftRef.current = []; setPending({ type, points }); setDrawModeState('none');
  }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { draftRef.current = []; setDrawModeState('none'); setPending(null); }
      if (e.key === 'Enter' && drawModeRef.current === 'polygon' && draftRef.current.length >= 3) {
        finishDraft('polygon', [...draftRef.current]);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [finishDraft]);

  function onPointerDown(e: RPointerEvent) {
    if (drawMode === 'none' || pending) return;
    const p = toNorm(e);
    if (drawMode === 'rectangle') { draftRef.current = [p]; }
    else if (drawMode === 'line') {
      draftRef.current = [...draftRef.current, p];
      if (draftRef.current.length === 2) finishDraft('line', draftRef.current);
    } else { draftRef.current = [...draftRef.current, p]; }
  }
  function onPointerUp(e: RPointerEvent) {
    if (drawMode !== 'rectangle' || draftRef.current.length !== 1) return;
    const p = toNorm(e); const a = draftRef.current[0];
    if (Math.abs(p.x - a.x) > 0.02 && Math.abs(p.y - a.y) > 0.02) finishDraft('rectangle', [a, p]);
    else draftRef.current = [];
  }
  function onDoubleClick() {
    if (drawMode === 'polygon' && draftRef.current.length >= 3) {
      // dblclick adds a duplicate-ish final point; drop it.
      finishDraft('polygon', draftRef.current.slice(0, -1).length >= 3 ? draftRef.current.slice(0, -1) : draftRef.current);
    }
  }
  async function saveZone(zone: Zone) {
    setZones(prev => [...prev, zone]); setPending(null);
    if (!isDemo && !demoMode) {
      try { await api.createZone(zone); setNotice(`Zone "${zone.name}" saved to your workspace.`); }
      catch (err) { setNotice(`Zone kept locally for this session; server save failed: ${err instanceof Error ? err.message : 'error'}`); }
    } else setNotice(`Zone "${zone.name}" added. Rules evaluate live against the scene.`);
  }

  // ---- controls ----
  function togglePlay() {
    if (isDemo) { setPlaying(p => !p); return; }
    const v = videoRef.current; if (!v) return;
    if (v.paused) { void v.play(); setPlaying(true); } else { v.pause(); setPlaying(false); }
  }
  function screenshot() {
    const { w, h } = frameRef.current;
    const out = document.createElement('canvas'); out.width = w; out.height = h;
    const ctx = out.getContext('2d'); if (!ctx) return;
    if (isDemo && baseCanvas.current) ctx.drawImage(baseCanvas.current, 0, 0, w, h);
    else if (videoRef.current) ctx.drawImage(videoRef.current, 0, 0, w, h);
    if (overlayCanvas.current) ctx.drawImage(overlayCanvas.current, 0, 0, w, h);
    out.toBlob(b => { if (b) downloadBlob(b, `trafficvision-${isDemo ? 'demo' : id}-${fmtClock(elapsed).replace(':', '')}.png`); }, 'image/png');
  }
  async function cancelAnalysis() {
    if (isDemo || !analysis) return;
    try { const a = await api.cancelAnalysis(analysis.id); setAnalysis(a); }
    catch (err) { setNotice(err instanceof Error ? err.message : 'Cancel failed'); }
  }

  if (!isDemo && loadError) return <ErrorState message={loadError} />;
  if (!isDemo && !analysis) return <LoadingState label="Loading analysis…" />;

  const modelLabel = isDemo ? 'Demo — synthetic'
    : browserEnabled ? 'COCO-SSD (browser, every vehicle) + backend report'
    : `${titleCase(String(analysis!.model))}${analysis!.model_mode ? ` (${analysis!.model_mode})` : ''}`;
  const status = isDemo ? 'DEMO LIVE' : analysis!.status;

  return (
    <div className="anim-slide-in">
      <header className="mb-5 flex flex-wrap items-center gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-bold tracking-tight">
            {isDemo ? 'Live Monitoring — Demo Junction' : analysis!.name}
          </h1>
          <p className="mt-0.5 text-sm capitalize text-slate-400">
            {isDemo ? 'Synthetic scene · deterministic' : `${analysis!.mode} · ${analysis!.source_type} · ${modelLabel}`}
            {!isDemo && wsState === 'open' && ' · streaming'}
            {!isDemo && wsState === 'connecting' && ' · connecting…'}
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2.5">
          {(isDemo || demoMode) && <DemoBadge />}
          {!isDemo && <StatusBadge status={analysis!.status} />}
          {!isDemo && (analysis!.status === 'PROCESSING' || analysis!.status === 'QUEUED') &&
            <Button variant="danger" className="py-2" onClick={cancelAnalysis}>Cancel analysis</Button>}
          <Link to="/app/new" className="btn-focus rounded-xl border border-line bg-white/[0.03] px-4 py-2 text-sm hover:border-accent/50 hover:text-accent">＋ New</Link>
        </div>
      </header>
      {notice && <p role="status" className="mb-4 rounded-xl border border-accent/30 bg-accent/[0.07] px-4 py-3 text-sm text-teal-200">{notice}</p>}
      {!isDemo && analysis!.error && <p role="alert" className="mb-4 rounded-xl border border-red-500/30 bg-red-500/[0.07] px-4 py-3 text-sm text-red-300">{analysis!.error}</p>}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-4">
          <div ref={stageRef}
            className={`relative aspect-video w-full select-none overflow-hidden rounded-3xl border border-line bg-black ${drawMode !== 'none' ? 'cursor-crosshair' : ''}`}
            onPointerDown={onPointerDown} onPointerUp={onPointerUp} onDoubleClick={onDoubleClick}
            onPointerMove={e => { hoverRef.current = toNorm(e); }}
            role="img" aria-label={isDemo ? 'Synthetic demo scene with detection overlay' : 'Analysis video with detection overlay'}>
            {isDemo
              ? <canvas ref={baseCanvas} width={DEMO_W} height={DEMO_H} className="absolute inset-0 h-full w-full" />
              : analysis!.video_id
                ? <video ref={videoRef} src={api.videoStreamUrl(analysis!.video_id)} className="absolute inset-0 h-full w-full object-fill"
                    autoPlay muted playsInline
                    onLoadedMetadata={e => { setDuration(e.currentTarget.duration || 0); frameRef.current.w = e.currentTarget.videoWidth || DEMO_W; frameRef.current.h = e.currentTarget.videoHeight || DEMO_H; }}
                    onTimeUpdate={e => setElapsedThrottled(e.currentTarget.currentTime)}
                    onPlay={() => { setPlaying(true); browserRef.current.start(); }} onPause={() => setPlaying(false)} />
                : <div className="absolute inset-0 flex items-center justify-center p-8 text-center text-sm text-slate-400">
                    No stored video for this source — detections stream over the overlay when frames arrive.
                  </div>}
            <canvas ref={overlayCanvas} width={DEMO_W} height={DEMO_H} className="pointer-events-none absolute inset-0 h-full w-full" />
            <div className="pointer-events-none absolute left-4 top-4 flex items-center gap-2 rounded-full bg-black/65 px-3 py-1 text-[11px] font-bold">
              <span className="live-dot h-2 w-2 rounded-full bg-red-400" /> {isDemo ? 'DEMO' : 'LIVE'} · {fmtClock(elapsed)}
            </div>
            {toggles.faceBlur && <div className="pointer-events-none absolute right-4 top-4 rounded-full bg-black/65 px-3 py-1 text-[11px] font-semibold text-accent">🛡 Face blur ON</div>}
          </div>

          <div className="card flex flex-wrap items-center gap-2.5 p-3.5" aria-label="Playback controls">
            <Button variant="subtle" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>{playing ? '⏸ Pause' : '▶ Play'}</Button>
            {!isDemo && duration > 0 && (
              <span className="flex min-w-[180px] flex-1 items-center gap-2 text-xs text-slate-400">
                <span>{fmtClock(elapsed)}</span>
                <input type="range" aria-label="Seek" min={0} max={duration} step={0.1} value={Math.min(elapsed, duration)}
                  className="flex-1" onChange={e => { if (videoRef.current) videoRef.current.currentTime = Number(e.target.value); }} />
                <span>{fmtClock(duration)}</span>
              </span>
            )}
            <label className="flex items-center gap-2 text-xs text-slate-400">Speed
              <select aria-label="Playback speed" value={speed} className="input w-auto px-2 py-1.5"
                onChange={e => { const v = Number(e.target.value); setSpeed(v); if (videoRef.current) videoRef.current.playbackRate = v; }}>
                {[0.5, 1, 1.5, 2].map(v => <option key={v} value={v}>{v}×</option>)}
              </select>
            </label>
            <Button variant="ghost" className="py-2" onClick={screenshot}>📷 Screenshot</Button>
            <Button variant="ghost" className="py-2" onClick={() => { void stageRef.current?.requestFullscreen().catch(() => undefined); }}>⛶ Fullscreen</Button>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <OverlayControls value={toggles} onChange={setToggles} />
            <ZoneEditor zones={zones} drawMode={drawMode} pending={pending}
              setDrawMode={m => { draftRef.current = []; setDrawModeState(m); }}
              onSave={saveZone} onCancelDraft={() => setPending(null)}
              onDelete={i => setZones(prev => prev.filter((_, j) => j !== i))} />
          </div>

          {summary && (
            <section className="card p-5" aria-label="Analysis summary">
              <h2 className="text-sm font-bold tracking-wide">
                {isDemo ? 'Demo summary (synthetic)' : 'Analysis summary'}
                {summary.model?.name && <span className="ml-2 font-normal text-slate-500">model: {summary.model.name}{summary.model.mode ? ` · ${summary.model.mode}` : ''}</span>}
              </h2>
              <dl className="mt-4 grid grid-cols-2 gap-3 text-center sm:grid-cols-4">
                {[
                  ['Frames processed', fmtNum(summary.total_frames_processed)],
                  ['Duration', fmtDuration(summary.duration_seconds)],
                  ['Detections', fmtNum(summary.detection_count)],
                  ['Unique objects', fmtNum(summary.unique_objects)],
                  ['Avg confidence', fmtPct(summary.avg_confidence)],
                  ['Peak vehicles', fmtNum(summary.peak_vehicles)],
                  ['Peak people', fmtNum(summary.peak_people)],
                  ['Alerts', fmtNum(summary.alerts)],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-xl bg-panel2 p-3">
                    <dt className="text-[10px] font-semibold uppercase tracking-widest text-slate-500">{k}</dt>
                    <dd className="mt-1 text-lg font-bold">{v}</dd>
                  </div>
                ))}
              </dl>
              {summary.counts_by_class && (
                <p className="mt-4 text-sm text-slate-400">
                  By class: {Object.entries(summary.counts_by_class).map(([k, v]) => `${k} ${v}`).join(' · ')}
                  {summary.cleanliness && <> · Cleanliness <span className="font-semibold text-accent">{Math.round(summary.cleanliness.score)}/100</span> (AI estimate)</>}
                </p>
              )}
            </section>
          )}

          {!isDemo && analysis && summary && (
            <InsightsPanel analysisId={analysis.id} insights={summary.ai_insights}
              onInsights={i => setSummary(s => (s ? { ...s, ai_insights: i } : s))} />
          )}
        </div>

        <div className="space-y-4">
          {!isDemo && analysis!.video_id && (
            <section className="card space-y-3 p-5" aria-label="Browser AI detection and speed limit">
              <h2 className="font-bold">Browser AI detection</h2>
              <label className="flex items-center justify-between gap-3 text-sm">
                <span>Every-vehicle detection (COCO-SSD)<br />
                  <span className="text-xs text-slate-500">Off = backend motion overlay (merges dense traffic)</span></span>
                <input type="checkbox" checked={browserAi} onChange={e => setBrowserAi(e.target.checked)}
                  aria-label="Toggle browser AI detection" className="h-5 w-5 accent-emerald-400" />
              </label>
              {browserAi && browser.modelState === 'loading' && <p className="text-sm text-amber-300">Loading COCO-SSD model… (first visit downloads a few MB)</p>}
              {browserAi && browser.modelState === 'ready' && (
                <p className="text-sm text-emerald-300">● Model ready — {browser.stats.active.length} vehicles in frame · {browser.stats.all.length} tracked
                  {browser.stats.fps > 0 && <> · {browser.stats.fps.toFixed(1)} fps</>}</p>
              )}
              {browserAi && browser.modelState === 'error' && (
                <p className="flex items-center gap-3 text-sm text-red-300">
                  Model failed to load ({browser.modelError}).
                  <Button variant="ghost" onClick={() => { void browser.retryLoad(); }}>Retry</Button>
                </p>
              )}
              <label className="block text-sm">
                <span className="text-slate-300">Confidence threshold: {threshold.toFixed(2)} (lower = more vehicles, more false boxes)</span>
                <input type="range" min={0.2} max={0.9} step={0.05} value={threshold}
                  onChange={e => setThreshold(Number(e.target.value))} className="mt-1 w-full" />
              </label>
              <div>
                <h3 className="text-sm font-bold">Speed limit zone</h3>
                <div className="mt-2 grid grid-cols-3 gap-2" role="group" aria-label="Choose speed limit">
                  {SPEED_LIMIT_ZONES.map(z => (
                    <button key={z.id} type="button" onClick={() => setZone(z.id)} aria-pressed={zone === z.id}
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
                  <input type="number" min={1} max={200} value={customLimit} aria-label="Custom limit km/h"
                    onChange={e => setCustomLimit(Math.max(1, Number(e.target.value) || 1))}
                    className="btn-focus mt-2 w-full rounded-xl border border-line bg-panel2 px-3 py-2" />
                )}
                <p className="mt-2 text-sm text-slate-300">
                  Limit <strong className="text-red-300">{speedLimit} km/h</strong> — estimated above it = red OVERSPEED box.
                </p>
                <p className="text-sm font-bold text-red-300">
                  Overspeed (estimated): {overspeedTracks(browser.stats.all, speedLimit).length}
                </p>
                <ul className="mt-1 space-y-1 text-sm">
                  {[...overspeedTracks(browser.stats.all, speedLimit)].reverse().slice(0, 10).map(tr => (
                    <li key={tr.id} className="flex justify-between text-red-200">
                      <span className="capitalize">ID {tr.id} · {tr.className}</span>
                      <span className="font-mono">~{Math.round(tr.speedKmh!)} km/h</span>
                    </li>
                  ))}
                </ul>
              </div>
              <label className="block text-sm">
                <span className="text-slate-300">Distance between yellow lines (meters)</span>
                <input type="number" min={1} max={500} value={distance}
                  onChange={e => setDistance(Math.max(1, Number(e.target.value) || 1))}
                  className="btn-focus mt-1 w-full rounded-xl border border-line bg-panel2 px-3 py-2" />
                <span className="mt-1 block text-xs text-slate-500">
                  Speed is a calibration-based estimate — set the real road distance between
                  the yellow lines. Overspeed is indicative only, not challan/enforcement grade.
                  Very small/distant vehicles in dense traffic may still be missed.
                </span>
              </label>
            </section>
          )}
          <MetricsPanel
            metrics={browserEnabled && browser.modelState === 'ready' ? {
              fps: browser.stats.fps, latency_ms: browser.stats.latencyMs,
              objects: browser.stats.active.length,
              vehicles: browser.stats.active.filter(tr => tr.className !== 'person').length,
              people: browser.stats.active.filter(tr => tr.className === 'person').length,
              avg_confidence: browser.stats.active.length
                ? browser.stats.active.reduce((a, tr) => a + tr.confidence, 0) / browser.stats.active.length
                : undefined,
              density: metrics.density, cleanliness: metrics.cleanliness,
            } : metrics}
            alerts={alerts} modelLabel={modelLabel}
            threshold={browserEnabled ? threshold : isDemo ? 0.5 : analysis!.confidence_threshold ?? 0.5} status={status} />
        </div>
      </div>
    </div>
  );
}
