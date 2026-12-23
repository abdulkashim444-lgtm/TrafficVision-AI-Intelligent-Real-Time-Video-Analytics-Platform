# TrafficVision AI — Architecture

## Pipeline

```mermaid
flowchart LR
    A[Video source<br/>upload / direct URL / camera / demo] --> B[Decoder<br/>OpenCV VideoCapture]
    B --> C[Frame pipeline<br/>skip to inference FPS]
    C --> D[Detection model<br/>OpenCV motion · YOLO optional · Demo]
    D --> E[IoU tracker<br/>persistent IDs]
    E --> F[Zone analysis<br/>rect / polygon / line]
    F --> G[Event + alert engine<br/>explainable rules]
    G --> H[Metrics aggregation<br/>density · counts · cleanliness estimate]
    H --> I[WebSocket<br/>analysis.frame / alert / completed]
    I --> J[React UI<br/>canvas overlay + live panel]
    H --> K[(Database<br/>SQLite / PostgreSQL)]
    K --> L[Reports<br/>JSON · CSV · PDF]
```

## Services

```mermaid
flowchart TB
    subgraph Browser
        WEB[React + TypeScript + Vite<br/>canvas overlay, throttled metrics]
    end
    subgraph API[FastAPI]
        REST[REST /api/v1<br/>auth · videos · analyses · zones · alerts · reports · api-keys]
        WS[WebSocket /ws/analyses/id]
        WORKER[Background worker<br/>in-process queue, Redis optional]
    end
    subgraph AI[ai/ package]
        DET[DetectionModel<br/>OpenCVMotion · YOLO · Demo]
        TRK[IoUTracker]
        ZONE[Zone geometry]
        ALERT[AlertEngine]
        FACE[Face detect + blur<br/>no identity recognition]
    end
    WEB -->|HTTPS + JWT| REST
    WEB -->|WSS| WS
    REST --> WORKER
    WORKER --> DET --> TRK --> ZONE --> ALERT
    WORKER --> FACE
    WORKER --> WS
    REST --> DB[(SQLite default<br/>PostgreSQL via DATABASE_URL)]
    WORKER --> DB
    REST --> STORE[Storage abstraction<br/>local disk default, S3-compatible config]
```

## Design decisions

- **Model abstraction first.** `DetectionModel.predict(frame)` is the only
  contract the pipeline knows. The default `OpenCVMotionDetectionModel` runs
  real inference on actual frames (MOG2 background subtraction + contours)
  with no GPU and no downloads, so the platform works end-to-end anywhere.
  `YOLODetectionModel` activates only when `ultralytics` is installed and
  `MODEL_PATH` points at weights; otherwise the API reports it unavailable
  instead of pretending. `DemoDetectionModel` is deterministic synthetic
  data and is badged "Demo Mode" in the UI — never presented as live inference.
- **Motion ≠ semantics.** OpenCV motion detection classifies by size/aspect
  heuristics (car/truck/person-like). It is honest real-time detection, not
  COCO-class recognition. YOLO provides semantic classes when enabled.
- **Non-blocking processing.** `POST /analyses/{id}/start` enqueues work; the
  pipeline runs in a worker thread and streams events over WebSocket. API
  requests never wait for inference.
- **Privacy by default.** Face detection exists only to blur faces
  (default ON). There is no identity recognition, name matching, or
  facial profiling anywhere in the codebase.
- **Estimates are labeled.** Traffic density and cleanliness are heuristic
  estimates (`is_estimate: true` in API responses, "AI estimate" in UI),
  not objective measurements.
- **Zero-config local, scalable path.** SQLite + in-process queue + local
  storage by default; PostgreSQL (`apps/api/schema.sql`), Redis, and
  S3-compatible storage are configuration upgrades, not rewrites.
- **Ownership isolation.** Every query is scoped to the authenticated user;
  other users' resources return 404. API keys are stored hashed (SHA-256),
  shown once at creation.

## Event protocol (WebSocket)

| Event | Payload |
|---|---|
| `analysis.started` | analysis id, model info |
| `analysis.frame` | frame index, timestamp, frame size, detections (pixel bboxes, track IDs), face boxes, metrics (FPS, latency, counts, density, avg confidence, cleanliness) |
| `analysis.alert` | alert with type, severity, zone, reason, detected vs threshold, confidence |
| `analysis.completed` | summary (counts, unique objects, peaks, density timeline, model mode) |
| `analysis.failed` | error message (no stack traces) |
