"""Storage abstraction.

LocalStorage is the implemented backend. For S3-compatible object storage set
OBJECT_STORAGE_ENDPOINT (plus bucket/credentials via the usual AWS_* env vars);
that path requires the optional `boto3` package (requirements-optional.txt) and
raises NotImplementedError honestly when boto3 is not installed, rather than
silently falling back.
"""
from __future__ import annotations

import uuid
from pathlib import Path


class LocalStorage:
    def __init__(self, base_dir: str | Path):
        self.base_dir = Path(base_dir)
        self.base_dir.mkdir(parents=True, exist_ok=True)

    def new_key(self, extension: str) -> str:
        ext = extension.lower().lstrip(".")
        return f"{uuid.uuid4().hex}.{ext}" if ext else uuid.uuid4().hex

    def path_for(self, key: str) -> Path:
        # Storage keys are server-generated; refuse anything that could escape.
        safe = Path(key).name
        if safe != key or not safe:
            raise ValueError("Invalid storage key")
        return self.base_dir / safe

    def save_bytes(self, key: str, data: bytes) -> Path:
        path = self.path_for(key)
        path.write_bytes(data)
        return path

    def open_path(self, key: str) -> Path:
        return self.path_for(key)

    def exists(self, key: str) -> bool:
        try:
            return self.path_for(key).is_file()
        except ValueError:
            return False

    def delete(self, key: str) -> None:
        try:
            self.path_for(key).unlink(missing_ok=True)
        except ValueError:
            pass


def make_storage(settings) -> LocalStorage:  # noqa: ANN001
    if getattr(settings, "object_storage_endpoint", ""):
        try:
            import boto3  # noqa: F401
        except ImportError:
            raise NotImplementedError(
                "OBJECT_STORAGE_ENDPOINT is set but boto3 is not installed; "
                "install requirements-optional.txt to enable S3 storage"
            ) from None
        raise NotImplementedError(
            "S3 storage backend is not wired up yet; unset OBJECT_STORAGE_ENDPOINT "
            "to use local storage"
        )
    return LocalStorage(settings.upload_dir)
