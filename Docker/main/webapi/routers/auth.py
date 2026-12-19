from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response

from ..core.schemas import (
    AuthChangePasswordRequest,
    AuthDeleteAccountRequest,
    AuthLoginRequest,
    AuthRecoveryPasswordChangeRequest,
    AuthRegisterRequest,
    AuthUpdateProfileRequest,
    AuthMeResponse,
    BootstrapResponse,
)
from ..core.middleware import AUTH_COOKIE_NAME, _auth_clear_cookie, _auth_set_cookie, _auth_ttl_hours
from ..services.auth_service import (
    _generate_recovery_token,
    auth_pepper,
    authenticate_user,
    bootstrap_status as auth_bootstrap_status,
    change_password as auth_change_password,
    check_login_rate_limit,
    check_recovery_login,
    clear_login_failures,
    create_session as auth_create_session,
    delete_account as auth_delete_account,
    force_change_password_by_username,
    get_session_user as auth_get_session_user,
    issue_recovery_csrf,
    issue_csrf_token,
    record_login_failure,
    PasswordTooShortError,
    UsernameTooShortError,
    register_first_admin,
    revoke_session as auth_revoke_session,
    update_username as auth_update_username,
)
from ..services.config_service import resolve_config
from ..services.db_service import db_dsn

router = APIRouter(tags=["auth"])


def _key_authed(request: Request) -> bool:
    """True when this request authenticated with an API Key, not a session.

    Review round 2: session-scoped routes (me / logout / csrf) must answer
    from the middleware's identity for key-authenticated requests instead of
    preferring -- or acting on -- a cookie session that belongs to someone
    else. The cookie-only paths below are untouched.
    """
    return bool(getattr(request.state, "auth_api_key", None))


def _key_auth_user(request: Request) -> dict[str, Any]:
    """The API Key identity of a key-authenticated request, else {}."""
    if not _key_authed(request):
        return {}
    return dict(getattr(request.state, "auth_user", {}) or {})


@router.get(
    "/api/auth/bootstrap",
    response_model=BootstrapResponse,
    summary="Bootstrap status",
    description="Whether the database is ready, configured and initialized -- the first call every client makes. Open before authentication.",
)
def auth_bootstrap(request: Request) -> dict[str, Any]:
    dsn = db_dsn()
    if not dsn:
        return {
            "ok": True,
            "db_ready": False,
            "configured": False,
            "initialized": False,
            "user_configured": False,
            "user_count": 0,
            "is_admin_session": False,
            "setup_required": True,
        }
    try:
        st = auth_bootstrap_status(dsn)
    except Exception as e:
        return {
            "ok": True,
            "db_ready": False,
            "configured": False,
            "initialized": False,
            "user_configured": False,
            "user_count": 0,
            "is_admin_session": False,
            "setup_required": True,
            "db_error": str(e),
        }

    token = str(request.cookies.get(AUTH_COOKIE_NAME) or "").strip()
    is_admin_session = False
    if token:
        try:
            user = auth_get_session_user(dsn, token)
            role = str((user or {}).get("role") or "").lower()
            is_admin_session = role == "admin"
        except Exception:
            is_admin_session = False

    return {
        "ok": True,
        "db_ready": True,
        **st,
        "is_admin_session": is_admin_session,
        "setup_required": not bool(st.get("initialized")),
    }


def _credential_error_detail(exc: Exception) -> dict[str, Any]:
    """A shape the UI can turn into its own language.

    `{code, field, min_length, message}` instead of a bare developer string: the
    frontend maps `code` to a localised hint, and `message` stays as the English
    fallback for any client that does not know the code yet.
    """
    return {
        "code": str(getattr(exc, "code", "invalid_credential")),
        "field": str(getattr(exc, "field", "")),
        "min_length": int(getattr(exc, "min_length", 0) or 0),
        "message": str(exc),
    }


@router.post("/api/auth/register-admin")
def auth_register_admin(req: AuthRegisterRequest, request: Request, response: Response) -> dict[str, Any]:
    dsn = db_dsn()
    if not dsn:
        raise HTTPException(status_code=503, detail="database is not configured")
    try:
        user = register_first_admin(dsn, req.username, req.password, pepper=auth_pepper())
        cfg, _ = resolve_config()
        token, sess = auth_create_session(
            dsn,
            str(user.get("uid") or ""),
            _auth_ttl_hours(cfg),
            ip=str(request.client.host if request.client else ""),
            user_agent=str(request.headers.get("user-agent") or ""),
        )
        _auth_set_cookie(response, token, cfg, csrf_token=str(sess.get("csrf_token") or ""), request=request)
        return {"ok": True, "user": user, "session": sess}
    except PermissionError as e:
        raise HTTPException(status_code=409, detail=str(e))
    except (PasswordTooShortError, UsernameTooShortError) as e:
        raise HTTPException(status_code=400, detail=_credential_error_detail(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"register failed: {e}")


@router.post("/api/auth/login")
def auth_login(req: AuthLoginRequest, request: Request, response: Response) -> dict[str, Any]:
    dsn = db_dsn()
    if not dsn:
        raise HTTPException(status_code=503, detail="database is not configured")
    ip = str(request.client.host if request.client else "")

    try:
        st = auth_bootstrap_status(dsn)
        if not bool(st.get("configured")):
            raise HTTPException(status_code=409, detail="admin is not configured")
        allow, wait_s = check_login_rate_limit(ip, req.username)
        if not allow:
            raise HTTPException(status_code=429, detail=f"too many failed logins, retry in {wait_s}s")
        user = authenticate_user(dsn, req.username, req.password, pepper=auth_pepper())
        if not user:
            record_login_failure(ip, req.username)
            raise HTTPException(status_code=401, detail="invalid username or password")
        clear_login_failures(ip, req.username)
        cfg, _ = resolve_config()
        token, sess = auth_create_session(
            dsn,
            str(user.get("uid") or ""),
            _auth_ttl_hours(cfg),
            ip=ip,
            user_agent=str(request.headers.get("user-agent") or ""),
        )
        _auth_set_cookie(response, token, cfg, csrf_token=str(sess.get("csrf_token") or ""), request=request)
        return {"ok": True, "user": user, "session": sess}
    except HTTPException:
        raise
    except Exception as e:
        err_str = str(e).lower()
        if (
            "connection" in err_str
            or "operationalerror" in err_str
            or "password authentication failed" in err_str
            or "failed to resolve host" in err_str
            or "name or service not known" in err_str
        ):
            if check_recovery_login(req.password):
                cfg, _ = resolve_config()
                try:
                    token = _generate_recovery_token(pepper=auth_pepper())
                    csrf = issue_recovery_csrf(token, pepper=auth_pepper())
                except ValueError as ve:
                    raise HTTPException(status_code=503, detail=str(ve))
                _auth_set_cookie(response, token, cfg, csrf_token=csrf, request=request)
                return {
                    "ok": True,
                    "user": {
                        "uid": "recovery_uid",
                        "username": "emergency_admin",
                        "role": "recovery",
                    },
                    "session": {"sid": "recovery_session", "expires_at": "", "csrf_token": csrf},
                    "recovery_mode": True,
                }
        raise


@router.post("/api/auth/verify-password")
def auth_verify_password(req: AuthLoginRequest) -> dict[str, Any]:
    dsn = db_dsn()
    if not dsn:
        raise HTTPException(status_code=503, detail="database is not configured")
    try:
        user = authenticate_user(dsn, req.username, req.password, pepper=auth_pepper())
        if not user and not check_recovery_login(req.password):
            raise HTTPException(status_code=401, detail="invalid username or password")
    except HTTPException:
        raise
    except Exception:
        if not check_recovery_login(req.password):
            raise HTTPException(status_code=401, detail="invalid username or password")
    return {"ok": True}


@router.post("/api/auth/logout")
def auth_logout(request: Request, response: Response) -> dict[str, Any]:
    dsn = db_dsn()
    cfg, _ = resolve_config()
    token = str(request.cookies.get(AUTH_COOKIE_NAME) or "").strip()
    if _key_authed(request):
        # A stateless caller has no session of its own, and revoking the
        # cookie session it happened to carry would act on *another* identity
        # through the key's CSRF exemption. Leave the session alone.
        return {"ok": True, "revoked": False}
    if dsn and token:
        try:
            auth_revoke_session(dsn, token)
        except Exception:
            pass
    _auth_clear_cookie(response, cfg)
    return {"ok": True}


@router.get(
    "/api/auth/me",
    response_model=AuthMeResponse,
    summary="The current caller",
    description="The session user -- or, for a stateless request, the API Key's user. Open to any valid credential.",
)
def auth_me(request: Request) -> dict[str, Any]:
    dsn = db_dsn()
    if not dsn:
        raise HTTPException(status_code=503, detail="database is not configured")
    # Review round 2: the API Key identity wins whenever the request is
    # key-authenticated, cookie or not -- a key plus an unrelated (or stale)
    # session cookie must not switch the answer to the cookie's user, nor
    # answer 401 because that cookie expired.
    key_user = _key_auth_user(request)
    if str(key_user.get("uid") or ""):
        st = auth_bootstrap_status(dsn)
        return {
            "ok": True,
            "user": {
                "uid": str(key_user.get("uid") or ""),
                "username": str(key_user.get("username") or ""),
                "role": str(key_user.get("role") or ""),
                "auth_method": "api_key",
            },
            "initialized": bool(st.get("initialized")),
        }
    token = str(request.cookies.get(AUTH_COOKIE_NAME) or "").strip()
    if not token:
        raise HTTPException(status_code=401, detail="not logged in")
    user = auth_get_session_user(dsn, token)
    if not user:
        raise HTTPException(status_code=401, detail="invalid session")
    st = auth_bootstrap_status(dsn)
    return {"ok": True, "user": user, "initialized": bool(st.get("initialized"))}


@router.get("/api/auth/csrf")
def auth_csrf(request: Request, response: Response) -> dict[str, Any]:
    dsn = db_dsn()
    if not dsn:
        raise HTTPException(status_code=503, detail="database is not configured")
    if _key_authed(request):
        # CSRF binds a token to a session; a key-authenticated request has no
        # session and must not rotate the cookie session's token as a side
        # effect. The key client never needs the token.
        return {"ok": True, "csrf_token": ""}
    token = str(request.cookies.get(AUTH_COOKIE_NAME) or "").strip()
    if not token:
        raise HTTPException(status_code=401, detail="not logged in")
    user = auth_get_session_user(dsn, token)
    if not user:
        raise HTTPException(status_code=401, detail="invalid session")
    cfg, _ = resolve_config()
    csrf_token = issue_csrf_token(dsn, token)
    _auth_set_cookie(response, token, cfg, csrf_token=csrf_token, request=request)
    # `auth_guard` refreshes cookies *after* the route runs. When a session is
    # extended, it would otherwise rewrite `zgl_csrf` with the token the browser
    # sent on this request -- the old one -- while the body carries the freshly
    # issued token. The browser then stores the old cookie and every mutating
    # request fails CSRF verification until the page is reloaded. Mark the token
    # so the guard's refresh keeps the value this route just issued.
    request.state.auth_csrf_issued = csrf_token
    return {"ok": True, "csrf_token": csrf_token}


@router.put("/api/auth/profile")
def auth_profile_update(req: AuthUpdateProfileRequest, request: Request) -> dict[str, Any]:
    dsn = db_dsn()
    if not dsn:
        raise HTTPException(status_code=503, detail="database is not configured")
    user = dict(getattr(request.state, "auth_user", {}) or {})
    uid = str(user.get("uid") or "")
    if not uid:
        raise HTTPException(status_code=401, detail="not logged in")
    try:
        updated = auth_update_username(dsn, uid, req.username)
        return {"ok": True, "user": updated}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"update profile failed: {e}")


@router.put("/api/auth/password")
def auth_password_update(req: AuthChangePasswordRequest, request: Request, response: Response) -> dict[str, Any]:
    dsn = db_dsn()
    if not dsn:
        raise HTTPException(status_code=503, detail="database is not configured")
    user = dict(getattr(request.state, "auth_user", {}) or {})
    uid = str(user.get("uid") or "")
    role = str(user.get("role") or "")
    token = str(request.cookies.get(AUTH_COOKIE_NAME) or "").strip()
    if not token:
        raise HTTPException(status_code=401, detail="not logged in")
    if role != "recovery" and not uid:
        raise HTTPException(status_code=401, detail="not logged in")
    try:
        if role == "recovery":
            force_change_password_by_username(dsn, req.username, req.new_password, pepper=auth_pepper())
        else:
            auth_change_password(dsn, uid, req.old_password, req.new_password, pepper=auth_pepper())
    except (PasswordTooShortError, UsernameTooShortError) as e:
        raise HTTPException(status_code=400, detail=_credential_error_detail(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"change password failed: {e}")
    cfg, _ = resolve_config()
    _auth_clear_cookie(response, cfg)
    return {"ok": True, "message": "password changed, please login again"}


@router.post("/api/auth/recovery-password-change")
def auth_recovery_password_change(req: AuthRecoveryPasswordChangeRequest) -> dict[str, Any]:
    """Change a password with a recovery code instead of the old password.

    This is the "I still cannot get in" path taken from *inside* the app: the
    user is signed in (or in recovery mode) but cannot recall the password, so
    the change dialog offers the option to prove control with a recovery code
    instead. The code is burned on success -- `check_recovery_login` removes the
    matching hash from `DATA_UI_RECOVERY_CODES` -- and the write goes through
    `force_change_password_by_username`, which needs no old password and revokes
    the account's other sessions.

    The caller is *not* signed out. Recovering control and then being thrown
    back to the login gate would be a strange way to prove it, and the session
    survives the change anyway (`force_change_password_by_username` revokes
    every session *except* by uid, so the current one is dropped too -- the
    response therefore tells the client to re-authenticate, and the front end
    keeps the user on the account panel with a fresh login instead of
    pretending the session is intact).
    """
    dsn = db_dsn()
    if not dsn:
        raise HTTPException(status_code=503, detail="database is not configured")
    username = str(req.username or "").strip()
    code = str(req.recovery_code or "").strip()
    if not username or not code:
        raise HTTPException(status_code=400, detail="username and recovery code are required")
    # Burn first: a wrong code must not consume one, but a right one must never
    # be reusable even if the write below fails for another reason.
    if not check_recovery_login(code):
        raise HTTPException(status_code=401, detail="invalid recovery code")
    try:
        force_change_password_by_username(dsn, username, req.new_password, pepper=auth_pepper())
    except (PasswordTooShortError, UsernameTooShortError) as e:
        raise HTTPException(status_code=400, detail=_credential_error_detail(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"recovery password change failed: {e}")
    return {"ok": True, "requires_login": True}


@router.delete("/api/auth/account")
def auth_account_delete(req: AuthDeleteAccountRequest, request: Request, response: Response) -> dict[str, Any]:
    dsn = db_dsn()
    if not dsn:
        raise HTTPException(status_code=503, detail="database is not configured")
    user = dict(getattr(request.state, "auth_user", {}) or {})
    uid = str(user.get("uid") or "")
    if not uid:
        raise HTTPException(status_code=401, detail="not logged in")
    try:
        auth_delete_account(dsn, uid, req.password, pepper=auth_pepper())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"delete account failed: {e}")
    cfg, _ = resolve_config()
    _auth_clear_cookie(response, cfg)
    return {"ok": True}
