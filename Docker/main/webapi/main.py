#!/usr/bin/env python3
import json
import logging
import os
import traceback
import uuid
from typing import Any
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from .core.constants import APP_CONFIG_FILE, STATIC_DIR
from .core.middleware import auth_guard
from .core.redact import redact_text, redact_value
from .routers import api_keys, auth, local_lib, media, opds, reader, search, settings, system, tasks, xp
from .services.config_service import apply_runtime_timezone, ensure_dirs

# ---------------------------------------------------------------------------
# ZING-9: the OpenAPI surface.
#
# * The version is read from the shipped `version.json` (the same file
#   `/version.json` serves) instead of a hardcoded string that had already
#   drifted four releases behind. A missing file falls back to the repository
#   copy used in development, then to a neutral placeholder -- the guard
#   scripts pin the real value, this only keeps the schema honest at runtime.
# * The tags split the surface in two: the stable external API (feeds,
#   reader, media, search, health, XP -- what an API Key's `read`/`opds`
#   scopes unlock) and the management API (config, system, tasks, local
#   library, keys -- what `write`/`admin` scopes and the admin gate govern).
# * Both auth schemes are registered in `components.securitySchemes` so the
#   docs UI can exercise either credential against any endpoint.
# ---------------------------------------------------------------------------

OPENAPI_TAGS = [
    {
        "name": "auth",
        "description": "Accounts, sessions, CSRF and the current user. Login and bootstrap are open; everything else needs a session cookie or an API Key.",
    },
    {
        "name": "api-keys",
        "description": "Management API: API Key credentials -- create (plaintext shown once), list, revoke. Callers with a key itself need the admin scope and an admin user.",
    },
    {
        "name": "home",
        "description": "Stable external API: library feeds (history / local / favorite), favorites and ratings. Read endpoints accept read/opds API Key scopes.",
    },
    {
        "name": "health",
        "description": "Stable external API: liveness and database probes.",
    },
    {
        "name": "media",
        "description": "Stable external API: gallery cover thumbnails with content-versioned caching.",
    },
    {
        "name": "reader",
        "description": "Stable external API: reader manifests, page images, sessions and reading progress.",
    },
    {
        "name": "opds",
        "description": "Stable external API: the OPDS 1.2 / OPDS-PSE / OpenSearch catalog under /opds -- read-only, HTTP Basic (API Key or account password), Bearer / X-API-Key and gated by the OPDS_ENABLED switch.",
    },
    {
        "name": "search",
        "description": "Stable external API: text / image / hybrid search. These are POST queries, so they need a write-capable key.",
    },
    {
        "name": "xp",
        "description": "Stable external API: reading statistics (the XP map).",
    },
    {
        "name": "local-lib",
        "description": "Management API: local library scan, upload, metadata editing, folders and deletes.",
    },
    {
        "name": "settings",
        "description": "Management API: configuration, setup wizard, provider models and translation tables.",
    },
    {
        "name": "system",
        "description": "Management API: process restart and the visual worker.",
    },
    {
        "name": "tasks",
        "description": "Management API: scheduled tasks, manual runs and the audit logs.",
    },
]

SECURITY_SCHEMES = {
    "BearerAuth": {
        "type": "http",
        "scheme": "bearer",
        "description": "Stateless API Key credential: `Authorization: Bearer <api_key>` (the `zgl_...` value shown once at creation).",
    },
    "ApiKeyAuth": {
        "type": "apiKey",
        "in": "header",
        "name": "X-API-Key",
        "description": "The same API Key credential in the `X-API-Key` header, for clients without bearer support.",
    },
    "BasicAuth": {
        "type": "http",
        "scheme": "basic",
        "description": "ZING-10: the credential OPDS clients speak. The password may be an API Key (`opds`/`read` scope, username = the key's account or the placeholder `opds`) or a `ui_users` account password.",
    },
}


def _app_version() -> str:
    """The version this process serves, read -- not hardcoded.

    Order: the shipped `webapi/static/version.json` (the Dockerfile copies the
    built bundle there), then the repository's `webapp/public/version.json`
    (development checkouts, where `static/` does not exist yet), then a
    neutral placeholder.
    """
    candidates = [
        STATIC_DIR / "version.json",
        Path(__file__).resolve().parents[1] / "webapp" / "public" / "version.json",
    ]
    for cand in candidates:
        try:
            payload = json.loads(cand.read_text(encoding="utf-8"))
        except Exception:
            continue
        version = str(payload.get("version") or "").strip()
        if version:
            return version
    return "0.0.0"


app = FastAPI(title="ZingLib Web API", version=_app_version(), openapi_tags=OPENAPI_TAGS)

_base_openapi = app.openapi


def _openapi_with_security_schemes() -> dict:
    schema = _base_openapi()
    schemes = schema.setdefault("components", {}).setdefault("securitySchemes", {})
    for name, scheme in SECURITY_SCHEMES.items():
        schemes.setdefault(name, scheme)
    # Review round 2: the auto-generated 422 schema described FastAPI's bare
    # HTTPValidationError, but the served body is the unified shape. Bring
    # the documented schema in line with what the handler returns.
    hv = (schema.get("components", {}).get("schemas") or {}).get("HTTPValidationError")
    if isinstance(hv, dict):
        props = hv.setdefault("properties", {})
        detail = props.get("detail")
        if isinstance(detail, dict):
            detail["description"] = "Validation entries ({loc, msg, type, input}), echoed inputs redacted."
        props.setdefault(
            "request_id",
            {"type": "string", "description": "Matches the X-Request-Id response header."},
        )
    return schema


app.openapi = _openapi_with_security_schemes

logger = logging.getLogger("zinglib.http")
REQUEST_ID_HEADER = "X-Request-Id"


class _StripQueryFromAccessLog(logging.Filter):
    """Access logs record the masked, query-free path.

    The query can carry a credential or a marker value, and so can the path
    segment itself (an API Key id is part of the URL). Both are dropped or
    masked here, matching the application log lines: path plus request id is
    what the access log needs in order to correlate a line with a request.
    Review round 2 left the path unmasked when the request had no query at
    all; the mask now applies unconditionally.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) >= 3 and isinstance(args[2], str):
            parts = list(args)
            parts[2] = redact_text(args[2].split("?", 1)[0])
            record.args = tuple(parts)
        elif not args and isinstance(record.msg, str):
            # A bare-message record (no positional args) still carries the
            # line; mask it the same way.
            record.msg = redact_text(record.msg)
        return True


logging.getLogger("uvicorn.access").addFilter(_StripQueryFromAccessLog())


def _log_path(request: Request) -> str:
    """The masked, query-free path of a request, for log lines.

    Test doubles hand the handlers a bare namespace instead of a Starlette
    URL, so the path is taken by attribute with a stringifiable fallback --
    the log line must never gain a crash of its own.
    """
    url = getattr(request, "url", None)
    raw = getattr(url, "path", None)
    if raw is None:
        raw = url if url is not None else ""
    return redact_text(str(raw))


def _truthy(raw: object) -> bool:
    return str(raw or "").strip().lower() in {"1", "true", "yes", "y", "on"}


def _expose_error_details() -> bool:
    """Whether an HTTP response may carry a traceback and the raw exception text.

    Off unless asked for. A deployment is expected to keep it off: the response
    gets a short request id and the log gets the traceback, so "what the user saw"
    and "what actually happened" stay correlatable without shipping internals.

    This reads the environment and the saved JSON config, never the database: it
    runs inside the error path, where a failing or hanging DB round-trip would
    take the error handler down with it.
    """
    env = os.getenv("DATA_UI_EXPOSE_TRACEBACK")
    if env is not None:
        return _truthy(env)
    try:
        payload = json.loads(APP_CONFIG_FILE.read_text(encoding="utf-8"))
    except Exception:
        return False
    values = payload.get("values") if isinstance(payload, dict) else None
    return _truthy((values or {}).get("DATA_UI_EXPOSE_TRACEBACK"))


def _request_id(request: Request | None) -> str:
    rid = str(getattr(getattr(request, "state", None), "request_id", "") or "")
    return rid or uuid.uuid4().hex[:12]


def _has_real_traceback(tb: str) -> bool:
    return bool(tb) and "Traceback" in tb and tb.strip().splitlines()[-1] != "NoneType: None"


def _split_env_csv(name: str, default: str = "") -> list[str]:
    raw = str(os.getenv(name, default) or "").strip()
    if not raw:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for part in raw.split(","):
        s = str(part or "").strip()
        if s and s not in seen:
            seen.add(s)
            out.append(s)
    return out


def _env_bool(name: str, default: bool = False) -> bool:
    raw = str(os.getenv(name, "1" if default else "0") or "").strip().lower()
    return raw in {"1", "true", "yes", "y", "on"}


async def _attach_request_id(request: Request, call_next):
    """Give every request an id and echo it back.

    Registered *last* (see the bottom of this module) so it is the outermost
    layer: a 401/403 that `auth_guard` returns before the route runs still
    carries the header and the log line, which is exactly the case an operator
    needs to correlate.
    """
    rid = str(request.headers.get(REQUEST_ID_HEADER) or "").strip() or uuid.uuid4().hex[:12]
    request.state.request_id = rid
    response = await call_next(request)
    response.headers[REQUEST_ID_HEADER] = rid
    return response


@app.exception_handler(HTTPException)
async def _http_exception_with_traceback(request: Request, exc: HTTPException) -> JSONResponse:
    tb = traceback.format_exc()
    rid = _request_id(request)
    # A route that raises `HTTPException(detail=str(exc))` is quoting a driver
    # error, and a driver error can quote the DSN it failed to reach. Mask at the
    # boundary so both the body and the log line are safe, without auditing every
    # route's exception handling.
    detail = redact_value(exc.detail)
    status = int(exc.status_code)
    payload: dict[str, object] = {"detail": detail}

    suppress_traceback = isinstance(detail, dict) and bool(detail.get("suppress_traceback"))
    if not suppress_traceback and tb and ("Errno 36" in tb or "file name too long" in tb.lower()):
        suppress_traceback = True
    if _expose_error_details() and not suppress_traceback:
        if isinstance(detail, dict) and detail.get("traceback"):
            payload["traceback"] = redact_text(detail.get("traceback") or "")
        elif _has_real_traceback(tb):
            payload["traceback"] = redact_text(tb)
    payload["request_id"] = rid

    # 4xx are the client's fault and happen on purpose (validation, 403, 404):
    # one line each, no stack. 5xx are ours, so the stack goes to the log.
    # Review round 2: the logged path drops its query string (a credential or
    # marker in the query has no place in the log) and is masked like the
    # detail -- the path segment itself can carry a key marker too.
    path = _log_path(request)
    if status >= 500:
        logger.error(
            "status=%s request_id=%s path=%s detail=%s\n%s",
            status, rid, path, redact_text(detail), redact_text(tb),
        )
    else:
        logger.warning("status=%s request_id=%s path=%s detail=%s", status, rid, path, redact_text(detail))
    return JSONResponse(status_code=status, content=payload, headers={REQUEST_ID_HEADER: rid})


@app.exception_handler(Exception)
async def _unhandled_exception_with_traceback(request: Request, exc: Exception) -> JSONResponse:
    tb = traceback.format_exc()
    rid = _request_id(request)
    path = _log_path(request)
    logger.error(
        "unhandled request_id=%s path=%s exc=%s\n%s",
        rid, path, redact_text(exc), redact_text(tb),
    )

    too_long = (isinstance(exc, OSError) and getattr(exc, "errno", None) == 36) or \
               (isinstance(exc, (OSError, ValueError)) and "too long" in str(exc).lower())
    if too_long:
        return JSONResponse(
            status_code=400,
            content={"detail": redact_text(exc), "request_id": rid},
            headers={REQUEST_ID_HEADER: rid},
        )
    content: dict[str, object] = {
        # The message itself can quote a DSN, a path or a provider payload, so it
        # stays in the log next to the same id unless the debug switch is on.
        "detail": f"internal error (ref {rid})",
        "request_id": rid,
    }
    if _expose_error_details():
        content["detail"] = f"internal error: {redact_text(exc)}"
        content["traceback"] = redact_text(tb)
    return JSONResponse(status_code=500, content=content, headers={REQUEST_ID_HEADER: rid})


def _safe_validation_detail(errors: Any) -> list[dict[str, Any]]:
    """The 422 detail list with raw inputs masked and every field JSON-safe.

    Review round 3: `exc.errors()` can carry bytes (a body the router never
    parsed, e.g. sent as `text/plain`) and bare secrets (the login password
    arriving as `input`), and a stray `ctx` entry can carry anything at all.
    Serialising those broke JSONResponse (a 500 where a 422 belonged) and
    put the credential into the log. The entry shape stays -- `loc` / `msg` /
    `type` plus a uniform `input` mask -- so clients reading the standard
    validation error keep working without ever seeing the offending value.
    """
    out: list[dict[str, Any]] = []
    for entry in errors if isinstance(errors, list) else []:
        if not isinstance(entry, dict):
            continue
        loc_raw = entry.get("loc")
        if isinstance(loc_raw, (list, tuple)):
            loc = [part if isinstance(part, (str, int)) else str(part) for part in loc_raw]
        elif loc_raw is not None:
            loc = [loc_raw if isinstance(loc_raw, (str, int)) else str(loc_raw)]
        else:
            loc = []
        msg = entry.get("msg")
        typ = entry.get("type")
        out.append(
            {
                "loc": loc,
                "msg": redact_text(str(msg)) if msg is not None else "",
                "type": str(typ) if typ is not None else "",
                "input": "***",
            }
        )
    return out


@app.exception_handler(RequestValidationError)
async def _validation_error_with_request_id(request: Request, exc: RequestValidationError) -> JSONResponse:
    """422 in the unified shape: {detail, request_id}, redacted.

    `detail` keeps FastAPI's compatible list-of-entries structure (clients
    reading the standard validation error keep working); the echoed `input`
    values are masked at the boundary, and the id matches the response
    header so the body and the log line correlate like every other error.
    """
    rid = _request_id(request)
    detail = _safe_validation_detail(exc.errors())
    path = _log_path(request)
    # The log carries the request id, the masked path and the error types /
    # locations only -- never the offending values, which may be the
    # credential itself.
    logger.warning(
        "status=422 request_id=%s path=%s errors=%s",
        rid,
        path,
        ",".join(f"{e['type']}@{'.'.join(str(x) for x in e['loc'])}" for e in detail),
    )
    return JSONResponse(
        status_code=422,
        content={"detail": detail, "request_id": rid},
        headers={REQUEST_ID_HEADER: rid},
    )

app.add_middleware(
    CORSMiddleware,
    allow_origins=_split_env_csv("DATA_UI_CORS_ALLOW_ORIGINS", ""),
    allow_methods=_split_env_csv("DATA_UI_CORS_ALLOW_METHODS", "GET,POST,PUT,PATCH,DELETE,OPTIONS"),
    allow_headers=_split_env_csv("DATA_UI_CORS_ALLOW_HEADERS", "Accept,Authorization,Content-Type,X-CSRF-Token"),
    allow_credentials=_env_bool("DATA_UI_CORS_ALLOW_CREDENTIALS", False),
)
app.middleware("http")(auth_guard)
# Outer-most on purpose (Starlette applies the last registered middleware first):
# the id has to exist before `auth_guard` can reject a request, otherwise the
# 401/403 path -- the one worth correlating -- would be the only one without it.
app.middleware("http")(_attach_request_id)

app.include_router(auth.router)
app.include_router(api_keys.router)
app.include_router(search.router)
app.include_router(media.router)
app.include_router(reader.router)
app.include_router(opds.router)
app.include_router(settings.router)
app.include_router(tasks.router)
app.include_router(local_lib.router)
app.include_router(xp.router)
app.include_router(system.router)

if (STATIC_DIR / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(STATIC_DIR / "assets")), name="assets")

ensure_dirs()
apply_runtime_timezone()
