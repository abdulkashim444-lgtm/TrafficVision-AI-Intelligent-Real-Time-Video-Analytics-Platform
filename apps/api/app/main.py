"""TrafficVision AI API entrypoint.

Run:  uvicorn app.main:app --host 0.0.0.0 --port 8000   (from apps/api/)
create_app(settings_overrides) is the factory used by tests for isolation.
"""
from __future__ import annotations

import time
from collections import defaultdict, deque

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import Response

from .api.routes import router
from .core.config import Settings
from .core.errors import error_response, install_error_handlers
from .core.logging import configure_logging
from .db.session import Database
from .services.queue import JobQueue
from .services.storage import make_storage


class RateLimiter:
    """Simple per-IP sliding-window limiter (in-memory; per-process)."""

    def __init__(self, limit_per_minute: int, auth_limit_per_minute: int):
        self.limit = max(1, limit_per_minute)
        self.auth_limit = max(1, auth_limit_per_minute)
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def allow(self, key: str, limit: int, now: float | None = None) -> bool:
        now = time.monotonic() if now is None else now
        window = self._hits[key]
        while window and window[0] <= now - 60:
            window.popleft()
        if len(window) >= limit:
            return False
        window.append(now)
        return True

    def check(self, ip: str, path: str) -> bool:
        if "/auth/" in path:
            return self.allow(f"auth:{ip}", self.auth_limit)
        return self.allow(f"ip:{ip}", self.limit)


class RateLimitMiddleware(BaseHTTPMiddleware):
    def __init__(self, app, limiter: RateLimiter):  # noqa: ANN001
        super().__init__(app)
        self.limiter = limiter

    async def dispatch(self, request: Request, call_next) -> Response:  # noqa: ANN001
        if request.url.path != "/health":
            ip = request.client.host if request.client else "unknown"
            if not self.limiter.check(ip, request.url.path):
                return error_response(429, "RATE_LIMITED",
                                      "Too many requests; please slow down")
        return await call_next(request)


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next) -> Response:  # noqa: ANN001
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; "
            "style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'",
        )
        return response


def create_app(settings: Settings | dict | None = None, **overrides) -> FastAPI:
    configure_logging()
    if isinstance(settings, Settings):
        cfg = settings
    else:
        merged = dict(settings or {})
        merged.update(overrides)
        cfg = Settings.from_env(merged)

    app = FastAPI(title="TrafficVision AI API", version=cfg.version,
                  description="Real-time video intelligence: detection, tracking, "
                              "zones, alerts and reports.")
    install_error_handlers(app)
    app.add_middleware(SecurityHeadersMiddleware)
    app.add_middleware(RateLimitMiddleware,
                       limiter=RateLimiter(cfg.rate_limit, cfg.auth_rate_limit))
    app.add_middleware(CORSMiddleware, allow_origins=cfg.cors_origins,
                       allow_credentials=True, allow_methods=["*"], allow_headers=["*"])

    db = Database(cfg)
    db.create_all()
    app.state.settings = cfg
    app.state.db = db
    app.state.storage = make_storage(cfg)
    app.state.queue = JobQueue(cfg.redis_url)
    app.state.pipeline_factory = None  # tests may inject a fake pipeline factory
    app.include_router(router)

    @app.get("/")
    async def root() -> dict:
        return {"name": "TrafficVision AI API", "version": cfg.version,
                "docs": "/docs", "health": "/health"}

    return app


def __getattr__(name: str):  # lazy module-level app for `uvicorn app.main:app`
    if name == "app":
        global _app
        try:
            return _app
        except NameError:
            _app = create_app()
            return _app
    raise AttributeError(name)
