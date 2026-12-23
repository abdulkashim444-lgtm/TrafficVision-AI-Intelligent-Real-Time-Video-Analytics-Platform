# Deployment

TrafficVision AI is not tied to one cloud. Three supported shapes:

## 1. Local (zero config)

SQLite + in-process worker + local storage. See README "Quick start".

## 2. Docker Compose (single host)

```bash
cp .env.example .env   # set a real SECRET_KEY
docker compose up --build
# web http://localhost:3000 · api http://localhost:8000 · docs /docs
```

This runs PostgreSQL and Redis alongside the API and an nginx-served
frontend build. The API image installs the PostgreSQL/Redis drivers but
**not** ultralytics/YOLO (large, GPU-oriented) — derive an image with
`pip install ultralytics` and mount weights at `MODEL_PATH` to enable YOLO.

## 3. Split hosting (typical portfolio deploy)

- **Frontend** (`apps/web`): static build (`npm run build` → `dist/`) on
  Vercel/Netlify/Cloudflare Pages. Set `VITE_API_URL` to the API origin.
- **API** (`apps/api` + `ai/`): any container host (Render, Railway, Fly.io,
  a VM). Use `infrastructure/docker/Dockerfile.api`. Set `DATABASE_URL`
  (managed PostgreSQL), `SECRET_KEY`, `CORS_ORIGINS` (your frontend origin),
  and a persistent volume or S3-compatible storage for uploads.
- **Worker scaling:** the in-process queue is single-host. For multiple API
  replicas, set `REDIS_URL` and run workers separately — the queue
  abstraction in `apps/api/app/services/queue.py` is the seam; a dedicated
  worker entrypoint is on the roadmap.

## Production checklist

- [ ] Strong `SECRET_KEY`, HTTPS everywhere, `CORS_ORIGINS` locked to your domain
- [ ] PostgreSQL with backups; run `apps/api/schema.sql` or let SQLAlchemy create tables
- [ ] Upload storage on a volume or object storage; set `MAX_UPLOAD_SIZE_MB`
- [ ] Rate limits reviewed (`RATE_LIMIT` env), reverse-proxy body-size limits set
- [ ] Retention policy for uploaded videos (Privacy Center promises user deletion)
