"""Heuristic cleanliness estimate from image texture -- NOT litter detection.

The score is derived from edge density, colour variance and the number of
small contours in the (optionally zoned) crop.  A busy but clean scene
(markings, crowds, foliage) can score poorly and smooth litter can be
missed, so every result carries ``is_estimate: True`` and an explanatory
note.  With no frame, ``score`` is ``None`` and status ``"Unknown"`` --
we do not fabricate a number.
"""

from __future__ import annotations

from typing import Any

_NOTE = (
    "Heuristic estimate from edge density, colour variance and small-contour "
    "count; not semantic litter/waste detection."
)


def _crop(frame: Any, zone: dict[str, Any] | None) -> Any:
    if not zone or not zone.get("points"):
        return frame
    height, width = frame.shape[0], frame.shape[1]
    xs = [float(p["x"]) for p in zone["points"]]
    ys = [float(p["y"]) for p in zone["points"]]
    x1 = max(0, min(width - 1, int(min(xs) * width)))
    x2 = max(x1 + 1, min(width, int(max(xs) * width)))
    y1 = max(0, min(height - 1, int(min(ys) * height)))
    y2 = max(y1 + 1, min(height, int(max(ys) * height)))
    return frame[y1:y2, x1:x2]


def estimate_cleanliness(frame: Any, zone: dict[str, Any] | None = None) -> dict[str, Any]:
    """Estimate cleanliness of a frame (or zone crop) on a 0-100 scale."""
    if frame is None:
        return {
            "score": None,
            "status": "Unknown",
            "visible_litter": 0,
            "waste_objects": 0,
            "area_coverage": 0.0,
            "is_estimate": True,
            "note": "No frame available; cleanliness unavailable. " + _NOTE,
        }

    import cv2
    import numpy as np

    crop = _crop(frame, zone)
    if crop.size == 0:
        return estimate_cleanliness(None, zone)

    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY) if crop.ndim == 3 else crop
    edges = cv2.Canny(gray, 50, 150)
    edge_density = float(np.count_nonzero(edges)) / float(edges.size)
    colour_std = float(np.std(crop.astype(np.float32)))  # 0 (flat) .. ~128 (noise)

    # Small contours in the edge map approximate visible debris-sized texture.
    contours, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    crop_area = float(gray.shape[0] * gray.shape[1])
    small = [c for c in contours if 20 <= cv2.contourArea(c) <= 2000]
    litter_area = sum(float(cv2.contourArea(c)) for c in small)
    area_coverage = min(1.0, litter_area / crop_area) if crop_area else 0.0
    visible_litter = len(small)

    penalty = (
        min(45.0, edge_density * 300.0)  # 15% edge pixels -> max edge penalty
        + min(30.0, colour_std / 128.0 * 30.0)
        + min(25.0, visible_litter / 40.0 * 25.0)
    )
    score = round(min(100.0, max(0.0, 100.0 - penalty)), 2)
    if score >= 85:
        status = "Clean"
    elif score >= 65:
        status = "Mostly Clean"
    elif score >= 40:
        status = "Moderate"
    else:
        status = "Litter detected"

    return {
        "score": score,
        "status": status,
        "visible_litter": int(visible_litter),
        "waste_objects": int(visible_litter),
        "area_coverage": round(float(area_coverage), 4),
        "is_estimate": True,
        "note": _NOTE,
    }
