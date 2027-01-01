"""API Key management: create, list, revoke (ZING-9).

The routes sit behind the ordinary `/api` guard -- cookie sessions carry CSRF
like every other mutating route, API Key callers must hold the `admin` scope
and the `admin` role. An ordinary user manages only their own keys; an
administrator may additionally list every key (`include_all`).

The plaintext key is returned by the create endpoint exactly once. Nothing
downstream can recover it: the database stores the hash and the display
prefix only.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request

from ..core.schemas import (
    ApiKeyCreateRequest,
    ApiKeyCreateResponse,
    ApiKeyListResponse,
    ApiKeyPublic,
    ApiKeyRevokeResponse,
    ErrorResponse,
    ValidationErrorResponse,
)
from ..services.api_key_service import (
    API_KEY_SCOPES,
    create_api_key,
    delete_api_key,
    get_api_key,
    list_api_keys,
    revoke_api_key,
)
from ..services.auth_service import auth_pepper
from ..services.db_service import db_dsn

router = APIRouter(tags=["api-keys"])

_AUTH_ERROR_RESPONSES = {
    401: {"model": ErrorResponse, "description": "Not logged in / invalid API Key."},
    403: {"model": ErrorResponse, "description": "Scope or role gate refused the request."},
    422: {"model": ValidationErrorResponse, "description": "Request validation failed -- unified {detail, request_id} body, echoed inputs redacted."},
}


def _require_dsn() -> str:
    dsn = db_dsn()
    if not dsn:
        raise HTTPException(status_code=503, detail="database is not configured")
    return dsn


def _caller(request: Request) -> dict[str, Any]:
    user = dict(getattr(request.state, "auth_user", {}) or {})
    if not str(user.get("uid") or ""):
        raise HTTPException(status_code=401, detail="authentication required")
    return user


def _is_admin(user: dict[str, Any]) -> bool:
    return str(user.get("role") or "") == "admin"


@router.get(
    "/api/api-keys",
    response_model=ApiKeyListResponse,
    summary="List API Keys",
    description=(
        "The caller's own API Keys, newest first -- each row carries the display "
        "prefix, scopes and state (expiry / revocation / last use), never a "
        "plaintext. Administrators may pass `include_all=true` to list every "
        "key in the instance."
    ),
    responses=_AUTH_ERROR_RESPONSES,
)
def api_key_list(
    request: Request,
    include_all: bool = Query(default=False),
) -> dict[str, Any]:
    dsn = _require_dsn()
    user = _caller(request)
    uid = "" if (include_all and _is_admin(user)) else str(user.get("uid") or "")
    rows = list_api_keys(dsn, uid)
    return {"ok": True, "items": rows}


@router.post(
    "/api/api-keys",
    response_model=ApiKeyCreateResponse,
    summary="Create an API Key",
    description=(
        "Create a key and return its plaintext **exactly once** -- copy it now, "
        "the stored record keeps only the hash and the display prefix. "
        "`scopes` is a subset of `read|opds|write|admin`; a non-administrator "
        "cannot grant `admin`. `expires_in_days` (1-3650) is optional."
    ),
    responses={**_AUTH_ERROR_RESPONSES, 400: {"model": ErrorResponse, "description": "Invalid name, scopes or expiry."}},
)
def api_key_create(request: Request, payload: ApiKeyCreateRequest) -> dict[str, Any]:
    dsn = _require_dsn()
    user = _caller(request)
    requested = payload.scopes if isinstance(payload.scopes, list) else [payload.scopes]
    if not _is_admin(user) and any(str(s or "").strip() == "admin" for s in requested):
        # Refused BEFORE the insert: a non-administrator must not leave an
        # orphan row behind a rejected create.
        raise HTTPException(status_code=403, detail="administrator scope requires an administrator")
    try:
        result = create_api_key(
            dsn,
            str(user.get("uid") or ""),
            payload.name,
            payload.scopes,
            payload.expires_in_days,
            pepper=auth_pepper(),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return {
        "ok": True,
        "key": result["key"],
        "plaintext_key": result["plaintext_key"],
        "notice": "the plaintext key is shown once and cannot be recovered later",
    }


@router.delete(
    "/api/api-keys/{key_id}",
    response_model=ApiKeyRevokeResponse,
    summary="Revoke (or purge) an API Key",
    description=(
        "Revoke a key: it stops resolving immediately but the row stays for "
        "audit. Pass `purge=1` to delete the row instead. Own keys only, "
        "unless the caller is an administrator."
    ),
    responses={**_AUTH_ERROR_RESPONSES, 404: {"model": ErrorResponse, "description": "Key not found."}},
)
def api_key_revoke(request: Request, key_id: str, purge: bool = Query(default=False)) -> dict[str, Any]:
    dsn = _require_dsn()
    user = _caller(request)
    kid = str(key_id or "").strip()
    try:
        UUID(kid)
    except ValueError:
        # A malformed id is the client's mistake, not a lookup miss: the
        # `%s::uuid` cast below would otherwise answer 500.
        raise HTTPException(status_code=400, detail="invalid api key id")
    row = get_api_key(dsn, kid)
    if not row:
        raise HTTPException(status_code=404, detail="api key not found")
    if not _is_admin(user) and str(row.get("user_uid") or "") != str(user.get("uid") or ""):
        raise HTTPException(status_code=403, detail="this key belongs to another user")
    if purge:
        delete_api_key(dsn, kid)
    else:
        revoke_api_key(dsn, kid)
    return {"ok": True, "key_id": kid, "purged": bool(purge)}


@router.get(
    "/api/api-keys/scopes",
    response_model=dict[str, Any],
    summary="List the available scopes",
    description="The scope vocabulary the create endpoint accepts, with one-line meanings.",
    responses=_AUTH_ERROR_RESPONSES,
)
def api_key_scopes() -> dict[str, Any]:
    return {
        "ok": True,
        "scopes": [
            {"scope": "read", "description": "Read the stable external API (feeds, reader, thumbs, health)."},
            {"scope": "opds", "description": "Read-only credential reserved for the OPDS feed (same read surface)."},
            {"scope": "write", "description": "Write endpoints, still subject to the administrator gate."},
            {"scope": "admin", "description": "Configuration, system and management endpoints; requires an admin user."},
        ],
        "known": list(API_KEY_SCOPES),
    }
