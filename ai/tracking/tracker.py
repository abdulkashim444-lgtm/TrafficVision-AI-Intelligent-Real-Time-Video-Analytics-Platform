"""Greedy IoU multi-object tracker (no scipy, no appearance model).

Matching is purely geometric: detections are greedily assigned to existing
tracks by bounding-box IoU, preferring same-class matches.  IDs persist
while an object keeps overlapping its previous box; a track that goes
unmatched for more than ``max_age_frames`` updates is closed (an "exit").
Occlusion / crossing objects can swap IDs -- that is a known limitation of
IoU-only tracking and is not hidden.
"""

from __future__ import annotations

from typing import Any

Detection = dict[str, Any]


def _iou(a: dict[str, float], b: dict[str, float]) -> float:
    ax2, ay2 = a["x"] + a["width"], a["y"] + a["height"]
    bx2, by2 = b["x"] + b["width"], b["y"] + b["height"]
    ix = max(0.0, min(ax2, bx2) - max(a["x"], b["x"]))
    iy = max(0.0, min(ay2, by2) - max(a["y"], b["y"]))
    intersection = ix * iy
    union = a["width"] * a["height"] + b["width"] * b["height"] - intersection
    return intersection / union if union > 0 else 0.0


class IoUTracker:
    """Assign persistent ``track_id`` values to a stream of detections."""

    def __init__(self, iou_threshold: float = 0.25, max_age_frames: int = 30) -> None:
        self.iou_threshold = float(iou_threshold)
        self.max_age_frames = int(max_age_frames)
        self._tracks: dict[int, dict[str, Any]] = {}
        self._histories: dict[int, list[tuple[float, float, float]]] = {}
        self._zone_presence: dict[int, dict[str, dict[str, float]]] = {}
        self._next_id = 1
        self._entries = 0
        self._exits = 0

    @property
    def stats(self) -> dict[str, int]:
        """``{unique_count, entries, exits, active}`` for the stream so far."""
        return {
            "unique_count": self._entries,
            "entries": self._entries,
            "exits": self._exits,
            "active": len(self._tracks),
        }

    def update(
        self,
        detections: list[Detection],
        timestamp: float = 0.0,
        frame_height: float | None = None,
        calibration_distance_meters: float = 25.0,
        calibration_gap_frac: float = 0.30,
    ) -> list[Detection]:
        """Return copies of ``detections`` with ``track_id`` filled in.

        When ``frame_height`` is given, each detection also gets
        ``speed_kmh``: an ESTIMATE from centre displacement over the recent
        window, calibrated by assuming ``calibration_distance_meters`` spans
        ``calibration_gap_frac`` of the frame height (the guest-mode counting
        lines default). It is not enforcement-grade.
        """
        # Candidate (same_class, iou, track_id, detection_index) pairs, best first.
        candidates: list[tuple[int, float, int, int]] = []
        for track_id, track in self._tracks.items():
            for idx, det in enumerate(detections):
                iou = _iou(track["bbox"], det["bbox"])
                if iou >= self.iou_threshold:
                    same_class = 1 if track["class"] == det["class"] else 0
                    candidates.append((same_class, iou, track_id, idx))
        candidates.sort(reverse=True)

        assigned_tracks: set[int] = set()
        assigned_dets: dict[int, int] = {}
        for _same, _score, track_id, idx in candidates:
            if track_id in assigned_tracks or idx in assigned_dets:
                continue
            assigned_tracks.add(track_id)
            assigned_dets[idx] = track_id

        result: list[Detection] = []
        for idx, det in enumerate(detections):
            track_id = assigned_dets.get(idx)
            if track_id is None:
                track_id = self._next_id
                self._next_id += 1
                self._entries += 1
                self._histories[track_id] = []
            bbox = dict(det["bbox"])
            self._tracks[track_id] = {
                "bbox": bbox,
                "class": det["class"],
                "misses": 0,
                "last_timestamp": float(timestamp),
            }
            cx = bbox["x"] + bbox["width"] / 2.0
            cy = bbox["y"] + bbox["height"] / 2.0
            self._histories[track_id].append((float(timestamp), cx, cy))
            tracked = dict(det)
            tracked["bbox"] = bbox
            tracked["track_id"] = track_id
            tracked["speed_kmh"] = self._estimate_speed_kmh(
                track_id, frame_height, calibration_distance_meters, calibration_gap_frac
            )
            tracked["speed_is_estimate"] = True
            result.append(tracked)

        # Age unmatched tracks; close those missing too long.  Tracks seen in
        # this update (matched or newly created) are not aged.
        seen_ids = {det["track_id"] for det in result}
        for track_id in list(self._tracks):
            if track_id in seen_ids:
                continue
            self._tracks[track_id]["misses"] += 1
            if self._tracks[track_id]["misses"] > self.max_age_frames:
                del self._tracks[track_id]
                self._exits += 1
        return result

    def _estimate_speed_kmh(
        self,
        track_id: int,
        frame_height: float | None,
        distance_meters: float,
        gap_frac: float,
        window_seconds: float = 1.2,
    ) -> float | None:
        history = self._histories.get(track_id) or []
        if len(history) < 2 or not frame_height or distance_meters <= 0 or gap_frac <= 0:
            return None
        px_per_meter = (gap_frac * frame_height) / distance_meters
        if px_per_meter <= 0:
            return None
        latest_t = history[-1][0]
        pts = [p for p in history if p[0] >= latest_t - window_seconds]
        if len(pts) < 2 or pts[-1][0] - pts[0][0] < 0.15:
            return None
        # Least-squares slope of centre position vs time, per axis.
        n = len(pts)
        mean_t = sum(p[0] for p in pts) / n
        den = sum((p[0] - mean_t) ** 2 for p in pts)
        if den <= 0:
            return None
        slopes = []
        for axis in (1, 2):
            mean_v = sum(p[axis] for p in pts) / n
            slopes.append(sum((p[0] - mean_t) * (p[axis] - mean_v) for p in pts) / den)
        px_per_second = (slopes[0] ** 2 + slopes[1] ** 2) ** 0.5
        kmh = (px_per_second / px_per_meter) * 3.6
        return round(kmh, 1) if kmh <= 250 else None

    def direction_for(self, track_id: int) -> str | None:
        """Dominant movement direction: left/right/up/down/stationary/None."""
        history = self._histories.get(track_id)
        if not history or len(history) < 2:
            return None
        _, x0, y0 = history[0]
        _, x1, y1 = history[-1]
        dx, dy = x1 - x0, y1 - y0
        if abs(dx) < 5 and abs(dy) < 5:
            return "stationary"
        if abs(dx) >= abs(dy):
            return "right" if dx > 0 else "left"
        return "down" if dy > 0 else "up"

    def record_zone_presence(self, track_id: int, zone_id: str, timestamp: float) -> float:
        """Record that a track is inside a zone; returns total seconds there.

        Consecutive records <= 2s apart accumulate; a larger gap starts a new
        visit but keeps the cumulative total.
        """
        zones = self._zone_presence.setdefault(track_id, {})
        record = zones.get(zone_id)
        ts = float(timestamp)
        if record is None:
            zones[zone_id] = {"first": ts, "last": ts, "total": 0.0}
        else:
            gap = ts - record["last"]
            if 0 <= gap <= 2.0:
                record["total"] += gap
            record["last"] = ts
        return zones[zone_id]["total"]

    def time_in_zone(self, track_id: int, zone_id: str) -> float:
        """Cumulative seconds a track has spent in a zone (0 if never)."""
        record = self._zone_presence.get(track_id, {}).get(zone_id)
        return float(record["total"]) if record else 0.0

    def reset(self) -> None:
        """Forget all tracks and counters."""
        self.__init__(self.iou_threshold, self.max_age_frames)
