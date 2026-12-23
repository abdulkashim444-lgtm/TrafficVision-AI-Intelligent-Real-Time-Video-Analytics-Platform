"""Vercel serverless entrypoint for the TrafficVision AI FastAPI backend.

Vercel rewrites /api/* and /health to this function (see vercel.json);
the ASGI app sees the original request path. Local/Docker runs keep using
uvicorn app.main:app from apps/api -- this file is deployment glue only.
"""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
for _p in (str(ROOT), str(ROOT / "apps" / "api")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

# Serverless filesystem is read-only except /tmp. Default to ephemeral
# storage there unless the deployment env vars say otherwise.
os.environ.setdefault("DATABASE_URL", "sqlite:////tmp/trafficvision.db")
os.environ.setdefault("UPLOAD_DIR", "/tmp/uploads")
os.environ.setdefault("PROCESSING_MODE", "sync")
os.environ.setdefault("MAX_UPLOAD_SIZE_MB", "4")
os.environ.setdefault("MAX_FRAMES", "300")

from app.main import create_app  # noqa: E402

app = create_app()
