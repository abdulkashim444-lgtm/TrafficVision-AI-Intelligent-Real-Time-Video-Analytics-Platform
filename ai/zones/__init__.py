"""Normalized-coordinate zone geometry."""

from .geometry import (
    count_in_zone,
    crossing_direction,
    detection_center_norm,
    detections_in_zone,
    line_crossing,
    point_in_polygon,
    point_in_rect,
    zone_contains_point,
)

__all__ = [
    "count_in_zone",
    "crossing_direction",
    "detection_center_norm",
    "detections_in_zone",
    "line_crossing",
    "point_in_polygon",
    "point_in_rect",
    "zone_contains_point",
]
