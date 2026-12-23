"""Deterministic synthetic detection model for demos and UI development.

This model does NOT look at pixels.  It fabricates smoothly moving cars,
a truck, a motorcycle and pedestrians from ``timestamp``/``frame_index``
and the frame shape, so the full pipeline/UI can be exercised without a
camera or video.  Anything produced by it must be labelled as demo data
(``mode == "demo"``).
"""

from __future__ import annotations

import math
import random

from .base import Detection, DetectionModel, Frame, make_detection

_DEFAULT_W, _DEFAULT_H = 1280, 720

# (class, lane_y_fraction, width_fraction, height_fraction, speed_fraction_per_s,
#  phase, direction) -- speeds/phases are nudged by the seed at construction.
_OBJECTS: list[tuple[str, float, float, float, float, float, int]] = [
    ("car", 0.62, 0.11, 0.09, 0.10, 0.05, 1),
    ("car", 0.74, 0.12, 0.10, 0.13, 0.45, 1),
    ("car", 0.50, 0.10, 0.08, 0.08, 0.75, -1),
    ("truck", 0.66, 0.18, 0.14, 0.06, 0.30, 1),
    ("motorcycle", 0.82, 0.05, 0.07, 0.17, 0.15, 1),
    ("person", 0.88, 0.025, 0.11, 0.03, 0.20, 1),
    ("person", 0.90, 0.025, 0.11, 0.025, 0.65, -1),
]


class DemoDetectionModel(DetectionModel):
    """Seeded, deterministic synthetic moving-object generator."""

    name = "demo"
    mode = "demo"

    def __init__(self, seed: int = 42) -> None:
        self.seed = seed
        rng = random.Random(seed)
        # Small per-object jitter derived from the seed; same seed -> same scene.
        self._jitter = [(rng.uniform(-0.01, 0.01), rng.uniform(0.9, 1.1)) for _ in _OBJECTS]

    def predict(
        self,
        frame: Frame = None,
        timestamp: float = 0.0,
        frame_index: int = 0,
    ) -> list[Detection]:
        width, height = _DEFAULT_W, _DEFAULT_H
        shape = getattr(frame, "shape", None)
        if shape is not None and len(shape) >= 2:
            height, width = int(shape[0]), int(shape[1])

        t = float(timestamp)
        if t == 0.0 and frame_index:
            t = frame_index / 10.0  # assume 10 fps when only an index is given

        detections: list[Detection] = []
        for idx, (cls, lane_y, w_frac, h_frac, speed, phase, direction) in enumerate(_OBJECTS):
            phase_jitter, speed_factor = self._jitter[idx]
            w = w_frac * width
            h = h_frac * height
            # Position wraps around the frame width so objects keep moving.
            progress = (phase + phase_jitter + direction * speed * speed_factor * t) % 1.0
            x = progress * max(1.0, width - w)
            # Gentle vertical bob so pedestrians/vehicles are not perfectly rigid.
            y = lane_y * height - h + math.sin(t * 2.0 + idx) * height * 0.004
            y = min(max(0.0, y), max(0.0, height - h))
            confidence = 0.82 + 0.13 * (0.5 + 0.5 * math.sin(t * 1.7 + idx * 1.3))
            detections.append(
                make_detection(cls, confidence, x, y, w, h, timestamp=t, frame_index=frame_index)
            )
        return detections
