"""Traffic density estimate from counts / occupancy / flow.

This is a heuristic score (``is_estimate`` is always True), not a measured
traffic-engineering level of service.  It is monotonic in every input so
more vehicles / occupancy / flow never lowers the reported density.
"""

from __future__ import annotations

from typing import Any


def traffic_density(
    vehicle_count: float,
    occupied_ratio: float = 0.0,
    flow_per_min: float = 0.0,
) -> dict[str, Any]:
    """Return ``{level, score (0-100), factors, is_estimate: True}``.

    Component scales: 40 vehicles, 100% frame occupancy, or 60 vehicles/min
    each saturate their component at 100.  Weights: count 0.6, occupancy
    0.25, flow 0.15.  Levels: <25 LOW, <50 MEDIUM, <75 HIGH, else SEVERE.
    """
    count = max(0.0, float(vehicle_count))
    occupied = min(1.0, max(0.0, float(occupied_ratio)))
    flow = max(0.0, float(flow_per_min))

    count_score = min(100.0, count / 40.0 * 100.0)
    occupancy_score = occupied * 100.0
    flow_score = min(100.0, flow / 60.0 * 100.0)
    score = 0.6 * count_score + 0.25 * occupancy_score + 0.15 * flow_score
    score = round(min(100.0, max(0.0, score)), 2)

    if score < 25:
        level = "LOW"
    elif score < 50:
        level = "MEDIUM"
    elif score < 75:
        level = "HIGH"
    else:
        level = "SEVERE"

    return {
        "level": level,
        "score": score,
        "factors": {
            "vehicle_count": count,
            "occupied_ratio": occupied,
            "flow_per_min": flow,
            "count_score": round(count_score, 2),
            "occupancy_score": round(occupancy_score, 2),
            "flow_score": round(flow_score, 2),
            "weights": {"count": 0.6, "occupancy": 0.25, "flow": 0.15},
        },
        "is_estimate": True,
    }
