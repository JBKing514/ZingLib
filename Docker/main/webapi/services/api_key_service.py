"""API Key credentials: generation, peppered hashing, CRUD and lookup.

ZING-9 gave the Web API a stateless credential for scripts, the OpenAPI
consumers and (later) the OPDS feed. Three rules shape this module:

* **The plaintext never persists.** Creation returns it exactly once; the
  table keeps a short display prefix (`zgl_xxxx...`) and a peppered SHA-256
  hash. A leaked database therefore leaks no usable credential.
* **Lookup is by hash.** `key_hash` is unique, so resolving a request's
  credential is one indexed read, never a scan and never a comparison of
  plaintexts.
* **Status is checked at resolve time.** A key that is revoked, expired, or
  owned by a disabled user resolves to `None` -- the middleware answers 401
  without knowing which of the three failed, and the list endpoint reports
  the state so the UI can show it.

`last_used_at` is written from a throttled background touch: one UPDATE per
key per minute at most, off the request's hot path, so a busy OPDS-style
consumer cannot turn every read into a write.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import threading
import time
from datetime import datetime, timezone
from typing import Any

import psycopg
from psycopg.rows import dict_row

API_KEY_PREFIX = "zgl_"
# urlsafe tokens: 36 bytes -> 48 characters. The full key is
# `zgl_` + that, so it stays copy-paste friendly and well above collision
# range for a personal library.
API_KEY_RANDOM_BYTES = 36
# What the list endpoint shows for identification: the prefix plus the first
# few random characters. Never the whole key -- that is gone after creation.
API_KEY_DISPLAY_PREFIX_CHARS = 12

API_KEY_SCOPES = ("read", "opds", "write", "admin")
# Scopes that grant read access to the stable external API. `write` and
# `admin` imply reading too: a credential that may write certainly may read.
API_KEY_READ_SCOPES = ("read", "opds")

# Throttle for `last_used_at`: a key touched more often than this within the
# window does not write again. 60s keeps the column useful ("used recently")
# without a write per request.
LAST_USED_TOUCH_INTERVAL_S = 60.0

_TOUCH_LOCK = threading.Lock()
_LAST_TOUCH: dict[str, float] = {}


def api_key_pepper() -> str:
    """The pepper for key hashing -- the same process secret as sessions.

    Reusing `DATA_UI_AUTH_PEPPER` keeps one secret to rotate for the whole
    credential layer; an unset pepper simply degrades to a plain SHA-256 of
    the (high-entropy) key, which is still not reversible by dictionary.
    """
    from .auth_service import auth_pepper

    return auth_pepper()


def hash_api_key(raw_key: str, pepper: str | None = None) -> str:
    raw = str(raw_key or "").strip()
    p = api_key_pepper() if pepper is None else str(pepper or "")
    if p:
        return hmac.new(p.encode("utf-8"), raw.encode("utf-8"), hashlib.sha256).hexdigest()
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def generate_api_key() -> tuple[str, str, str]:
    """Return (plaintext, display_prefix, hash) for a brand-new key."""
    raw = API_KEY_PREFIX + secrets.token_urlsafe(API_KEY_RANDOM_BYTES)
    prefix = raw[:API_KEY_DISPLAY_PREFIX_CHARS]
    return raw, prefix, hash_api_key(raw)


def _iso(value: Any) -> str:
    if isinstance(value, datetime):
        return value.isoformat()
    return str(value or "")


def _parse_scopes(value: Any) -> list[str]:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except Exception:
            value = []
    if not isinstance(value, list):
        return []
    out: list[str] = []
    for item in value:
        s = str(item or "").strip()
        if s and s not in out:
            out.append(s)
    return out


def normalize_scopes(scopes: Any) -> list[str]:
    """Validate a requested scope list: known scopes only, ordered, deduped."""
    if isinstance(scopes, str):
        scopes = [x.strip() for x in scopes.split(",") if x.strip()]
    if not isinstance(scopes, (list, tuple)):
        raise ValueError("scopes must be a list")
    out: list[str] = []
    for item in scopes:
        s = str(item or "").strip()
        if not s:
            continue
        if s not in API_KEY_SCOPES:
            raise ValueError(f"unknown scope: {s}")
        if s not in out:
            out.append(s)
    if not out:
        raise ValueError("at least one scope is required")
    return out


def _row_public(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "key_id": str(row.get("key_id") or ""),
        "user_uid": str(row.get("user_uid") or ""),
        "username": str(row.get("username") or ""),
        "name": str(row.get("name") or ""),
        "key_prefix": str(row.get("key_prefix") or ""),
        "scopes": _parse_scopes(row.get("scopes")),
        "created_at": _iso(row.get("created_at")),
        "last_used_at": _iso(row.get("last_used_at")) or None,
        "expires_at": _iso(row.get("expires_at")) or None,
        "revoked_at": _iso(row.get("revoked_at")) or None,
    }


_SELECT_KEY_JOIN = (
    "SELECT k.key_id, k.user_uid, k.name, k.key_prefix, k.scopes, "
    "k.created_at, k.last_used_at, k.expires_at, k.revoked_at, "
    "u.username, u.role, u.disabled "
    "FROM api_keys k JOIN ui_users u ON u.uid = k.user_uid "
)


def create_api_key(
    dsn: str,
    uid: str,
    name: str,
    scopes: Any,
    expires_in_days: int | None = None,
    pepper: str = "",
) -> dict[str, Any]:
    """Insert a key and return `{"key": <public row>, "plaintext_key": raw}`.

    The plaintext is in the return value and nowhere else: the row stores the
    hash and the display prefix only.
    """
    label = str(name or "").strip()
    if not label:
        raise ValueError("name is required")
    if len(label) > 64:
        raise ValueError("name must be at most 64 characters")
    scope_list = normalize_scopes(scopes)
    if expires_in_days is not None:
        expires_in_days = int(expires_in_days)
        if expires_in_days < 1 or expires_in_days > 3650:
            raise ValueError("expires_in_days must be between 1 and 3650")
    raw, prefix, key_hash = generate_api_key()
    if pepper:
        key_hash = hash_api_key(raw, pepper=pepper)
    with psycopg.connect(dsn, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO api_keys(user_uid, name, key_prefix, key_hash, scopes, expires_at) "
                "VALUES (%s, %s, %s, %s, %s::jsonb, "
                "CASE WHEN %s::int IS NULL THEN NULL ELSE now() + make_interval(days => %s::int) END) "
                "RETURNING key_id",
                (
                    str(uid),
                    label,
                    prefix,
                    key_hash,
                    json.dumps(scope_list),
                    expires_in_days,
                    expires_in_days,
                ),
            )
            key_id = str((cur.fetchone() or {}).get("key_id") or "")
        conn.commit()
    row = _fetch_key_row(dsn, key_id) or {}
    return {"key": _row_public(row), "plaintext_key": raw}


def _fetch_key_row(dsn: str, key_id: str) -> dict[str, Any] | None:
    with psycopg.connect(dsn, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(_SELECT_KEY_JOIN + "WHERE k.key_id = %s::uuid LIMIT 1", (str(key_id),))
            row = cur.fetchone()
    return dict(row) if row else None


def get_api_key(dsn: str, key_id: str) -> dict[str, Any] | None:
    """One key's public row, or None. Used by the management routes to tell
    "not found" from "already revoked" without guessing."""
    row = _fetch_key_row(dsn, str(key_id or "").strip())
    return _row_public(row) if row else None


def list_api_keys(dsn: str, uid: str = "") -> list[dict[str, Any]]:
    """List keys -- the caller's own when `uid` is given, otherwise all.

    Newest first. Rows carry the display prefix and the state columns, never
    a plaintext (there is none to carry).
    """
    uid_s = str(uid or "").strip()
    sql = _SELECT_KEY_JOIN
    params: tuple[Any, ...] = ()
    if uid_s:
        sql += "WHERE k.user_uid = %s::uuid "
        params = (uid_s,)
    sql += "ORDER BY k.created_at DESC, k.key_id"
    with psycopg.connect(dsn, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(sql, params)
            rows = cur.fetchall()
    return [_row_public(dict(r)) for r in rows]


def revoke_api_key(dsn: str, key_id: str, uid: str = "") -> bool:
    """Mark a key revoked. Returns True when a row was actually revoked.

    A second revoke is a no-op (False): `revoked_at` stays the first revocation
    time, which is what the list endpoint shows.
    """
    uid_s = str(uid or "").strip()
    where_user = "AND user_uid = %s::uuid" if uid_s else ""
    params: tuple[Any, ...] = (str(key_id),) + ((uid_s,) if uid_s else ())
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"UPDATE api_keys SET revoked_at = now() "
                f"WHERE key_id = %s::uuid AND revoked_at IS NULL {where_user}",
                params,
            )
            changed = cur.rowcount
        conn.commit()
    return int(changed or 0) > 0


def delete_api_key(dsn: str, key_id: str, uid: str = "") -> bool:
    """Hard-delete a key row. Returns True when a row was removed."""
    uid_s = str(uid or "").strip()
    where_user = "AND user_uid = %s::uuid" if uid_s else ""
    params: tuple[Any, ...] = (str(key_id),) + ((uid_s,) if uid_s else ())
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute(f"DELETE FROM api_keys WHERE key_id = %s::uuid {where_user}", params)
            changed = cur.rowcount
        conn.commit()
    return int(changed or 0) > 0


def resolve_api_key(dsn: str, raw_key: str) -> dict[str, Any] | None:
    """Resolve a presented plaintext key to its live credential, or None.

    None covers every refusal the middleware reports as one 401: unknown
    hash, revoked, expired, or the owning user disabled.
    """
    raw = str(raw_key or "").strip()
    if not raw:
        return None
    key_hash = hash_api_key(raw)
    with psycopg.connect(dsn, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                _SELECT_KEY_JOIN
                + "WHERE k.key_hash = %s LIMIT 1",
                (key_hash,),
            )
            row = cur.fetchone()
    if not row:
        return None
    if row.get("revoked_at") is not None:
        return None
    expires = row.get("expires_at")
    if isinstance(expires, datetime) and expires <= datetime.now(timezone.utc):
        return None
    if bool(row.get("disabled")):
        return None
    return {
        "key_id": str(row.get("key_id") or ""),
        "uid": str(row.get("user_uid") or ""),
        "username": str(row.get("username") or ""),
        "role": str(row.get("role") or "user"),
        "name": str(row.get("name") or ""),
        "key_prefix": str(row.get("key_prefix") or ""),
        "scopes": _parse_scopes(row.get("scopes")),
        "expires_at": _iso(expires) or None,
    }


def touch_api_key_last_used(dsn: str, key_id: str) -> None:
    """Record usage, throttled: at most one write per key per minute.

    The write runs in a daemon thread so the request path never waits for it;
    the throttle map is the only shared state and the lock is held for the
    timestamp comparison alone.
    """
    key_id_s = str(key_id or "").strip()
    if not key_id_s:
        return
    now = time.monotonic()
    with _TOUCH_LOCK:
        last = float(_LAST_TOUCH.get(key_id_s) or 0.0)
        if now - last < LAST_USED_TOUCH_INTERVAL_S:
            return
        _LAST_TOUCH[key_id_s] = now
        if len(_LAST_TOUCH) > 512:
            # Bound the map: drop entries older than the window.
            cutoff = now - LAST_USED_TOUCH_INTERVAL_S * 4
            for stale in [k for k, ts in _LAST_TOUCH.items() if ts < cutoff]:
                _LAST_TOUCH.pop(stale, None)

    def _write() -> None:
        try:
            with psycopg.connect(dsn) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "UPDATE api_keys SET last_used_at = now() WHERE key_id = %s::uuid",
                        (key_id_s,),
                    )
                conn.commit()
        except Exception:
            # Best effort: a missed touch must never fail the request.
            pass

    threading.Thread(target=_write, name=f"api-key-touch-{key_id_s[:8]}", daemon=True).start()
