import os
import re
import base64
from typing import Any

from fastapi import Request, Response
from fastapi.responses import JSONResponse

from .config_values import as_bool as _as_bool
from ..services.auth_service import (
    auth_pepper,
    authenticate_user,
    bootstrap_status as auth_bootstrap_status,
    get_session_user as auth_get_session_user,
    verify_recovery_csrf,
    verify_csrf,
)
from ..services.api_key_service import resolve_api_key, touch_api_key_last_used
from ..services.db_service import db_dsn
from ..services.config_service import resolve_config

AUTH_COOKIE_NAME = "zgl_session"
AUTH_CSRF_COOKIE_NAME = "zgl_csrf"
API_KEY_HEADER = "X-API-Key"
_BEARER_RE = re.compile(r"(?i)^bearer\s+(.+)$")
MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
AUTH_ALLOW_PATHS = {
    "/api/auth/bootstrap",
    "/api/auth/register-admin",
    "/api/auth/login",
}
SETUP_OPEN_PATHS = {
    "/api/config",
    "/api/config/schema",
    "/api/setup/status",
    "/api/setup/validate-db",
}
RECOVERY_ALLOWED_ENDPOINTS = {
    "/api/config",
    "/api/config/schema",
    "/api/auth/password",
    "/api/auth/logout",
}
# Mutating endpoints that act only on the caller's own account or session. They
# stay open to every authenticated role: "administrator required" is about
# touching the library, the global config and the process, not about a user
# renaming themselves or changing their own password.
#
# `/api/auth/recovery-password-change` belongs here for the same reason: it
# writes one account's `password_hash` and nothing else, and the account is
# named by the *body*, not by the session -- which is precisely what lets a
# locked-out administrator use it. It is not a hole: the caller must still hold
# a valid session (the guard above has already checked that) and present a
# recovery code that has never been used, which is burned on success.
SELF_SERVICE_PATHS = {
    "/api/auth/account",
    "/api/auth/logout",
    "/api/auth/password",
    "/api/auth/profile",
    "/api/auth/recovery-password-change",
    "/api/auth/verify-password",
    # ZING-9: a key panel manages the caller's OWN credentials and nothing
    # else -- the same "acts only on the caller's own account" contract as
    # the paths above, so an ordinary user may create and revoke their own
    # keys without the administrator gate.
    "/api/api-keys",
    "/api/api-keys/{key_id}",
}

# Parameterised self-service entries match by the prefix up to their first
# `{...}` parameter: a concrete request path carries the UUID, never the
# template, so `/api/api-keys/{key_id}` stands for `/api/api-keys/...`.
# Review round 1: the exact-string check made an ordinary user's
# `DELETE /api/api-keys/<uuid>` answer 403 -- the template could never equal
# the concrete path.
SELF_SERVICE_PREFIXES = tuple(
    p.split("{", 1)[0] for p in sorted(SELF_SERVICE_PATHS) if "{" in p
)


def is_self_service_path(path: str) -> bool:
    """True when `path` is, or instantiates, a self-service route."""
    return path in SELF_SERVICE_PATHS or any(
        str(path or "").startswith(pre) for pre in SELF_SERVICE_PREFIXES
    )

# ---------------------------------------------------------------------------
# ZING-9: API Key scope groups, centralized so the rule lives in one place.
#
# A request that carries an API Key (Bearer or X-API-Key) is checked against
# these groups BEFORE the route runs:
#
#   * API_KEY_ADMIN_PREFIXES -- configuration / system / management surface.
#     Needs the `admin` scope AND the owning user's `admin` role, so a key
#     can never widen the account behind it.
#   * any mutating method outside those prefixes -- needs `write`.
#   * GETs on the stable external read surface (feeds, reader, thumbs,
#     health, XP) -- need `read` or `opds` (or `write`/`admin`, which imply
#     reading). A read-only key touching a write method or a management
#     prefix is refused; that is the OPDS-shaped guarantee ZING-10 builds on.
#
# Cookie sessions keep their original path through the guard untouched: these
# groups only apply to stateless key requests.
# ---------------------------------------------------------------------------
API_KEY_ADMIN_PREFIXES = (
    "/api/api-keys",
    "/api/config",
    "/api/setup/",
    "/api/system/",
    "/api/tasks",
    "/api/task/",
    "/api/schedule",
    "/api/audit/",
    "/api/models/",
    "/api/provider/",
    "/api/translation/",
    "/api/internal/",
    "/api/visual-task/",
    "/api/db/",
    "/api/local-lib/",
)
API_KEY_READ_STABLE_PREFIXES = (
    "/api/health",
    "/api/home/history",
    "/api/home/local",
    "/api/home/favorite",
    "/api/home/filter/",
    "/api/reader/",
    "/api/thumb/",
    "/api/xp-map",
    "/api/auth/me",
    # CSRF is session-scoped, but a key client may still query it: the route
    # answers "" for key-authenticated requests and never touches the cookie
    # session (review round 2).
    "/api/auth/csrf",
)

# Documentation endpoints: the OpenAPI surface is part of the API, not part of
# the app shell, so anonymous probes are refused unless an administrator turns
# `DATA_UI_DOCS_ANONYMOUS` on (default off).
DOCS_PATHS = frozenset({"/docs", "/redoc", "/openapi.json"})
DOCS_PATH_PREFIXES = ("/docs/",)

# ---------------------------------------------------------------------------
# ZING-10: the OPDS catalog (/opds/*) has its own credential story.
#
# OPDS clients (Tachiyomi / Mihon / Panels / KyBook / Moon+ Reader) speak
# HTTP Basic, so `/opds/*` accepts, in order:
#
#   1. `Authorization: Bearer <api_key>` / `X-API-Key` -- the ZING-9 key,
#      needing the `opds` or `read` scope (a `write`/`admin`-only key does
#      NOT pass: the catalog is read-only, and the plan keeps the OPDS gate
#      explicit instead of borrowing /api's implicit read);
#   2. HTTP Basic whose password is an API Key -- the username must be the
#      key's owning account name or the agreed placeholder `opds`;
#   3. HTTP Basic against `ui_users` (username + password), so a traditional
#      client can log in with the account it already has.
#
# Cookie sessions deliberately do NOT bypass this: the catalog is for
# readers, not for the browser session. Everything failing lands on one 401
# carrying `WWW-Authenticate: Basic realm="ZingLib OPDS"`, which is what
# turns the prompt up in the client. The `OPDS_ENABLED` switch is checked
# BEFORE any credential: off means every /opds path is a plain 404.
# ---------------------------------------------------------------------------
OPDS_BASIC_REALM = "ZingLib OPDS"
OPDS_KEY_SCOPES = {"opds", "read"}
OPDS_PLACEHOLDER_USERNAMES = {"opds"}


def _path_in_prefixes(path: str, prefixes: tuple[str, ...]) -> bool:
    return any(path == p or path.startswith(p) for p in prefixes)


def _extract_api_key(request: Request) -> str:
    """The presented credential, from either accepted header, or ""."""
    auth = str(request.headers.get("authorization") or "").strip()
    if auth:
        m = _BEARER_RE.match(auth)
        if m:
            return str(m.group(1) or "").strip()
    return str(request.headers.get(API_KEY_HEADER) or "").strip()


def api_key_scope_denial(scopes: Any, role: str, path: str, method: str) -> str:
    """Why a key may not make this request -- "" when it may.

    Centralized per the plan: one (method, path) rule table, no per-route
    scope annotations to forget. Returns the refusal detail for the 403 body.
    """
    scope_set = {str(s) for s in (scopes or [])}
    can_read = bool(scope_set & {"read", "opds", "write", "admin"})
    can_write = bool(scope_set & {"write", "admin"})
    is_admin = str(role or "").strip() == "admin"

    if _path_in_prefixes(path, API_KEY_ADMIN_PREFIXES):
        if "admin" not in scope_set:
            return "admin scope required for this endpoint"
        if not is_admin:
            return "administrator role required for this endpoint"
        return ""
    if method.upper() in MUTATING_METHODS:
        if not can_write:
            return "write scope required for this endpoint"
        # The cookie flow's admin gate applies to keys as well: writes stay
        # administrator-only except the self-service paths above.
        if not is_admin and not is_self_service_path(path):
            return "administrator required"
        return ""
    if _path_in_prefixes(path, API_KEY_READ_STABLE_PREFIXES):
        if not can_read:
            return "read scope required for this endpoint"
        return ""
    return "api key scope does not cover this endpoint"


def _api_key_auth_user(key: dict[str, Any]) -> dict[str, Any]:
    """The `request.state.auth_user` shape routes already read."""
    return {
        "sid": "",
        "uid": str(key.get("uid") or ""),
        "username": str(key.get("username") or ""),
        "role": str(key.get("role") or "user"),
        "expires_at": str(key.get("expires_at") or ""),
        "extended": False,
        "api_key_id": str(key.get("key_id") or ""),
    }


def _docs_anonymous_enabled() -> bool:
    try:
        cfg, _ = resolve_config()
    except Exception:
        return False
    return _as_bool(cfg.get("DATA_UI_DOCS_ANONYMOUS"), False)


def _opds_enabled() -> bool:
    """The ZING-10 feature switch, read per request (settings autosave)."""
    try:
        cfg, _ = resolve_config()
    except Exception:
        return True
    return _as_bool(cfg.get("OPDS_ENABLED"), True)


def _opds_denial(request: Request, status: int, detail: str, *, challenge: bool = True) -> JSONResponse:
    """A refusal on /opds that carries the Basic challenge on 401.

    The `WWW-Authenticate` header is what makes clients show the credential
    prompt instead of treating the catalog as broken, so every 401 here
    carries it; other refusals (404 switch, 405 write method, 503 no DB) do
    not challenge.
    """
    rid = str(getattr(getattr(request, "state", None), "request_id", "") or "")
    content: dict[str, object] = {"detail": detail}
    if rid:
        content["request_id"] = rid
    resp = JSONResponse(status_code=status, content=content)
    if challenge and status == 401:
        resp.headers["WWW-Authenticate"] = f'Basic realm="{OPDS_BASIC_REALM}"'
    return resp


def _basic_credentials(request: Request) -> tuple[str, str]:
    """Decode `Authorization: Basic base64(user:pass)`; ("","") when absent."""
    auth = str(request.headers.get("authorization") or "").strip()
    if not auth:
        return "", ""
    m = re.match(r"(?i)^basic\s+(.+)$", auth)
    if not m:
        return "", ""
    try:
        decoded = base64.b64decode(str(m.group(1) or "").strip(), validate=False).decode("utf-8")
    except Exception:
        return "", ""
    user, _, password = decoded.partition(":")
    return user.strip(), password


async def _opds_guard(request: Request, call_next):
    """Gate every /opds path: switch first, then the three credentials."""
    # The switch comes FIRST: when OPDS is off, every /opds path answers 404
    # whatever the method -- a client must see "the catalog is not there",
    # not a method refusal against a catalog that does not exist.
    if not _opds_enabled():
        return _opds_denial(request, 404, "opds is disabled", challenge=False)
    method = str(request.method or "GET").upper()
    if method not in {"GET", "HEAD"}:
        # OPDS is strictly read-only; a write method is the client asking for
        # something the catalog never had.
        return _opds_denial(request, 405, "opds is read-only", challenge=False)
    dsn = db_dsn()
    if not dsn:
        return _opds_denial(request, 503, "database is not configured", challenge=False)

    # --- 1. Bearer / X-API-Key (same header pair as /api) ------------------
    raw_key = _extract_api_key(request)
    if raw_key:
        key = resolve_api_key(dsn, raw_key)
        if key and {str(s) for s in (key.get("scopes") or [])} & OPDS_KEY_SCOPES:
            request.state.auth_user = _api_key_auth_user(key)
            request.state.auth_api_key = {
                "key_id": str(key.get("key_id") or ""),
                "scopes": list(key.get("scopes") or []),
                "name": str(key.get("name") or ""),
            }
            touch_api_key_last_used(dsn, str(key.get("key_id") or ""))
            return await call_next(request)
        return _opds_denial(request, 401, "invalid api key for opds")

    # --- 2/3. HTTP Basic: API Key password first, then ui_users ------------
    username, password = _basic_credentials(request)
    if not username and not password:
        return _opds_denial(request, 401, "authentication required for opds")
    if password:
        key = resolve_api_key(dsn, password)
        if (
            key
            and {str(s) for s in (key.get("scopes") or [])} & OPDS_KEY_SCOPES
            and (
                username == str(key.get("username") or "")
                or username.lower() in OPDS_PLACEHOLDER_USERNAMES
            )
        ):
            request.state.auth_user = _api_key_auth_user(key)
            touch_api_key_last_used(dsn, str(key.get("key_id") or ""))
            return await call_next(request)
        user = authenticate_user(dsn, username, password, pepper=auth_pepper())
        if user:
            request.state.auth_user = {
                "sid": "",
                "uid": str(user.get("uid") or ""),
                "username": str(user.get("username") or ""),
                "role": str(user.get("role") or "user"),
                "expires_at": "",
                "extended": False,
                "api_key_id": "",
            }
            return await call_next(request)
    return _opds_denial(request, 401, "invalid credentials for opds")


async def _docs_guard(request: Request, call_next):
    """Gate /docs, /redoc and /openapi.json (ZING-9).

    Default: a logged-in session or a valid API Key. The admin switch
    `DATA_UI_DOCS_ANONYMOUS` opens the endpoints to anonymous probes.
    """
    if _docs_anonymous_enabled():
        return await call_next(request)
    token = str(request.cookies.get(AUTH_COOKIE_NAME) or "").strip()
    if token and not token.startswith("RECV::"):
        dsn = db_dsn()
        if dsn:
            try:
                user = auth_get_session_user(dsn, token)
            except Exception:
                user = None
            if user:
                request.state.auth_user = user
                return await call_next(request)
    raw_key = _extract_api_key(request)
    if raw_key:
        dsn = db_dsn()
        if dsn:
            key = resolve_api_key(dsn, raw_key)
            if key:
                request.state.auth_user = _api_key_auth_user(key)
                request.state.auth_api_key = {
                    "key_id": str(key.get("key_id") or ""),
                    "scopes": list(key.get("scopes") or []),
                    "name": str(key.get("name") or ""),
                }
                return await call_next(request)
    return _deny(request, 401, "authentication required for API docs")


def _deny(request: Request, status: int, detail: str) -> JSONResponse:
    """A JSON refusal that carries the request id.

    `auth_guard` answers *before* the route runs, so these responses never reach
    the exception handlers in `main` that attach the id. Without this the most
    common user-visible refusal ("administrator required", "authentication
    required") would be the one kind that cannot be matched to a log line.
    """
    rid = str(getattr(getattr(request, "state", None), "request_id", "") or "")
    content: dict[str, object] = {"detail": detail}
    if rid:
        content["request_id"] = rid
    return JSONResponse(status_code=status, content=content)


def _auth_ttl_hours(cfg: dict[str, Any] | None = None) -> int:
    src = cfg or {}
    try:
        return max(1, min(720, int(str(src.get("AUTH_SESSION_TTL_HOURS") or "72"))))
    except Exception:
        return 72


def _auth_cookie_secure(cfg: dict[str, Any] | None = None, request: Request | None = None) -> bool:
    """Whether the session cookies get the `Secure` attribute.

    Two ways to be secure and no way to be quietly insecure over TLS:

    * `AUTH_COOKIE_SECURE=1` forces it on, for a proxy that terminates TLS and
      forwards plain HTTP to this process.
    * Otherwise the attribute follows the scheme of the actual request, so an
      HTTPS deployment never ships a plaintext-only cookie by accident while a
      plain-HTTP local install keeps working (a `Secure` cookie would simply
      never be sent back, which looks like "the login form does nothing").
    """
    src = cfg or {}
    if _as_bool(src.get("AUTH_COOKIE_SECURE"), False):
        return True
    if request is None:
        return False
    scheme = str(getattr(getattr(request, "url", None), "scheme", "") or "").strip().lower()
    return scheme == "https"


def _auth_cookie_samesite() -> str:
    raw = str(os.getenv("DATA_UI_AUTH_COOKIE_SAMESITE", "strict") or "").strip().lower()
    if raw in {"strict", "lax", "none"}:
        return raw
    return "strict"


def _auth_set_cookie(
    resp: Response,
    token: str,
    cfg: dict[str, Any],
    csrf_token: str = "",
    request: Request | None = None,
) -> None:
    samesite = _auth_cookie_samesite()
    secure = _auth_cookie_secure(cfg, request)
    resp.set_cookie(
        key=AUTH_COOKIE_NAME,
        value=token,
        httponly=True,
        secure=secure,
        samesite=samesite,
        max_age=_auth_ttl_hours(cfg) * 3600,
        path="/",
    )
    if csrf_token:
        resp.set_cookie(
            key=AUTH_CSRF_COOKIE_NAME,
            value=str(csrf_token),
            httponly=False,
            secure=secure,
            samesite=samesite,
            max_age=_auth_ttl_hours(cfg) * 3600,
            path="/",
        )


def _auth_clear_cookie(resp: Response, cfg: dict[str, Any]) -> None:
    samesite = _auth_cookie_samesite()
    resp.delete_cookie(key=AUTH_COOKIE_NAME, path="/", samesite=samesite, secure=_auth_cookie_secure(cfg))
    resp.delete_cookie(key=AUTH_CSRF_COOKIE_NAME, path="/", samesite=samesite, secure=_auth_cookie_secure(cfg))


async def auth_guard(request: Request, call_next):
    p = str(request.url.path or "")
    method = str(request.method or "GET").upper()
    # ZING-9: the documentation endpoints are part of the API surface, gated
    # like one (session, key, or the admin's anonymous switch) instead of
    # being served to whatever probes them.
    if p in DOCS_PATHS or any(p.startswith(pre) for pre in DOCS_PATH_PREFIXES):
        return await _docs_guard(request, call_next)
    # ZING-10: the OPDS catalog has its own credential story (Basic first).
    # Exact prefix match: "/opds" and "/opds/..." only, never "/opdsfoo".
    if p == "/opds" or p.startswith("/opds/"):
        return await _opds_guard(request, call_next)
    if p.startswith("/api") and p not in AUTH_ALLOW_PATHS:
        # --- ZING-9: stateless API Key requests ---------------------------
        # Bearer / X-API-Key credentials skip cookies and CSRF entirely; the
        # scope groups above are the whole authorization story for them.
        raw_key = _extract_api_key(request)
        if raw_key:
            dsn = db_dsn()
            if not dsn:
                return _deny(request, 503, "database is not configured")
            key = resolve_api_key(dsn, raw_key)
            if not key:
                return _deny(request, 401, "invalid api key")
            denial = api_key_scope_denial(key.get("scopes"), key.get("role"), p, method)
            if denial:
                return _deny(request, 403, denial)
            request.state.auth_user = _api_key_auth_user(key)
            request.state.auth_api_key = {
                "key_id": str(key.get("key_id") or ""),
                "scopes": list(key.get("scopes") or []),
                "name": str(key.get("name") or ""),
            }
            touch_api_key_last_used(dsn, str(key.get("key_id") or ""))
            return await call_next(request)
        # --- cookie sessions: unchanged behaviour --------------------------
        token = str(request.cookies.get(AUTH_COOKIE_NAME) or "").strip()
        if token and token.startswith("RECV::"):
            user = auth_get_session_user("", token)
            if not user:
                return _deny(request, 401, "invalid session")
            user_role = str(user.get("role") or "")
            if user_role == "recovery":
                if p not in RECOVERY_ALLOWED_ENDPOINTS:
                    return _deny(request, 403, "recovery mode: limited access")
                if method in {"POST", "PUT", "PATCH", "DELETE"}:
                    csrf_cookie = str(request.cookies.get(AUTH_CSRF_COOKIE_NAME) or "")
                    csrf_header = str(request.headers.get("x-csrf-token") or "")
                    if not csrf_cookie or not csrf_header or csrf_cookie != csrf_header:
                        return _deny(request, 403, "csrf verification failed")
                    if not verify_recovery_csrf(token, csrf_header, pepper=auth_pepper()):
                        return _deny(request, 403, "csrf verification failed")
                request.state.auth_user = user
                return await call_next(request)
        dsn = db_dsn()
        if not dsn:
            if p in SETUP_OPEN_PATHS:
                return await call_next(request)
            return _deny(request, 503, "database is not configured")
        try:
            st = auth_bootstrap_status(dsn)
        except Exception:
            if p in SETUP_OPEN_PATHS:
                return await call_next(request)
            return _deny(request, 503, "auth service unavailable")
        if bool(st.get("configured")):
            if not token:
                return _deny(request, 401, "authentication required")

            cfg, _ = resolve_config()
            ttl_hours = _auth_ttl_hours(cfg)
            user = auth_get_session_user(dsn, token, ttl_hours=ttl_hours)
            if not user:
                return _deny(request, 401, "invalid session")
            user_role = str(user.get("role") or "")
            if user_role == "recovery":
                if p not in RECOVERY_ALLOWED_ENDPOINTS:
                    return _deny(request, 403, "recovery mode: limited access")

            # Every mutating route is administrator-only, except the ones that
            # only touch the caller's own account (SELF_SERVICE_PATHS above).
            # This used to be only documented ("Admin-only, like every mutating
            # route" on /api/system/restart) while the guard here checked nothing
            # but "is somebody logged in". The difference matters because three
            # routes are destructive in ways a GET never is: /api/system/restart
            # exits the process (a loop of it is a restart loop), the metadata
            # restore schedules that same restart from its own `finally`, and the
            # metadata write-back rewrites ComicInfo.xml and the sidecars on the
            # host disk.
            #
            # Today this is defence in depth rather than a live hole:
            # `register_first_admin` refuses to create a second account and the
            # only other role, `recovery`, is already pinned to four endpoints
            # above. But `role` is a real column and `authenticate_user` reports
            # anything it does not recognise as 'user', so the check belongs where
            # no future route can forget it.
            if (
                method in {"POST", "PUT", "PATCH", "DELETE"}
                and user_role != "admin"
                and not is_self_service_path(p)
            ):
                return _deny(request, 403, "administrator required")

            csrf_cookie = str(request.cookies.get(AUTH_CSRF_COOKIE_NAME) or "")
            if method in {"POST", "PUT", "PATCH", "DELETE"}:
                csrf_header = str(request.headers.get("x-csrf-token") or "")
                if not csrf_cookie or not csrf_header or csrf_cookie != csrf_header:
                    return _deny(request, 403, "csrf verification failed")
                if not verify_csrf(dsn, token, csrf_header):
                    return _deny(request, 403, "csrf verification failed")

            request.state.auth_user = user
            if user.get("extended"):
                request.state.auth_extend_cookies = (token, csrf_cookie, cfg)

    response = await call_next(request)

    extend_cookies = getattr(request.state, "auth_extend_cookies", None)
    if extend_cookies:
        t_val, c_val, cfg_val = extend_cookies
        # `/api/auth/csrf` issues a new token and sets its cookie. Refreshing the
        # session afterwards must keep that token, not overwrite it with the old
        # cookie from the request; otherwise the next mutating request answers 403
        # even though both the body and the browser appear to have a token.
        issued = str(getattr(request.state, "auth_csrf_issued", "") or "")
        if issued:
            c_val = issued
        _auth_set_cookie(response, t_val, cfg_val, csrf_token=c_val, request=request)

    return response
