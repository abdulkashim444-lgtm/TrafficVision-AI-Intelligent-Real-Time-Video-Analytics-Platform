"""Tests for the TrafficVision AI/CV package (ai/)."""

from __future__ import annotations

import numpy as np
import pytest

import ai
from ai import (
    AlertEngine,
    DemoDetectionModel,
    FaceDetector,
    IoUTracker,
    OpenCVMotionDetectionModel,
    PipelineConfig,
    VideoPipeline,
    YOLODetectionModel,
    blur_faces,
    count_in_zone,
    crossing_direction,
    estimate_cleanliness,
    get_detection_model,
    line_crossing,
    model_status,
    point_in_polygon,
    point_in_rect,
    traffic_density,
    zone_contains_point,
)

ZONE = {
    "id": "z1",
    "name": "Restricted",
    "type": "rectangle",
    "points": [{"x": 0.0, "y": 0.0}, {"x": 0.5, "y": 0.5}],
    "color": "#ff0000",
    "rules": {"person_detected": True},
}


def assert_detection_schema(det: dict) -> None:
    # speed_* fields are added by the tracker; raw model output lacks them.
    assert {"class", "confidence", "bbox", "track_id", "timestamp", "frame_index"} <= set(det)
    assert set(det) <= {"class", "confidence", "bbox", "track_id", "timestamp", "frame_index",
                        "speed_kmh", "speed_is_estimate"}
    if "speed_kmh" in det:
        assert det["speed_kmh"] is None or isinstance(det["speed_kmh"], float)
        assert det["speed_is_estimate"] is True
    assert isinstance(det["class"], str) and det["class"]
    assert 0.0 <= det["confidence"] <= 1.0
    assert set(det["bbox"]) == {"x", "y", "width", "height"}
    assert all(isinstance(v, float) for v in det["bbox"].values())
    assert det["bbox"]["width"] > 0 and det["bbox"]["height"] > 0
    assert det["track_id"] is None or isinstance(det["track_id"], int)
    assert isinstance(det["timestamp"], float)
    assert isinstance(det["frame_index"], int)


def make_det(cls="car", x=0.0, y=0.0, w=100.0, h=60.0, conf=0.9, ts=0.0, idx=0):
    return {
        "class": cls,
        "confidence": conf,
        "bbox": {"x": float(x), "y": float(y), "width": float(w), "height": float(h)},
        "track_id": None,
        "timestamp": float(ts),
        "frame_index": int(idx),
    }


# --- detection models -------------------------------------------------------

def test_demo_model_schema_determinism_and_motion():
    model = DemoDetectionModel(seed=42)
    assert model.name == "demo" and model.mode == "demo"
    first = model.predict(None, timestamp=0.0, frame_index=0)  # frame=None, 1280x720 default
    again = DemoDetectionModel(seed=42).predict(None, timestamp=0.0, frame_index=0)
    assert first == again  # deterministic
    assert first, "demo model should produce objects"
    for det in first:
        assert_detection_schema(det)
        assert det["bbox"]["x"] + det["bbox"]["width"] <= 1280 + 1
    later = model.predict(None, timestamp=2.0, frame_index=20)
    assert any(a["bbox"]["x"] != b["bbox"]["x"] for a, b in zip(first, later, strict=False))
    classes = {d["class"] for d in first}
    assert {"car", "person"} <= classes


def test_demo_model_uses_frame_shape():
    frame = np.zeros((360, 640, 3), dtype=np.uint8)
    dets = DemoDetectionModel().predict(frame, timestamp=1.0, frame_index=10)
    assert dets and all(d["bbox"]["x"] < 640 and d["bbox"]["y"] < 360 for d in dets)


def test_opencv_motion_detects_moving_rectangle():
    model = OpenCVMotionDetectionModel(min_area=500)
    assert model.name == "opencv-motion" and model.mode == "live"
    background = np.full((360, 640, 3), 60, dtype=np.uint8)
    for i in range(20):  # warm up background model on static scene
        model.predict(background.copy(), timestamp=i / 10, frame_index=i)
    found = []
    for i in range(20, 45):
        frame = background.copy()
        x = 40 + (i - 20) * 12
        frame[150:210, x : x + 120] = (30, 30, 220)  # moving "vehicle" blob
        found = model.predict(frame, timestamp=i / 10, frame_index=i)
        if found:
            break
    assert found, "MOG2 motion model should detect the moving rectangle"
    for det in found:
        assert_detection_schema(det)
        assert det["class"] in {"car", "truck", "motorcycle", "person", "vehicle"}
    assert model.predict(None) == []


def test_yolo_unavailable_raises_and_reports():
    ok, reason = YOLODetectionModel.is_available(None)
    assert ok is False and reason
    ok, reason = YOLODetectionModel.is_available("/nonexistent/weights.pt")
    assert ok is False and "not found" in reason
    with pytest.raises(RuntimeError):
        YOLODetectionModel("/nonexistent/weights.pt")
    with pytest.raises(RuntimeError):
        get_detection_model("yolo", model_path=None)


def test_factory_and_model_status():
    assert isinstance(get_detection_model("demo"), DemoDetectionModel)
    assert isinstance(get_detection_model("opencv-motion"), OpenCVMotionDetectionModel)
    with pytest.raises(ValueError):
        get_detection_model("not-a-model")
    status = model_status()
    assert status["demo"]["available"] is True and status["demo"]["mode"] == "demo"
    assert status["opencv-motion"]["available"] is True
    assert status["yolo"]["available"] is False  # no weights supplied


# --- tracking ---------------------------------------------------------------

def test_tracker_id_persistence_unique_and_direction():
    tracker = IoUTracker(iou_threshold=0.25, max_age_frames=3)
    ids = []
    for i in range(6):
        out = tracker.update([make_det(x=i * 15, ts=i / 10, idx=i)], timestamp=i / 10)
        ids.append(out[0]["track_id"])
    assert len(set(ids)) == 1, "moving box should keep one track_id"
    assert tracker.stats["unique_count"] == 1
    assert tracker.stats["active"] == 1
    assert tracker.direction_for(ids[0]) == "right"

    # A far-away second object gets a new ID.
    out = tracker.update(
        [make_det(x=75, ts=0.6), make_det(x=500, y=300, ts=0.6)], timestamp=0.6
    )
    assert out[0]["track_id"] == ids[0]
    assert out[1]["track_id"] != ids[0]
    assert tracker.stats["unique_count"] == 2

    # Empty updates age tracks out (exits).
    for i in range(10):
        tracker.update([], timestamp=1.0 + i / 10)
    assert tracker.stats["active"] == 0
    assert tracker.stats["exits"] == 2
    assert tracker.direction_for(9999) is None


def test_tracker_zone_presence_time():
    tracker = IoUTracker()
    out = tracker.update([make_det()], timestamp=0.0)
    tid = out[0]["track_id"]
    tracker.record_zone_presence(tid, "z1", 0.0)
    tracker.record_zone_presence(tid, "z1", 1.0)
    total = tracker.record_zone_presence(tid, "z1", 2.0)
    assert total == pytest.approx(2.0)
    assert tracker.time_in_zone(tid, "z1") == pytest.approx(2.0)
    assert tracker.time_in_zone(tid, "other") == 0.0


# --- zones ------------------------------------------------------------------

def test_zone_geometry():
    square = [{"x": 0.1, "y": 0.1}, {"x": 0.9, "y": 0.1}, {"x": 0.9, "y": 0.9}, {"x": 0.1, "y": 0.9}]
    assert point_in_polygon({"x": 0.5, "y": 0.5}, square)
    assert not point_in_polygon({"x": 0.05, "y": 0.5}, square)
    assert point_in_rect((0.25, 0.25), ZONE["points"])
    assert not point_in_rect((0.75, 0.25), ZONE["points"])
    assert zone_contains_point(ZONE, {"x": 0.25, "y": 0.25})
    poly_zone = {"id": "p", "name": "P", "type": "polygon", "points": square, "color": "#0f0", "rules": {}}
    assert zone_contains_point(poly_zone, {"x": 0.5, "y": 0.5})

    dets = [make_det(x=100, y=100), make_det(cls="person", x=900, y=500, w=40, h=100)]
    assert count_in_zone(dets, ZONE, 1280, 720) == 1
    assert count_in_zone(dets, ZONE, 1280, 720, classes=["person"]) == 0


def test_line_crossing_and_direction():
    line = [{"x": 0.5, "y": 0.0}, {"x": 0.5, "y": 1.0}]  # vertical, top->bottom
    assert line_crossing({"x": 0.4, "y": 0.5}, {"x": 0.6, "y": 0.5}, line)
    assert not line_crossing({"x": 0.4, "y": 0.5}, {"x": 0.45, "y": 0.5}, line)
    assert not line_crossing({"x": 0.4, "y": 1.5}, {"x": 0.6, "y": 1.5}, line)  # beyond segment
    forward = crossing_direction({"x": 0.4, "y": 0.5}, {"x": 0.6, "y": 0.5}, line)
    reverse = crossing_direction({"x": 0.6, "y": 0.5}, {"x": 0.4, "y": 0.5}, line)
    assert {forward, reverse} == {"forward", "reverse"}
    assert crossing_direction({"x": 0.4, "y": 0.5}, {"x": 0.45, "y": 0.5}, line) is None


# --- analytics --------------------------------------------------------------

def test_density_levels_monotonic():
    scores = [traffic_density(n)["score"] for n in (0, 5, 10, 20, 40, 80)]
    assert scores == sorted(scores)
    assert traffic_density(0)["level"] == "LOW"
    assert traffic_density(80, occupied_ratio=0.9, flow_per_min=60)["level"] == "SEVERE"
    result = traffic_density(20, occupied_ratio=0.3, flow_per_min=10)
    assert result["is_estimate"] is True
    assert 0 <= result["score"] <= 100
    assert result["factors"]["vehicle_count"] == 20
    # Occupancy/flow also raise the score monotonically.
    assert traffic_density(10, occupied_ratio=0.8)["score"] > traffic_density(10)["score"]


def test_cleanliness_clean_vs_noisy_and_none():
    clean = np.full((360, 640, 3), 70, dtype=np.uint8)
    rng = np.random.default_rng(0)
    noisy = rng.integers(0, 256, size=(360, 640, 3), dtype=np.uint8)
    clean_result = estimate_cleanliness(clean)
    noisy_result = estimate_cleanliness(noisy)
    assert clean_result["score"] > noisy_result["score"]
    assert clean_result["status"] in {"Clean", "Mostly Clean"}
    assert noisy_result["status"] in {"Moderate", "Litter detected"}
    assert clean_result["is_estimate"] is True and clean_result["note"]
    assert 0.0 <= clean_result["area_coverage"] <= 1.0

    unavailable = estimate_cleanliness(None)
    assert unavailable["score"] is None
    assert unavailable["is_estimate"] is True
    assert "unavailable" in unavailable["note"].lower()

    zoned = estimate_cleanliness(noisy, zone=ZONE)
    assert zoned["score"] is not None


# --- alerts -----------------------------------------------------------------

def test_alert_restricted_zone_and_cooldown():
    engine = AlertEngine(zones=[ZONE], cooldown_seconds=10)
    person_inside = make_det(cls="person", x=100, y=100, w=40, h=100)
    alerts = engine.evaluate([person_inside], {}, timestamp=0.0, frame_w=1280, frame_h=720)
    assert len(alerts) == 1
    alert = alerts[0]
    assert alert["type"] == "RESTRICTED_ZONE_ENTRY"
    assert alert["severity"] in {"HIGH", "CRITICAL"}
    assert alert["zone"] == "z1" and alert["detected"] == 1 and alert["threshold"] == 0
    assert alert["reason"] and alert["confidence"] == pytest.approx(0.9)

    # Cooldown: same (type, zone) suppressed, then allowed after cooldown.
    assert engine.evaluate([person_inside], {}, timestamp=5.0, frame_w=1280, frame_h=720) == []
    assert len(engine.evaluate([person_inside], {}, timestamp=11.0, frame_w=1280, frame_h=720)) == 1

    person_outside = make_det(cls="person", x=1000, y=500, w=40, h=100)
    assert AlertEngine(zones=[ZONE]).evaluate(
        [person_outside], {}, timestamp=0.0, frame_w=1280, frame_h=720
    ) == []


def test_alert_vehicle_and_person_thresholds_and_zone_rule():
    engine = AlertEngine(vehicle_threshold=3, person_threshold=2, cooldown_seconds=0)
    dets = [make_det(x=i * 150) for i in range(4)] + [
        make_det(cls="person", x=i * 100, y=400, w=40, h=100) for i in range(2)
    ]
    types = {a["type"] for a in engine.evaluate(dets, {}, timestamp=0.0, frame_w=1280, frame_h=720)}
    assert types == {"HIGH_TRAFFIC", "HIGH_PEDESTRIAN_DENSITY"}

    zone = dict(ZONE, id="z2", name="Queue", rules={"vehicle_count_gt": 1})
    engine = AlertEngine(zones=[zone], vehicle_threshold=100, cooldown_seconds=0)
    dets = [make_det(x=50, y=50), make_det(x=250, y=50)]
    alerts = engine.evaluate(dets, {}, timestamp=0.0, frame_w=1280, frame_h=720)
    assert len(alerts) == 1
    assert alerts[0]["type"] == "ZONE_RULE_TRIGGERED"
    assert alerts[0]["detected"] == 2 and alerts[0]["threshold"] == 1
    # Not triggered at exactly the threshold (rule is strictly greater).
    assert engine.evaluate(dets[:1], {}, timestamp=1.0, frame_w=1280, frame_h=720) == []


# --- privacy ----------------------------------------------------------------

def test_face_blur_changes_pixels_and_detector_graceful():
    rng = np.random.default_rng(1)
    frame = rng.integers(0, 256, size=(200, 300, 3), dtype=np.uint8)
    box = {"x": 50.0, "y": 40.0, "width": 100.0, "height": 100.0}
    blurred = blur_faces(frame, [box])
    assert blurred is not frame
    assert not np.array_equal(blurred[40:140, 50:150], frame[40:140, 50:150])
    assert np.array_equal(blurred[0:30, 0:30], frame[0:30, 0:30])  # outside untouched
    assert np.array_equal(blur_faces(frame, []), frame)

    detector = FaceDetector()
    assert isinstance(detector.available, bool)  # depends on OpenCV build
    faces = detector.detect(frame)
    assert isinstance(faces, list)
    if not detector.available:
        assert faces == []
    assert detector.detect(None) == []


# --- pipeline ---------------------------------------------------------------

def test_pipeline_synthetic_events_and_summary():
    events: list[dict] = []
    pipeline = VideoPipeline(PipelineConfig(model_name="demo", zones=[ZONE]))
    summary = pipeline.process_synthetic(duration_seconds=2, fps=10, on_event=events.append)

    types = [e["type"] for e in events]
    assert types[0] == "analysis.started"
    assert types[-1] == "analysis.completed"
    assert types.count("analysis.frame") == 20
    frame_event = next(e for e in events if e["type"] == "analysis.frame")
    assert frame_event["frame_width"] == 640 and frame_event["frame_height"] == 360
    assert frame_event["detections"]
    for det in frame_event["detections"]:
        assert_detection_schema(det)
        assert det["track_id"] is not None
    metrics = frame_event["metrics"]
    for key in ("fps", "latency_ms", "objects", "people", "vehicles",
                "density", "avg_confidence", "cleanliness"):
        assert key in metrics
    assert metrics["density"]["is_estimate"] is True

    assert summary["total_frames_processed"] == 20
    assert summary["detection_count"] > 0
    assert summary["unique_objects"] >= 1
    assert summary["counts_by_class"].get("car", 0) > 0
    assert 0 < summary["avg_confidence"] <= 1
    assert summary["peak_vehicles"] >= 1 and summary["peak_people"] >= 1
    assert summary["model"] == {"name": "demo", "mode": "demo"}
    assert summary["density_timeline"]
    assert summary["cleanliness"]["score"] is not None
    assert events[-1]["summary"] is summary


def test_pipeline_synthetic_opencv_and_cancellation():
    pipeline = VideoPipeline(PipelineConfig(model_name="opencv-motion"))
    summary = pipeline.process_synthetic(duration_seconds=2, fps=10)
    assert summary["total_frames_processed"] == 20
    assert summary["model"] == {"name": "opencv-motion", "mode": "live"}

    pipeline = VideoPipeline(PipelineConfig(model_name="demo"))
    summary = pipeline.process_synthetic(
        duration_seconds=5, fps=10, should_cancel=lambda: True
    )
    assert summary["cancelled"] is True
    assert summary["total_frames_processed"] == 0


def test_pipeline_process_video_and_unreadable(tmp_path):
    import cv2

    path = tmp_path / "tiny.mp4"
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), 10, (320, 240))
    assert writer.isOpened()
    for i in range(30):
        frame = np.full((240, 320, 3), 60, dtype=np.uint8)
        x = 10 + i * 6
        frame[100:150, x : x + 90] = (30, 30, 220)
        writer.write(frame)
    writer.release()

    events: list[dict] = []
    pipeline = VideoPipeline(PipelineConfig(model_name="opencv-motion", inference_fps=10))
    summary = pipeline.process_video(str(path), on_event=events.append)
    assert summary["total_frames_processed"] == 30
    assert summary["duration_seconds"] == pytest.approx(2.9, abs=0.2)
    assert events[0]["type"] == "analysis.started"
    assert events[-1]["type"] == "analysis.completed"

    with pytest.raises(ValueError):
        pipeline.process_video(str(tmp_path / "missing.mp4"))


def test_package_exports_and_version():
    assert ai.__version__
    for name in ("VideoPipeline", "PipelineConfig", "get_detection_model", "model_status",
                 "IoUTracker", "AlertEngine", "FaceDetector", "blur_faces",
                 "traffic_density", "estimate_cleanliness"):
        assert hasattr(ai, name), name
