"""Video analysis pipeline: detection -> tracking -> zones/alerts/metrics.

Emits plain-dict events (JSON-serialisable) through an ``on_event`` callback:

- ``{"type": "analysis.started", "model": {...}, "source": str}``
- ``{"type": "analysis.frame", "frame_index", "timestamp", "frame_width",
  "frame_height", "detections": [...], "faces": [...], "metrics": {...}}``
- ``{"type": "analysis.alert", "alert": {...}}``
- ``{"type": "analysis.completed", "summary": {...}}``
- ``{"type": "analysis.failed", "error": str}``

Latency/FPS are measured from real processing time.  Face blurring (when
enabled) is applied to the working frame copy before any downstream use;
frames themselves are not emitted in events.
"""

from __future__ import annotations

import time
from collections import Counter
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field
from typing import Any

from .analytics.cleanliness import estimate_cleanliness
from .analytics.density import traffic_density
from .detection.factory import get_detection_model
from .events.alerts import VEHICLE_CLASSES, AlertEngine
from .privacy.faces import FaceDetector, blur_faces
from .tracking.tracker import IoUTracker
from .zones.geometry import detection_center_norm, zone_contains_point

EventCallback = Callable[[dict[str, Any]], None]
CancelCheck = Callable[[], bool]


@dataclass
class PipelineConfig:
    """Configuration for :class:`VideoPipeline`."""

    model_name: str = "opencv-motion"
    confidence_threshold: float = 0.5
    inference_fps: float = 10
    max_frames: int | None = None
    face_blur_enabled: bool = True
    zones: list[dict[str, Any]] = field(default_factory=list)
    vehicle_threshold: float = 50
    person_threshold: float = 30
    model_path: str | None = None
    # Speed-estimate calibration: this many meters span 30% of frame height.
    calibration_distance_meters: float = 25.0


def _synthetic_frame(frame_index: int, width: int = 640, height: int = 360) -> Any:
    """Draw a simple deterministic traffic scene (road + moving vehicles)."""
    import cv2
    import numpy as np

    frame = np.zeros((height, width, 3), dtype=np.uint8)
    frame[: int(height * 0.45)] = (90, 70, 50)  # sky/buildings band (BGR)
    frame[int(height * 0.45) :] = (45, 45, 45)  # road
    for lane_y in (0.58, 0.72, 0.86):
        y = int(height * lane_y)
        for x in range(-40 + (frame_index * 6) % 80, width, 80):
            cv2.rectangle(frame, (x, y), (x + 40, y + 4), (220, 220, 220), -1)
    # Vehicles: (lane_y, w, h, speed px/frame, phase, colour)
    vehicles = [
        (0.55, 90, 42, 7, 0, (30, 30, 200)),
        (0.68, 110, 50, 5, 260, (200, 120, 30)),
        (0.80, 80, 38, 9, 120, (40, 180, 60)),
        (0.62, 140, 58, 4, 420, (180, 180, 180)),
    ]
    for lane_y, w, h, speed, phase, colour in vehicles:
        x = int((phase + frame_index * speed) % (width + w)) - w
        y = int(height * lane_y)
        cv2.rectangle(frame, (x, y), (x + w, y + h), colour, -1)
        cv2.rectangle(frame, (x + w // 5, y + 6), (x + 4 * w // 5, y + h // 2), (230, 220, 180), -1)
        for wx in (x + w // 6, x + 5 * w // 6):
            cv2.circle(frame, (wx, y + h), max(5, h // 6), (15, 15, 15), -1)
    # Pedestrian crossing the lower edge.
    px = int((frame_index * 3) % width)
    py = int(height * 0.92)
    cv2.circle(frame, (px, py - 26), 8, (180, 200, 230), -1)
    cv2.rectangle(frame, (px - 6, py - 18), (px + 6, py + 14), (60, 60, 160), -1)
    return frame


class VideoPipeline:
    """Run a detection model + tracker + alerts over video or synthetic frames."""

    def __init__(self, config: PipelineConfig | None = None) -> None:
        self.config = config or PipelineConfig()
        kwargs: dict[str, Any] = {}
        if self.config.model_name in ("opencv-motion", "yolo"):
            kwargs["confidence_threshold"] = self.config.confidence_threshold
        self.model = get_detection_model(
            self.config.model_name, model_path=self.config.model_path, **kwargs
        )
        self.tracker = IoUTracker()
        self.alert_engine = AlertEngine(
            zones=self.config.zones,
            vehicle_threshold=self.config.vehicle_threshold,
            person_threshold=self.config.person_threshold,
        )
        self.face_detector = FaceDetector()

    # -- public entry points -------------------------------------------------
    def process_video(
        self,
        path: str,
        on_event: EventCallback | None = None,
        should_cancel: CancelCheck | None = None,
    ) -> dict[str, Any]:
        """Analyse a video file.  Raises ValueError if it cannot be opened."""
        import cv2

        capture = cv2.VideoCapture(str(path))
        if not capture.isOpened():
            error = f"Could not open video file: {path}"
            self._emit(on_event, {"type": "analysis.failed", "error": error})
            raise ValueError(error)
        source_fps = capture.get(cv2.CAP_PROP_FPS) or 30.0
        if source_fps <= 0 or source_fps > 240:
            source_fps = 30.0
        # Timestamp-based skipping so e.g. 15 fps source at inference_fps=10
        # processes ~10 fps (not the 7.5 fps a fixed every-2nd-frame gives).
        min_gap = 0.0
        if self.config.inference_fps and self.config.inference_fps > 0:
            min_gap = 1.0 / self.config.inference_fps

        def frames() -> Iterator[tuple[Any, float, int]]:
            index = 0
            next_due = 0.0
            try:
                while True:
                    ok, frame = capture.read()
                    if not ok or frame is None:
                        break
                    timestamp = index / source_fps
                    if timestamp + 1e-9 >= next_due:
                        yield frame, timestamp, index
                        if min_gap > 0:
                            while next_due <= timestamp + 1e-9:
                                next_due += min_gap
                    index += 1
            finally:
                capture.release()

        return self._run(frames(), source=str(path), on_event=on_event, should_cancel=should_cancel)

    def process_synthetic(
        self,
        duration_seconds: float = 10,
        fps: float = 10,
        on_event: EventCallback | None = None,
        should_cancel: CancelCheck | None = None,
    ) -> dict[str, Any]:
        """Analyse generated synthetic frames (demo source; no camera/file)."""
        total = max(1, int(duration_seconds * fps))

        def frames() -> Iterator[tuple[Any, float, int]]:
            for index in range(total):
                yield _synthetic_frame(index), index / fps, index

        return self._run(frames(), source="synthetic", on_event=on_event, should_cancel=should_cancel)

    # -- internals ------------------------------------------------------------
    @staticmethod
    def _emit(on_event: EventCallback | None, event: dict[str, Any]) -> None:
        if on_event is not None:
            on_event(event)

    def _run(
        self,
        frames: Iterable[tuple[Any, float, int]],
        source: str,
        on_event: EventCallback | None,
        should_cancel: CancelCheck | None,
    ) -> dict[str, Any]:
        cfg = self.config
        model_info = {"name": self.model.name, "mode": self.model.mode}
        self._emit(on_event, {"type": "analysis.started", "model": model_info, "source": source})

        counts: Counter[str] = Counter()
        alerts_all: list[dict[str, Any]] = []
        density_timeline: list[dict[str, Any]] = []
        processed = 0
        detection_count = 0
        confidence_sum = 0.0
        peak_vehicles = 0
        peak_people = 0
        last_timestamp = 0.0
        last_cleanliness: dict[str, Any] | None = None
        cleanliness_scores: list[float] = []
        cancelled = False
        started_at = time.perf_counter()

        try:
            for frame, timestamp, frame_index in frames:
                if should_cancel is not None and should_cancel():
                    cancelled = True
                    break
                if cfg.max_frames is not None and processed >= cfg.max_frames:
                    break
                frame_started = time.perf_counter()
                frame_h, frame_w = int(frame.shape[0]), int(frame.shape[1])

                faces: list[dict[str, float]] = []
                working = frame
                if cfg.face_blur_enabled:
                    faces = self.face_detector.detect(frame)
                    if faces:
                        working = blur_faces(frame, faces)

                raw = self.model.predict(working, timestamp=timestamp, frame_index=frame_index)
                detections = [
                    d for d in raw if d["confidence"] >= cfg.confidence_threshold
                ] if self.model.name == "demo" else raw
                detections = self.tracker.update(
                    detections, timestamp=timestamp, frame_height=frame_h,
                    calibration_distance_meters=self.config.calibration_distance_meters,
                )

                for det in detections:
                    if det["track_id"] is None:
                        continue
                    centre = detection_center_norm(det, frame_w, frame_h)
                    for zone in cfg.zones:
                        if zone_contains_point(zone, centre):
                            self.tracker.record_zone_presence(
                                det["track_id"], zone.get("id", ""), timestamp
                            )

                vehicles = sum(1 for d in detections if d["class"] in VEHICLE_CLASSES)
                people = sum(1 for d in detections if d["class"] == "person")
                occupied = sum(
                    d["bbox"]["width"] * d["bbox"]["height"] for d in detections
                ) / max(1.0, float(frame_w * frame_h))
                density = traffic_density(vehicles, occupied_ratio=min(1.0, occupied))
                cleanliness = estimate_cleanliness(working)
                last_cleanliness = cleanliness
                if cleanliness["score"] is not None:
                    cleanliness_scores.append(float(cleanliness["score"]))
                avg_conf = (
                    sum(d["confidence"] for d in detections) / len(detections)
                    if detections
                    else 0.0
                )
                metrics: dict[str, Any] = {
                    "vehicles": vehicles,
                    "people": people,
                    "density": density,
                    "cleanliness": cleanliness,
                }
                frame_alerts = self.alert_engine.evaluate(
                    detections, metrics, timestamp=timestamp, frame_w=frame_w, frame_h=frame_h
                )

                latency_ms = (time.perf_counter() - frame_started) * 1000.0
                processed += 1
                elapsed = max(1e-9, time.perf_counter() - started_at)
                metrics.update(
                    {
                        "fps": round(processed / elapsed, 2),
                        "latency_ms": round(latency_ms, 3),
                        "objects": len(detections),
                        "avg_confidence": round(avg_conf, 4),
                    }
                )

                counts.update(d["class"] for d in detections)
                detection_count += len(detections)
                confidence_sum += sum(d["confidence"] for d in detections)
                peak_vehicles = max(peak_vehicles, vehicles)
                peak_people = max(peak_people, people)
                last_timestamp = float(timestamp)
                if not density_timeline or int(timestamp) != int(density_timeline[-1]["timestamp"]):
                    density_timeline.append(
                        {
                            "timestamp": float(timestamp),
                            "level": density["level"],
                            "score": density["score"],
                            "vehicles": vehicles,
                            "people": people,
                        }
                    )

                self._emit(
                    on_event,
                    {
                        "type": "analysis.frame",
                        "frame_index": int(frame_index),
                        "timestamp": float(timestamp),
                        "frame_width": frame_w,
                        "frame_height": frame_h,
                        "detections": detections,
                        "faces": faces,
                        "metrics": metrics,
                    },
                )
                for alert in frame_alerts:
                    alerts_all.append(alert)
                    self._emit(on_event, {"type": "analysis.alert", "alert": alert})
        except Exception as exc:
            self._emit(on_event, {"type": "analysis.failed", "error": str(exc)})
            raise

        cleanliness_summary = dict(last_cleanliness or estimate_cleanliness(None))
        cleanliness_summary["avg_score"] = (
            round(sum(cleanliness_scores) / len(cleanliness_scores), 2)
            if cleanliness_scores
            else None
        )
        summary: dict[str, Any] = {
            "total_frames_processed": processed,
            "duration_seconds": round(last_timestamp, 3),
            "detection_count": detection_count,
            "unique_objects": self.tracker.stats["unique_count"],
            "counts_by_class": dict(counts),
            "avg_confidence": round(confidence_sum / detection_count, 4) if detection_count else 0.0,
            "peak_vehicles": peak_vehicles,
            "peak_people": peak_people,
            "alerts": alerts_all,
            "density_timeline": density_timeline,
            "model": model_info,
            "cleanliness": cleanliness_summary,
            "cancelled": cancelled,
        }
        self._emit(on_event, {"type": "analysis.completed", "summary": summary})
        return summary
