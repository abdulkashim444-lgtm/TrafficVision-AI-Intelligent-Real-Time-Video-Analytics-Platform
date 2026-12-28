"""Chunked video upload: init -> chunk(s) -> complete.

Why: serverless hosts (Vercel) cap a single request body at ~4.5 MB, so an
8 MB video can never arrive in one multipart POST. The client instead
slices the file into ``chunk_size`` pieces (2 MiB by default, hard per-chunk
maximum 3 MiB) and sends each as its own request; the server reassembles
them in order on ``complete`` and creates the same Video record as the
single-request upload.

On-disk layout (local storage backend)::

    UPLOAD_DIR/chunks/{upload_id}/meta.json   declared filename/size/owner
    UPLOAD_DIR/chunks/{upload_id}/{index}     raw bytes of chunk ``index``

Chunks are removed after a successful ``complete`` and after a terminal
failure (bad content / size mismatch). A ``complete`` with missing chunks
is NOT terminal: it returns 409 CHUNK_MISSING listing the missing indexes
and keeps the received chunks so the client can retry just those.

Honest limitation: chunks live on the same local disk as uploads. On the
Vercel demo that is ephemeral /tmp, so an upload must be completed promptly
(and, in practice, against the same warm instance); if the instance
recycles mid-upload, ``complete``/``chunk`` return 404 UPLOAD_NOT_FOUND and
the client restarts the upload. Stale chunk directories (>24 h) are swept
opportunistically on each ``init``.
"""
from __future__ import annotations

import json
import logging
import math
import mimetypes
import os
import re
import shutil
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from ..core.errors import ApiError
from .security_checks import VIDEO_EXTENSIONS, check_video_magic

logger = logging.getLogger(__name__)

MAX_CHUNK_BYTES = 3 * 1024 * 1024  # hard per-request ceiling, any client
STALE_CHUNK_SECONDS = 24 * 60 * 60
_UPLOAD_ID_RE = re.compile(r"^[0-9a-f]{32}$")

def _chunk_root(state: Any) -> Path:
    return Path(state.settings.upload_dir) / "chunks"


def _upload_dir(state: Any, upload_id: str) -> Path:
    if not _UPLOAD_ID_RE.match(upload_id or ""):
        raise ApiError(404, "UPLOAD_NOT_FOUND",
                       "Upload not found or expired; please restart the upload")
    return _chunk_root(state) / upload_id


def _load_meta(state: Any, upload_id: str, user: Any) -> tuple[Path, dict]:
    directory = _upload_dir(state, upload_id)
    try:
        meta = json.loads((directory / "meta.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise ApiError(404, "UPLOAD_NOT_FOUND",
                       "Upload not found or expired; please restart the upload") from None
    # Ownership: another user's upload is indistinguishable from a missing one.
    if user.role != "ADMIN" and meta.get("user_id") != user.id:
        raise ApiError(404, "UPLOAD_NOT_FOUND",
                       "Upload not found or expired; please restart the upload")
    return directory, meta


def _received_indexes(directory: Path, total_chunks: int) -> list[int]:
    return [i for i in range(total_chunks) if (directory / str(i)).is_file()]


def _status(meta: dict, received: list[int]) -> dict:
    missing = [i for i in range(meta["total_chunks"]) if i not in set(received)]
    return {
        "upload_id": meta["upload_id"],
        "filename": meta["filename"],
        "size": meta["size"],
        "size_bytes": meta["size"],
        "content_type": meta["content_type"],
        "chunk_size": meta["chunk_size"],
        "max_chunk_size": MAX_CHUNK_BYTES,
        "total_chunks": meta["total_chunks"],
        "received_chunks": received,
        "missing_chunks": missing,
        "complete": not missing,
    }


def _expected_chunk_len(meta: dict, index: int) -> int:
    start = index * meta["chunk_size"]
    return min(meta["chunk_size"], meta["size"] - start)


def _sweep_stale(state: Any) -> None:
    root = _chunk_root(state)
    try:
        entries = list(root.iterdir()) if root.is_dir() else []
    except OSError:
        return
    cutoff = time.time() - STALE_CHUNK_SECONDS
    for entry in entries:
        try:
            if entry.is_dir() and entry.stat().st_mtime < cutoff:
                shutil.rmtree(entry, ignore_errors=True)
        except OSError:
            continue


def _validate_filename(filename: str) -> tuple[str, str]:
    clean = Path(filename or "video").name
    ext = clean.rsplit(".", 1)[-1].lower() if "." in clean else ""
    if ext not in VIDEO_EXTENSIONS:
        raise ApiError(400, "INVALID_VIDEO",
                       f"Unsupported file type. Allowed: {', '.join(sorted(VIDEO_EXTENSIONS))}")
    return clean, ext


def init_upload(state: Any, user: Any, filename: str, size: int,
                content_type: str | None) -> dict:
    settings = state.settings
    clean, ext = _validate_filename(filename)
    if size <= 0:
        raise ApiError(400, "INVALID_VIDEO", "Video size must be greater than 0 bytes")
    if size > settings.max_chunked_upload_bytes:
        cap_mb = settings.max_chunked_upload_size_mb_effective
        raise ApiError(
            413, "FILE_TOO_LARGE",
            f"Video exceeds {cap_mb:g} MB chunked-upload limit",
            details={"max_size_bytes": settings.max_chunked_upload_bytes})
    _sweep_stale(state)
    chunk_size = max(1, min(int(settings.upload_chunk_size_bytes), MAX_CHUNK_BYTES))
    upload_id = uuid.uuid4().hex
    meta = {
        "upload_id": upload_id,
        "user_id": user.id,
        "filename": clean,
        "extension": ext,
        "size": int(size),
        "content_type": content_type or mimetypes.guess_type(clean)[0] or f"video/{ext}",
        "chunk_size": chunk_size,
        "total_chunks": math.ceil(size / chunk_size),
        "created_at": datetime.now(UTC).isoformat(),
    }
    directory = _chunk_root(state) / upload_id
    directory.mkdir(parents=True, exist_ok=True)
    tmp = directory / f".meta-{uuid.uuid4().hex}.tmp"
    tmp.write_text(json.dumps(meta), encoding="utf-8")
    os.replace(tmp, directory / "meta.json")
    result = _status(meta, [])
    result["max_size_bytes"] = settings.max_chunked_upload_bytes
    return result


def save_chunk(state: Any, user: Any, upload_id: str, index: int, data: bytes) -> dict:
    directory, meta = _load_meta(state, upload_id, user)
    if index < 0 or index >= meta["total_chunks"]:
        raise ApiError(400, "CHUNK_INDEX_OUT_OF_RANGE",
                       f"Chunk index {index} is out of range; "
                       f"expected 0..{meta['total_chunks'] - 1}",
                       details={"total_chunks": meta["total_chunks"]})
    if len(data) > MAX_CHUNK_BYTES:
        raise ApiError(413, "CHUNK_TOO_LARGE",
                       f"Chunk exceeds {MAX_CHUNK_BYTES // (1024 * 1024)} MB per-chunk limit",
                       details={"max_chunk_size": MAX_CHUNK_BYTES,
                                "received_bytes": len(data)})
    expected = _expected_chunk_len(meta, index)
    if len(data) != expected:
        raise ApiError(400, "CHUNK_SIZE_MISMATCH",
                       f"Chunk {index} must be exactly {expected} bytes "
                       f"(slice the file by the chunk_size from init); "
                       f"received {len(data)} bytes",
                       details={"index": index, "expected_bytes": expected,
                                "received_bytes": len(data)})
    tmp = directory / f".{index}-{uuid.uuid4().hex}.tmp"
    tmp.write_bytes(data)
    os.replace(tmp, directory / str(index))  # idempotent: retries overwrite
    result = _status(meta, _received_indexes(directory, meta["total_chunks"]))
    result["index"] = index
    result["received_bytes"] = len(data)
    return result


def assemble_upload(state: Any, user: Any, upload_id: str) -> dict:
    """Assemble chunks into final storage.

    Returns {meta, storage_key, path, size_bytes}. Raises 409 CHUNK_MISSING
    (chunks kept for retry) or a terminal ApiError (chunks cleaned up).
    """
    directory, meta = _load_meta(state, upload_id, user)
    received = _received_indexes(directory, meta["total_chunks"])
    missing = [i for i in range(meta["total_chunks"]) if i not in set(received)]
    if missing:
        raise ApiError(409, "CHUNK_MISSING",
                       f"Upload is missing {len(missing)} chunk(s): {missing}. "
                       "Upload those chunk indexes, then call complete again.",
                       details={"missing_chunks": missing,
                                "received_chunks": received,
                                "total_chunks": meta["total_chunks"]})
    key = state.storage.new_key(meta["extension"])
    path = state.storage.path_for(key)
    size, head = 0, b""
    try:
        with open(path, "wb") as out:
            for index in range(meta["total_chunks"]):
                with open(directory / str(index), "rb") as chunk_file:
                    while block := chunk_file.read(1024 * 1024):
                        size += len(block)
                        if len(head) < 16:
                            head += block[: 16 - len(head)]
                        out.write(block)
        if size != meta["size"]:
            raise ApiError(400, "UPLOAD_SIZE_MISMATCH",
                           f"Assembled size {size} bytes does not match the "
                           f"declared size {meta['size']} bytes; please restart the upload",
                           details={"expected_bytes": meta["size"],
                                    "received_bytes": size})
        if size == 0 or not check_video_magic(head, meta["extension"]):
            raise ApiError(400, "INVALID_VIDEO",
                           "File content does not match a supported video format")
    except Exception:
        state.storage.delete(key)
        shutil.rmtree(directory, ignore_errors=True)  # terminal failure
        raise
    shutil.rmtree(directory, ignore_errors=True)
    return {"meta": meta, "storage_key": key, "path": path, "size_bytes": size}
