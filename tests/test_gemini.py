"""Gemini insights layer tests — fully mocked, no real key, no network."""
import json
import sys
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "apps" / "api"))

from app.services.gemini import GeminiInsights, fallback_insights, sample_keyframes  # noqa: E402

SUMMARY = {
    "total_frames_processed": 80, "duration_seconds": 8.0, "detection_count": 230,
    "unique_objects": 14, "counts_by_class": {"car": 85, "person": 28, "truck": 16},
    "peak_vehicles": 9, "peak_people": 4, "avg_confidence": 0.81,
    "alerts": [{"type": "HIGH_TRAFFIC", "severity": "HIGH", "message": "busy"}],
    "density_timeline": [{"level": "HIGH"}],
    "cleanliness": {"avg_score": 78, "status": "Mostly Clean"},
    "model": {"name": "opencv-motion", "mode": "live"},
}

GEMINI_JSON = {
    "scene_summary": "A busy junction with steady vehicle flow and pedestrians crossing.",
    "cleanliness_score": 82, "cleanliness_status": "Mostly Clean",
    "litter_observations": "Minor litter near the curb.",
    "safety_observations": "Pedestrians use the crossing.",
    "recommendations": ["Review peak signal timing", "Schedule curb cleaning"],
}


def _transport(handler):
    return httpx.MockTransport(handler)


def _ok_handler(request: httpx.Request) -> httpx.Response:
    assert request.headers.get("x-goog-api-key") == "test-key-not-real"
    body = json.loads(request.content)
    parts = body["contents"][0]["parts"]
    assert any("inline_data" in p for p in parts)  # keyframes were attached
    return httpx.Response(200, json={
        "candidates": [{"content": {"parts": [{"text": json.dumps(GEMINI_JSON)}]}}]})


def test_no_key_falls_back_without_network():
    svc = GeminiInsights(api_key="")
    assert svc.configured is False
    assert svc.status["status"] == "Not configured"
    out = svc.scene_insights(SUMMARY, "traffic", keyframes=[b"\xff\xd8fake"])
    assert out["source"] == "fallback"
    assert out["is_estimate"] is True
    assert "14 unique objects" in out["scene_summary"]
    ask = svc.ask("How busy was it?", SUMMARY)
    assert ask["source"] == "fallback"
    assert "GEMINI_API_KEY" in ask["answer"]


def test_gemini_insights_with_mocked_transport():
    svc = GeminiInsights(api_key="test-key-not-real", model="gemini-3.1-flash-lite",
                         transport=_transport(_ok_handler))
    assert svc.status == {"configured": True, "status": "Connected",
                          "model": "gemini-3.1-flash-lite",
                          "note": svc.status["note"]}
    assert "test-key" not in json.dumps(svc.status)
    out = svc.scene_insights(SUMMARY, "traffic", keyframes=[b"\xff\xd8\xff\xe0jpeg"])
    assert out["source"] == "gemini"
    assert out["model"] == "gemini-3.1-flash-lite"
    assert out["cleanliness"]["score"] == 82
    assert out["cleanliness"]["is_estimate"] is True
    assert out["keyframes_used"] == 1
    assert len(out["recommendations"]) == 2


def test_model_fallback_chain_on_404_and_503():
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        model = request.url.path.split("/models/")[1].split(":")[0]
        seen.append(model)
        if model == "gemini-3.1-flash-lite":
            return httpx.Response(404, json={"error": {"message": "not found"}})
        if model == "gemini-flash-lite-latest":
            return httpx.Response(503, json={"error": {"message": "overloaded"}})
        return httpx.Response(200, json={
            "candidates": [{"content": {"parts": [{"text": json.dumps(GEMINI_JSON)}]}}]})

    svc = GeminiInsights(api_key="test-key-not-real", transport=_transport(handler))
    out = svc.scene_insights(SUMMARY, "traffic", keyframes=[])
    assert out["source"] == "gemini"
    assert out["model"] == "gemini-flash-latest"
    assert seen == ["gemini-3.1-flash-lite", "gemini-flash-lite-latest",
                    "gemini-flash-latest"]


def test_gemini_failure_falls_back():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"error": {"message": "rate limited"}})

    svc = GeminiInsights(api_key="test-key-not-real", transport=_transport(handler))
    out = svc.scene_insights(SUMMARY, "traffic", keyframes=[])
    assert out["source"] == "fallback"
    assert "429" in out["fallback_reason"]


def test_ask_with_mocked_transport():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [
            {"text": "Peak vehicles reached 9 and one HIGH_TRAFFIC alert fired."}]}}]})

    svc = GeminiInsights(api_key="test-key-not-real", transport=_transport(handler))
    out = svc.ask("How busy was it?", SUMMARY, SUMMARY["alerts"])
    assert out["source"] == "gemini"
    assert "Peak vehicles" in out["answer"]


def test_fallback_insights_shape():
    out = fallback_insights(SUMMARY)
    assert out["source"] == "fallback"
    assert out["cleanliness"]["score"] == 78
    assert out["recommendations"]


def test_sample_keyframes_from_sample_video():
    video = Path(__file__).resolve().parents[1] / "data" / "sample-traffic.mp4"
    if not video.is_file():
        pytest.skip("sample video not generated")
    frames = sample_keyframes(video, count=4)
    assert 1 <= len(frames) <= 4
    assert all(f[:2] == b"\xff\xd8" for f in frames)  # JPEG magic


def test_insights_and_ask_endpoints_no_key(tmp_path):
    """End-to-end: analysis completes with fallback insights when no key set."""
    from fastapi.testclient import TestClient

    from app.main import create_app

    app = create_app({
        "database_url": f"sqlite:///{tmp_path}/test.db",
        "upload_dir": str(tmp_path / "uploads"),
        "secret_key": "test-secret-key-at-least-32-characters-long",
        "gemini_api_key": "",
    })

    class FakePipeline:
        def process_synthetic(self, duration_seconds=10, fps=10, on_event=None,
                              should_cancel=None):
            summary = dict(SUMMARY)
            if on_event:
                on_event({"type": "analysis.completed", "summary": summary})
            return summary

    app.state.pipeline_factory = lambda config: FakePipeline()
    with TestClient(app) as client:
        health = client.get("/health").json()
        assert health["gemini"]["status"] == "Not configured"
        assert "gemini_api_key" not in json.dumps(health)
        r = client.post("/api/v1/auth/register", json={
            "email": "gemini@example.com", "password": "password123", "name": "G"})
        headers = {"Authorization": f"Bearer {r.json()['access_token']}"}
        r = client.post("/api/v1/analyses", headers=headers, json={
            "name": "demo", "mode": "traffic", "source_type": "demo",
            "model": "demo", "ai_insights_enabled": True})
        aid = r.json()["id"]
        assert r.json()["ai_insights_enabled"] is True
        client.post(f"/api/v1/analyses/{aid}/start", headers=headers)
        for _ in range(50):
            a = client.get(f"/api/v1/analyses/{aid}", headers=headers).json()
            if a["status"] in ("COMPLETED", "FAILED"):
                break
        assert a["status"] == "COMPLETED"
        # Auto-generated fallback insights are stored in the summary.
        assert a["summary"]["ai_insights"]["source"] == "fallback"
        r = client.post(f"/api/v1/analyses/{aid}/insights", headers=headers)
        assert r.status_code == 200 and r.json()["source"] == "fallback"
        r = client.post(f"/api/v1/analyses/{aid}/ask", headers=headers,
                        json={"question": "How many vehicles were seen?"})
        assert r.status_code == 200 and r.json()["source"] == "fallback"
