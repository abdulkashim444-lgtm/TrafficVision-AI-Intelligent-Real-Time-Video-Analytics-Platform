"""Analysis processing: runs the ai/ VideoPipeline in a worker thread,
persists sampled detections/metrics/alerts, broadcasts live events.

AI contract (built in parallel under ai/):
  from ai.detection.factory import get_detection_model, model_status
  from ai.pipeline import VideoPipeline, PipelineConfig
  VideoPipeline(config).process_video(path, on_event=cb, should_cancel=fn) -> summary
  VideoPipeline(config).process_synthetic(duration_seconds, fps, on_event, should_cancel)

If the ai package cannot be imported the API still boots; /health reports
ai_available=false and starting an analysis fails gracefully (FAILED status +
analysis.failed event). Tests may inject a fake via app.state.pipeline_factory
or monkeypatch create_pipeline below.

Storage caps (long videos): at most MAX_STORED_DETECTIONS detection rows and
MAX_STORED_METRICS metric rows are persisted per analysis; the summary always
reflects the full run, and summary["stored_detections"] records how many rows
were kept.
"""
from __future__ import annotations

import asyncio
import inspect
import logging
import threading
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from ..db.models import (
    Alert,
    Analysis,
    AnalysisMetric,
    AuditLog,
    Detection,
    TrackedObject,
    VideoSource,
    ZoneEvent,
)
from .gemini import GeminiInsights, sample_keyframes
from .security_checks import download_video_url

logger = logging.getLogger(__name__)

MAX_STORED_DETECTIONS = 20_000
MAX_STORED_METRICS = 2_000
DEMO_DURATION_SECONDS = 10.0


def ai_status() -> tuple[bool, Any]:
    """(available, model_status()) -- never raises."""
    try:
        from ai.detection.factory import model_status

        return True, model_status()
    except Exception as exc:
        logger.warning("AI package unavailable: %s", exc)
        return False, None


def _build_pipeline_config(PipelineConfig: Any, config: dict) -> Any:  # noqa: N803
    aliases = {
        "model": ("model", "model_name", "detector"),
        "confidence_threshold": ("confidence_threshold", "confidence", "threshold"),
        "inference_fps": ("inference_fps", "fps", "target_fps"),
        "face_blur_enabled": ("face_blur_enabled", "face_blur", "blur_faces"),
        "zones": ("zones",),
        "mode": ("mode",),
        "model_path": ("model_path", "weights_path", "weights"),
        "max_frames": ("max_frames",),
    }
    try:
        params = inspect.signature(PipelineConfig).parameters
        accepts_kwargs = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
    except (TypeError, ValueError):
        params, accepts_kwargs = {}, True
    kwargs: dict[str, Any] = {}
    for key, names in aliases.items():
        if config.get(key) is None:
            continue
        for name in names:
            if accepts_kwargs or name in params:
                kwargs[name] = config[key]
                break
    try:
        return PipelineConfig(**kwargs)
    except TypeError:
        cfg = PipelineConfig()
        for key, value in kwargs.items():
            setattr(cfg, key, value)
        return cfg


def create_pipeline(config: dict) -> Any:
    """Default pipeline factory (monkeypatchable in tests)."""
    from ai.pipeline import PipelineConfig, VideoPipeline

    cfg = _build_pipeline_config(PipelineConfig, config)
    try:
        return VideoPipeline(cfg)
    except TypeError:
        pipeline = VideoPipeline()  # type: ignore[call-arg]
        pipeline.config = cfg
        return pipeline


def probe_video(path: str | Path) -> dict:
    """Best-effort metadata via OpenCV; empty values when probing fails."""
    meta: dict[str, Any] = {"duration_seconds": None, "width": None, "height": None, "fps": None}
    try:
        import cv2

        cap = cv2.VideoCapture(str(path))
        try:
            if cap.isOpened():
                fps = cap.get(cv2.CAP_PROP_FPS) or None
                frames = cap.get(cv2.CAP_PROP_FRAME_COUNT) or None
                meta["fps"] = float(fps) if fps else None
                meta["width"] = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)) or None
                meta["height"] = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) or None
                if fps and frames:
                    meta["duration_seconds"] = float(frames) / float(fps)
        finally:
            cap.release()
    except Exception as exc:
        logger.warning("Video probe failed for %s: %s", path, exc)
    return meta


class _EventSink:
    """on_event callback: persist (batched, capped) + broadcast. Thread-safe."""

    def __init__(self, state: Any, analysis_id: str, user_id: str):
        self.state = state
        self.analysis_id = analysis_id
        self.user_id = user_id
        self.lock = threading.Lock()
        self._detections: list[Detection] = []
        self.stored_detections = 0
        self.stored_metrics = 0
        self._alert_keys: set[tuple] = set()
        self._tracks: dict[tuple, dict] = {}
        self.emitted_completed = False
        self.completed_summary: dict | None = None

    def __call__(self, event: dict) -> None:
        if not isinstance(event, dict):
            return
        etype = event.get("type", "")
        try:
            with self.lock:
                if etype == "analysis.frame":
                    self._on_frame(event)
                elif etype == "analysis.alert":
                    self._on_alert(event)
                elif etype == "analysis.completed":
                    self.emitted_completed = True
                    if isinstance(event.get("summary"), dict):
                        self.completed_summary = event["summary"]
        except Exception:
            logger.exception("Failed to persist event %s", etype)
        self.state.queue.broadcast(self.analysis_id, event)

    def _on_frame(self, event: dict) -> None:
        frame_index = int(event.get("frame_index") or 0)
        timestamp = float(event.get("timestamp") or 0.0)
        for det in event.get("detections") or []:
            class_name = det.get("class") or det.get("class_name") or "object"
            track_id = det.get("track_id")
            if track_id is not None:
                key = (int(track_id), class_name)
                track = self._tracks.setdefault(key, {
                    "track_id": int(track_id), "class_name": class_name,
                    "first_seen": timestamp, "last_seen": timestamp, "frame_count": 0})
                track["last_seen"] = timestamp
                track["frame_count"] += 1
            if self.stored_detections + len(self._detections) < MAX_STORED_DETECTIONS:
                self._detections.append(Detection(
                    analysis_id=self.analysis_id, frame_index=frame_index,
                    timestamp=float(det.get("timestamp", timestamp)),
                    class_name=class_name, confidence=float(det.get("confidence") or 0.0),
                    bbox=det.get("bbox") or {}, track_id=track_id))
        if len(self._detections) >= 500:
            self._flush_detections()
        metrics = event.get("metrics")
        if isinstance(metrics, dict) and self.stored_metrics < MAX_STORED_METRICS:
            with self.state.db.session() as session:
                session.add(AnalysisMetric(analysis_id=self.analysis_id,
                                           timestamp=timestamp, metrics=metrics))
                session.commit()
            self.stored_metrics += 1

    def _on_alert(self, event: dict) -> None:
        raw = event.get("alert") if isinstance(event.get("alert"), dict) else event
        self.persist_alert(raw)

    def persist_alert(self, raw: dict) -> None:
        atype = raw.get("alert_type") or raw.get("type") or "alert"
        if atype == "analysis.alert":
            atype = "alert"
        timestamp = float(raw.get("timestamp") or 0.0)
        message = str(raw.get("message") or atype)
        key = (atype, round(timestamp, 3), message)
        if key in self._alert_keys:
            return
        self._alert_keys.add(key)
        zone = raw.get("zone")
        zone_name = zone.get("name") if isinstance(zone, dict) else zone
        with self.state.db.session() as session:
            session.add(Alert(
                analysis_id=self.analysis_id, user_id=self.user_id, type=str(atype),
                severity=str(raw.get("severity") or "medium"), timestamp=timestamp,
                zone=zone_name, message=message, reason=raw.get("reason"),
                detected=raw.get("detected"), threshold=raw.get("threshold"),
                confidence=raw.get("confidence")))
            if zone_name:
                session.add(ZoneEvent(
                    analysis_id=self.analysis_id,
                    zone_id=zone.get("id") if isinstance(zone, dict) else None,
                    zone_name=str(zone_name), event_type=str(atype), timestamp=timestamp,
                    details={"message": message, "severity": raw.get("severity")}))
            session.commit()

    def _flush_detections(self) -> None:
        if not self._detections:
            return
        with self.state.db.session() as session:
            session.add_all(self._detections)
            session.commit()
        self.stored_detections += len(self._detections)
        self._detections = []

    def finish(self) -> None:
        with self.lock:
            self._flush_detections()
            with self.state.db.session() as session:
                session.query(TrackedObject).filter_by(analysis_id=self.analysis_id).delete()
                session.add_all([
                    TrackedObject(analysis_id=self.analysis_id, **track)
                    for track in self._tracks.values()
                ])
                session.commit()


def _set_status(state: Any, analysis_id: str, **fields: Any) -> None:
    with state.db.session() as session:
        analysis = session.get(Analysis, analysis_id)
        if analysis is None:
            return
        for key, value in fields.items():
            setattr(analysis, key, value)
        session.commit()


def _audit(state: Any, user_id: str | None, action: str, details: dict) -> None:
    try:
        with state.db.session() as session:
            session.add(AuditLog(user_id=user_id, action=action, details=details))
            session.commit()
    except Exception:
        logger.exception("Audit log failed")


def _run_sync(state: Any, analysis_id: str) -> None:
    queue = state.queue
    with state.db.session() as session:
        analysis = session.get(Analysis, analysis_id)
        if analysis is None:
            return
        snapshot = {c: getattr(analysis, c) for c in (
            "user_id", "source_type", "video_id", "source_url", "model", "mode",
            "confidence_threshold", "inference_fps", "face_blur_enabled", "zones")}
        snapshot["ai_insights_enabled"] = bool(
            getattr(analysis, "ai_insights_enabled", True))
        video_key = None
        if analysis.video_id:
            video = session.get(VideoSource, analysis.video_id)
            video_key = video.storage_key if video else None

    _set_status(state, analysis_id, status="PROCESSING",
                started_at=datetime.now(UTC), error=None)
    _audit(state, snapshot["user_id"], "analysis.started", {"analysis_id": analysis_id})
    sink = _EventSink(state, analysis_id, snapshot["user_id"])
    temp_key: str | None = None
    video_path: str | None = None
    try:
        if snapshot["source_type"] == "camera":
            raise RuntimeError("Camera analyses are processed client-side")
        factory: Callable[[dict], Any] | None = getattr(state, "pipeline_factory", None)
        if factory is None:
            available, _ = ai_status()
            if not available:
                raise RuntimeError(
                    "AI pipeline unavailable on this server; "
                    "install the ai package dependencies and retry")
            factory = create_pipeline
        config = {
            "model": snapshot["model"], "mode": snapshot["mode"],
            "confidence_threshold": snapshot["confidence_threshold"],
            "inference_fps": snapshot["inference_fps"],
            "face_blur_enabled": snapshot["face_blur_enabled"],
            "zones": snapshot["zones"] or [],
            "model_path": state.settings.model_path or None,
            "max_frames": (getattr(state.settings, "max_frames", 0) or None),
        }
        pipeline = factory(config)
        should_cancel = lambda: queue.is_cancelled(analysis_id)  # noqa: E731

        if snapshot["source_type"] == "demo":
            fps = snapshot["inference_fps"] or 10.0
            try:
                summary = pipeline.process_synthetic(
                    duration_seconds=DEMO_DURATION_SECONDS, fps=fps,
                    on_event=sink, should_cancel=should_cancel)
            except TypeError:
                summary = pipeline.process_synthetic(
                    DEMO_DURATION_SECONDS, fps, sink, should_cancel)
        else:
            if video_key:
                path = state.storage.open_path(video_key)
                if not path.is_file():
                    raise RuntimeError("Source video file is missing from storage")
            elif snapshot["source_type"] == "url" and snapshot["source_url"]:
                temp_key, _size, _ext, _ctype = download_video_url(
                    snapshot["source_url"], state.settings, state.storage)
                path = state.storage.open_path(temp_key)
            else:
                raise RuntimeError("Analysis has no video source")
            video_path = str(path)
            try:
                summary = pipeline.process_video(
                    str(path), on_event=sink, should_cancel=should_cancel)
            except TypeError:
                summary = pipeline.process_video(str(path), sink, should_cancel)

        sink.finish()
        summary = summary if isinstance(summary, dict) else (sink.completed_summary or {})
        for raw_alert in summary.get("alerts") or []:
            if isinstance(raw_alert, dict):
                with sink.lock:
                    sink.persist_alert(raw_alert)
        summary = dict(summary)
        summary["stored_detections"] = sink.stored_detections
        # Optional Gemini scene insights over sampled keyframes (never
        # per-frame). Falls back to a local heuristic summary when no
        # GEMINI_API_KEY is configured or the call fails.
        if snapshot.get("ai_insights_enabled", True) and not queue.is_cancelled(analysis_id):
            try:
                svc = getattr(state, "gemini_service", None) or GeminiInsights(
                    state.settings.gemini_api_key, state.settings.gemini_model)
                keyframes = sample_keyframes(video_path) if video_path else []
                summary["ai_insights"] = svc.scene_insights(
                    summary, snapshot["mode"], keyframes)
            except Exception:  # insights must never fail the analysis
                logger.exception("AI insights generation failed for %s", analysis_id)
        model_info = summary.get("model") if isinstance(summary.get("model"), dict) else {}
        model_mode = model_info.get("mode") or summary.get("model_mode")

        if queue.is_cancelled(analysis_id):
            _set_status(state, analysis_id, status="CANCELLED", summary=summary,
                        model_mode=model_mode, completed_at=datetime.now(UTC))
            queue.broadcast(analysis_id, {"type": "analysis.cancelled",
                                          "analysis_id": analysis_id, "status": "CANCELLED"})
            _audit(state, snapshot["user_id"], "analysis.cancelled", {"analysis_id": analysis_id})
            return
        _set_status(state, analysis_id, status="COMPLETED", summary=summary,
                    model_mode=model_mode, completed_at=datetime.now(UTC))
        if not sink.emitted_completed:
            queue.broadcast(analysis_id, {"type": "analysis.completed",
                                          "analysis_id": analysis_id, "summary": summary})
        _audit(state, snapshot["user_id"], "analysis.completed", {"analysis_id": analysis_id})
    except Exception as exc:
        logger.exception("Analysis %s failed", analysis_id)
        try:
            sink.finish()
        except Exception:
            pass
        if queue.is_cancelled(analysis_id):
            _set_status(state, analysis_id, status="CANCELLED",
                        completed_at=datetime.now(UTC))
            queue.broadcast(analysis_id, {"type": "analysis.cancelled",
                                          "analysis_id": analysis_id, "status": "CANCELLED"})
        else:
            _set_status(state, analysis_id, status="FAILED", error=str(exc),
                        completed_at=datetime.now(UTC))
            queue.broadcast(analysis_id, {"type": "analysis.failed",
                                          "analysis_id": analysis_id, "error": str(exc)})
            _audit(state, snapshot["user_id"], "analysis.failed",
                   {"analysis_id": analysis_id, "error": str(exc)})
    finally:
        if temp_key:
            state.storage.delete(temp_key)
        queue.clear_cancel(analysis_id)


async def run_analysis(state: Any, analysis_id: str) -> None:
    await asyncio.to_thread(_run_sync, state, analysis_id)
