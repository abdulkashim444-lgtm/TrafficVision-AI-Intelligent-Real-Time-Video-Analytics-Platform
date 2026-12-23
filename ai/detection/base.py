"""Detection model interface and the shared detection-dict contract.

Detection dict (all models, no exceptions)::

    {"class": str, "confidence": float (0-1),
     "bbox": {"x": float, "y": float, "width": float, "height": float},  # PIXELS
     "track_id": int | None, "timestamp": float (seconds), "frame_index": int}
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any

# A frame is a numpy array (H x W x 3, BGR) or None for models that do not
# need pixels (the demo model).  Kept as Any so importing this module never
# requires numpy/cv2.
Frame = Any
Detection = dict[str, Any]


def make_detection(
    class_name: str,
    confidence: float,
    x: float,
    y: float,
    width: float,
    height: float,
    timestamp: float = 0.0,
    frame_index: int = 0,
    track_id: int | None = None,
) -> Detection:
    """Build a contract-shaped detection dict, clamping confidence to 0-1."""
    return {
        "class": str(class_name),
        "confidence": float(min(1.0, max(0.0, confidence))),
        "bbox": {
            "x": float(x),
            "y": float(y),
            "width": float(max(0.0, width)),
            "height": float(max(0.0, height)),
        },
        "track_id": track_id,
        "timestamp": float(timestamp),
        "frame_index": int(frame_index),
    }


class DetectionModel(ABC):
    """Abstract base class for every detection backend.

    Attributes:
        name: Stable identifier, e.g. ``"demo"``, ``"opencv-motion"``, ``"yolo"``.
        mode: ``"live"`` (runs on real frames), ``"demo"`` (synthetic data,
            must be badged as such in any UI), or ``"optional"``.
    """

    name: str = "base"
    mode: str = "optional"

    @abstractmethod
    def predict(
        self,
        frame: Frame,
        timestamp: float = 0.0,
        frame_index: int = 0,
    ) -> list[Detection]:
        """Return contract-shaped detections for one frame."""
        raise NotImplementedError

    def info(self) -> dict[str, str]:
        """Small JSON-serialisable description of this model."""
        return {"name": self.name, "mode": self.mode}
