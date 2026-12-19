"""Shared HTTP conditional-request helpers for the image-serving routers.

The cover grid and the reader page endpoints all answer with content that
changes only when the underlying file does, so both benefit from the same
RFC 9110 machinery: a strong ``ETag`` derived from the response bytes, an
RFC 1123 ``Last-Modified``, and ``If-None-Match`` / ``If-Modified-Since``
evaluation that turns a repeat visit into a ``304 Not Modified`` with an
empty body but the full cache headers intact.

Precedence follows RFC 9110 §15.4.3: when ``If-None-Match`` is present it
decides alone (a stale ``If-Modified-Since`` must not force a 304 over a
mismatched entity tag); ``If-Modified-Since`` is only consulted when there
is no ``If-None-Match`` at all. Weak ``W/`` prefixes are stripped for the
strong comparison, ``*`` matches anything, and comma-separated lists are
parsed element by element.

No third-party dependency: ``email.utils`` covers date formatting/parsing.
"""

from __future__ import annotations

import email.utils
from hashlib import sha256

from fastapi import Request
from starlette.responses import Response

# Cover thumbnails: the browser may store them, but every use revalidates.
# A gallery overwrite deletes the cached file, and the next conditional
# request must be able to reach a *new* ETag -- `no-cache` guarantees the
# check happens, while the 304 still saves the body transfer.
THUMB_CACHE_CONTROL = "private, no-cache"

# Cover thumbnails WITH a matching version fingerprint (`v=`): the fingerprint
# changes exactly when the gallery's cover cache is invalidated, so the URL is
# the cache key and the browser may keep the bytes without revalidating --
# virtual-window rollback, fast return-to-top and reader returns then hit
# `fromDiskCache` instead of queueing a 304 per card (ZING-19).
THUMB_VERSIONED_CACHE_CONTROL = "private, max-age=86400, immutable"

# Reader page URLs that carry the manifest revision (`v=<revision>`): the
# revision changes whenever the gallery is updated or invalidated, so the
# URL itself is the cache key and the browser may keep the bytes for a year.
READER_VERSIONED_CACHE_CONTROL = "private, max-age=31536000, immutable"

# Reader page URLs without a revision (older clients, session routes whose
# key embeds a per-session id): store, but revalidate before every reuse.
READER_REVALIDATE_CACHE_CONTROL = "private, max-age=0, must-revalidate"


def strong_etag(content: bytes) -> str:
    """Quoted strong ETag over the response bytes (32 hex chars of SHA-256)."""
    return '"' + sha256(content).hexdigest()[:32] + '"'


def http_date_from_mtime(mtime_ns: int | float) -> str:
    """RFC 1123 GMT date from a nanosecond mtime, floored to whole seconds."""
    try:
        seconds = int(float(mtime_ns) // 1_000_000_000)
    except (TypeError, ValueError):
        seconds = 0
    return email.utils.formatdate(seconds, usegmt=True)


def _etag_matches(if_none_match: str, etag: str) -> bool:
    for candidate in str(if_none_match or "").split(","):
        token = candidate.strip()
        if not token:
            continue
        if token == "*":
            return True
        if token.startswith("W/"):
            token = token[2:].strip()
        if token == etag:
            return True
    return False


def _parse_http_date(raw: str) -> float | None:
    try:
        parsed = email.utils.parsedate_to_datetime(str(raw or "").strip())
    except (TypeError, ValueError):
        return None
    if parsed is None:
        return None
    try:
        return parsed.timestamp()
    except (OSError, OverflowError, ValueError):
        return None


def conditional_cache_response(
    request: Request,
    *,
    content: bytes,
    media_type: str,
    mtime_ns: int | float,
    cache_control: str,
    extra_headers: dict[str, str] | None = None,
) -> Response:
    """One hash, one set of headers, either 200 or 304.

    The bytes are already in memory on every call site (a cache file that
    was read, or a freshly encoded derivative), so the ETag is computed once
    and shared by both outcomes; the 304 keeps every cache header *and* the
    business ``X-*`` headers the 200 would have carried.
    """
    etag = strong_etag(content)
    headers: dict[str, str] = {
        "Cache-Control": cache_control,
        "ETag": etag,
        "Last-Modified": http_date_from_mtime(mtime_ns),
    }
    if extra_headers:
        headers.update({str(k): str(v) for k, v in extra_headers.items() if v not in (None, "")})

    if_none_match = request.headers.get("if-none-match")
    if if_none_match:
        # RFC 9110: If-None-Match wins outright -- a mismatched tag means a
        # full 200 even when If-Modified-Since would also say "fresh".
        if _etag_matches(if_none_match, etag):
            return Response(status_code=304, headers=headers)
        return Response(content=content, media_type=media_type, headers=headers)

    if_modified_since = request.headers.get("if-modified-since")
    if if_modified_since:
        condition_ts = _parse_http_date(if_modified_since)
        if condition_ts is not None:
            try:
                content_ts = int(float(mtime_ns) // 1_000_000_000)
            except (TypeError, ValueError):
                content_ts = None
            if content_ts is not None and content_ts <= condition_ts:
                return Response(status_code=304, headers=headers)

    return Response(content=content, media_type=media_type, headers=headers)
