"""Optional Gemini vision layer — scene understanding over sampled keyframes.

Hard rules (by design):
- The API key comes ONLY from the backend environment (GEMINI_API_KEY).
  It is never sent to the frontend, logged, or stored in the database.
- Gemini is called on a few SAMPLED KEYFRAMES after local processing, never
  per frame. Real-time detection/tracking is always local OpenCV/YOLO.
- Every Gemini output is labeled an AI estimate. When the key is absent or
  the call fails / rate-limits, callers get a heuristic fallback built from
  the local analysis summary instead of an error.
"""
from __future__ import annotations

import base64
import json
import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"
# Fallback chain: configured model first, then known-good flash variants.
# (gemini-2.5-flash has 404'd for some keys; flash-latest can 503 under load.)
FALLBACK_MODELS = ["gemini-flash-lite-latest", "gemini-flash-latest", "gemini-2.5-flash"]
DEFAULT_MODEL = "gemini-3.1-flash-lite"
RETRYABLE_STATUS = {404, 429, 500, 503}


class GeminiUnavailable(RuntimeError):
    """Raised when Gemini cannot be used; callers fall back gracefully."""


def sample_keyframes(video_path: str | Path, count: int = 4, max_width: int = 640) -> list[bytes]:
    """Extract up to ``count`` evenly spaced JPEG keyframes from a video."""
    try:
        import cv2
    except ImportError:
        return []
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return []
    frames: list[bytes] = []
    try:
        total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 0
        positions = (
            [int(total * f) for f in (0.1, 0.35, 0.6, 0.85)][:count]
            if total > 0 else list(range(count))
        )
        for pos in positions:
            cap.set(cv2.CAP_PROP_POS_FRAMES, pos)
            ok, frame = cap.read()
            if not ok or frame is None:
                continue
            h, w = frame.shape[:2]
            if w > max_width:
                frame = cv2.resize(frame, (max_width, int(h * max_width / w)))
            ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 80])
            if ok:
                frames.append(buf.tobytes())
    finally:
        cap.release()
    return frames


class GeminiInsights:
    """Thin, mockable wrapper around the Gemini generateContent API."""

    def __init__(self, api_key: str = "", model: str = "", transport: Any = None,
                 timeout: float = 45.0) -> None:
        self.api_key = (api_key or "").strip()
        self.model = (model or "").strip() or DEFAULT_MODEL
        self._transport = transport  # httpx transport, injected in tests
        self.timeout = timeout

    @property
    def configured(self) -> bool:
        return bool(self.api_key)

    @property
    def status(self) -> dict:
        """Safe-to-expose status — never includes the key."""
        return {
            "configured": self.configured,
            "status": "Connected" if self.configured else "Not configured",
            "model": self.model,
            "note": ("Optional AI scene insights via sampled keyframes"
                     if self.configured else
                     "Set GEMINI_API_KEY in the backend .env to enable AI scene insights"),
        }

    def model_chain(self) -> list[str]:
        chain = [self.model] + [m for m in FALLBACK_MODELS if m != self.model]
        return chain

    def _generate(self, prompt: str, images: list[bytes] | None = None) -> tuple[str, str]:
        """Return (text, model_used). Raises GeminiUnavailable on any failure."""
        if not self.configured:
            raise GeminiUnavailable("GEMINI_API_KEY is not configured")
        import httpx

        parts: list[dict] = [{"text": prompt}]
        for img in images or []:
            parts.append({"inline_data": {
                "mime_type": "image/jpeg",
                "data": base64.b64encode(img).decode("ascii"),
            }})
        payload = {
            "contents": [{"role": "user", "parts": parts}],
            "generationConfig": {"temperature": 0.2, "maxOutputTokens": 1024},
        }
        last_error = "unknown error"
        with httpx.Client(timeout=self.timeout, transport=self._transport) as client:
            for model in self.model_chain():
                try:
                    resp = client.post(
                        f"{API_BASE}/{model}:generateContent",
                        json=payload,
                        headers={"x-goog-api-key": self.api_key,
                                 "Content-Type": "application/json"},
                    )
                except Exception as exc:  # network/timeout — try next model
                    last_error = f"{type(exc).__name__}: {exc}"
                    continue
                if resp.status_code == 200:
                    text = _extract_text(resp.json())
                    if text:
                        return text, model
                    last_error = "empty response"
                    continue
                last_error = f"HTTP {resp.status_code}"
                if resp.status_code not in RETRYABLE_STATUS:
                    break
        raise GeminiUnavailable(f"Gemini request failed ({last_error})")

    # ------------------------------------------------------------------ #
    def scene_insights(self, summary: dict, mode: str = "traffic",
                       keyframes: list[bytes] | None = None) -> dict:
        """Scene summary + cleanliness estimate + recommendations.

        Always returns a dict; ``source`` is "gemini" or "fallback".
        """
        stats = _stats_for_prompt(summary)
        prompt = (
            "You are analyzing sampled keyframes from a traffic/video monitoring "
            f"analysis (mode: {mode}). Local computer-vision statistics: "
            f"{json.dumps(stats)}. "
            "Respond with ONLY a JSON object, no markdown, with keys: "
            '"scene_summary" (2-3 sentences describing the scene and activity), '
            '"cleanliness_score" (integer 0-100, your visual estimate of how clean/'
            'litter-free the scene looks), "cleanliness_status" (one of "Clean", '
            '"Mostly Clean", "Moderate", "Litter detected"), '
            '"litter_observations" (short string), '
            '"safety_observations" (short string), '
            '"recommendations" (array of 2-4 short actionable strings). '
            "Do not identify any person. Do not invent counts that contradict the "
            "statistics. This is an estimate from sampled frames."
        )
        try:
            text, model_used = self._generate(prompt, keyframes)
            parsed = _parse_json(text)
            if not parsed or "scene_summary" not in parsed:
                raise GeminiUnavailable("Gemini returned unparseable insights")
            return {
                "source": "gemini",
                "model": model_used,
                "is_estimate": True,
                "label": "AI estimate (Gemini, sampled keyframes)",
                "scene_summary": str(parsed.get("scene_summary", "")),
                "cleanliness": {
                    "score": _clamp_score(parsed.get("cleanliness_score")),
                    "status": str(parsed.get("cleanliness_status", "Moderate")),
                    "litter_observations": str(parsed.get("litter_observations", "")),
                    "is_estimate": True,
                },
                "safety_observations": str(parsed.get("safety_observations", "")),
                "recommendations": [str(r) for r in (parsed.get("recommendations") or [])][:5],
                "keyframes_used": len(keyframes or []),
                "generated_at": datetime.now(UTC).isoformat(),
            }
        except GeminiUnavailable as exc:
            logger.info("Gemini insights fallback: %s", exc)
            return fallback_insights(summary, reason=str(exc))

    def ask(self, question: str, summary: dict, alerts: list[dict] | None = None) -> dict:
        """Natural-language Q&A grounded only in the completed analysis data."""
        stats = _stats_for_prompt(summary)
        alert_lines = [
            f"- {a.get('type')} ({a.get('severity')}): {a.get('message')}"
            for a in (alerts or [])[:10]
        ]
        prompt = (
            "Answer the user's question about a completed video analysis using ONLY "
            f"the data below. If the data cannot answer it, say so plainly.\n"
            f"Statistics: {json.dumps(stats)}\nAlerts:\n"
            + ("\n".join(alert_lines) or "- none")
            + f"\nQuestion: {question}\nAnswer in 2-4 sentences."
        )
        try:
            text, model_used = self._generate(prompt)
            return {"answer": text.strip(), "source": "gemini", "model": model_used,
                    "is_estimate": True}
        except GeminiUnavailable as exc:
            return {
                "answer": ("AI Q&A needs GEMINI_API_KEY configured on the backend "
                           f"({exc}). Local results are still available in the "
                           "summary, alerts and report."),
                "source": "fallback", "model": None, "is_estimate": True,
            }


def fallback_insights(summary: dict, reason: str = "Gemini not configured") -> dict:
    """Heuristic insights from local results — used when Gemini is unavailable."""
    counts = summary.get("counts_by_class") or {}
    vehicles = sum(counts.get(c, 0) for c in ("car", "truck", "bus", "motorcycle", "vehicle"))
    people = counts.get("person", 0)
    alerts = summary.get("alerts") or []
    cleanliness = summary.get("cleanliness") or {}
    density = _peak_density(summary)
    parts = [
        f"Local analysis processed {summary.get('total_frames_processed', 0)} frames "
        f"and tracked {summary.get('unique_objects', 0)} unique objects "
        f"({vehicles} vehicle detections, {people} person detections).",
    ]
    if density:
        parts.append(f"Peak traffic density was estimated as {density}.")
    if alerts:
        parts.append(f"{len(alerts)} alert(s) were generated; review them for details.")
    recommendations = []
    if alerts:
        recommendations.append("Review the generated alerts and zone rules.")
    if density in ("HIGH", "SEVERE"):
        recommendations.append("Consider signal-timing or lane-capacity review for peak periods.")
    recommendations.append(
        "Add GEMINI_API_KEY to the backend .env for AI scene summaries and "
        "semantic cleanliness estimates from sampled keyframes.")
    return {
        "source": "fallback",
        "model": None,
        "is_estimate": True,
        "label": "Local heuristic summary (Gemini unavailable)",
        "scene_summary": " ".join(parts),
        "cleanliness": {
            "score": cleanliness.get("avg_score") or cleanliness.get("score"),
            "status": cleanliness.get("status", "Unknown"),
            "litter_observations": "Heuristic edge/texture estimate only.",
            "is_estimate": True,
        },
        "safety_observations": "",
        "recommendations": recommendations,
        "keyframes_used": 0,
        "fallback_reason": reason,
        "generated_at": datetime.now(UTC).isoformat(),
    }


def _stats_for_prompt(summary: dict) -> dict:
    return {
        "duration_seconds": summary.get("duration_seconds"),
        "frames_processed": summary.get("total_frames_processed"),
        "detection_count": summary.get("detection_count"),
        "unique_objects": summary.get("unique_objects"),
        "counts_by_class": summary.get("counts_by_class"),
        "peak_vehicles": summary.get("peak_vehicles"),
        "peak_people": summary.get("peak_people"),
        "avg_confidence": summary.get("avg_confidence"),
        "alert_count": len(summary.get("alerts") or []),
        "model": summary.get("model"),
    }


def _peak_density(summary: dict) -> str | None:
    order = {"LOW": 0, "MEDIUM": 1, "HIGH": 2, "SEVERE": 3}
    best = None
    for point in summary.get("density_timeline") or []:
        level = (point or {}).get("level")
        if level in order and (best is None or order[level] > order[best]):
            best = level
    return best


def _extract_text(data: dict) -> str:
    try:
        parts = data["candidates"][0]["content"]["parts"]
        return "".join(p.get("text", "") for p in parts)
    except (KeyError, IndexError, TypeError):
        return ""


def _parse_json(text: str) -> dict | None:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.strip("`")
        if cleaned.lower().startswith("json"):
            cleaned = cleaned[4:]
    start, end = cleaned.find("{"), cleaned.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        parsed = json.loads(cleaned[start:end + 1])
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        return None


def _clamp_score(value: Any) -> float | None:
    try:
        return max(0.0, min(100.0, float(value)))
    except (TypeError, ValueError):
        return None
