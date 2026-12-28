"""Vercel serverless entrypoint for the TrafficVision AI FastAPI backend.

Vercel rewrites /api/* and /health to this function (see vercel.json);
the ASGI app sees the original request path. Local/Docker runs keep using
uvicorn app.main:app from apps/api -- this file is deployment glue only.

Persistence on serverless: the SQLite file lives in /tmp (wiped on
redeploy / cold start). When BLOB_READ_WRITE_TOKEN is set (Vercel Blob
store connected to the project), the database file is snapshotted to a
PRIVATE blob after every mutating request and restored on cold start,
so accounts and analyses survive redeploys. This is demo-grade
persistence (last writer wins across concurrent instances); for real
production set DATABASE_URL to Postgres, which disables the snapshot
sync entirely.
"""
import json
import logging
import os
import sqlite3
import sys
import urllib.request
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

logger = logging.getLogger("trafficvision.blobdb")
_BLOB_PATH = "trafficvision-db/trafficvision.db"
_DB_FILE = Path("/tmp/trafficvision.db")


def _blob_token() -> str:
    return os.environ.get("BLOB_READ_WRITE_TOKEN", "")


def _snapshot_enabled() -> bool:
    url = os.environ.get("DATABASE_URL", "")
    return bool(_blob_token()) and url.startswith("sqlite") and "trafficvision.db" in url


def _blob_request(url: str, method: str = "GET", data: bytes | None = None,
                  extra_headers: dict | None = None) -> bytes:
    headers = {"Authorization": f"Bearer {_blob_token()}"}
    if extra_headers:
        headers.update(extra_headers)
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=20) as resp:  # noqa: S310 (fixed Vercel host)
        return resp.read()


def _restore_db_from_blob() -> None:
    """Cold start: pull the last DB snapshot from the private blob store."""
    if not _snapshot_enabled():
        return
    try:
        listing = json.loads(_blob_request(
            f"https://blob.vercel-storage.com?prefix={_BLOB_PATH}"))
        blobs = [b for b in listing.get("blobs", []) if b.get("pathname") == _BLOB_PATH]
        if not blobs:
            logger.info("No DB snapshot in blob store yet; starting fresh")
            return
        blob = max(blobs, key=lambda b: b.get("uploadedAt", ""))
        download_url = blob.get("downloadUrl") or blob.get("url")
        data = _blob_request(download_url)
        if data[:15] != b"SQLite format 3":
            logger.warning("Blob snapshot is not a SQLite file; ignoring")
            return
        _DB_FILE.parent.mkdir(parents=True, exist_ok=True)
        _DB_FILE.write_bytes(data)
        for suffix in ("-wal", "-shm"):
            Path(str(_DB_FILE) + suffix).unlink(missing_ok=True)
        os.environ["TV_PERSISTENT_DB"] = "1"
        logger.info("Restored DB snapshot from blob (%d bytes)", len(data))
    except Exception:  # noqa: BLE001 - persistence must never block boot
        logger.exception("DB snapshot restore failed; starting with local DB")


def _save_db_to_blob() -> None:
    """After a mutation: snapshot the SQLite file to the private blob store."""
    if not _snapshot_enabled() or not _DB_FILE.exists():
        return
    try:
        snap = Path("/tmp/trafficvision-snapshot.db")
        src = sqlite3.connect(str(_DB_FILE))
        dst = sqlite3.connect(str(snap))
        with dst:
            src.backup(dst)
        dst.close()
        src.close()
        data = snap.read_bytes()
        _blob_request(
            f"https://blob.vercel-storage.com/{_BLOB_PATH}",
            method="PUT", data=data,
            extra_headers={
                "x-api-version": "7",
                "x-vercel-blob-access": "private",
                "x-add-random-suffix": "0",
                "x-allow-overwrite": "1",
                "Content-Type": "application/octet-stream",
            })
        os.environ["TV_PERSISTENT_DB"] = "1"
        logger.info("Saved DB snapshot to blob (%d bytes)", len(data))
    except Exception:  # noqa: BLE001 - never fail the user request
        logger.exception("DB snapshot save failed")


_restore_db_from_blob()

from app.main import create_app  # noqa: E402

_inner_app = create_app()


async def app(scope, receive, send):  # noqa: ANN001, ANN202
    """ASGI wrapper: snapshot DB to blob after successful mutations."""
    if scope.get("type") != "http" or not _snapshot_enabled():
        await _inner_app(scope, receive, send)
        return
    status = {"code": 0}

    async def send_wrapper(message):  # noqa: ANN001, ANN202
        if message.get("type") == "http.response.start":
            status["code"] = message.get("status", 0)
        await send(message)

    await _inner_app(scope, receive, send_wrapper)
    if scope.get("method") in ("POST", "PUT", "PATCH", "DELETE") and 200 <= status["code"] < 400:
        _save_db_to_blob()
