"""Chunked upload, helpful auth errors, persistence flag / DB URL handling."""
from __future__ import annotations

import time
from contextlib import contextmanager
from pathlib import Path

import jwt
import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app

FAKE_MP4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" + b"\x00" * 64
CHUNK = 64  # tiny chunk size so tests exercise multi-chunk logic cheaply
VIDEO = FAKE_MP4 + bytes(range(256)) * 2  # 84 + 512 = 596 bytes, 10 chunks


@contextmanager
def make_client(tmp_path, **overrides):
    settings = {
        "database_url": f"sqlite:///{tmp_path}/test.db",
        "upload_dir": str(tmp_path / "uploads"),
        "secret_key": "test-secret",
        "rate_limit": 10000,
        "auth_rate_limit": 10000,
        "upload_chunk_size_bytes": CHUNK,
    }
    settings.update(overrides)
    with TestClient(create_app(settings)) as client:
        yield client


@pytest.fixture()
def client(tmp_path):
    with make_client(tmp_path) as c:
        yield c


def register(client, email="asha@example.com", password="password123"):
    resp = client.post("/api/v1/auth/register",
                       json={"email": email, "password": password, "name": "Asha"})
    assert resp.status_code == 201, resp.text
    return resp.json()


def auth(client, email="asha@example.com"):
    return {"Authorization": f"Bearer {register(client, email)['access_token']}"}


def init_upload(client, headers, data=VIDEO, filename="clip.mp4"):
    resp = client.post("/api/v1/videos/upload/init", headers=headers, json={
        "filename": filename, "size": len(data), "content_type": "video/mp4"})
    assert resp.status_code == 201, resp.text
    return resp.json()


def send_chunk(client, headers, upload_id, index, data=VIDEO, multipart=False):
    chunk = data[index * CHUNK:(index + 1) * CHUNK]
    url = f"/api/v1/videos/upload/{upload_id}/chunk"
    if multipart:
        return client.post(url, headers=headers, params={"index": index},
                           files={"file": (f"chunk-{index}", chunk,
                                           "application/octet-stream")})
    # Raw body (no JSON content type for bytes).
    return client.post(url, headers=headers, params={"index": index},
                       content=chunk)


# --------------------------------------------------------------------------
# Chunked upload
# --------------------------------------------------------------------------
def test_chunked_upload_end_to_end(client, tmp_path):
    headers = auth(client)
    # Single-request cap is the local default here; chunked must still work
    # and report the contract the frontend slices by.
    init = init_upload(client, headers)
    assert init["chunk_size"] == CHUNK
    assert init["size"] == init["size_bytes"] == len(VIDEO)
    assert init["total_chunks"] == 10  # ceil(596 / 64)
    assert init["received_chunks"] == []
    assert init["missing_chunks"] == list(range(10))
    assert init["complete"] is False
    upload_id = init["upload_id"]
    chunk_dir = tmp_path / "uploads" / "chunks" / upload_id
    assert (chunk_dir / "meta.json").is_file()

    # Out of order, one chunk via multipart, the rest raw; one retry.
    for index in [3, 0, 9, 1, 2, 4, 5, 6, 7, 8, 8]:
        resp = send_chunk(client, headers, upload_id, index,
                          multipart=(index == 0))
        assert resp.status_code == 200, resp.text
        assert resp.json()["index"] == index
    status = resp.json()
    assert status["received_chunks"] == list(range(10))
    assert status["missing_chunks"] == [] and status["complete"] is True
    assert (chunk_dir / "0").is_file()  # UPLOAD_DIR/chunks/{id}/{index}

    done = client.post(f"/api/v1/videos/upload/{upload_id}/complete",
                       headers=headers)
    assert done.status_code == 201, done.text
    video = done.json()
    assert video["filename"] == "clip.mp4"
    assert video["size_bytes"] == len(VIDEO)
    assert video["content_type"] == "video/mp4"
    assert not chunk_dir.exists()  # chunks cleaned up after complete

    token = headers["Authorization"].split()[1]
    stream = client.get(f"/api/v1/videos/{video['id']}/stream",
                        params={"token": token})
    assert stream.status_code == 200 and stream.content == VIDEO
    assert client.get("/api/v1/videos", headers=headers).json()["total"] == 1


def test_chunked_upload_missing_chunk_then_retry(client):
    headers = auth(client)
    upload_id = init_upload(client, headers)["upload_id"]
    for index in range(10):
        if index not in (2, 7):
            assert send_chunk(client, headers, upload_id, index).status_code == 200

    resp = client.post(f"/api/v1/videos/upload/{upload_id}/complete",
                       headers=headers)
    assert resp.status_code == 409, resp.text
    error = resp.json()["error"]
    assert error["code"] == "CHUNK_MISSING"
    assert error["missing_chunks"] == [2, 7]
    assert error["received_chunks"] == [0, 1, 3, 4, 5, 6, 8, 9]

    # Chunks are kept: upload only the missing indexes, then complete.
    for index in (7, 2):
        assert send_chunk(client, headers, upload_id, index).status_code == 200
    done = client.post(f"/api/v1/videos/upload/{upload_id}/complete",
                       headers=headers)
    assert done.status_code == 201, done.text
    assert done.json()["size_bytes"] == len(VIDEO)


def test_chunked_upload_validation_and_ownership(client, tmp_path):
    headers = auth(client)
    other = auth(client, "other@example.com")

    assert client.post("/api/v1/videos/upload/init", json={
        "filename": "clip.mp4", "size": 10}).status_code == 401

    bad_ext = client.post("/api/v1/videos/upload/init", headers=headers,
                          json={"filename": "clip.exe", "size": 10})
    assert bad_ext.status_code == 400
    assert bad_ext.json()["error"]["code"] == "INVALID_VIDEO"

    upload_id = init_upload(client, headers)["upload_id"]

    # Another user cannot add chunks to, or complete, this upload.
    assert send_chunk(client, other, upload_id, 0).status_code == 404
    assert client.post(f"/api/v1/videos/upload/{upload_id}/complete",
                       headers=other).status_code == 404
    # Unknown / malformed upload ids are a clean 404, never a path escape.
    resp = client.post(f"/api/v1/videos/upload/{'0' * 32}/complete",
                       headers=headers)
    assert resp.status_code == 404, resp.text
    assert resp.json()["error"]["code"] == "UPLOAD_NOT_FOUND"
    resp = client.post("/api/v1/videos/upload/..%2F..%2Fetc/complete",
                       headers=headers)
    assert resp.status_code == 404, resp.text  # never escapes the chunk dir

    out_of_range = send_chunk(client, headers, upload_id, 10)
    assert out_of_range.status_code == 400
    assert out_of_range.json()["error"]["code"] == "CHUNK_INDEX_OUT_OF_RANGE"

    wrong_size = client.post(
        f"/api/v1/videos/upload/{upload_id}/chunk", headers=headers,
        params={"index": 0}, content=b"x" * (CHUNK - 1))
    assert wrong_size.status_code == 400
    error = wrong_size.json()["error"]
    assert error["code"] == "CHUNK_SIZE_MISMATCH"
    assert error["expected_bytes"] == CHUNK
    assert error["received_bytes"] == CHUNK - 1

    too_big = client.post(
        f"/api/v1/videos/upload/{upload_id}/chunk", headers=headers,
        params={"index": 0}, content=b"x" * (3 * 1024 * 1024 + 1))
    assert too_big.status_code == 413
    assert too_big.json()["error"]["code"] == "CHUNK_TOO_LARGE"


def test_chunked_upload_size_cap_and_bad_magic_cleanup(tmp_path):
    # Effective chunked cap = max(single-request, MAX_CHUNKED_...): with the
    # Vercel-like single cap of 4 MB the chunked cap is the 50 MB default.
    with make_client(tmp_path / "a", max_upload_size_mb=4) as client:
        headers = auth(client)
        health = client.get("/health").json()
        assert health["max_upload_size_mb"] == 4
        assert health["max_chunked_upload_size_mb"] == 50
        over = client.post("/api/v1/videos/upload/init", headers=headers, json={
            "filename": "big.mp4", "size": 50 * 1024 * 1024 + 1})
        assert over.status_code == 413, over.text
        assert over.json()["error"]["code"] == "FILE_TOO_LARGE"
        assert over.json()["error"]["max_size_bytes"] == 50 * 1024 * 1024
        # An 8 MB file (the reported failure) is accepted for chunking.
        ok = client.post("/api/v1/videos/upload/init", headers=headers, json={
            "filename": "eight.mp4", "size": 8 * 1024 * 1024})
        assert ok.status_code == 201, ok.text
        assert ok.json()["chunk_size"] == CHUNK  # test override

    # Bad magic bytes: complete fails terminally and chunks are cleaned up.
    with make_client(tmp_path / "b") as client:
        headers = auth(client)
        junk = b"not a video at all........" + b"\x00" * 100
        upload_id = init_upload(client, headers, data=junk)["upload_id"]
        for index in range(2):
            chunk = junk[index * CHUNK:(index + 1) * CHUNK]
            resp = client.post(f"/api/v1/videos/upload/{upload_id}/chunk",
                               headers=headers, params={"index": index},
                               content=chunk)
            assert resp.status_code == 200, resp.text
        resp = client.post(f"/api/v1/videos/upload/{upload_id}/complete",
                           headers=headers)
        assert resp.status_code == 400
        assert resp.json()["error"]["code"] == "INVALID_VIDEO"
        assert not (tmp_path / "b" / "uploads" / "chunks" / upload_id).exists()
        assert client.get("/api/v1/videos", headers=headers).json()["total"] == 0


# --------------------------------------------------------------------------
# Auth errors
# --------------------------------------------------------------------------
def test_login_error_message_and_hint(client):
    register(client)
    expected = ("Invalid email or password. If you registered on the demo "
                "deployment before a redeploy, your demo account may have "
                "reset — please sign up again.")
    for email, password in [("asha@example.com", "wrong-password"),
                            ("nobody@example.com", "password123")]:
        resp = client.post("/api/v1/auth/login",
                           json={"email": email, "password": password})
        assert resp.status_code == 401
        error = resp.json()["error"]
        # Identical for unknown email vs wrong password (no account oracle).
        assert error["code"] == "INVALID_CREDENTIALS"
        assert error["message"] == expected
        assert "sign up again" in error["hint"]


def test_token_expired_vs_invalid(client):
    data = register(client)
    now = int(time.time())
    expired = jwt.encode(
        {"sub": data["user"]["id"], "email": "asha@example.com", "role": "USER",
         "iat": now - 7200, "exp": now - 3600},
        "test-secret", algorithm="HS256")
    resp = client.get("/api/v1/auth/me",
                      headers={"Authorization": f"Bearer {expired}"})
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "TOKEN_EXPIRED"
    assert "log in again" in resp.json()["error"]["message"]

    for bad in ("not-a-jwt", expired + "tamper"):
        resp = client.get("/api/v1/auth/me",
                          headers={"Authorization": f"Bearer {bad}"})
        assert resp.status_code == 401
        assert resp.json()["error"]["code"] == "TOKEN_INVALID"

    # Valid signature but the account is gone (ephemeral demo DB reset).
    ghost = jwt.encode(
        {"sub": "no-such-user", "email": "ghost@example.com", "role": "USER",
         "iat": now, "exp": now + 3600},
        "test-secret", algorithm="HS256")
    resp = client.get("/api/v1/auth/me",
                      headers={"Authorization": f"Bearer {ghost}"})
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "TOKEN_INVALID"
    assert "sign up again" in resp.json()["error"]["message"]


# --------------------------------------------------------------------------
# Persistence readiness
# --------------------------------------------------------------------------
def test_health_persistence_flag(tmp_path):
    with make_client(tmp_path / "a") as client:
        body = client.get("/health").json()
        assert body["database"] == "sqlite"
        assert body["persistence"] == "ephemeral-demo"
        assert "DATABASE_URL" in body["persistence_note"]
    # TV_PERSISTENT_DB=1 (deployment persists the DB another way).
    with make_client(tmp_path / "b", persistent_db=True) as client:
        body = client.get("/health").json()
        assert body["persistence"] == "persistent"


def test_postgres_url_normalisation_and_persistence(monkeypatch):
    for raw in ("postgres://u:p@host:5432/db",
                "postgresql://u:p@host:5432/db",
                "postgresql+psycopg2://u:p@host:5432/db"):
        settings = Settings(database_url=raw, secret_key="x")
        assert settings.database_url == "postgresql+psycopg://u:p@host:5432/db"
        assert settings.database_kind == "postgresql"
        assert settings.is_persistent_db is True
    already = Settings(database_url="postgresql+psycopg://u:p@host/db",
                       secret_key="x")
    assert already.database_url == "postgresql+psycopg://u:p@host/db"

    sqlite = Settings(database_url="sqlite:////tmp/x.db", secret_key="x")
    assert sqlite.is_persistent_db is False

    monkeypatch.setenv("DATABASE_URL", "sqlite:////tmp/x.db")
    monkeypatch.setenv("SECRET_KEY", "x")
    monkeypatch.setenv("TV_PERSISTENT_DB", "1")
    assert Settings.from_env().is_persistent_db is True
    monkeypatch.setenv("TV_PERSISTENT_DB", "0")
    assert Settings.from_env().is_persistent_db is False
    monkeypatch.delenv("TV_PERSISTENT_DB")
    monkeypatch.setenv("DATABASE_URL", "postgres://u:p@host/db")
    from_env = Settings.from_env()
    assert from_env.database_url.startswith("postgresql+psycopg://")
    assert from_env.is_persistent_db is True


def test_chunked_upload_dir_layout(client, tmp_path):
    headers = auth(client)
    upload_id = init_upload(client, headers)["upload_id"]
    assert send_chunk(client, headers, upload_id, 0).status_code == 200
    chunk_file = Path(tmp_path) / "uploads" / "chunks" / upload_id / "0"
    assert chunk_file.read_bytes() == VIDEO[:CHUNK]
