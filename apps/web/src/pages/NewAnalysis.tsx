import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, Card, DemoBadge, PageHeader, ProgressBar, Tabs, Toggle } from '../components/ui';
import { api, ApiError, shouldUseChunkedUpload } from '../lib/api';
import { prefsStore, useAuth } from '../lib/auth';
import { fmtBytes, fmtDuration } from '../lib/format';
import type { AnalysisMode, ModelKind } from '../lib/types';

type SourceTab = 'upload' | 'url' | 'camera' | 'demo';
const MODES: Array<{ id: AnalysisMode; label: string; desc: string }> = [
  { id: 'traffic', label: 'Traffic', desc: 'Vehicles, density, congestion' },
  { id: 'people', label: 'People', desc: 'Pedestrian flow & crowd density' },
  { id: 'safety', label: 'Safety', desc: 'Wrong-way, person-in-zone rules' },
  { id: 'environmental', label: 'Environmental', desc: 'Cleanliness estimate & hotspots' },
  { id: 'custom', label: 'Custom', desc: 'Your zones, rules & thresholds' },
];
const MODELS: Array<{ id: ModelKind; label: string; desc: string }> = [
  { id: 'opencv-motion', label: 'OpenCV Motion — live, no GPU', desc: 'Real motion detection & tracking on any machine. Class labels are motion-based estimates.' },
  { id: 'yolo', label: 'YOLO — requires model', desc: 'Full object classification when YOLO weights are installed on the backend.' },
  { id: 'demo', label: 'Demo — synthetic', desc: 'Deterministic synthetic scene for exploring the product. Always badged as demo.' },
];
const VIDEO_EXT = ['mp4', 'webm', 'mov', 'avi'];
export const URL_ERROR = 'This URL cannot be processed directly. Please upload the video or provide a supported video source.';

export function validateVideoUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (!['http:', 'https:'].includes(u.protocol)) return URL_ERROR;
    const path = u.pathname.toLowerCase();
    if (!['.mp4', '.webm', '.mov'].some(ext => path.endsWith(ext))) return URL_ERROR;
    return null;
  } catch { return URL_ERROR; }
}

interface Probe { duration?: number; width?: number; height?: number }

export default function NewAnalysis() {
  const { demo } = useAuth();
  const navigate = useNavigate();
  const prefs = prefsStore.get();
  const [tab, setTab] = useState<SourceTab>(demo ? 'demo' : 'upload');
  const [file, setFile] = useState<File | null>(null);
  const [probe, setProbe] = useState<Probe>({});
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [mode, setMode] = useState<AnalysisMode>('traffic');
  const [model, setModel] = useState<ModelKind>((prefs.defaultModel as ModelKind) || 'opencv-motion');
  const [confidence, setConfidence] = useState(prefs.confidence);
  const [fps, setFps] = useState(prefs.inferenceFps);
  const [faceBlur, setFaceBlur] = useState(prefs.faceBlur);
  const [aiInsights, setAiInsights] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tooLarge, setTooLarge] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const camVideo = useRef<HTMLVideoElement>(null);
  const camStream = useRef<MediaStream | null>(null);
  const [camState, setCamState] = useState<'idle' | 'live' | 'paused' | 'error'>('idle');
  const [camError, setCamError] = useState<string | null>(null);

  useEffect(() => () => { camStream.current?.getTracks().forEach(t => t.stop()); }, []);

  function acceptFile(f: File | undefined) {
    setError(null); setTooLarge(false); setProbe({});
    if (!f) return;
    const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
    if (!VIDEO_EXT.includes(ext)) { setError(`Unsupported format ".${ext}". Please choose an MP4, WebM, MOV or AVI file.`); return; }
    setFile(f);
    if (!name) setName(f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
    const objUrl = URL.createObjectURL(f);
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.onloadedmetadata = () => { setProbe({ duration: v.duration, width: v.videoWidth, height: v.videoHeight }); URL.revokeObjectURL(objUrl); };
    v.onerror = () => URL.revokeObjectURL(objUrl);
    v.src = objUrl;
  }
  function onDrop(e: DragEvent) { e.preventDefault(); setDragOver(false); acceptFile(e.dataTransfer.files?.[0]); }

  async function startCamera() {
    setCamError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      camStream.current = stream;
      if (camVideo.current) { camVideo.current.srcObject = stream; await camVideo.current.play(); }
      setCamState('live');
    } catch (err) {
      setCamState('error');
      setCamError(err instanceof DOMException && err.name === 'NotAllowedError'
        ? 'Camera permission was denied. Allow camera access in your browser settings, then try again — or upload a video instead.'
        : 'Could not start the camera. Check that a camera is connected and not in use by another app.');
    }
  }
  function stopCamera() {
    camStream.current?.getTracks().forEach(t => t.stop()); camStream.current = null;
    if (camVideo.current) camVideo.current.srcObject = null;
    setCamState('idle');
  }

  async function submit() {
    setError(null); setTooLarge(false);
    const analysisName = name.trim() || `${MODES.find(m => m.id === mode)?.label} analysis`;
    if (tab === 'url') { const e = validateVideoUrl(url); if (e) { setError(e); return; } }
    if (tab === 'upload' && !file) { setError('Please choose a video file to upload.'); return; }
    if (demo || tab === 'demo' || model === 'demo') { navigate('/app/live/demo'); return; }
    setBusy(true); setUploadPct(null);
    try {
      let videoId: string | undefined;
      if (tab === 'upload' && file) {
        const video = await api.uploadVideo(file, setUploadPct);
        videoId = video.id;
      } else if (tab === 'url') {
        const video = await api.videoFromUrl(url.trim());
        videoId = video.id;
      }
      const analysis = await api.createAnalysis({
        name: analysisName, mode,
        source_type: tab === 'camera' ? 'camera' : tab,
        video_id: videoId, source_url: tab === 'url' ? url.trim() : undefined,
        model, confidence_threshold: confidence, inference_fps: fps,
        face_blur_enabled: faceBlur, ai_insights_enabled: aiInsights, zones: [],
      });
      await api.startAnalysis(analysis.id).catch(() => undefined);
      navigate(`/app/live/${analysis.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 413) setTooLarge(true);
      setError(err instanceof Error ? err.message : 'Could not create the analysis.');
    } finally { setBusy(false); setUploadPct(null); }
  }

  return (
    <div className="anim-slide-in mx-auto max-w-4xl">
      <PageHeader title="New Analysis" sub="Pick a source, tune the model, and watch detection happen live."
        action={demo ? <DemoBadge /> : undefined} />
      <Card className="p-6">
        <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-slate-300">1 · Video source</h2>
        <Tabs ariaLabel="Video source" value={tab} onChange={setTab} tabs={[
          { id: 'upload', label: 'Upload' }, { id: 'url', label: 'Video URL' },
          { id: 'camera', label: 'Camera' }, { id: 'demo', label: 'Demo source' },
        ]} />

        <div className="mt-5">
          {tab === 'upload' && (
            <div>
              <div role="button" tabIndex={0} aria-label="Drop a video file here or press Enter to browse"
                onClick={() => fileInput.current?.click()}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.current?.click(); } }}
                onDragOver={e => { e.preventDefault(); setDragOver(true); }} onDragLeave={() => setDragOver(false)} onDrop={onDrop}
                className={`btn-focus cursor-pointer rounded-2xl border-2 border-dashed p-10 text-center transition ${dragOver ? 'border-accent bg-accent/10' : 'border-line bg-panel2 hover:border-accent/40'}`}>
                <p aria-hidden className="text-3xl">⬆</p>
                <p className="mt-2 font-semibold">Drag & drop your video, or click to browse</p>
                <p className="mt-1 text-sm text-slate-500">MP4, WebM, MOV or AVI</p>
              </div>
              <input ref={fileInput} type="file" accept=".mp4,.webm,.mov,.avi,video/*" className="sr-only"
                aria-label="Choose video file" onChange={e => acceptFile(e.target.files?.[0])} />
              {file && (
                <dl className="mt-4 grid grid-cols-2 gap-3 rounded-xl border border-line bg-panel2 p-4 text-sm sm:grid-cols-4">
                  <div className="col-span-2"><dt className="text-xs text-slate-500">File</dt><dd className="truncate font-medium">{file.name}</dd></div>
                  <div><dt className="text-xs text-slate-500">Size</dt><dd className="font-medium">{fmtBytes(file.size)}</dd></div>
                  <div><dt className="text-xs text-slate-500">Duration</dt><dd className="font-medium">{fmtDuration(probe.duration)}</dd></div>
                  <div><dt className="text-xs text-slate-500">Resolution</dt><dd className="font-medium">{probe.width ? `${probe.width}×${probe.height}` : '—'}</dd></div>
                  <div><dt className="text-xs text-slate-500">Type</dt><dd className="font-medium">{file.type || 'video'}</dd></div>
                </dl>
              )}
              {file && shouldUseChunkedUpload(file.size) && (
                <p className="mt-3 text-xs text-slate-500">
                  Large file ({fmtBytes(file.size)}) — it will upload in parts automatically, so it is not
                  blocked by the server's single-request size limit.
                </p>
              )}
            </div>
          )}
          {tab === 'url' && (
            <div>
              <label htmlFor="video-url" className="label">Direct video URL</label>
              <input id="video-url" className="input" inputMode="url" placeholder="https://example.com/traffic.mp4"
                value={url} onChange={e => setUrl(e.target.value)} />
              <p className="mt-2 text-xs leading-relaxed text-slate-500">
                Must be a direct http(s) link to an .mp4, .webm or .mov file. Streaming pages (YouTube etc.) and
                playlist links cannot be processed directly — upload the file instead.
              </p>
            </div>
          )}
          {tab === 'camera' && (
            <div>
              <div className="relative overflow-hidden rounded-2xl border border-line bg-black">
                <video ref={camVideo} playsInline muted className="aspect-video w-full object-cover" aria-label="Camera preview" />
                {camState !== 'live' && camState !== 'paused' && (
                  <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-400">Camera preview will appear here</div>
                )}
                {camState === 'live' && <span className="absolute left-3 top-3 flex items-center gap-2 rounded-full bg-black/60 px-3 py-1 text-[11px] font-bold"><span className="live-dot h-2 w-2 rounded-full bg-red-400" />PREVIEW</span>}
              </div>
              {camError && <p role="alert" className="mt-3 rounded-xl border border-red-500/30 bg-red-500/[0.07] px-4 py-3 text-sm text-red-300">{camError}</p>}
              <div className="mt-4 flex flex-wrap gap-2.5">
                {camState === 'idle' || camState === 'error'
                  ? <Button onClick={startCamera}>Start camera</Button>
                  : <>
                      <Button variant="ghost" onClick={() => {
                        if (camState === 'live') { camVideo.current?.pause(); setCamState('paused'); }
                        else { void camVideo.current?.play(); setCamState('live'); }
                      }}>{camState === 'live' ? 'Pause' : 'Resume'}</Button>
                      <Button variant="danger" onClick={stopCamera}>Stop camera</Button>
                    </>}
              </div>
              <p className="mt-3 text-xs text-slate-500">Preview stays in your browser. Submitting registers a camera-source analysis with the backend.</p>
            </div>
          )}
          {tab === 'demo' && (
            <div className="rounded-2xl border border-amber-400/25 bg-amber-400/[0.05] p-5">
              <DemoBadge />
              <p className="mt-3 text-sm leading-relaxed text-slate-300">
                A deterministic animated junction scene with synthetic vehicles and pedestrians. Perfect for
                exploring detection overlays, zones and alerts — results are synthetic, not live inference.
              </p>
            </div>
          )}
        </div>
      </Card>

      <Card className="mt-5 p-6">
        <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-slate-300">2 · Configure</h2>
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label htmlFor="analysis-name" className="label">Analysis name</label>
            <input id="analysis-name" className="input" value={name} onChange={e => setName(e.target.value)} placeholder="MG Road Junction — Morning Peak" />
          </div>
          <fieldset className="sm:col-span-2">
            <legend className="label">Mode</legend>
            <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
              {MODES.map(m => (
                <button key={m.id} type="button" aria-pressed={mode === m.id} onClick={() => setMode(m.id)}
                  className={`btn-focus rounded-xl border p-3 text-left transition ${mode === m.id ? 'border-accent bg-accent/10' : 'border-line bg-panel2 hover:border-accent/40'}`}>
                  <span className={`text-sm font-bold ${mode === m.id ? 'text-accent' : ''}`}>{m.label}</span>
                  <span className="mt-1 block text-[11px] leading-snug text-slate-500">{m.desc}</span>
                </button>
              ))}
            </div>
          </fieldset>
          <div className="sm:col-span-2">
            <label htmlFor="model" className="label">Model</label>
            <select id="model" className="input" value={model} onChange={e => setModel(e.target.value as ModelKind)}>
              {MODELS.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
            <p className="mt-1.5 text-xs text-slate-500">{MODELS.find(m => m.id === model)?.desc}</p>
          </div>
          <div>
            <label htmlFor="confidence" className="label">Confidence threshold · {confidence.toFixed(2)}</label>
            <input id="confidence" type="range" min={0.1} max={0.95} step={0.05} value={confidence}
              onChange={e => setConfidence(Number(e.target.value))} className="w-full" />
            <p className="mt-1 text-xs text-slate-500">Higher = fewer, surer detections.</p>
          </div>
          <div>
            <label htmlFor="fps" className="label">Inference FPS · {fps}</label>
            <input id="fps" type="range" min={1} max={30} step={1} value={fps}
              onChange={e => setFps(Number(e.target.value))} className="w-full" />
            <p className="mt-1 text-xs text-slate-500">Frames analyzed per second of video.</p>
          </div>
          <div className="rounded-xl border border-line bg-panel2 p-4">
            <Toggle checked={faceBlur} onChange={setFaceBlur} label="Face blur"
              description={faceBlur ? 'Privacy protection enabled.' : 'Faces will be visible in overlays and exports. Not recommended.'} />
          </div>
          <div className="rounded-xl border border-line bg-panel2 p-4">
            <Toggle checked={aiInsights} onChange={setAiInsights} label="AI scene insights (Gemini)"
              description={aiInsights
                ? 'Scene summary + cleanliness estimate from sampled keyframes. Needs GEMINI_API_KEY on the backend; without it you get a local heuristic summary. Detection/tracking stays local.'
                : 'Off — local OpenCV/YOLO results only, no external AI calls.'} />
          </div>
        </div>
      </Card>

      {error && (
        <div role="alert" className="mt-5 rounded-xl border border-red-500/30 bg-red-500/[0.07] px-4 py-3 text-sm text-red-300">
          <p>{error}</p>
          {tooLarge && (
            <Link to="/guest" className="btn-focus mt-3 inline-block rounded-xl bg-accent px-4 py-2 font-semibold text-black transition hover:opacity-90">
              Use Guest Mode (no size limit)
            </Link>
          )}
        </div>
      )}
      {uploadPct !== null && <div className="mt-5"><ProgressBar value={uploadPct} label={uploadPct >= 100 ? 'Upload complete' : 'Uploading video'} /></div>}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Button className="px-7 py-3.5 text-base" disabled={busy} onClick={submit}>
          {busy ? 'Starting…' : demo || tab === 'demo' || model === 'demo' ? 'Open Live Demo →' : 'Start Analysis →'}
        </Button>
        {(demo || tab === 'demo' || model === 'demo') && <span className="text-sm text-amber-300">Demo Mode — synthetic results, not live inference</span>}
      </div>
    </div>
  );
}
