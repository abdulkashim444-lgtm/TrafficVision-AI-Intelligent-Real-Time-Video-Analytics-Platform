"""Optional YOLO detection via Ultralytics (lazy, never a hard dependency).

If ``ultralytics`` is not installed or the weights file is missing, this
raises ``RuntimeError`` with an actionable message instead of silently
falling back -- the caller decides whether to fall back to another model.
"""

from __future__ import annotations

import os
from typing import Any

from .base import Detection, DetectionModel, Frame, make_detection

# COCO class id -> TrafficVision class name (only traffic-relevant classes).
_COCO_MAP: dict[int, str] = {
    0: "person",
    1: "bicycle",
    2: "car",
    3: "motorcycle",
    5: "bus",
    7: "truck",
    9: "traffic light",
}
_NAME_MAP: dict[str, str] = {name: name for name in _COCO_MAP.values()}


class YOLODetectionModel(DetectionModel):
    """Ultralytics YOLO wrapper.  Requires user-supplied weights."""

    name = "yolo"
    mode = "live"

    def __init__(self, model_path: str | None = None, confidence_threshold: float = 0.5) -> None:
        ok, reason = self.is_available(model_path)
        if not ok:
            raise RuntimeError(f"YOLO model unavailable: {reason}")
        from ultralytics import YOLO  # type: ignore[import-not-found]

        self.model_path = model_path
        self.confidence_threshold = float(confidence_threshold)
        self._model: Any = YOLO(model_path)

    @classmethod
    def is_available(cls, model_path: str | None = None) -> tuple[bool, str]:
        """Return ``(available, reason)`` without loading the model."""
        if not model_path:
            return False, "no model_path provided (YOLO weights are not bundled)"
        if not os.path.isfile(model_path):
            return False, f"model file not found: {model_path}"
        try:
            import ultralytics  # noqa: F401  # type: ignore[import-not-found]
        except ImportError:
            return False, "ultralytics is not installed (pip install ultralytics)"
        return True, "ultralytics installed and model file present"

    def predict(
        self,
        frame: Frame,
        timestamp: float = 0.0,
        frame_index: int = 0,
    ) -> list[Detection]:
        if frame is None:
            return []
        results = self._model.predict(frame, conf=self.confidence_threshold, verbose=False)
        detections: list[Detection] = []
        for result in results:
            names = getattr(result, "names", {}) or {}
            boxes = getattr(result, "boxes", None)
            if boxes is None:
                continue
            for box in boxes:
                cls_id = int(box.cls[0]) if hasattr(box, "cls") else -1
                raw_name = names.get(cls_id) if isinstance(names, dict) else None
                class_name = _NAME_MAP.get(raw_name) or _COCO_MAP.get(cls_id)
                if class_name is None:
                    continue  # not a traffic-relevant COCO class
                confidence = float(box.conf[0]) if hasattr(box, "conf") else 0.0
                if confidence < self.confidence_threshold:
                    continue
                x1, y1, x2, y2 = (float(v) for v in box.xyxy[0].tolist())
                detections.append(
                    make_detection(
                        class_name,
                        confidence,
                        x1,
                        y1,
                        x2 - x1,
                        y2 - y1,
                        timestamp=timestamp,
                        frame_index=frame_index,
                    )
                )
        return detections
