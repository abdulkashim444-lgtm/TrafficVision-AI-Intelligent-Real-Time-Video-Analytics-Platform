"""SSRF guard for URL ingestion.

is_safe_public_url(url, resolver=None): only http/https, no credentials, host
must resolve exclusively to public IPs. `resolver` is injectable for tests:
callable(hostname) -> iterable of IP strings.
"""
from __future__ import annotations

import ipaddress
import socket
from collections.abc import Callable, Iterable
from urllib.parse import urlparse

UNSUPPORTED_URL_MESSAGE = (
    "This URL cannot be processed directly. "
    "Please upload the video or provide a supported video source."
)

VIDEO_EXTENSIONS = {"mp4", "webm", "mov", "avi", "mkv"}
CONTENT_TYPE_EXTENSIONS = {
    "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
    "video/x-msvideo": "avi", "video/x-matroska": "mkv",
}


def _default_resolver(host: str) -> list[str]:
    infos = socket.getaddrinfo(host, None)
    return sorted({info[4][0] for info in infos})


def _ip_is_public(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    return not (
        ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved
        or ip.is_multicast or ip.is_unspecified
    )


def is_safe_public_url(url: str, resolver: Callable[[str], Iterable[str]] | None = None) -> bool:
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    if parsed.scheme not in ("http", "https"):
        return False
    if parsed.username or parsed.password:
        return False
    host = parsed.hostname
    if not host:
        return False
    host_l = host.lower().rstrip(".")
    if host_l in ("localhost",) or host_l.endswith(".localhost") or host_l.endswith(".local"):
        return False
    # IP literal: check directly without DNS.
    try:
        ipaddress.ip_address(host)
        return _ip_is_public(host)
    except ValueError:
        pass
    resolve = resolver or _default_resolver
    try:
        ips = list(resolve(host))
    except Exception:
        return False
    if not ips:
        return False
    return all(_ip_is_public(ip) for ip in ips)


def url_video_extension(url: str) -> str | None:
    path = urlparse(url).path.lower()
    if "." in path.rsplit("/", 1)[-1]:
        ext = path.rsplit(".", 1)[-1]
        if ext in VIDEO_EXTENSIONS:
            return ext
    return None


def check_video_magic(head: bytes, extension: str) -> bool:
    """Magic-byte sniff so a renamed file cannot pass as a video."""
    ext = extension.lower().lstrip(".")
    if ext in ("mp4", "mov"):
        return len(head) >= 8 and head[4:8] == b"ftyp"
    if ext in ("webm", "mkv"):
        return head[:4] == b"\x1a\x45\xdf\xa3"  # EBML
    if ext == "avi":
        return len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"AVI "
    return False


def download_video_url(url: str, settings, storage) -> tuple[str, int, str, str]:  # noqa: ANN001
    """SSRF-safe streaming download of a direct video URL into storage.

    Returns (storage_key, size_bytes, extension, content_type). Redirects are
    followed manually (max 3) and every hop is re-validated. Raises ApiError
    400 UNSUPPORTED_URL for anything that is not a direct public video URL.
    """
    from ..core.errors import ApiError

    def unsupported() -> ApiError:
        return ApiError(400, "UNSUPPORTED_URL", UNSUPPORTED_URL_MESSAGE)

    if not is_safe_public_url(url):
        raise unsupported()
    ext = url_video_extension(url)
    try:
        import httpx
    except ImportError:
        raise unsupported() from None

    current = url
    for _hop in range(4):
        if not is_safe_public_url(current):
            raise unsupported()
        try:
            with httpx.stream("GET", current, timeout=30.0, follow_redirects=False,
                              headers={"User-Agent": "TrafficVisionAI/1.0"}) as resp:
                if resp.status_code in (301, 302, 303, 307, 308):
                    location = resp.headers.get("location")
                    if not location:
                        raise unsupported()
                    from urllib.parse import urljoin
                    current = urljoin(current, location)
                    ext = ext or url_video_extension(current)
                    continue
                if resp.status_code != 200:
                    raise unsupported()
                content_type = resp.headers.get("content-type", "").split(";")[0].strip().lower()
                if not ext:
                    ext = CONTENT_TYPE_EXTENSIONS.get(content_type)
                if not ext or not (content_type.startswith("video/")
                                   or content_type in ("application/octet-stream", "")):
                    raise unsupported()
                key = storage.new_key(ext)
                path = storage.path_for(key)
                size = 0
                head = b""
                try:
                    with open(path, "wb") as fh:
                        for chunk in resp.iter_bytes(1024 * 256):
                            size += len(chunk)
                            if size > settings.max_upload_bytes:
                                raise ApiError(413, "FILE_TOO_LARGE",
                                               "Video exceeds the maximum upload size")
                            if len(head) < 16:
                                head += chunk[: 16 - len(head)]
                            fh.write(chunk)
                except Exception:
                    storage.delete(key)
                    raise
                if not check_video_magic(head, ext):
                    storage.delete(key)
                    raise unsupported()
                return key, size, ext, content_type or f"video/{ext}"
        except ApiError:
            raise
        except Exception:
            raise unsupported() from None
    raise unsupported()
