"""Explainable alert rules with per-(type, zone) cooldown de-duplication.

Alert dict contract::

    {"type": str, "severity": "INFO|LOW|MEDIUM|HIGH|CRITICAL",
     "timestamp": float, "zone": str | None, "message": str, "reason": str,
     "detected": number | None, "threshold": number | None,
     "confidence": float | None}

Every alert states what was detected, the threshold it crossed and why, so
a UI can explain it instead of showing a bare alarm.
"""

from __future__ import annotations

from typing import Any

from ..zones.geometry import count_in_zone, detections_in_zone

VEHICLE_CLASSES = ("car", "truck", "bus", "motorcycle", "bicycle", "vehicle")
Alert = dict[str, Any]
Zone = dict[str, Any]
Detection = dict[str, Any]


def _avg_confidence(detections: list[Detection]) -> float | None:
    if not detections:
        return None
    return round(sum(float(d["confidence"]) for d in detections) / len(detections), 4)


def _severity_for_ratio(ratio: float) -> str:
    if ratio >= 1.5:
        return "CRITICAL"
    if ratio >= 1.0:
        return "HIGH"
    return "MEDIUM"


class AlertEngine:
    """Evaluate threshold and zone rules against one frame's detections."""

    def __init__(
        self,
        zones: list[Zone] | None = None,
        vehicle_threshold: float = 50,
        person_threshold: float = 30,
        cooldown_seconds: float = 10,
    ) -> None:
        self.zones = list(zones or [])
        self.vehicle_threshold = vehicle_threshold
        self.person_threshold = person_threshold
        self.cooldown_seconds = float(cooldown_seconds)
        self._last_emitted: dict[tuple[str, str | None], float] = {}

    def _emit(self, alert: Alert, out: list[Alert]) -> None:
        key = (alert["type"], alert["zone"])
        last = self._last_emitted.get(key)
        ts = float(alert["timestamp"])
        if last is not None and 0 <= ts - last < self.cooldown_seconds:
            return  # still cooling down for this (type, zone)
        self._last_emitted[key] = ts
        out.append(alert)

    def evaluate(
        self,
        detections: list[Detection],
        metrics: dict[str, Any] | None = None,
        timestamp: float = 0.0,
        frame_w: float = 1280,
        frame_h: float = 720,
    ) -> list[Alert]:
        """Return alerts triggered by this frame (cooldown-filtered)."""
        metrics = metrics or {}
        vehicles = [d for d in detections if d["class"] in VEHICLE_CLASSES]
        people = [d for d in detections if d["class"] == "person"]
        vehicle_count = metrics.get("vehicles", len(vehicles))
        person_count = metrics.get("people", len(people))
        alerts: list[Alert] = []

        if vehicle_count >= self.vehicle_threshold:
            ratio = vehicle_count / self.vehicle_threshold if self.vehicle_threshold else 1.0
            self._emit(
                {
                    "type": "HIGH_TRAFFIC",
                    "severity": _severity_for_ratio(ratio),
                    "timestamp": float(timestamp),
                    "zone": None,
                    "message": f"High traffic: {vehicle_count} vehicles detected",
                    "reason": (
                        f"Vehicle count {vehicle_count} reached the configured "
                        f"threshold of {self.vehicle_threshold}."
                    ),
                    "detected": vehicle_count,
                    "threshold": self.vehicle_threshold,
                    "confidence": _avg_confidence(vehicles),
                },
                alerts,
            )

        if person_count >= self.person_threshold:
            ratio = person_count / self.person_threshold if self.person_threshold else 1.0
            self._emit(
                {
                    "type": "HIGH_PEDESTRIAN_DENSITY",
                    "severity": _severity_for_ratio(ratio),
                    "timestamp": float(timestamp),
                    "zone": None,
                    "message": f"High pedestrian density: {person_count} people detected",
                    "reason": (
                        f"Person count {person_count} reached the configured "
                        f"threshold of {self.person_threshold}."
                    ),
                    "detected": person_count,
                    "threshold": self.person_threshold,
                    "confidence": _avg_confidence(people),
                },
                alerts,
            )

        for zone in self.zones:
            rules = zone.get("rules") or {}
            zone_id = zone.get("id")
            zone_name = zone.get("name") or zone_id

            if rules.get("person_detected") or rules.get("alert_on_entry"):
                inside = detections_in_zone(people, zone, frame_w, frame_h)
                if inside:
                    self._emit(
                        {
                            "type": "RESTRICTED_ZONE_ENTRY",
                            "severity": "CRITICAL",
                            "timestamp": float(timestamp),
                            "zone": zone_id,
                            "message": f"Person detected in restricted zone '{zone_name}'",
                            "reason": (
                                f"{len(inside)} person detection(s) inside zone "
                                f"'{zone_name}', whose rules forbid person entry "
                                f"(person_detected/alert_on_entry)."
                            ),
                            "detected": len(inside),
                            "threshold": 0,
                            "confidence": _avg_confidence(inside),
                        },
                        alerts,
                    )

            if "vehicle_count_gt" in rules:
                threshold = rules["vehicle_count_gt"]
                count = count_in_zone(vehicles, zone, frame_w, frame_h)
                if count > threshold:
                    self._emit(
                        {
                            "type": "ZONE_RULE_TRIGGERED",
                            "severity": _severity_for_ratio(count / threshold if threshold else 1.0),
                            "timestamp": float(timestamp),
                            "zone": zone_id,
                            "message": (
                                f"Zone '{zone_name}' vehicle rule triggered: "
                                f"{count} vehicles"
                            ),
                            "reason": (
                                f"Vehicle count {count} in zone '{zone_name}' "
                                f"exceeded its vehicle_count_gt rule of {threshold}."
                            ),
                            "detected": count,
                            "threshold": threshold,
                            "confidence": _avg_confidence(
                                detections_in_zone(vehicles, zone, frame_w, frame_h)
                            ),
                        },
                        alerts,
                    )
        return alerts
