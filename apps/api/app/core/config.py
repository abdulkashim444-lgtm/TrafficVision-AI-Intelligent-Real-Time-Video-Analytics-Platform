"""Configuration from environment variables.

Recognised variables (see also the repo-root .env.example):
  DATABASE_URL                 SQLAlchemy URL. Default: sqlite:///./data/trafficvision.db
                               (relative SQLite paths resolve against the repo root).
                               For persistent accounts/data set a PostgreSQL URL
                               (postgres://, postgresql:// and postgresql+psycopg://
                               are all accepted and normalised to the psycopg driver).
                               A SQLite file under /tmp (the Vercel demo default) is
                               EPHEMERAL: accounts/data reset on redeploy/recycle.
  TV_PERSISTENT_DB             Set to 1 when the deployment makes the database
                               persistent by other means (e.g. snapshot sync of a
                               SQLite file). Only affects the /health persistence
                               flag; a PostgreSQL DATABASE_URL implies persistent.
  SECRET_KEY                   JWT signing key. A dev default is used (with a warning)
                               when unset -- always set this in production.
  ACCESS_TOKEN_EXPIRE_MINUTES  JWT lifetime (default 1440).
  CORS_ORIGINS                 Comma-separated allowed origins (default localhost dev).
  MAX_UPLOAD_SIZE_MB           Single-request upload / URL-download size cap
                               (default 200; 4 on Vercel, whose request bodies are
                               limited to ~4.5 MB).
  MAX_CHUNKED_UPLOAD_SIZE_MB   Total size cap for chunked uploads (default 50).
                               The effective chunked cap is never below the
                               single-request cap, so local/Docker runs keep
                               their larger limit.
  UPLOAD_CHUNK_SIZE_BYTES      Chunk size handed to chunked-upload clients
                               (default 2097152 = 2 MiB; hard per-chunk max 3 MiB).
  UPLOAD_DIR                   Local storage directory (default <repo>/data/uploads).
  MODEL_PATH                   Optional path to YOLO weights.
  REDIS_URL                    Optional; when set and reachable, queue_mode=redis.
  RATE_LIMIT                   Requests/minute per IP (default 300).
  AUTH_RATE_LIMIT              Requests/minute per IP on /auth/* (default 30).
  OBJECT_STORAGE_ENDPOINT      Optional S3-compatible endpoint (see services/storage.py).
  GEMINI_API_KEY               OPTIONAL. Enables the Gemini AI scene-insights layer
                               (sampled keyframes only). The app runs fully without it.
  GEMINI_MODEL                 Optional Gemini model (default gemini-3.1-flash-lite,
                               with automatic fallback to other flash models).
  PROCESSING_MODE              "async" (default, background worker) or "sync"
                               (run analysis inline in the start request;
                               required on serverless hosts like Vercel where
                               background threads do not survive).
  MAX_FRAMES                   Cap processed frames per analysis (0 = no cap).
                               Set on serverless deployments to stay within
                               the function duration limit.
"""
from __future__ import annotations

import logging
import os
import warnings
from dataclasses import dataclass, field, fields
from pathlib import Path

logger = logging.getLogger(__name__)

# apps/api/app/core/config.py -> repo root is four parents up from core/.
REPO_ROOT = Path(__file__).resolve().parents[4]
DEV_SECRET = "trafficvision-dev-secret-change-me"


@dataclass
class Settings:
    database_url: str = "sqlite:///./data/trafficvision.db"
    secret_key: str = DEV_SECRET
    access_token_expire_minutes: int = 1440
    cors_origins: list[str] = field(default_factory=lambda: [
        "http://localhost:5173", "http://127.0.0.1:5173",
        "http://localhost:3000", "http://127.0.0.1:3000",
    ])
    max_upload_size_mb: int = 200
    max_chunked_upload_size_mb: int = 50
    upload_chunk_size_bytes: int = 2 * 1024 * 1024
    persistent_db: bool = False
    upload_dir: str = ""
    model_path: str = ""
    redis_url: str = ""
    rate_limit: int = 300
    auth_rate_limit: int = 30
    object_storage_endpoint: str = ""
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.1-flash-lite"
    processing_mode: str = "async"
    max_frames: int = 0
    version: str = "1.0.0"

    def __post_init__(self) -> None:
        if not self.upload_dir:
            self.upload_dir = str(REPO_ROOT / "data" / "uploads")
        elif not Path(self.upload_dir).is_absolute():
            self.upload_dir = str(REPO_ROOT / self.upload_dir)
        self.database_url = _resolve_sqlite_url(_normalize_database_url(self.database_url))
        if self.secret_key == DEV_SECRET:
            warnings.warn("SECRET_KEY not set; using insecure dev default", stacklevel=2)
            logger.warning("SECRET_KEY not set; using insecure dev default")

    @property
    def max_upload_bytes(self) -> int:
        """Single-request (multipart / from-url) size cap."""
        return int(self.max_upload_size_mb) * 1024 * 1024

    @property
    def max_chunked_upload_bytes(self) -> int:
        """Total size cap for a chunked upload (never below the single cap)."""
        return max(self.max_upload_bytes,
                   int(self.max_chunked_upload_size_mb) * 1024 * 1024)

    @property
    def max_chunked_upload_size_mb_effective(self) -> float:
        return self.max_chunked_upload_bytes / (1024 * 1024)

    @property
    def database_kind(self) -> str:
        return "postgresql" if self.database_url.startswith(("postgresql", "postgres")) else "sqlite"

    @property
    def is_persistent_db(self) -> bool:
        """True when accounts/data survive redeploys and instance recycles."""
        return self.database_kind == "postgresql" or bool(self.persistent_db)

    @classmethod
    def from_env(cls, overrides: dict | None = None) -> Settings:
        # Load repo-root .env if present (never overrides real environment
        # variables, so deployment env vars always win). This is where a
        # developer pastes GEMINI_API_KEY / SECRET_KEY locally.
        try:
            from dotenv import load_dotenv
            load_dotenv(REPO_ROOT / ".env", override=False)
        except ImportError:
            pass
        values: dict = {}
        env_map = {
            "database_url": "DATABASE_URL",
            "secret_key": "SECRET_KEY",
            "model_path": "MODEL_PATH",
            "redis_url": "REDIS_URL",
            "upload_dir": "UPLOAD_DIR",
            "object_storage_endpoint": "OBJECT_STORAGE_ENDPOINT",
            "gemini_api_key": "GEMINI_API_KEY",
            "gemini_model": "GEMINI_MODEL",
            "processing_mode": "PROCESSING_MODE",
        }
        for attr, env in env_map.items():
            if os.getenv(env):
                values[attr] = os.environ[env]
        for attr, env in {
            "access_token_expire_minutes": "ACCESS_TOKEN_EXPIRE_MINUTES",
            "max_upload_size_mb": "MAX_UPLOAD_SIZE_MB",
            "max_chunked_upload_size_mb": "MAX_CHUNKED_UPLOAD_SIZE_MB",
            "upload_chunk_size_bytes": "UPLOAD_CHUNK_SIZE_BYTES",
            "rate_limit": "RATE_LIMIT",
            "auth_rate_limit": "AUTH_RATE_LIMIT",
            "max_frames": "MAX_FRAMES",
        }.items():
            if os.getenv(env):
                try:
                    values[attr] = int(os.environ[env])
                except ValueError:
                    logger.warning("Ignoring non-integer %s", env)
        if os.getenv("TV_PERSISTENT_DB", "").strip().lower() in ("1", "true", "yes", "on"):
            values["persistent_db"] = True
        if os.getenv("CORS_ORIGINS"):
            values["cors_origins"] = [o.strip() for o in os.environ["CORS_ORIGINS"].split(",") if o.strip()]
        if overrides:
            known = {f.name for f in fields(cls)}
            values.update({k: v for k, v in overrides.items() if k in known})
        return cls(**values)


def _normalize_database_url(url: str) -> str:
    """Accept the PostgreSQL URL spellings hosted providers hand out.

    postgres:// and postgresql:// (Neon/Supabase/Railway/Heroku style) and
    postgresql+psycopg2:// are rewritten to the installed psycopg (v3)
    driver so DATABASE_URL can be pasted verbatim from the provider.
    """
    url = (url or "").strip()
    for prefix in ("postgres://", "postgresql://", "postgresql+psycopg2://"):
        if url.startswith(prefix):
            return "postgresql+psycopg://" + url[len(prefix):]
    return url


def _resolve_sqlite_url(url: str) -> str:
    """Make relative SQLite file paths absolute against the repo root."""
    prefix = "sqlite:///"
    if url.startswith(prefix):
        path = url[len(prefix):]
        if path and path != ":memory:" and not Path(path).is_absolute():
            return prefix + str((REPO_ROOT / path).resolve())
    return url
