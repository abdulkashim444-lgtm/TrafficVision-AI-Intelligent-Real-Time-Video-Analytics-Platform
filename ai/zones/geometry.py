"""Zone geometry in NORMALIZED (0-1) coordinates.

Zone dict contract::

    {"id": str, "name": str, "type": "rectangle"|"polygon"|"line",
     "points": [{"x": float, "y": float}],   # normalized 0-1
     "color": str, "rules": dict}

Rectangles may carry 2 corner points or 4 corner points.  Points passed to
these helpers may be ``{"x":..,"y":..}`` dicts or ``(x, y)`` tuples.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Sequence
from typing import Any

Point = Any  # dict {"x","y"} or (x, y) tuple
Zone = dict[str, Any]
Detection = dict[str, Any]


def _xy(point: Point) -> tuple[float, float]:
    if isinstance(point, dict):
        return float(point["x"]), float(point["y"])
    return float(point[0]), float(point[1])


def _on_segment(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> bool:
    cross = (px - ax) * (by - ay) - (py - ay) * (bx - ax)
    if abs(cross) > 1e-9:
        return False
    return min(ax, bx) - 1e-9 <= px <= max(ax, bx) + 1e-9 and min(ay, by) - 1e-9 <= py <= max(ay, by) + 1e-9


def point_in_polygon(point: Point, polygon: Sequence[Point]) -> bool:
    """Ray-casting test; points on an edge count as inside."""
    if len(polygon) < 3:
        return False
    px, py = _xy(point)
    pts = [_xy(p) for p in polygon]
    inside = False
    for i in range(len(pts)):
        ax, ay = pts[i]
        bx, by = pts[(i + 1) % len(pts)]
        if _on_segment(px, py, ax, ay, bx, by):
            return True
        if (ay > py) != (by > py):
            x_at_y = ax + (py - ay) * (bx - ax) / (by - ay)
            if px < x_at_y:
                inside = not inside
    return inside


def point_in_rect(point: Point, rect: Sequence[Point]) -> bool:
    """Test against a rectangle given as 2 opposite corners or 4 corners."""
    if len(rect) < 2:
        return False
    px, py = _xy(point)
    xs = [_xy(p)[0] for p in rect]
    ys = [_xy(p)[1] for p in rect]
    return min(xs) <= px <= max(xs) and min(ys) <= py <= max(ys)


def _distance_to_segment(point: Point, a: Point, b: Point) -> float:
    px, py = _xy(point)
    ax, ay = _xy(a)
    bx, by = _xy(b)
    dx, dy = bx - ax, by - ay
    length_sq = dx * dx + dy * dy
    if length_sq == 0:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / length_sq))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def zone_contains_point(zone: Zone, point_norm: Point, line_tolerance: float = 0.01) -> bool:
    """Whether a normalized point lies in a zone (lines use a tolerance)."""
    points = zone.get("points") or []
    zone_type = zone.get("type")
    if zone_type == "rectangle":
        return point_in_rect(point_norm, points)
    if zone_type == "polygon":
        return point_in_polygon(point_norm, points)
    if zone_type == "line":
        return len(points) >= 2 and _distance_to_segment(point_norm, points[0], points[1]) <= line_tolerance
    return False


def detection_center_norm(detection: Detection, frame_w: float, frame_h: float) -> dict[str, float]:
    """Normalized centre of a detection's pixel bbox."""
    bbox = detection["bbox"]
    return {
        "x": (bbox["x"] + bbox["width"] / 2.0) / max(1.0, float(frame_w)),
        "y": (bbox["y"] + bbox["height"] / 2.0) / max(1.0, float(frame_h)),
    }


def detections_in_zone(
    detections: Iterable[Detection],
    zone: Zone,
    frame_w: float,
    frame_h: float,
    classes: Iterable[str] | None = None,
) -> list[Detection]:
    """Detections whose centre falls inside the zone (optional class filter)."""
    allowed = set(classes) if classes is not None else None
    return [
        det
        for det in detections
        if (allowed is None or det["class"] in allowed)
        and zone_contains_point(zone, detection_center_norm(det, frame_w, frame_h))
    ]


def count_in_zone(
    detections: Iterable[Detection],
    zone: Zone,
    frame_w: float,
    frame_h: float,
    classes: Iterable[str] | None = None,
) -> int:
    """Number of detections (optionally of given classes) inside the zone."""
    return len(detections_in_zone(detections, zone, frame_w, frame_h, classes=classes))


def _orientation(a: tuple[float, float], b: tuple[float, float], c: tuple[float, float]) -> float:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def line_crossing(prev_point: Point, curr_point: Point, line_points: Sequence[Point]) -> bool:
    """Whether the movement prev->curr crosses the zone line segment."""
    if len(line_points) < 2:
        return False
    p, q = _xy(prev_point), _xy(curr_point)
    a, b = _xy(line_points[0]), _xy(line_points[1])
    if p == q:
        return False
    d1 = _orientation(a, b, p)
    d2 = _orientation(a, b, q)
    d3 = _orientation(p, q, a)
    d4 = _orientation(p, q, b)
    if ((d1 > 0) != (d2 > 0)) and ((d3 > 0) != (d4 > 0)) and d1 != 0 and d2 != 0:
        return True
    # Endpoint touching the line counts as crossing if it moved onto/across it.
    return (d1 == 0 and _on_segment(p[0], p[1], a[0], a[1], b[0], b[1])) or (
        d2 == 0 and _on_segment(q[0], q[1], a[0], a[1], b[0], b[1]) and d1 != 0
    )


def crossing_direction(prev_point: Point, curr_point: Point, line_points: Sequence[Point]) -> str | None:
    """``"forward"``/``"reverse"`` for a crossing, else ``None``.

    Forward means the point moved from the negative side of the directed
    line (first point -> second point) to the positive side, where side is
    the sign of the cross product ``line_vector x (point - line_start)``.
    """
    if not line_crossing(prev_point, curr_point, line_points):
        return None
    a, b = _xy(line_points[0]), _xy(line_points[1])
    before = _orientation(a, b, _xy(prev_point))
    after = _orientation(a, b, _xy(curr_point))
    if before <= 0 < after or (before < 0 and after == 0):
        return "forward"
    if before >= 0 > after or (before > 0 and after == 0):
        return "reverse"
    return "forward" if after > before else "reverse"
