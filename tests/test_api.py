"""API tests: isolated app per test (temp DB + upload dir), fake pipeline."""
from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

from app.main import RateLimiter, create_app
from app.services.security_checks import is_safe_public_url

FAKE_MP4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" + b"\x00" * 64


class FakePipeline:
    """Emits the contracted event shapes and returns a summary."""

    def __init__(self, config):
        self.config = config

    def _run(self, on_event):
        on_event({"type": "analysis.started"})
        for i in range(3):
            on_event({
                "type": "analysis.frame", "frame_index": i, "timestamp": i * 0.5,
                "frame_width": 640, "frame_height": 480,
                "detections": [{
                    "class": "car", "confidence": 0.9,
                    "bbox": {"x": 10, "y": 20, "width": 100, "height": 50},
                    "track_id": 1, "timestamp": i * 0.5, "frame_index": i,
                }, {
                    "class": "person", "confidence": 0.8,
                    "bbox": {"x": 200, "y": 30, "width": 40, "height": 90},
                    "track_id": 2, "timestamp": i * 0.5, "frame_index": i,
                }],
                "faces": [],
                "metrics": {"fps": 10.0, "latency_ms": 12.0, "objects": 2, "people": 1,
                            "vehicles": 1, "density": {"level": "low", "score": 0.2},
                            "avg_confidence": 0.85, "cleanliness": 0.95},
            })
        alert = {"type": "congestion", "severity": "high", "timestamp": 1.0,
                 "zone": "Main gate", "message": "Vehicle congestion detected",
                 "reason": "density", "detected": 12, "threshold": 10, "confidence": 0.9}
        on_event({"type": "analysis.alert", "alert": alert})
        summary = {
            "total_frames_processed": 3, "duration_seconds": 1.5, "detection_count": 6,
            "unique_objects": 2, "counts_by_class": {"car": 3, "person": 3},
            "avg_confidence": 0.85, "peak_vehicles": 1, "peak_people": 1,
            "alerts": [alert], "density_timeline": [],
            "model": {"name": "demo", "mode": "synthetic"}, "cleanliness": 0.95,
        }
        on_event({"type": "analysis.completed", "summary": summary})
        return summary

    def process_synthetic(self, duration_seconds, fps, on_event, should_cancel):
        return self._run(on_event)

    def process_video(self, path, on_event, should_cancel):
        return self._run(on_event)


@pytest.fixture()
def client(tmp_path):
    app = create_app({
        "database_url": f"sqlite:///{tmp_path}/test.db",
        "upload_dir": str(tmp_path / "uploads"),
        "secret_key": "test-secret",
        "rate_limit": 10000,
        "auth_rate_limit": 10000,
    })
    app.state.pipeline_factory = lambda config: FakePipeline(config)
    with TestClient(app) as c:
        yield c


def register(client, email="asha@example.com", password="password123"):
    resp = client.post("/api/v1/auth/register",
                       json={"email": email, "password": password, "name": "Asha"})
    assert resp.status_code == 201, resp.text
    return resp.json()


def auth_headers(client, email="asha@example.com"):
    return {"Authorization": f"Bearer {register(client, email)['access_token']}"}


def wait_completed(client, headers, analysis_id, timeout=10):
    deadline = time.time() + timeout
    while time.time() < deadline:
        data = client.get(f"/api/v1/analyses/{analysis_id}", headers=headers).json()
        if data["status"] in ("COMPLETED", "FAILED", "CANCELLED"):
            return data
        time.sleep(0.05)
    raise AssertionError(f"analysis did not finish: {data}")


def test_health(client):
    resp = client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["database"] == "sqlite"
    assert body["persistence"] == "ephemeral-demo"
    assert body["queue_mode"] == "in-process"
    assert body["storage"] == "local"
    assert "ai_available" in body
    assert resp.headers["x-frame-options"] == "DENY"
    assert resp.headers["x-content-type-options"] == "nosniff"


def test_register_login_me_and_errors(client):
    data = register(client)
    headers = {"Authorization": f"Bearer {data['access_token']}"}
    me = client.get("/api/v1/auth/me", headers=headers)
    assert me.status_code == 200 and me.json()["email"] == "asha@example.com"

    dup = client.post("/api/v1/auth/register",
                      json={"email": "asha@example.com", "password": "password123"})
    assert dup.status_code == 409
    assert dup.json()["error"]["code"] == "EMAIL_EXISTS"

    wrong = client.post("/api/v1/auth/login",
                        json={"email": "asha@example.com", "password": "wrong-password"})
    assert wrong.status_code == 401
    assert set(wrong.json()["error"]) == {"code", "message", "hint"}
    assert wrong.json()["error"]["code"] == "INVALID_CREDENTIALS"

    ok = client.post("/api/v1/auth/login",
                     json={"email": "asha@example.com", "password": "password123"})
    assert ok.status_code == 200 and ok.json()["access_token"]

    no_auth = client.get("/api/v1/auth/me")
    assert no_auth.status_code == 401
    assert no_auth.json()["error"]["code"] == "UNAUTHORIZED"


def test_validation_error_format(client):
    resp = client.post("/api/v1/auth/register",
                       json={"email": "not-an-email", "password": "short"})
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "VALIDATION_ERROR"
    assert resp.json()["error"]["message"]


def test_upload_and_bad_magic(client):
    headers = auth_headers(client)
    bad = client.post("/api/v1/videos", headers=headers,
                      files={"file": ("clip.mp4", b"not a video at all........", "video/mp4")})
    assert bad.status_code == 400
    assert bad.json()["error"]["code"] == "INVALID_VIDEO"

    bad_ext = client.post("/api/v1/videos", headers=headers,
                          files={"file": ("clip.exe", FAKE_MP4, "application/octet-stream")})
    assert bad_ext.status_code == 400

    ok = client.post("/api/v1/videos", headers=headers,
                     files={"file": ("../../clip.mp4", FAKE_MP4, "video/mp4")})
    assert ok.status_code == 201, ok.text
    video = ok.json()
    assert video["filename"] == "clip.mp4"  # traversal stripped
    assert video["size_bytes"] == len(FAKE_MP4)

    listed = client.get("/api/v1/videos", headers=headers).json()
    assert listed["total"] == 1

    stream = client.get(f"/api/v1/videos/{video['id']}/stream",
                        params={"token": headers["Authorization"].split()[1]})
    assert stream.status_code == 200 and stream.content == FAKE_MP4


def test_demo_analysis_end_to_end(client):
    headers = auth_headers(client)
    upload = client.post("/api/v1/videos", headers=headers,
                         files={"file": ("clip.mp4", FAKE_MP4, "video/mp4")}).json()

    created = client.post("/api/v1/analyses", headers=headers, json={
        "name": "Demo run", "mode": "traffic", "source_type": "demo",
        "video_id": upload["id"], "model": "demo", "face_blur_enabled": True, "zones": [],
    })
    assert created.status_code == 201, created.text
    analysis_id = created.json()["id"]
    assert created.json()["status"] == "QUEUED"

    started = client.post(f"/api/v1/analyses/{analysis_id}/start", headers=headers)
    assert started.status_code == 200
    assert started.json()["status"] == "PROCESSING"

    done = wait_completed(client, headers, analysis_id)
    assert done["status"] == "COMPLETED", done
    assert done["summary"]["detection_count"] == 6
    assert done["summary"]["counts_by_class"] == {"car": 3, "person": 3}
    assert done["model_mode"] == "synthetic"

    detections = client.get(f"/api/v1/analyses/{analysis_id}/detections",
                            headers=headers).json()
    assert detections["total"] == 6
    assert detections["items"][0]["class"] == "car"

    alerts = client.get(f"/api/v1/analyses/{analysis_id}/alerts", headers=headers).json()
    assert alerts["total"] == 1  # deduped: event + summary copy
    assert alerts["items"][0]["severity"] == "high"

    metrics = client.get(f"/api/v1/analyses/{analysis_id}/metrics", headers=headers).json()
    assert metrics["total"] == 3

    for fmt, check in [("json", lambda b: b'"detection_count": 6' in b),
                       ("csv", lambda b: b"frame_index" in b and b"car" in b),
                       ("pdf", lambda b: b.startswith(b"%PDF"))]:
        report = client.get(f"/api/v1/analyses/{analysis_id}/report",
                            params={"format": fmt}, headers=headers)
        assert report.status_code == 200, report.text
        assert check(report.content), fmt

    analytics = client.get("/api/v1/analytics/summary", headers=headers).json()
    assert analytics["total_analyses"] == 1
    assert analytics["total_vehicles"] == 3
    assert analytics["total_people"] == 3
    assert analytics["total_alerts"] == 1
    assert analytics["vehicle_distribution"] == {"car": 3}
    assert analytics["avg_fps"] == 10.0

    listed = client.get("/api/v1/analyses", params={"status": "COMPLETED"},
                        headers=headers).json()
    assert listed["total"] == 1


def test_ownership_isolation(client):
    headers_a = auth_headers(client, "a@example.com")
    headers_b = auth_headers(client, "b@example.com")
    created = client.post("/api/v1/analyses", headers=headers_a,
                          json={"name": "A only", "source_type": "demo"}).json()
    resp = client.get(f"/api/v1/analyses/{created['id']}", headers=headers_b)
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "NOT_FOUND"
    assert client.get("/api/v1/analyses", headers=headers_b).json()["total"] == 0
    # B cannot attach A's video either
    video = client.post("/api/v1/videos", headers=headers_a,
                        files={"file": ("c.mp4", FAKE_MP4, "video/mp4")}).json()
    resp = client.post("/api/v1/analyses", headers=headers_b,
                       json={"source_type": "upload", "video_id": video["id"]})
    assert resp.status_code == 404


def test_camera_start_rejected(client):
    headers = auth_headers(client)
    created = client.post("/api/v1/analyses", headers=headers,
                          json={"name": "Cam", "source_type": "camera"}).json()
    resp = client.post(f"/api/v1/analyses/{created['id']}/start", headers=headers)
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "CAMERA_CLIENT_SIDE"


def test_zones_crud(client):
    headers = auth_headers(client)
    created = client.post("/api/v1/zones", headers=headers, json={
        "name": "Gate", "type": "polygon",
        "points": [{"x": 0.1, "y": 0.1}, {"x": 0.5, "y": 0.1}, {"x": 0.5, "y": 0.5}],
        "color": "#ff0000", "rules": {"max_vehicles": 5},
    })
    assert created.status_code == 201, created.text
    zone_id = created.json()["id"]
    assert client.get("/api/v1/zones", headers=headers).json()["total"] == 1
    updated = client.put(f"/api/v1/zones/{zone_id}", headers=headers, json={
        "name": "Gate 2", "type": "rectangle", "points": [], "color": "#00ff00", "rules": {}})
    assert updated.json()["name"] == "Gate 2"
    assert client.delete(f"/api/v1/zones/{zone_id}", headers=headers).status_code == 200
    assert client.get(f"/api/v1/zones/{zone_id}", headers=headers).status_code == 404


def test_api_key_flow(client):
    headers = auth_headers(client)
    created = client.post("/api/v1/api-keys", headers=headers, json={"name": "ci"})
    assert created.status_code == 201, created.text
    key = created.json()["api_key"]
    assert created.json()["prefix"] == key[:10]

    listed = client.get("/api/v1/api-keys", headers=headers).json()
    assert listed["total"] == 1
    assert "api_key" not in listed["items"][0]
    assert "key_hash" not in listed["items"][0]

    via_key = client.get("/api/v1/analyses", headers={"X-API-Key": key})
    assert via_key.status_code == 200
    made = client.post("/api/v1/analyses", headers={"X-API-Key": key},
                       json={"name": "via key", "source_type": "demo"})
    assert made.status_code == 201

    bad = client.get("/api/v1/analyses", headers={"X-API-Key": "tv_nope"})
    assert bad.status_code == 401

    key_id = listed["items"][0]["id"]
    assert client.delete(f"/api/v1/api-keys/{key_id}", headers=headers).status_code == 200
    assert client.get("/api/v1/analyses", headers={"X-API-Key": key}).status_code == 401


def test_ssrf_guard():
    public = lambda host: ["93.184.216.34"]  # noqa: E731
    assert is_safe_public_url("https://example.com/video.mp4", resolver=public)
    assert not is_safe_public_url("http://127.0.0.1/video.mp4")
    assert not is_safe_public_url("http://10.0.0.5/video.mp4")
    assert not is_safe_public_url("http://192.168.1.1/video.mp4")
    assert not is_safe_public_url("http://[::1]/video.mp4")
    assert not is_safe_public_url("http://localhost/video.mp4", resolver=public)
    assert not is_safe_public_url("file:///etc/passwd")
    assert not is_safe_public_url("ftp://example.com/video.mp4", resolver=public)
    # Hostname resolving to a private IP is blocked even if the name looks fine.
    assert not is_safe_public_url("https://sneaky.example.com/v.mp4",
                                  resolver=lambda host: ["169.254.169.254"])
    assert not is_safe_public_url("https://user:pass@example.com/v.mp4", resolver=public)


def test_from_url_rejects_unsupported(client):
    headers = auth_headers(client)
    for url in ("http://127.0.0.1/video.mp4", "file:///etc/passwd",
                "https://www.youtube.com/watch?v=abc"):
        resp = client.post("/api/v1/videos/from-url", headers=headers, json={"url": url})
        # youtube URL: either SSRF/DNS fails in sandbox or download rejects
        # non-video content -- both must surface as UNSUPPORTED_URL.
        assert resp.status_code == 400, (url, resp.text)
        assert resp.json()["error"]["code"] == "UNSUPPORTED_URL"
        assert resp.json()["error"]["message"] == (
            "This URL cannot be processed directly. "
            "Please upload the video or provide a supported video source.")


def test_rate_limiter_unit():
    limiter = RateLimiter(limit_per_minute=3, auth_limit_per_minute=2)
    assert [limiter.check("1.2.3.4", "/api/v1/analyses") for _ in range(4)] == \
        [True, True, True, False]
    assert [limiter.check("1.2.3.4", "/api/v1/auth/login") for _ in range(3)] == \
        [True, True, False]
    assert limiter.check("5.6.7.8", "/api/v1/analyses")


def test_websocket_snapshot_and_ping(client):
    data = register(client)
    headers = {"Authorization": f"Bearer {data['access_token']}"}
    created = client.post("/api/v1/analyses", headers=headers,
                          json={"name": "WS", "source_type": "demo"}).json()
    with client.websocket_connect(
            f"/ws/analyses/{created['id']}?token={data['access_token']}") as ws:
        snapshot = ws.receive_json()
        assert snapshot["type"] == "analysis.snapshot"
        assert snapshot["status"] == "QUEUED"
        ws.send_json({"type": "ping"})
        assert ws.receive_json()["type"] == "pong"
        # Live events flow to subscribers.
        client.post(f"/api/v1/analyses/{created['id']}/start", headers=headers)
        seen = set()
        for _ in range(20):
            event = ws.receive_json()
            seen.add(event["type"])
            if event["type"] == "analysis.completed":
                break
        assert "analysis.frame" in seen
        assert "analysis.completed" in seen


def test_websocket_rejects_bad_token(client):
    headers = auth_headers(client)
    created = client.post("/api/v1/analyses", headers=headers,
                          json={"source_type": "demo"}).json()
    with client.websocket_connect(f"/ws/analyses/{created['id']}?token=bad") as ws:
        message = ws.receive_json()
        assert message["type"] == "error"
        assert message["error"]["code"] == "TOKEN_INVALID"
