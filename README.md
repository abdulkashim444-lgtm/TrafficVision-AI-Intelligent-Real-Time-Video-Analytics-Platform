# TrafficVision AI

**AI-Powered Real-Time Video Intelligence** — turn any supported video into
actionable AI insights.

TrafficVision AI is a full-stack computer-vision platform: upload a video
(or use a direct video URL, webcam, or the built-in demo), watch detections
with bounding boxes, confidence scores and persistent tracking IDs stream in
real time, draw custom zones, receive explainable alerts, review analytics,
and export reports (JSON / CSV / PDF).

> **Honesty note.** This README separates what runs live today, what is a
> clearly-labeled demo, and what needs optional configuration. Nothing here
> claims a capability the code does not have.


## Guest mode — no login, detection in your browser

**Live: https://trafficvision-ai-five.vercel.app/guest** (or "Try as Guest"
on the landing page).

Upload a traffic video and it is analysed **entirely in your browser** —
nothing is uploaded to a server, so there is no account and no server upload
size cap. A real pretrained **COCO-SSD** model (TensorFlow.js,
`lite_mobilenet_v2`, lazy-loaded only on the guest page) detects
car / truck / bus / motorcycle / bicycle / person, and a frontend IoU tracker
gives each vehicle a persistent ID. The overlay matches the classic traffic-
counting style: green boxes labelled `ID 32 | car 0.54 · 62 km/h`, with two
yellow counting lines labelled **Northbound** / **Southbound** (drag them on
the video, or use the sliders). The side panel shows total and per-class
counts, northbound/southbound counts, average estimated speed, and a vehicle
table (ID, class, confidence, estimated speed, direction, first seen) that
exports to JSON/CSV.

### Speed estimation — calibration required, estimate only

Speed is computed from track displacement over video time. Calibration: you
tell the app the **real-world distance between the two counting lines**
(default 25 m, editable). Once a vehicle crosses both lines, speed is
distance ÷ crossing time; before that, a pixels-per-meter estimate from the
same calibration is shown. **This is an estimate, not a measurement** — it
depends on camera angle, perspective and how accurately you set the
distance, and it is labelled as an estimate in the UI and exports. It is not
suitable for enforcement.

### Speed-limit zones + overspeed alert (Guest + logged-in live view)

The logged-in analysis/live view now runs the same per-vehicle detection
in the browser: **COCO-SSD (`mobilenet_v2`, TensorFlow.js)** with alternating
full-frame and 2x2 tiled inference (tiles make small/distant bikes and cars
detectable in dense scenes), NMS merging, stable tracking IDs, estimated
speed per vehicle, and the speed-limit zone selector below. This replaced
relying on the backend OpenCV motion overlay in the live view, which merged
dense traffic into a few huge blobs. The backend still produces the stored
analysis, summary, alerts and Gemini insights; the live overlay toggle can
switch back to the backend motion overlay. Honest limits: COCO-SSD is a
small browser model — very small, occluded or distant vehicles in dense
traffic can still be missed or misclassified, and speed remains a
calibration-based estimate.

Pick a zone — **City traffic 40 km/h**, **Highway 80 km/h**, or a custom
limit. A vehicle whose *estimated* speed is above the selected limit gets a
**red box labelled OVERSPEED** (green = within limit, grey = no speed yet),
appears in the overspeed panel (ID, class, estimated speed, excess), is
highlighted in the vehicle table, and exports with `speed_limit_kmh`,
`overspeed` and `excess_kmh` fields. Because the speed is a calibration-based
estimate, overspeed here is **indicative only — not challan/enforcement
grade**. Set the line distance accurately before trusting any reading.

The logged-in pipeline emits the same kind of
estimate as `speed_kmh` (with `speed_is_estimate: true`) using a default
calibration of 25 m across 30% of frame height.

License-plate reading is **intentionally not included**: OCR from typical
traffic footage is unreliable, and plate numbers are personal data.

## Runs without any API key

**No external API key is required.** There are three tiers, and the first
two need zero keys, zero GPU, and zero model downloads:

| Tier | What you get | Needs |
|---|---|---|
| **1. Demo Mode** (frontend only) | Deterministic synthetic junction scene with detections, zones and alerts, clearly badged "Demo Mode — synthetic results, not live inference" | Just the frontend (`npm run dev`). No backend, no key. |
| **2. OpenCV local** (default) | **Real inference on your actual video frames**: MOG2 background-subtraction motion detection + IoU tracking + zones + alerts + density/cleanliness estimates, streamed over WebSocket | The FastAPI backend in this repo. No key, no GPU. |
| **3. Optional upgrades** | Semantic classes via **YOLO** weights, and/or **Gemini AI scene insights** (scene summary, semantic cleanliness estimate, report summary, Q&A) | YOLO: `ultralytics` + your own weights file. Gemini: your own `GEMINI_API_KEY` in the backend `.env`. |

If the backend is offline, the frontend does not break: it shows a clear
backend-offline / Demo Mode state and lets you explore the synthetic demo.

### Optional: Gemini AI scene insights

Adding a Gemini key buys *understanding on top of detection* — it never
replaces local detection/tracking:

- **Scene summary** from a few sampled keyframes (not per-frame): what the
  scene shows, activity, safety observations.
- **Semantic cleanliness/litter estimate** (labeled "AI estimate"), better
  than the local edge/texture heuristic.
- **Report summary + recommendations** included in JSON/CSV/PDF exports.
- **Natural-language Q&A** over a completed analysis ("How busy was it?").

Tradeoffs: sampled frames leave your server (privacy — don't enable it for
sensitive footage), each analysis costs a small API call, and answers are
estimates that can be wrong. Without a key — or if the call fails or
rate-limits — the app automatically falls back to a local heuristic summary.
Per-analysis toggle in the New Analysis form; status shown in
Settings → System status as "Gemini: Connected / Not configured" (the key
itself is never exposed to the frontend).

**Where to paste your key:**

```bash
cp .env.example .env   # repo root
# edit .env and set:  GEMINI_API_KEY=<your key>
```

For deployment, set `GEMINI_API_KEY` (and optionally `GEMINI_MODEL`, default
`gemini-3.1-flash-lite` with automatic fallback to other flash models) as an
environment variable on the backend host. Never commit `.env`.

## Quick start (local, no Docker, no API key)

Prerequisites: Python 3.11+, Node 18+.

```bash
git clone https://github.com/abdulkashim444-lgtm/TrafficVision-AI-Intelligent-Real-Time-Video-Analytics-Platform.git
cd TrafficVision-AI-Intelligent-Real-Time-Video-Analytics-Platform

# 1) Backend (terminal 1) — SQLite + in-process worker, zero config
python3 -m venv .venv
.venv/bin/pip install -r apps/api/requirements.txt
PYTHONPATH=.:apps/api .venv/bin/uvicorn app.main:app --port 8000
# API docs: http://localhost:8000/docs   Health: http://localhost:8000/health

# 2) Frontend (terminal 2)
cd apps/web
npm install
npm run dev
# App: http://localhost:5173  (landing → register, or "Explore Demo")
```

Then: register → **New Analysis** → upload `data/sample-traffic.mp4`
(bundled synthetic sample, 8s) → model **OpenCV Motion** → Start. You should
see live boxes/track IDs, metrics, a zone alert, and a completed summary —
all with no API key anywhere.

Regenerate the sample video anytime:

```bash
.venv/bin/python scripts/generate_sample_video.py --output data/sample-traffic.mp4
```

### Docker (web + api + PostgreSQL + Redis)

```bash
cp .env.example .env   # set a real SECRET_KEY; GEMINI_API_KEY optional
docker compose up --build
# web http://localhost:3000 · api http://localhost:8000
```

## Feature matrix — real vs demo vs optional

| Capability | Status |
|---|---|
| Guest mode (`/guest`): no-login, in-browser COCO-SSD detection, ID/class/confidence/speed overlay, northbound/southbound counting lines, vehicle table + JSON/CSV export; video never leaves the device | ✅ Live |
| Estimated vehicle speed (calibration-based, labelled estimate) | ✅ Live in guest + logged-in live view (browser COCO-SSD) + `speed_kmh` in backend detections |
| Video upload (MP4/WebM/MOV/AVI, magic-byte + size validation), drag-drop, metadata probe | ✅ Live |
| Direct video URL ingestion with SSRF protection (private IPs blocked) | ✅ Live |
| Webcam preview (`getUserMedia`) | ✅ Live (browser-side; camera analyses are not uploaded/processed server-side) |
| Object detection on real frames (OpenCV MOG2 motion, size/aspect class heuristics) | ✅ Live, no GPU — motion-based, **not** semantic COCO recognition |
| YOLO semantic detection (car/truck/bus/motorcycle/bicycle/person/traffic light) | ⚙️ Optional — install `apps/api/requirements-optional.txt` + set `MODEL_PATH` to your weights; reported unavailable otherwise |
| Multi-object tracking (IoU, persistent IDs, entry/exit, direction, time-in-zone) | ✅ Live |
| Custom zones (rectangle/polygon/line) + rules + explainable alerts | ✅ Live |
| Traffic density LOW/MEDIUM/HIGH/SEVERE | ✅ Live, labeled estimate |
| Cleanliness score | ✅ Live heuristic estimate; better semantic estimate with Gemini key |
| Face detection + privacy blur (default ON, **no identity recognition anywhere**) | ⚠️ Blur overlay live; server-side Haar detection depends on OpenCV build shipping cascades — reported unavailable when absent, never faked |
| Gemini scene insights / report summary / Q&A | ⚙️ Optional — `GEMINI_API_KEY` in backend `.env`; graceful fallback |
| WebSocket live streaming (`analysis.frame/alert/completed/failed`) | ✅ Live |
| Auth (bcrypt + JWT), USER/ADMIN RBAC, ownership isolation, API keys (hashed) | ✅ Live |
| Reports JSON / CSV / PDF (server-generated) | ✅ Live |
| Dashboard, analytics charts, history, alerts, zones, API page, Privacy Center | ✅ Live (demo data badged when in Demo Mode) |
| Demo Mode synthetic scene | 🎭 Demo — deterministic, always badged, never claimed as inference |
| PostgreSQL | ⚙️ Schema in `apps/api/schema.sql`; set `DATABASE_URL=postgresql+psycopg://...` |
| Redis queue | ⚙️ Detected when `REDIS_URL` set; execution is in-process today (separate worker = roadmap) |
| S3 object storage | 🗺️ Abstraction + config present; local disk is the implemented backend |
| Helmet-compliance / safety-event models | 🗺️ Roadmap — needs a suitable trained model; not claimed |
| RTSP/live-stream ingestion | 🗺️ Roadmap |

## Architecture

```mermaid
flowchart LR
    A[Upload / URL / Camera / Demo] --> B[Decoder<br/>OpenCV]
    B --> C[Frame pipeline<br/>inference FPS]
    C --> D[Detection<br/>OpenCV motion · YOLO? · Demo]
    D --> E[IoU Tracker]
    E --> F[Zones + Alert engine]
    F --> G[Metrics<br/>density · cleanliness est.]
    G --> H[WebSocket events]
    H --> I[React canvas overlay]
    G --> J[(SQLite / PostgreSQL)]
    J --> K[Reports JSON/CSV/PDF]
    G -.sampled keyframes.-> L[Gemini insights<br/>optional]
```

Details: [docs/architecture.md](docs/architecture.md) ·
[docs/deployment.md](docs/deployment.md) · API reference below and at `/docs`.

## Project structure

```text
trafficvision-ai/
├── apps/
│   ├── web/          React + TypeScript (strict) + Vite + Tailwind
│   │   └── src/{components,pages,features/live,lib}
│   └── api/          FastAPI backend
│       ├── app/{api,core,db,services}   auth, routes, processing, gemini, reports
│       ├── requirements.txt             core deps (no GPU, no keys)
│       ├── requirements-optional.txt    ultralytics, psycopg, redis, boto3
│       └── schema.sql                   PostgreSQL DDL
├── ai/               CV package (importable by the API)
│   ├── detection/    DetectionModel ABC: opencv_motion · yolo · demo · factory
│   ├── tracking/     IoU multi-object tracker
│   ├── zones/        geometry: polygon/rect/line, counting, crossing
│   ├── analytics/    traffic density + cleanliness estimators
│   ├── events/       explainable alert engine
│   ├── privacy/      face detect + blur (no identification)
│   └── pipeline.py   decoder → detection → tracking → zones → metrics → events
├── tests/            pytest: AI units, API e2e, Gemini (mocked)
├── scripts/          synthetic sample-video generator
├── data/             sample-traffic.mp4 (synthetic, regenerable)
├── infrastructure/   Dockerfiles + nginx
├── docs/             architecture + deployment
├── docker-compose.yml
└── .env.example      every variable documented; secrets never committed
```

## API (summary)

Base: `http://localhost:8000` · Interactive docs: `/docs` (OpenAPI) ·
Errors always `{"error": {"code": "...", "message": "..."}}` (some errors
add machine-readable fields, e.g. `missing_chunks`, `hint`).

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/health` | status, model availability, Gemini Connected/Not configured, `persistence`: `persistent` \| `ephemeral-demo`, upload limits |
| POST | `/api/v1/auth/register` · `/login` · GET `/me` | bcrypt + JWT; login failure is generic (`INVALID_CREDENTIALS` + demo-reset hint), token failures are `TOKEN_EXPIRED` / `TOKEN_INVALID` |
| POST | `/api/v1/videos` | single-request multipart upload, validated (`MAX_UPLOAD_SIZE_MB`; 4 MB on Vercel) |
| POST | `/api/v1/videos/upload/init` | chunked upload start: `{filename, size, content_type?}` → `{upload_id, chunk_size, total_chunks, ...}` |
| POST | `/api/v1/videos/upload/{id}/chunk?index=N` | one chunk: raw bytes or multipart `file` field; exactly `chunk_size` bytes except the last, ≤ 3 MiB |
| POST | `/api/v1/videos/upload/{id}/complete` | assemble + create video (same response as `POST /videos`); `409 CHUNK_MISSING` with `missing_chunks` if incomplete — upload those indexes and retry |
| POST | `/api/v1/videos/from-url` | SSRF-guarded direct-video download |
| GET/DELETE | `/api/v1/videos/{id}` · GET `/{id}/stream?token=` | owner only |
| POST/GET | `/api/v1/analyses` | create/list (paginated, status filter) |
| GET/DELETE | `/api/v1/analyses/{id}` | summary incl. `ai_insights` |
| POST | `/api/v1/analyses/{id}/start` · `/cancel` | background processing |
| GET | `/api/v1/analyses/{id}/detections` · `/alerts` · `/metrics` | paginated |
| GET | `/api/v1/analyses/{id}/report?format=json\|csv\|pdf` | download |
| POST | `/api/v1/analyses/{id}/insights` | Gemini scene insights or fallback |
| POST | `/api/v1/analyses/{id}/ask` | Q&A over completed analysis |
| CRUD | `/api/v1/zones` | rectangle/polygon/line + rules |
| GET | `/api/v1/alerts` · `/api/v1/analytics/summary` | filters + aggregates |
| POST/GET/DELETE | `/api/v1/api-keys` | plaintext shown once, hashed at rest |
| WS | `/ws/analyses/{id}?token=` | `analysis.snapshot/started/frame/alert/completed/failed` |

## Configuration

All variables are documented in [`.env.example`](.env.example). The only
ones you might set locally: `SECRET_KEY` (production), `GEMINI_API_KEY`
(optional), `MODEL_PATH` (optional YOLO), `DATABASE_URL` (optional
PostgreSQL — a provider URL such as `postgres://...` can be pasted verbatim;
it is normalised to the bundled psycopg driver). Upload caps:
`MAX_UPLOAD_SIZE_MB` is the single-request cap, while chunked uploads accept
up to `MAX_CHUNKED_UPLOAD_SIZE_MB` (default 50, never below the
single-request cap) in `UPLOAD_CHUNK_SIZE_BYTES` chunks (default 2 MiB).
Everything else has a working default.

## Testing

```bash
PYTHONPATH=.:apps/api .venv/bin/python -m pytest tests -q   # AI + API + Gemini (mocked)
.venv/bin/ruff check ai apps/api tests scripts               # lint
cd apps/web && npm run typecheck && npm run lint && npm test && npm run build  # vitest: tracker/counting/speed math
```

CI (`.github/workflows/ci.yml`) runs backend lint+tests, frontend
typecheck+lint+build on every PR, and Docker image builds on `main`.

## Security & privacy

- Passwords bcrypt-hashed; JWT auth; users only access their own data
  (others' resources return 404); API keys stored as SHA-256 hashes.
- Upload validation: extension allowlist + magic-byte sniffing + size cap;
  storage keys are UUIDs (path traversal impossible).
- URL ingestion: http/https only, DNS resolved and private/loopback/
  link-local/reserved addresses blocked, redirects re-validated.
  (Known limit: a small DNS-rebinding TOCTOU window remains.)
- Rate limiting, CORS allowlist, security headers, consistent error format,
  no stack traces to clients.
- **Privacy:** face blur ON by default; face detection exists only to blur.
  No identity recognition, name matching, or facial profiling — anywhere.
  Gemini insights are opt-in per analysis and send only sampled keyframes.
- Secrets live only in `.env` / deployment env vars; `.env` is gitignored.

## Performance notes

- Frame skipping to a configurable inference FPS; confidence threshold and
  model are per-analysis settings.
- Processing runs in a background worker — API requests never block on
  inference; results stream over WebSocket.
- Frontend draws overlays on canvas via refs (no React re-render per frame)
  and throttles metrics state to ~4 updates/second.
- Stored detections/metrics are capped per analysis (summary always reflects
  the full run).

## Deployment (Vercel)

**Live:** https://trafficvision-ai-five.vercel.app

One Vercel project serves both tiers same-origin: the Vite frontend as
static output (`apps/web/dist`) and the FastAPI backend as a Python
serverless function (`api/index.py`, rewrites in `vercel.json` send
`/api/*` and `/health` to it). Root `requirements.txt` carries the
function dependencies (OpenCV + NumPy included, so real detection runs
server-side).

Serverless adaptations — honest limitations of the hosted demo:

- **Ephemeral demo database (unless `DATABASE_URL` is set):** by default
  SQLite and uploads live under `/tmp`; accounts and data can reset on
  redeploy or when the function instance recycles, so a previously
  registered demo account may suddenly fail login (the login error says so
  and asks you to sign up again). `GET /health` reports
  `"persistence": "ephemeral-demo"` in this mode. For persistent
  accounts/data set `DATABASE_URL` to PostgreSQL (e.g. Neon/Supabase —
  prefer the provider's pooled connection string; `postgres://` URLs are
  accepted verbatim), after which `/health` reports
  `"persistence": "persistent"`. Uploaded video files still live on the
  ephemeral local disk either way.
- **Uploads:** a single request is capped at ~4 MB
  (`MAX_UPLOAD_SIZE_MB=4`) because Vercel request bodies are limited to
  ~4.5 MB. Larger videos use the chunked-upload endpoints
  (`/api/v1/videos/upload/init` → `.../chunk?index=N` → `.../complete`,
  2 MiB chunks) up to a **50 MB total cap**
  (`MAX_CHUNKED_UPLOAD_SIZE_MB`). Chunks are stored under `/tmp` too, so an
  upload must be completed promptly; if the instance recycles mid-upload
  the API returns `404 UPLOAD_NOT_FOUND` and the client restarts it.
  Local/Docker runs keep the larger single-request default (200 MB).
- **Synchronous processing** (`PROCESSING_MODE=sync`, `MAX_FRAMES=300`):
  background threads do not survive serverless responses, so
  start-analysis runs inline (function `maxDuration` 60s) and returns
  the completed result.
- **No WebSockets on Vercel:** the live page falls back to polling
  status/alerts/metrics and loads stored detections for the overlay.
  Local/Docker runs keep real-time WebSocket streaming.

### Enable Gemini insights on Vercel

The app runs fully without any API key (Gemini shows "Not configured"
and insights fall back to local heuristics). To enable the Gemini
layer on the live deployment:

1. Open the Vercel dashboard → project **trafficvision-ai** →
   **Settings → Environment Variables**.
2. Add `GEMINI_API_KEY` = your Gemini API key, environments
   **Production** and **Preview**, then **Save**.
3. **Deployments → ⋯ on the latest deployment → Redeploy** so the
   function picks up the new variable.
4. Verify: `GET /health` should report Gemini status "Connected".

Never commit the key to GitHub or put it in frontend code — backend
environment variables only.

## Roadmap

- Dedicated Redis worker process + horizontal scaling
- S3-compatible storage backend implementation
- RTSP / live-stream ingestion
- Trained safety models (helmet compliance) with honest availability labels
- Document-level zone permissions, multi-tenancy hardening, SSO
- Model evaluation harness (precision/recall on labeled clips)

## License

MIT — see [LICENSE](LICENSE).
