"""Password hashing (bcrypt), JWT (HS256) and API-key helpers."""
from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, datetime, timedelta

import bcrypt
import jwt

from .config import Settings
from .errors import ApiError


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode()[:72], bcrypt.gensalt()).decode()


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode()[:72], password_hash.encode())
    except (ValueError, TypeError):
        return False


def create_access_token(settings: Settings, user_id: str, email: str, role: str) -> str:
    now = datetime.now(UTC)
    payload = {
        "sub": user_id, "email": email, "role": role,
        "iat": now, "exp": now + timedelta(minutes=settings.access_token_expire_minutes),
    }
    return jwt.encode(payload, settings.secret_key, algorithm="HS256")


def decode_access_token(settings: Settings, token: str) -> dict:
    """Decode a JWT, distinguishing expiry from other invalidity.

    Clients should treat both as "log in again"; TOKEN_EXPIRED is the normal
    session-timeout path, TOKEN_INVALID covers malformed/tampered tokens and
    tokens signed with a different SECRET_KEY.
    """
    try:
        return jwt.decode(token, settings.secret_key, algorithms=["HS256"])
    except jwt.ExpiredSignatureError:
        raise ApiError(401, "TOKEN_EXPIRED",
                       "Your session has expired. Please log in again.") from None
    except jwt.PyJWTError:
        raise ApiError(401, "TOKEN_INVALID",
                       "Invalid token. Please log in again.") from None


def generate_api_key() -> tuple[str, str, str]:
    """Return (plaintext, prefix, sha256 hash). Plaintext is shown once only."""
    plaintext = "tv_" + secrets.token_urlsafe(32)
    return plaintext, plaintext[:10], hash_api_key(plaintext)


def hash_api_key(plaintext: str) -> str:
    return hashlib.sha256(plaintext.encode()).hexdigest()
