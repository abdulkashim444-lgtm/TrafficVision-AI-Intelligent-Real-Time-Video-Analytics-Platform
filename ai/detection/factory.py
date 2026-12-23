"""Detection model factory and honest availability reporting."""

from __future__ import annotations

from typing import Any

from .base import DetectionModel
from .demo import DemoDetectionModel
from .opencv_motion import OpenCVMotionDetectionModel
from .yolo import YOLODetectionModel

MODEL_NAMES = ("demo", "opencv-motion", "yolo")


def get_detection_model(
    name: str = "opencv-motion",
    model_path: str | None = None,
    **kwargs: Any,
) -> DetectionModel:
    """Create a detection model by name.

    Raises:
        ValueError: for an unknown model name.
        RuntimeError: if YOLO was requested but is unavailable (missing
            ultralytics or weights).  No silent fallback happens here; the
            caller decides whether falling back is acceptable.
    """
    key = (name or "").strip().lower()
    if key == "demo":
        return DemoDetectionModel(seed=int(kwargs.pop("seed", 42)))
    if key in ("opencv-motion", "opencv", "motion"):
        kwargs.pop("seed", None)
        return OpenCVMotionDetectionModel(**kwargs)
    if key == "yolo":
        kwargs.pop("seed", None)
        return YOLODetectionModel(model_path=model_path, **kwargs)
    raise ValueError(f"Unknown detection model {name!r}; expected one of {MODEL_NAMES}")


def model_status(model_path: str | None = None) -> dict[str, dict[str, Any]]:
    """Describe each model's real availability (no optimistic claims)."""
    try:
        import cv2  # noqa: F401

        opencv_ok, opencv_reason = True, "OpenCV available; MOG2 motion detection on real frames"
    except ImportError:
        opencv_ok, opencv_reason = False, "OpenCV (cv2) is not installed"

    yolo_ok, yolo_reason = YOLODetectionModel.is_available(model_path)
    return {
        "demo": {
            "name": "demo",
            "mode": "demo",
            "available": True,
            "reason": "Synthetic deterministic detections; does not analyse pixels",
        },
        "opencv-motion": {
            "name": "opencv-motion",
            "mode": "live",
            "available": opencv_ok,
            "reason": opencv_reason,
        },
        "yolo": {
            "name": "yolo",
            "mode": "live",
            "available": yolo_ok,
            "reason": yolo_reason,
        },
    }
