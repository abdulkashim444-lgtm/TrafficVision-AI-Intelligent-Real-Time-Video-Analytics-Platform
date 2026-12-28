"""All HTTP + WebSocket routes under /api/v1 (plus /health and /ws/...).

Ownership rule: users only see their own resources; other users' resources
return 404 (not 403) to avoid leaking existence. ADMIN sees everything.
List endpoints return {"items": [...], "total": n, "limit": n, "offset": n}.
"""
from __future__ import annotations

import asyncio
import json
import logging
import mimetypes
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, File, Header, Query, Request, UploadFile, WebSocket
from fastapi.responses import FileResponse, Response
from sqlalchemy import func, select
from starlette.websockets import WebSocketDisconnect

from ..core.errors import ApiError
from ..core.security import (
    create_access_token,
    decode_access_token,
    generate_api_key,
    hash_api_key,
    hash_password,
    verify_password,
)
from ..db.models import (
    Alert,
    Analysis,
    AnalysisMetric,
    ApiKey,
    AuditLog,
    Detection,
    Project,
    Report,
    TrackedObject,
    User,
    VideoSource,
    Zone,
    ZoneEvent,
)
from ..schemas import (
    AnalysisCreate,
    ApiKeyCreate,
    AskIn,
    ChunkedUploadInit,
    FromUrlIn,
    LoginIn,
    ProjectCreate,
    RegisterIn,
    ZoneIn,
)
from ..services import chunked_upload, processing, reports
from ..services.gemini import GeminiInsights, sample_keyframes
from ..services.security_checks import (
    UNSUPPORTED_URL_MESSAGE,
    VIDEO_EXTENSIONS,
    check_video_magic,
    download_video_url,
    is_safe_public_url,
)

logger = logging.getLogger(__name__)
router = APIRouter()

VEHICLE_CLASSES = {"car", "truck", "bus", "motorcycle", "bicycle", "van", "vehicle"}
PEOPLE_CLASSES = {"person", "people", "pedestrian"}


# --------------------------------------------------------------------------
# Auth dependencies
# --------------------------------------------------------------------------
def _user_snapshot(user: User) -> User:
    _ = (user.id, user.email, user.name, user.role)
    return user


def _set_auth_method(request, method: str) -> None:
    try:
        request.state.auth_method = method
    except Exception:
        pass


def authenticate(request: Request, token: str | None = None,
                 api_key: str | None = None) -> User:
    state = request.app.state
    if api_key:
        with state.db.session() as session:
            row = session.scalar(select(ApiKey).where(ApiKey.key_hash == hash_api_key(api_key)))
            if row is None:
                raise ApiError(401, "UNAUTHORIZED", "Invalid API key")
            row.last_used_at = datetime.now(UTC)
            user = session.get(User, row.user_id)
            session.commit()
            if user is None:
                raise ApiError(401, "UNAUTHORIZED", "Invalid API key")
            _set_auth_method(request, "api_key")
            return _user_snapshot(user)
    if token:
        payload = decode_access_token(state.settings, token)
        with state.db.session() as session:
            user = session.get(User, payload.get("sub", ""))
            if user is None:
                # Valid signature, unknown account: the classic ephemeral-demo
                # reset (DB wiped on redeploy/recycle) or a deleted account.
                raise ApiError(401, "TOKEN_INVALID",
                               "Invalid token: this account no longer exists. "
                               "If you registered on the demo deployment before a "
                               "redeploy, your demo account may have reset — "
                               "please sign up again.")
            _set_auth_method(request, "jwt")
            return _user_snapshot(user)
    raise ApiError(401, "UNAUTHORIZED", "Authentication required")


def get_current_user(request: Request,
                     authorization: str | None = Header(default=None),
                     x_api_key: str | None = Header(default=None)) -> User:
    token = None
    if authorization:
        scheme, _, value = authorization.partition(" ")
        if scheme.lower() != "bearer" or not value:
            raise ApiError(401, "TOKEN_INVALID",
                           "Invalid Authorization header. Please log in again.")
        token = value
    return authenticate(request, token=token, api_key=x_api_key)


def get_current_user_jwt(request: Request, user: User = Depends(get_current_user)) -> User:
    if getattr(request.state, "auth_method", None) == "api_key":
        raise ApiError(403, "FORBIDDEN", "This endpoint requires a login token, not an API key")
    return user


def require_admin(user: User = Depends(get_current_user)) -> User:
    if user.role != "ADMIN":
        raise ApiError(403, "FORBIDDEN", "Admin role required")
    return user


def _audit(state: Any, user_id: str | None, action: str, details: dict | None = None) -> None:
    try:
        with state.db.session() as session:
            session.add(AuditLog(user_id=user_id, action=action, details=details or {}))
            session.commit()
    except Exception:
        logger.exception("Audit log failed")


def _owned(session, model, obj_id: str, user: User):  # noqa: ANN001
    obj = session.get(model, obj_id)
    if obj is None or (user.role != "ADMIN" and getattr(obj, "user_id", None) != user.id):
        raise ApiError(404, "NOT_FOUND", "Resource not found")
    return obj


def _page(items: list, total: int, limit: int, offset: int) -> dict:
    return {"items": items, "total": total, "limit": limit, "offset": offset}


# --------------------------------------------------------------------------
# Serializers
# --------------------------------------------------------------------------
def user_dict(u: User) -> dict:
    return {"id": u.id, "email": u.email, "name": u.name, "role": u.role,
            "created_at": u.created_at.isoformat() if u.created_at else None}


def video_dict(v: VideoSource) -> dict:
    return {"id": v.id, "filename": v.filename, "size_bytes": v.size_bytes,
            "content_type": v.content_type, "duration_seconds": v.duration_seconds,
            "width": v.width, "height": v.height, "fps": v.fps,
            "created_at": v.created_at.isoformat() if v.created_at else None}


def analysis_dict(a: Analysis) -> dict:
    return {
        "id": a.id, "name": a.name, "mode": a.mode, "source_type": a.source_type,
        "video_id": a.video_id, "source_url": a.source_url, "project_id": a.project_id,
        "model": a.model, "model_mode": a.model_mode, "status": a.status,
        "confidence_threshold": a.confidence_threshold, "inference_fps": a.inference_fps,
        "face_blur_enabled": a.face_blur_enabled,
        "ai_insights_enabled": bool(getattr(a, "ai_insights_enabled", True)),
        "zones": a.zones or [],
        "summary": a.summary, "error": a.error,
        "created_at": a.created_at.isoformat() if a.created_at else None,
        "started_at": a.started_at.isoformat() if a.started_at else None,
        "completed_at": a.completed_at.isoformat() if a.completed_at else None,
    }


def zone_dict(z: Zone) -> dict:
    return {"id": z.id, "name": z.name, "type": z.type, "points": z.points or [],
            "color": z.color, "rules": z.rules or {}}


def alert_dict(a: Alert) -> dict:
    return {"id": a.id, "analysis_id": a.analysis_id, "type": a.type, "severity": a.severity,
            "timestamp": a.timestamp, "zone": a.zone, "message": a.message,
            "reason": a.reason, "detected": a.detected, "threshold": a.threshold,
            "confidence": a.confidence,
            "created_at": a.created_at.isoformat() if a.created_at else None}


def detection_dict(d: Detection) -> dict:
    return {"id": d.id, "frame_index": d.frame_index, "timestamp": d.timestamp,
            "class": d.class_name, "class_name": d.class_name, "confidence": d.confidence,
            "bbox": d.bbox or {}, "track_id": d.track_id}


# --------------------------------------------------------------------------
# Health / system
# --------------------------------------------------------------------------
def _health_payload(state: Any) -> dict:
    available, models = processing.ai_status()
    settings = state.settings
    persistent = settings.is_persistent_db
    return {
        "status": "ok", "version": settings.version,
        "ai_available": available, "models": models if available else None,
        "database": settings.database_kind,
        # "persistent" with a PostgreSQL DATABASE_URL (or TV_PERSISTENT_DB=1
        # when the deployment persists the DB another way); otherwise the
        # demo DB is ephemeral and accounts/data can reset on redeploy.
        "persistence": "persistent" if persistent else "ephemeral-demo",
        "persistence_note": (
            "Accounts and data persist across redeploys."
            if persistent else
            "Demo database is ephemeral: accounts and data may reset on "
            "redeploy or instance recycle. Set DATABASE_URL to PostgreSQL "
            "for persistent accounts/data."),
        "max_upload_size_mb": settings.max_upload_size_mb,
        "max_chunked_upload_size_mb": settings.max_chunked_upload_size_mb_effective,
        "upload_chunk_size_bytes": min(int(settings.upload_chunk_size_bytes),
                                       chunked_upload.MAX_CHUNK_BYTES),
        "queue_mode": state.queue.mode, "storage": "local",
        "processing_mode": getattr(state.settings, "processing_mode", "async"),
        # Optional Gemini layer: status only, the key itself is never exposed.
        "gemini": GeminiInsights(state.settings.gemini_api_key,
                                 state.settings.gemini_model).status,
    }


@router.get("/health")
async def health(request: Request) -> dict:
    return _health_payload(request.app.state)


@router.get("/api/v1/system/status")
async def system_status(request: Request, user: User = Depends(get_current_user)) -> dict:
    state = request.app.state
    payload = _health_payload(state)
    with state.db.session() as session:
        def count(model) -> int:  # noqa: ANN001
            stmt = select(func.count()).select_from(model)
            if user.role != "ADMIN" and hasattr(model, "user_id"):
                stmt = stmt.where(model.user_id == user.id)
            return int(session.scalar(stmt) or 0)
        payload["counts"] = {
            "analyses": count(Analysis), "videos": count(VideoSource),
            "alerts": count(Alert), "zones": count(Zone),
        }
    return payload


# --------------------------------------------------------------------------
# Auth
# --------------------------------------------------------------------------
@router.post("/api/v1/auth/register", status_code=201)
async def register(request: Request, body: RegisterIn) -> dict:
    state = request.app.state
    with state.db.session() as session:
        if session.scalar(select(User).where(User.email == body.email)):
            raise ApiError(409, "EMAIL_EXISTS", "An account with this email already exists")
        user = User(email=body.email, name=body.name, password_hash=hash_password(body.password))
        session.add(user)
        session.commit()
        result = user_dict(user)
        user_id, email, role = user.id, user.email, user.role
    _audit(state, user_id, "auth.register", {"email": email})
    token = create_access_token(state.settings, user_id, email, role)
    return {"access_token": token, "token_type": "bearer", "user": result}


@router.post("/api/v1/auth/login")
async def login(request: Request, body: LoginIn) -> dict:
    state = request.app.state
    with state.db.session() as session:
        user = session.scalar(select(User).where(User.email == body.email))
        if user is None or not verify_password(body.password, user.password_hash):
            hint = ("If you registered on the demo deployment before a redeploy, "
                    "your demo account may have reset — please sign up again.")
            raise ApiError(401, "INVALID_CREDENTIALS",
                           f"Invalid email or password. {hint}",
                           details={"hint": hint})
        result = user_dict(user)
        user_id, email, role = user.id, user.email, user.role
    _audit(state, user_id, "auth.login", {"email": email})
    token = create_access_token(state.settings, user_id, email, role)
    return {"access_token": token, "token_type": "bearer", "user": result}


@router.get("/api/v1/auth/me")
async def me(user: User = Depends(get_current_user)) -> dict:
    return user_dict(user)


# --------------------------------------------------------------------------
# Projects (minimal)
# --------------------------------------------------------------------------
@router.post("/api/v1/projects", status_code=201)
async def create_project(request: Request, body: ProjectCreate,
                         user: User = Depends(get_current_user)) -> dict:
    with request.app.state.db.session() as session:
        project = Project(user_id=user.id, name=body.name, description=body.description)
        session.add(project)
        session.commit()
        return {"id": project.id, "name": project.name, "description": project.description}


@router.get("/api/v1/projects")
async def list_projects(request: Request, user: User = Depends(get_current_user)) -> dict:
    with request.app.state.db.session() as session:
        stmt = select(Project).order_by(Project.created_at.desc())
        if user.role != "ADMIN":
            stmt = stmt.where(Project.user_id == user.id)
        rows = session.scalars(stmt).all()
        items = [{"id": p.id, "name": p.name, "description": p.description} for p in rows]
    return _page(items, len(items), len(items), 0)


# --------------------------------------------------------------------------
# Videos
# --------------------------------------------------------------------------
@router.post("/api/v1/videos", status_code=201)
async def upload_video(request: Request, file: UploadFile = File(...),
                       user: User = Depends(get_current_user)) -> dict:
    state = request.app.state
    filename = Path(file.filename or "video").name
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext not in VIDEO_EXTENSIONS:
        raise ApiError(400, "INVALID_VIDEO",
                       f"Unsupported file type. Allowed: {', '.join(sorted(VIDEO_EXTENSIONS))}")
    key = state.storage.new_key(ext)
    path = state.storage.path_for(key)
    size, head = 0, b""
    try:
        with open(path, "wb") as fh:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > state.settings.max_upload_bytes:
                    cap_mb = state.settings.max_chunked_upload_size_mb_effective
                    raise ApiError(
                        413, "FILE_TOO_LARGE",
                        f"Video exceeds {state.settings.max_upload_size_mb} MB "
                        f"single-request limit; use chunked upload "
                        f"(POST /api/v1/videos/upload/init, up to {cap_mb:g} MB) "
                        f"for larger files",
                        details={"max_size_bytes": state.settings.max_upload_bytes,
                                 "max_chunked_size_bytes":
                                     state.settings.max_chunked_upload_bytes})
                if len(head) < 16:
                    head += chunk[: 16 - len(head)]
                fh.write(chunk)
        if size == 0 or not check_video_magic(head, ext):
            raise ApiError(400, "INVALID_VIDEO",
                           "File content does not match a supported video format")
    except Exception:
        state.storage.delete(key)
        raise
    content_type = file.content_type or mimetypes.guess_type(filename)[0] or f"video/{ext}"
    result = await _create_video_record(state, user, filename, key, size, content_type, path)
    _audit(state, user.id, "video.upload", {"video_id": result["id"], "size_bytes": size})
    return result


async def _create_video_record(state: Any, user: User, filename: str, key: str,
                               size: int, content_type: str, path: Path) -> dict:
    """Probe an assembled/stored file and create its VideoSource row."""
    meta = await asyncio.to_thread(processing.probe_video, path)
    try:
        with state.db.session() as session:
            video = VideoSource(user_id=user.id, filename=filename, storage_key=key,
                                size_bytes=size, content_type=content_type, **meta)
            session.add(video)
            session.commit()
            return video_dict(video)
    except Exception:
        state.storage.delete(key)
        raise


# --------------------------------------------------------------------------
# Chunked upload (for files larger than one request body allows, e.g. the
# ~4.5 MB Vercel limit). Contract:
#   POST /api/v1/videos/upload/init      {filename, size, content_type?}
#       -> 201 {upload_id, chunk_size, total_chunks, size, size_bytes,
#               content_type, max_chunk_size, max_size_bytes,
#               received_chunks: [], missing_chunks: [0..n-1], complete}
#   POST /api/v1/videos/upload/{id}/chunk?index=N
#       raw bytes (Content-Type: application/octet-stream) OR multipart
#       form with the chunk in a "file"/"chunk" field; each chunk is
#       exactly chunk_size bytes except the last (the remainder), <= 3 MiB.
#       -> 200 {upload_id, index, received_bytes, received_chunks,
#               missing_chunks, total_chunks, complete}
#   POST /api/v1/videos/upload/{id}/complete   (no body)
#       -> 201 same video object as POST /api/v1/videos, or
#          409 {error: {code: "CHUNK_MISSING", missing_chunks: [...]}} --
#          upload those indexes and call complete again.
# All three require the same auth as POST /api/v1/videos.
# --------------------------------------------------------------------------
@router.post("/api/v1/videos/upload/init", status_code=201)
async def chunked_upload_init(request: Request, body: ChunkedUploadInit,
                              user: User = Depends(get_current_user)) -> dict:
    return chunked_upload.init_upload(request.app.state, user, body.filename,
                                      body.size, body.content_type)


@router.post("/api/v1/videos/upload/{upload_id}/chunk")
async def chunked_upload_chunk(request: Request, upload_id: str,
                               index: int = Query(ge=0),
                               user: User = Depends(get_current_user)) -> dict:
    content_type = request.headers.get("content-type", "").lower()
    if content_type.startswith("multipart/form-data"):
        form = await request.form()
        upload = form.get("file") or form.get("chunk")
        if upload is None:  # accept the first file field, whatever its name
            upload = next((v for v in form.values() if hasattr(v, "read")), None)
        if upload is None:
            raise ApiError(400, "CHUNK_MISSING_BODY",
                           "Multipart chunk upload needs a 'file' (or 'chunk') field")
        data = await upload.read(chunked_upload.MAX_CHUNK_BYTES + 1)
    else:
        data = b""
        async for block in request.stream():
            data += block
            if len(data) > chunked_upload.MAX_CHUNK_BYTES:
                break  # save_chunk raises CHUNK_TOO_LARGE; stop buffering
    return chunked_upload.save_chunk(request.app.state, user, upload_id, index, data)


@router.post("/api/v1/videos/upload/{upload_id}/complete", status_code=201)
async def chunked_upload_complete(request: Request, upload_id: str,
                                  user: User = Depends(get_current_user)) -> dict:
    state = request.app.state
    assembled = await asyncio.to_thread(
        chunked_upload.assemble_upload, state, user, upload_id)
    meta = assembled["meta"]
    result = await _create_video_record(
        state, user, meta["filename"], assembled["storage_key"],
        assembled["size_bytes"], meta["content_type"], assembled["path"])
    _audit(state, user.id, "video.upload",
           {"video_id": result["id"], "size_bytes": assembled["size_bytes"],
            "chunked": True, "chunks": meta["total_chunks"]})
    return result


@router.post("/api/v1/videos/from-url", status_code=201)
async def video_from_url(request: Request, body: FromUrlIn,
                         user: User = Depends(get_current_user)) -> dict:
    state = request.app.state
    if not is_safe_public_url(body.url):
        raise ApiError(400, "UNSUPPORTED_URL", UNSUPPORTED_URL_MESSAGE)
    key, size, ext, content_type = await asyncio.to_thread(
        download_video_url, body.url, state.settings, state.storage)
    meta = await asyncio.to_thread(processing.probe_video, state.storage.open_path(key))
    filename = Path(urlparse(body.url).path).name or f"video.{ext}"
    with state.db.session() as session:
        video = VideoSource(user_id=user.id, filename=filename, storage_key=key,
                            size_bytes=size, content_type=content_type, **meta)
        session.add(video)
        session.commit()
        result = video_dict(video)
    _audit(state, user.id, "video.from_url", {"video_id": result["id"]})
    return result


@router.get("/api/v1/videos")
async def list_videos(request: Request, user: User = Depends(get_current_user),
                      limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0)) -> dict:
    with request.app.state.db.session() as session:
        stmt = select(VideoSource).order_by(VideoSource.created_at.desc())
        count_stmt = select(func.count()).select_from(VideoSource)
        if user.role != "ADMIN":
            stmt = stmt.where(VideoSource.user_id == user.id)
            count_stmt = count_stmt.where(VideoSource.user_id == user.id)
        total = int(session.scalar(count_stmt) or 0)
        rows = session.scalars(stmt.limit(limit).offset(offset)).all()
        return _page([video_dict(v) for v in rows], total, limit, offset)


@router.get("/api/v1/videos/{video_id}")
async def get_video(request: Request, video_id: str,
                    user: User = Depends(get_current_user)) -> dict:
    with request.app.state.db.session() as session:
        return video_dict(_owned(session, VideoSource, video_id, user))


@router.get("/api/v1/videos/{video_id}/stream")
async def stream_video(request: Request, video_id: str,
                       token: str | None = Query(default=None),
                       api_key: str | None = Query(default=None),
                       authorization: str | None = Header(default=None),
                       x_api_key: str | None = Header(default=None)) -> FileResponse:
    # <video> tags cannot send headers, so ?token=JWT / ?api_key= are accepted.
    bearer = authorization.partition(" ")[2] if authorization else None
    user = authenticate(request, token=token or bearer, api_key=api_key or x_api_key)
    state = request.app.state
    with state.db.session() as session:
        video = _owned(session, VideoSource, video_id, user)
        key, content_type = video.storage_key, video.content_type
    path = state.storage.open_path(key)
    if not path.is_file():
        raise ApiError(404, "NOT_FOUND", "Video file not found")
    return FileResponse(path, media_type=content_type or "video/mp4")


@router.delete("/api/v1/videos/{video_id}")
async def delete_video(request: Request, video_id: str,
                       user: User = Depends(get_current_user)) -> dict:
    state = request.app.state
    with state.db.session() as session:
        video = _owned(session, VideoSource, video_id, user)
        key = video.storage_key
        session.query(Analysis).filter_by(video_id=video_id).update({"video_id": None})
        session.delete(video)
        session.commit()
    state.storage.delete(key)
    _audit(state, user.id, "video.delete", {"video_id": video_id})
    return {"deleted": True, "id": video_id}


# --------------------------------------------------------------------------
# Analyses
# --------------------------------------------------------------------------
@router.post("/api/v1/analyses", status_code=201)
async def create_analysis(request: Request, body: AnalysisCreate,
                          user: User = Depends(get_current_user)) -> dict:
    state = request.app.state
    with state.db.session() as session:
        if body.video_id:
            _owned(session, VideoSource, body.video_id, user)
        if body.project_id:
            _owned(session, Project, body.project_id, user)
        if body.source_type == "upload" and not body.video_id:
            raise ApiError(400, "VIDEO_REQUIRED", "video_id is required for upload analyses")
        if body.source_type == "url" and not body.video_id:
            if not body.source_url:
                raise ApiError(400, "URL_REQUIRED", "source_url is required for URL analyses")
            if not is_safe_public_url(body.source_url):
                raise ApiError(400, "UNSUPPORTED_URL", UNSUPPORTED_URL_MESSAGE)
        analysis = Analysis(
            user_id=user.id, project_id=body.project_id, name=body.name, mode=body.mode,
            source_type=body.source_type, video_id=body.video_id, source_url=body.source_url,
            model=body.model, status="QUEUED",
            confidence_threshold=body.confidence_threshold, inference_fps=body.inference_fps,
            face_blur_enabled=body.face_blur_enabled,
            ai_insights_enabled=body.ai_insights_enabled, zones=body.zones)
        session.add(analysis)
        session.commit()
        result = analysis_dict(analysis)
    _audit(state, user.id, "analysis.create", {"analysis_id": result["id"]})
    return result


@router.get("/api/v1/analyses")
async def list_analyses(request: Request, user: User = Depends(get_current_user),
                        status: str | None = Query(default=None),
                        limit: int = Query(50, ge=1, le=200),
                        offset: int = Query(0, ge=0)) -> dict:
    with request.app.state.db.session() as session:
        stmt = select(Analysis).order_by(Analysis.created_at.desc())
        count_stmt = select(func.count()).select_from(Analysis)
        if user.role != "ADMIN":
            stmt = stmt.where(Analysis.user_id == user.id)
            count_stmt = count_stmt.where(Analysis.user_id == user.id)
        if status:
            stmt = stmt.where(Analysis.status == status.upper())
            count_stmt = count_stmt.where(Analysis.status == status.upper())
        total = int(session.scalar(count_stmt) or 0)
        rows = session.scalars(stmt.limit(limit).offset(offset)).all()
        return _page([analysis_dict(a) for a in rows], total, limit, offset)


@router.get("/api/v1/analyses/{analysis_id}")
async def get_analysis(request: Request, analysis_id: str,
                       user: User = Depends(get_current_user)) -> dict:
    with request.app.state.db.session() as session:
        return analysis_dict(_owned(session, Analysis, analysis_id, user))


@router.delete("/api/v1/analyses/{analysis_id}")
async def delete_analysis(request: Request, analysis_id: str,
                          user: User = Depends(get_current_user)) -> dict:
    state = request.app.state
    state.queue.request_cancel(analysis_id)
    with state.db.session() as session:
        analysis = _owned(session, Analysis, analysis_id, user)
        session.delete(analysis)
        session.commit()
    _audit(state, user.id, "analysis.delete", {"analysis_id": analysis_id})
    return {"deleted": True, "id": analysis_id}


@router.post("/api/v1/analyses/{analysis_id}/start")
async def start_analysis(request: Request, analysis_id: str,
                         user: User = Depends(get_current_user)) -> dict:
    state = request.app.state
    with state.db.session() as session:
        analysis = _owned(session, Analysis, analysis_id, user)
        if analysis.source_type == "camera":
            raise ApiError(400, "CAMERA_CLIENT_SIDE",
                           "Camera analyses are processed in the browser; "
                           "create a demo or upload analysis to run server-side")
        if analysis.status == "PROCESSING":
            raise ApiError(409, "ALREADY_PROCESSING", "Analysis is already processing")
        # Clear previous run artefacts so a re-run starts clean.
        for model in (Detection, AnalysisMetric, Alert, TrackedObject, ZoneEvent):
            session.query(model).filter_by(analysis_id=analysis_id).delete()
        analysis.status = "PROCESSING"
        analysis.summary = None
        analysis.error = None
        analysis.started_at = datetime.now(UTC)
        analysis.completed_at = None
        session.commit()
        result = analysis_dict(analysis)
    if getattr(state.settings, "processing_mode", "async") == "sync":
        # Serverless (e.g. Vercel): background tasks do not survive the
        # response, so run the pipeline inline and return the final state.
        state.queue.clear_cancel(analysis_id)
        await processing.run_analysis(state, analysis_id)
        with state.db.session() as session:
            return analysis_dict(_owned(session, Analysis, analysis_id, user))
    state.queue.enqueue(analysis_id, lambda: processing.run_analysis(state, analysis_id))
    return result


@router.post("/api/v1/analyses/{analysis_id}/cancel")
async def cancel_analysis(request: Request, analysis_id: str,
                          user: User = Depends(get_current_user)) -> dict:
    state = request.app.state
    with state.db.session() as session:
        analysis = _owned(session, Analysis, analysis_id, user)
        if analysis.status in ("COMPLETED", "FAILED", "CANCELLED"):
            raise ApiError(409, "NOT_RUNNING", f"Analysis is already {analysis.status}")
        state.queue.request_cancel(analysis_id)
        analysis.status = "CANCELLED"
        analysis.completed_at = datetime.now(UTC)
        session.commit()
        return analysis_dict(analysis)


@router.get("/api/v1/analyses/{analysis_id}/detections")
async def analysis_detections(request: Request, analysis_id: str,
                              user: User = Depends(get_current_user),
                              limit: int = Query(500, ge=1, le=2000),
                              offset: int = Query(0, ge=0)) -> dict:
    with request.app.state.db.session() as session:
        _owned(session, Analysis, analysis_id, user)
        total = int(session.scalar(select(func.count()).select_from(Detection)
                                   .where(Detection.analysis_id == analysis_id)) or 0)
        rows = session.scalars(
            select(Detection).where(Detection.analysis_id == analysis_id)
            .order_by(Detection.frame_index, Detection.timestamp)
            .limit(limit).offset(offset)).all()
        return _page([detection_dict(d) for d in rows], total, limit, offset)


@router.get("/api/v1/analyses/{analysis_id}/alerts")
async def analysis_alerts(request: Request, analysis_id: str,
                          user: User = Depends(get_current_user),
                          limit: int = Query(200, ge=1, le=1000),
                          offset: int = Query(0, ge=0)) -> dict:
    with request.app.state.db.session() as session:
        _owned(session, Analysis, analysis_id, user)
        total = int(session.scalar(select(func.count()).select_from(Alert)
                                   .where(Alert.analysis_id == analysis_id)) or 0)
        rows = session.scalars(
            select(Alert).where(Alert.analysis_id == analysis_id)
            .order_by(Alert.timestamp).limit(limit).offset(offset)).all()
        return _page([alert_dict(a) for a in rows], total, limit, offset)


@router.get("/api/v1/analyses/{analysis_id}/metrics")
async def analysis_metrics(request: Request, analysis_id: str,
                           user: User = Depends(get_current_user),
                           limit: int = Query(1000, ge=1, le=5000),
                           offset: int = Query(0, ge=0)) -> dict:
    with request.app.state.db.session() as session:
        _owned(session, Analysis, analysis_id, user)
        total = int(session.scalar(select(func.count()).select_from(AnalysisMetric)
                                   .where(AnalysisMetric.analysis_id == analysis_id)) or 0)
        rows = session.scalars(
            select(AnalysisMetric).where(AnalysisMetric.analysis_id == analysis_id)
            .order_by(AnalysisMetric.timestamp).limit(limit).offset(offset)).all()
        items = [{"timestamp": m.timestamp, "metrics": m.metrics or {}} for m in rows]
        return _page(items, total, limit, offset)


@router.get("/api/v1/analyses/{analysis_id}/report")
async def analysis_report(request: Request, analysis_id: str,
                          format: Literal["json", "csv", "pdf"] = Query("json"),
                          user: User = Depends(get_current_user)) -> Response:
    state = request.app.state
    with state.db.session() as session:
        analysis = analysis_dict(_owned(session, Analysis, analysis_id, user))
        detections = [detection_dict(d) for d in session.scalars(
            select(Detection).where(Detection.analysis_id == analysis_id)
            .order_by(Detection.frame_index).limit(5000)).all()]
        alerts = [alert_dict(a) for a in session.scalars(
            select(Alert).where(Alert.analysis_id == analysis_id)
            .order_by(Alert.timestamp)).all()]
    builders = {"json": reports.report_json, "csv": reports.report_csv, "pdf": reports.report_pdf}
    content = builders[format](analysis, detections, alerts)
    key = state.storage.new_key(format)
    state.storage.save_bytes(key, content)
    with state.db.session() as session:
        session.add(Report(analysis_id=analysis_id, format=format, storage_key=key))
        session.commit()
    media = {"json": "application/json", "csv": "text/csv", "pdf": "application/pdf"}[format]
    return Response(content=content, media_type=media, headers={
        "Content-Disposition": f'attachment; filename="trafficvision-report-{analysis_id}.{format}"'})


def _gemini(state: Any) -> GeminiInsights:
    # Tests may inject state.gemini_service with a mocked transport.
    svc = getattr(state, "gemini_service", None)
    if svc is not None:
        return svc
    return GeminiInsights(state.settings.gemini_api_key, state.settings.gemini_model)


@router.post("/api/v1/analyses/{analysis_id}/insights")
async def analysis_insights(request: Request, analysis_id: str,
                            user: User = Depends(get_current_user)) -> dict:
    """Generate AI scene insights (Gemini on sampled keyframes, else fallback)."""
    state = request.app.state
    with state.db.session() as session:
        analysis = _owned(session, Analysis, analysis_id, user)
        if not analysis.summary:
            raise ApiError(409, "ANALYSIS_NOT_COMPLETED",
                           "Run the analysis first; insights need a completed summary")
        summary, mode, video_id = dict(analysis.summary), analysis.mode, analysis.video_id
        video_key = None
        if video_id:
            video = session.get(VideoSource, video_id)
            video_key = video.storage_key if video else None
    keyframes: list[bytes] = []
    if video_key:
        path = state.storage.open_path(video_key)
        if path.is_file():
            keyframes = await asyncio.to_thread(sample_keyframes, str(path))
    insights = await asyncio.to_thread(
        _gemini(state).scene_insights, summary, mode, keyframes)
    with state.db.session() as session:
        row = session.get(Analysis, analysis_id)
        if row is not None:
            merged = dict(row.summary or {})
            merged["ai_insights"] = insights
            row.summary = merged
            session.commit()
    _audit(state, user.id, "analysis.insights",
           {"analysis_id": analysis_id, "source": insights.get("source")})
    return insights


@router.post("/api/v1/analyses/{analysis_id}/ask")
async def analysis_ask(request: Request, analysis_id: str, body: AskIn,
                       user: User = Depends(get_current_user)) -> dict:
    """Natural-language Q&A over a completed analysis (Gemini or fallback)."""
    state = request.app.state
    with state.db.session() as session:
        analysis = _owned(session, Analysis, analysis_id, user)
        if not analysis.summary:
            raise ApiError(409, "ANALYSIS_NOT_COMPLETED",
                           "Run the analysis first; Q&A needs a completed summary")
        summary = dict(analysis.summary)
        alerts = [alert_dict(a) for a in session.scalars(
            select(Alert).where(Alert.analysis_id == analysis_id)
            .order_by(Alert.timestamp).limit(20)).all()]
    return await asyncio.to_thread(_gemini(state).ask, body.question, summary, alerts)


# --------------------------------------------------------------------------
# Zones / alerts / analytics / API keys
# --------------------------------------------------------------------------
@router.post("/api/v1/zones", status_code=201)
async def create_zone(request: Request, body: ZoneIn,
                      user: User = Depends(get_current_user)) -> dict:
    with request.app.state.db.session() as session:
        zone = Zone(user_id=user.id, name=body.name, type=body.type,
                    points=[p.model_dump() for p in body.points],
                    color=body.color, rules=body.rules)
        session.add(zone)
        session.commit()
        return zone_dict(zone)


@router.get("/api/v1/zones")
async def list_zones(request: Request, user: User = Depends(get_current_user)) -> dict:
    with request.app.state.db.session() as session:
        stmt = select(Zone).order_by(Zone.created_at.desc())
        if user.role != "ADMIN":
            stmt = stmt.where(Zone.user_id == user.id)
        items = [zone_dict(z) for z in session.scalars(stmt).all()]
    return _page(items, len(items), len(items), 0)


@router.get("/api/v1/zones/{zone_id}")
async def get_zone(request: Request, zone_id: str,
                   user: User = Depends(get_current_user)) -> dict:
    with request.app.state.db.session() as session:
        return zone_dict(_owned(session, Zone, zone_id, user))


@router.put("/api/v1/zones/{zone_id}")
async def update_zone(request: Request, zone_id: str, body: ZoneIn,
                      user: User = Depends(get_current_user)) -> dict:
    with request.app.state.db.session() as session:
        zone = _owned(session, Zone, zone_id, user)
        zone.name, zone.type, zone.color, zone.rules = body.name, body.type, body.color, body.rules
        zone.points = [p.model_dump() for p in body.points]
        session.commit()
        return zone_dict(zone)


@router.delete("/api/v1/zones/{zone_id}")
async def delete_zone(request: Request, zone_id: str,
                      user: User = Depends(get_current_user)) -> dict:
    with request.app.state.db.session() as session:
        zone = _owned(session, Zone, zone_id, user)
        session.delete(zone)
        session.commit()
    return {"deleted": True, "id": zone_id}


@router.get("/api/v1/alerts")
async def list_alerts(request: Request, user: User = Depends(get_current_user),
                      severity: str | None = Query(default=None),
                      limit: int = Query(100, ge=1, le=1000),
                      offset: int = Query(0, ge=0)) -> dict:
    with request.app.state.db.session() as session:
        stmt = select(Alert).order_by(Alert.created_at.desc())
        count_stmt = select(func.count()).select_from(Alert)
        if user.role != "ADMIN":
            stmt = stmt.where(Alert.user_id == user.id)
            count_stmt = count_stmt.where(Alert.user_id == user.id)
        if severity:
            stmt = stmt.where(Alert.severity == severity.lower())
            count_stmt = count_stmt.where(Alert.severity == severity.lower())
        total = int(session.scalar(count_stmt) or 0)
        rows = session.scalars(stmt.limit(limit).offset(offset)).all()
        return _page([alert_dict(a) for a in rows], total, limit, offset)


@router.get("/api/v1/analytics/summary")
async def analytics_summary(request: Request,
                            user: User = Depends(get_current_user)) -> dict:
    with request.app.state.db.session() as session:
        stmt = select(Analysis)
        if user.role != "ADMIN":
            stmt = stmt.where(Analysis.user_id == user.id)
        analyses = session.scalars(stmt).all()
        analysis_ids = [a.id for a in analyses]

        vehicles = people = 0
        confidences: list[float] = []
        vehicle_distribution: Counter = Counter()
        for a in analyses:
            summary = a.summary or {}
            counts = summary.get("counts_by_class") or {}
            for cls, n in counts.items():
                cls_l = str(cls).lower()
                if cls_l in VEHICLE_CLASSES:
                    vehicles += int(n)
                    vehicle_distribution[cls_l] += int(n)
                elif cls_l in PEOPLE_CLASSES:
                    people += int(n)
            if not counts:
                vehicles += int(summary.get("peak_vehicles") or 0)
                people += int(summary.get("peak_people") or 0)
            if summary.get("avg_confidence") is not None:
                confidences.append(float(summary["avg_confidence"]))

        alert_stmt = select(Alert)
        if user.role != "ADMIN":
            alert_stmt = alert_stmt.where(Alert.user_id == user.id)
        alerts = session.scalars(alert_stmt).all()
        alert_frequency = Counter(a.type for a in alerts)

        fps_values: list[float] = []
        detections_over_time: list[dict] = []
        if analysis_ids:
            metric_rows = session.scalars(
                select(AnalysisMetric).where(AnalysisMetric.analysis_id.in_(analysis_ids))
                .limit(5000)).all()
            fps_values = [float(m.metrics["fps"]) for m in metric_rows
                          if isinstance(m.metrics, dict) and m.metrics.get("fps") is not None]
            bucket_rows = session.execute(
                select(func.floor(Detection.timestamp), func.count())
                .where(Detection.analysis_id.in_(analysis_ids))
                .group_by(func.floor(Detection.timestamp))
                .order_by(func.floor(Detection.timestamp))).all()
            points = [{"timestamp": float(ts or 0), "count": int(n)} for ts, n in bucket_rows]
            if len(points) > 100:  # sample down to <=100 points
                step = len(points) / 100
                points = [points[int(i * step)] for i in range(100)]
            detections_over_time = points

    return {
        "total_analyses": len(analyses),
        "completed_analyses": sum(1 for a in analyses if a.status == "COMPLETED"),
        "total_vehicles": vehicles,
        "total_people": people,
        "total_alerts": len(alerts),
        "avg_confidence": round(sum(confidences) / len(confidences), 4) if confidences else 0.0,
        "avg_fps": round(sum(fps_values) / len(fps_values), 2) if fps_values else 0.0,
        "detections_over_time": detections_over_time,
        "vehicle_distribution": dict(vehicle_distribution),
        "alert_frequency": dict(alert_frequency),
    }


@router.post("/api/v1/api-keys", status_code=201)
async def create_api_key(request: Request, body: ApiKeyCreate,
                         user: User = Depends(get_current_user_jwt)) -> dict:
    state = request.app.state
    plaintext, prefix, key_hash = generate_api_key()
    with state.db.session() as session:
        row = ApiKey(user_id=user.id, name=body.name, key_hash=key_hash, prefix=prefix)
        session.add(row)
        session.commit()
        result = {"id": row.id, "name": row.name, "prefix": prefix,
                  "api_key": plaintext,  # shown once, never stored in plaintext
                  "created_at": row.created_at.isoformat() if row.created_at else None}
    _audit(state, user.id, "api_key.create", {"api_key_id": result["id"], "prefix": prefix})
    return result


@router.get("/api/v1/api-keys")
async def list_api_keys(request: Request, user: User = Depends(get_current_user_jwt)) -> dict:
    with request.app.state.db.session() as session:
        rows = session.scalars(select(ApiKey).where(ApiKey.user_id == user.id)
                               .order_by(ApiKey.created_at.desc())).all()
        items = [{"id": k.id, "name": k.name, "prefix": k.prefix,
                  "created_at": k.created_at.isoformat() if k.created_at else None,
                  "last_used_at": k.last_used_at.isoformat() if k.last_used_at else None}
                 for k in rows]
    return _page(items, len(items), len(items), 0)


@router.delete("/api/v1/api-keys/{key_id}")
async def delete_api_key(request: Request, key_id: str,
                         user: User = Depends(get_current_user_jwt)) -> dict:
    state = request.app.state
    with state.db.session() as session:
        row = _owned(session, ApiKey, key_id, user)
        session.delete(row)
        session.commit()
    _audit(state, user.id, "api_key.delete", {"api_key_id": key_id})
    return {"deleted": True, "id": key_id}


# --------------------------------------------------------------------------
# WebSocket: live analysis events
# --------------------------------------------------------------------------
@router.websocket("/ws/analyses/{analysis_id}")
async def analysis_ws(websocket: WebSocket, analysis_id: str,
                      token: str | None = Query(default=None),
                      api_key: str | None = Query(default=None)) -> None:
    state = websocket.app.state
    await websocket.accept()
    try:
        user = authenticate(websocket, token=token, api_key=api_key)  # type: ignore[arg-type]
        with state.db.session() as session:
            snapshot = analysis_dict(_owned(session, Analysis, analysis_id, user))
    except ApiError as exc:
        await websocket.send_json({"type": "error",
                                   "error": {"code": exc.code, "message": exc.message}})
        await websocket.close(code=4401 if exc.status_code == 401 else 4404)
        return

    sub = state.queue.subscribe(analysis_id)
    try:
        await websocket.send_json({"type": "analysis.snapshot", "analysis": snapshot,
                                   "status": snapshot["status"]})
        while True:
            get_task = asyncio.create_task(sub.get())
            recv_task = asyncio.create_task(websocket.receive_text())
            done, pending = await asyncio.wait(
                {get_task, recv_task}, timeout=30, return_when=asyncio.FIRST_COMPLETED)
            for task in pending:
                task.cancel()
            if not done:
                await websocket.send_json({"type": "ping"})
                continue
            if recv_task in done:
                message = recv_task.result()  # raises WebSocketDisconnect
                try:
                    parsed = json.loads(message)
                except (ValueError, TypeError):
                    parsed = {}
                if isinstance(parsed, dict) and parsed.get("type") == "ping":
                    await websocket.send_json({"type": "pong"})
            if get_task in done:
                await websocket.send_json(get_task.result())
    except WebSocketDisconnect:
        pass
    except Exception:
        logger.exception("WebSocket error for analysis %s", analysis_id)
    finally:
        state.queue.unsubscribe(analysis_id, sub)
