#!/usr/bin/env python3
"""The ZING-9 API Key system, end to end at the unit level.

Covers, per the task's test requirements:

  * migration v1 -> v2 on a scratch database: the baseline applies alone, a
    row written under v1 survives the v2 migration, the engine is re-entrant;
  * `api_keys` creation: the plaintext is returned exactly once, only a peppered
    hash and a display prefix persist, and no plaintext column exists;
  * resolution rules: revoked / expired / disabled-owner keys do not resolve;
  * Bearer and X-API-Key authentication through the real middleware;
  * the scope table: read/opds keys are refused writes and management
    endpoints, writes need `write` (and the admin gate still applies),
    management needs `admin` scope plus an admin user;
  * /docs & /openapi.json: 401 by default, reachable with a session or a key,
    and anonymous once the admin switch is on;
  * redaction of the new credential shapes in logs and error bodies.

Runs with a database (CI injects POSTGRES_DSN; stages needing one SKIP
without it) and with the test extra for the TestClient stages:

    python -m webapi.test_api_keys
"""

from __future__ import annotations

import json
import threading
import hashlib
import os
import shutil
import sys
import tempfile
import time
import uuid
from pathlib import Path

sys.path.insert(0, "/app")

FAILURES: list[str] = []
CHECKS = 0


def check(ok: bool, label: str, detail: str = "") -> None:
    global CHECKS
    CHECKS += 1
    if ok:
        print(f"PASS  {label}" + (f"  |  {detail}" if detail else ""))
    else:
        print(f"FAIL  {label}" + (f"  |  {detail}" if detail else ""))
        FAILURES.append(label)


def skip(stage: str, reason: str) -> None:
    print(f"SKIP  {stage}: {reason}")


from webapi.core.middleware import (  # noqa: E402
    SELF_SERVICE_PATHS,
    api_key_scope_denial,
)
from webapi.core.redact import redact_text, redact_value  # noqa: E402
from webapi.main import app  # noqa: E402

try:
    from webapi.services.api_key_service import (  # noqa: E402
        API_KEY_PREFIX,
        API_KEY_SCOPES,
        create_api_key,
        delete_api_key,
        get_api_key,
        hash_api_key,
        installation_salt,
        list_api_keys,
        resolve_api_key,
        revoke_api_key,
    )
    from webapi.services.db_service import db_dsn  # noqa: E402
    from webapi.services.auth_service import create_session, revoke_session  # noqa: E402
    from webapi.core.middleware import AUTH_COOKIE_NAME, AUTH_CSRF_COOKIE_NAME  # noqa: E402
except Exception as e:  # pragma: no cover
    print(f"SKIP  everything: webapi import failed ({e})")
    raise SystemExit(1)

DSN = db_dsn()

# ---------------------------------------------------------------------------
# Stage 1: redaction (pure strings, no DB).
# ---------------------------------------------------------------------------

print("=" * 78)
print("ZING-9: API keys, scopes, docs gating, redaction")
print("=" * 78)

print("\n--- redaction of the new credential shapes ---")
raw = API_KEY_PREFIX + "AbC012_xYz987demoTokenValue"
out = redact_text(f"request headers: X-API-Key: {raw}")
check(raw not in out, "an X-API-Key value never reaches the log", out)
check("X-API-Key" in out, "the header name survives", out)
out = redact_text(f"Authorization: Bearer {raw}")
check(raw not in out, "a Bearer API key never reaches the log", out)
out = redact_text(f"key {raw} used by user")
check(raw not in out, "a bare zgl_ token never reaches the log", out)
check("zgl_***" in redact_text(raw), "the shape stays recognisable", redact_text(raw))
out = redact_value({"detail": f"bad credential {raw}", "request_id": "abc"})
check(raw not in str(out), "an error body carrying the key is masked", str(out))
out = redact_text("postgresql://postgres:hunter2@db:5432/x")
check("hunter2" not in out, "the pre-existing DSN masking is untouched", out)

# ---------------------------------------------------------------------------
# Stage 2: the scope table (pure logic, no DB).
# ---------------------------------------------------------------------------

print("\n--- the centralized scope table ---")
SCOPE_CASES = [
    # (scopes, role, path, method, allowed?)
    (["read"], "admin", "/api/home/local", "GET", True),
    (["opds"], "admin", "/api/reader/x/manifest", "GET", True),
    (["read"], "user", "/api/thumb/work/x", "GET", True),
    (["write"], "admin", "/api/home/local", "GET", True),
    (["read"], "admin", "/api/reader/x/session", "POST", False),
    (["read"], "admin", "/api/home/search/text", "POST", False),
    (["opds"], "user", "/api/auth/profile", "PUT", False),
    (["write"], "admin", "/api/home/favorite/toggle", "POST", True),
    (["write"], "user", "/api/home/favorite/toggle", "POST", False),
    (["write"], "user", "/api/auth/verify-password", "POST", True),
    (["read"], "admin", "/api/local-lib/meta/list", "GET", False),
    (["write"], "admin", "/api/config", "GET", False),
    (["admin"], "user", "/api/config", "GET", False),
    (["admin"], "admin", "/api/config", "GET", True),
    (["admin"], "admin", "/api/system/restart", "POST", True),
    (["read"], "admin", "/api/api-keys", "GET", False),
    (["admin"], "admin", "/api/api-keys", "GET", True),
    (["read"], "admin", "/api/nope", "GET", False),
]
for scopes, role, path, method, allowed in SCOPE_CASES:
    denial = api_key_scope_denial(scopes, role, path, method)
    check((denial == "") == allowed, f"{'+'.join(scopes)}/{role} {method} {path}", denial or "allowed")

check(
    "/api/api-keys" in SELF_SERVICE_PATHS and "/api/api-keys/{key_id}" in SELF_SERVICE_PATHS,
    "the key management paths are self-service (ordinary users manage their own keys)",
)
check(set(API_KEY_SCOPES) == {"read", "opds", "write", "admin"}, "the scope vocabulary is pinned", str(API_KEY_SCOPES))

# ---------------------------------------------------------------------------
# Stage 3: the OpenAPI surface (schema only, no DB).
# ---------------------------------------------------------------------------

print("\n--- the OpenAPI surface ---")
schema = app.openapi()
schemes = (schema.get("components") or {}).get("securitySchemes") or {}
check("BearerAuth" in schemes, "BearerAuth is registered", str(sorted(schemes)))
check("ApiKeyAuth" in schemes, "ApiKeyAuth is registered", str(sorted(schemes)))
check(
    schemes.get("ApiKeyAuth", {}).get("in") == "header" and schemes.get("ApiKeyAuth", {}).get("name") == "X-API-Key",
    "ApiKeyAuth points at the X-API-Key header",
)
version_file = Path("/app/webapi/static/version.json")
if not version_file.exists():
    # The repository layout: this file sits in Docker/main/webapi/, so the
    # development copy of version.json is one parent up plus webapp/public
    # (CI mounts the built dist elsewhere and has no /app at all).
    version_file = Path(__file__).resolve().parents[1] / "webapp" / "public" / "version.json"
try:
    expected_version = str(json.loads(version_file.read_text(encoding="utf-8")).get("version") or "")
except Exception:
    expected_version = ""
info_version = str((schema.get("info") or {}).get("version") or "")
check(
    bool(expected_version) and info_version == expected_version,
    "the OpenAPI version is read from version.json, not hardcoded",
    f"schema={info_version!r} version.json={expected_version!r}",
)
tag_names = {str(t.get("name")) for t in (schema.get("tags") or [])}
check({"home", "health", "reader", "media", "search", "xp", "api-keys"} <= tag_names, "the stable/management tag split is published", str(sorted(tag_names)))
paths = schema.get("paths") or {}
api_ops = [(p, m) for p, o in paths.items() if p.startswith("/api") for m in o]
# Baseline (87ffeba, before ZING-9): 98 `/api` operations over 95 paths -- the
# task text's "104 routes" counts the six non-/api shell routes of system.py on
# top. ZING-9 adds exactly the four key-management operations and removes none,
# so the surface is pinned at the sum rather than at a loose ">=".
check(
    len(api_ops) == 102,
    "the route surface is the 98 baseline operations + the 4 key-management ones",
    f"{len(api_ops)} /api operations",
)
check(len([p for p in paths if p.startswith("/api")]) == 98, "the /api path count grew by the three key-management paths only", f"{len([p for p in paths if p.startswith('/api')])} paths")
check("/api/api-keys" in paths and "/api/api-keys/{key_id}" in paths, "the key management routes are in the schema")
for legacy in ("/api/home/local", "/api/reader/{arcid}/manifest", "/api/thumb/work/{arcid}", "/api/health", "/api/xp-map", "/api/auth/bootstrap"):
    check(legacy in paths, f"legacy route still served: {legacy}")
manifest_op = (paths.get("/api/reader/{arcid}/manifest") or {}).get("get") or {}
check(bool(manifest_op.get("response_model") or manifest_op.get("responses")), "the manifest endpoint documents its response")

# ---------------------------------------------------------------------------
# Stages below need a database.
# ---------------------------------------------------------------------------

if not DSN:
    skip("migration / service / HTTP stages", "no POSTGRES_DSN configured")
    print("\n" + "=" * 78)
    if FAILURES:
        print(f"FAILED {len(FAILURES)}/{CHECKS}")
        for name in FAILURES:
            print("  - " + name)
        sys.exit(1)
    print(f"ALL {CHECKS} CHECKS PASSED SUCCESSFULLY!")
    sys.exit(0)

import psycopg  # noqa: E402
from psycopg.rows import dict_row  # noqa: E402

from webapi.services.api_key_service import _parse_scopes  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import importlib.util  # noqa: E402

_engine_path = Path(__file__).resolve().parents[1] / "textIngest" / "db_migrations.py"
_spec = importlib.util.spec_from_file_location("db_migrations_under_test", _engine_path)
db_migrations = importlib.util.module_from_spec(_spec)
# Register BEFORE exec: the engine's `@dataclass` processing looks the module
# up in `sys.modules` to resolve its annotations.
sys.modules["db_migrations_under_test"] = db_migrations
_spec.loader.exec_module(db_migrations)  # type: ignore[union-attr]

MIGRATIONS_DIR = Path(__file__).resolve().parents[1] / "textIngest" / "migrations"


def _maintenance_dsn() -> str:
    """The same server, the `postgres` database -- for CREATE/DROP DATABASE."""
    head, sep, _ = DSN.rpartition("/")
    if not sep:
        return DSN
    return head + "/postgres"


def _scratch_dsn(name: str) -> str:
    head, sep, rest = DSN.rpartition("/")
    if not sep:
        return DSN
    db, _, query = rest.partition("?")
    suffix = ("?" + query) if query else ""
    return f"{head}/{name}{suffix}"


print("\n--- migration v1 -> v2 on a scratch database ---")
scratch_name = f"zing9_probe_{uuid.uuid4().hex[:8]}"
scratch_ok = True
try:
    with psycopg.connect(_maintenance_dsn(), autocommit=True) as conn:
        with conn.cursor() as cur:
            cur.execute(f'DROP DATABASE IF EXISTS "{scratch_name}"')
            cur.execute(f'CREATE DATABASE "{scratch_name}"')
except Exception as e:
    scratch_ok = False
    skip("migration stage", f"cannot create a scratch database ({e})")

if scratch_ok:
    scratch = _scratch_dsn(scratch_name)
    # A: the baseline alone -> schema v1, with a row written under v1.
    v1_dir = Path(tempfile.mkdtemp(prefix="zing9-v1-"))
    shutil.copy(MIGRATIONS_DIR / "0001_baseline.sql", v1_dir / "0001_baseline.sql")
    outcome, _ = db_migrations.apply_pending(scratch, migrations_dir=str(v1_dir))
    check(outcome.ok and outcome.current == 1, "v1 applies alone", outcome.message)
    legacy_uid = str(uuid.uuid4())
    with psycopg.connect(scratch) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO ui_users(uid, username, password_hash, role) VALUES (%s, %s, %s, 'admin')",
                (legacy_uid, f"v1user_{uuid.uuid4().hex[:6]}", "x" * 32),
            )
        conn.commit()
    # B: the full set upgrades v1 -> v2 without touching the v1 data.
    outcome, _ = db_migrations.apply_pending(scratch, migrations_dir=str(MIGRATIONS_DIR))
    check(outcome.ok and outcome.applied == [2] and outcome.current == 2, "v1 -> v2 applies migration 2", outcome.message)
    with psycopg.connect(scratch, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT max(version) AS v FROM schema_version")
            sv = (cur.fetchone() or {}).get("v")
            cur.execute("SELECT count(*) AS n FROM ui_users WHERE uid = %s::uuid", (legacy_uid,))
            survivor = int((cur.fetchone() or {}).get("n") or 0)
            cur.execute("SELECT to_regclass('public.api_keys') IS NOT NULL AS ok")
            has_table = bool((cur.fetchone() or {}).get("ok"))
    check(sv == 2, "schema_version is 2 after the upgrade", str(sv))
    check(survivor == 1, "the v1-era user row survived the upgrade")
    check(has_table, "api_keys exists after the upgrade")
    # C: re-entrance -- a second run is a no-op.
    outcome, _ = db_migrations.apply_pending(scratch, migrations_dir=str(MIGRATIONS_DIR))
    check(outcome.ok and outcome.applied == [] and outcome.current == 2, "the migration is re-entrant", outcome.message)
    with psycopg.connect(_maintenance_dsn(), autocommit=True) as conn:
        with conn.cursor() as cur:
            cur.execute(f'DROP DATABASE IF EXISTS "{scratch_name}"')
    shutil.rmtree(v1_dir, ignore_errors=True)

# Review round 2: concurrent first use must not let one thread's salt win and
# orphan the others' hashes. Eight threads create on a virgin database; every
# plaintext must resolve in-process AND after the salt cache is dropped (the
# restart case), and the stored salt must never change afterwards.
print("\n--- concurrent first-use salt (review round 2) ---")
conc_name = f"zing9_conc_{uuid.uuid4().hex[:8]}"
conc_ok = True
try:
    with psycopg.connect(_maintenance_dsn(), autocommit=True) as conn:
        with conn.cursor() as cur:
            cur.execute(f'DROP DATABASE IF EXISTS "{conc_name}"')
            cur.execute(f'CREATE DATABASE "{conc_name}"')
except Exception as e:
    conc_ok = False
    skip("concurrent salt stage", f"cannot create a scratch database ({e})")

if conc_ok:
    import webapi.services.api_key_service as aks

    conc_dsn = _scratch_dsn(conc_name)
    outcome, _ = db_migrations.apply_pending(conc_dsn, migrations_dir=str(MIGRATIONS_DIR))
    check(outcome.ok and outcome.current == 2, "the concurrency scratch database migrates", outcome.message)
    conc_uid = str(uuid.uuid4())
    with psycopg.connect(conc_dsn) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO ui_users(uid, username, password_hash, role) VALUES (%s, %s, %s, 'admin')",
                (conc_uid, f"conc_{uuid.uuid4().hex[:6]}", "x" * 32),
            )
        conn.commit()
    conc_texts: list[str] = []
    conc_lock = threading.Lock()

    def _conc_worker() -> None:
        res = create_api_key(conc_dsn, conc_uid, "conc", ["read"])
        with conc_lock:
            conc_texts.append(str(res["plaintext_key"]))

    conc_threads = [threading.Thread(target=_conc_worker) for _ in range(8)]
    for t in conc_threads:
        t.start()
    for t in conc_threads:
        t.join()
    check(len(conc_texts) == 8, "8 concurrent creates all returned a plaintext", str(len(conc_texts)))
    salt_before = aks.installation_salt(conc_dsn)
    in_proc = sum(1 for x in conc_texts if aks.resolve_api_key(conc_dsn, x) is not None)
    check(in_proc == 8, "all 8 concurrent keys resolve in-process", f"{in_proc}/8")
    aks._SALT_CACHE.clear()  # simulate a process restart
    after_restart = sum(1 for x in conc_texts if aks.resolve_api_key(conc_dsn, x) is not None)
    check(after_restart == 8, "all 8 resolve after the salt cache is dropped (restart)", f"{after_restart}/8")
    salt_after = aks.installation_salt(conc_dsn)
    check(salt_after == salt_before and bool(salt_after), "the salt row is never overwritten afterwards", salt_before[:8])
    with psycopg.connect(_maintenance_dsn(), autocommit=True) as conn:
        with conn.cursor() as cur:
            cur.execute(f'DROP DATABASE IF EXISTS "{conc_name}"')

print("\n--- api_keys service: hashing, one-time plaintext, lifecycle ---")
# Self-heal: a database still at schema v1 (an image that predates this test's
# own migration step) gets migrated first, exactly like a container start would.
with psycopg.connect(DSN, row_factory=dict_row) as conn:
    with conn.cursor() as cur:
        cur.execute("SELECT to_regclass('public.api_keys') IS NOT NULL AS ok")
        has_api_keys = bool((cur.fetchone() or {}).get("ok"))
if not has_api_keys:
    _outcome, _ = db_migrations.apply_pending(DSN, migrations_dir=str(MIGRATIONS_DIR))
    check(_outcome.ok, "a stale v1 database migrates to v2 on demand", _outcome.message)

# A throwaway admin account so the suite never depends on a pre-seeded user.
admin_uid = str(uuid.uuid4())
admin_name = f"keyadmin_{uuid.uuid4().hex[:8]}"
disabled_uid = ""
with psycopg.connect(DSN) as conn:
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO ui_users(uid, username, password_hash, role) VALUES (%s, %s, %s, 'admin')",
            (admin_uid, admin_name, "x" * 32),
        )
    conn.commit()

plain_user_uid = str(uuid.uuid4())
with psycopg.connect(DSN) as conn:
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO ui_users(uid, username, password_hash, role) VALUES (%s, %s, %s, 'user')",
            (plain_user_uid, f"keyuser_{uuid.uuid4().hex[:8]}", "x" * 32),
        )
    conn.commit()

try:
    result = create_api_key(DSN, admin_uid, "unit-test-read", ["read"])
    plaintext = str(result.get("plaintext_key") or "")
    key_row = dict(result.get("key") or {})
    key_id = str(key_row.get("key_id") or "")
    check(plaintext.startswith(API_KEY_PREFIX), "the plaintext carries the zgl_ prefix", plaintext[:8])
    check(str(key_row.get("key_prefix") or "").startswith(API_KEY_PREFIX), "the stored prefix identifies the key", str(key_row.get("key_prefix")))
    check(str(key_row.get("key_prefix")) != plaintext, "the stored prefix is not the plaintext")

    with psycopg.connect(DSN, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT key_hash, scopes FROM api_keys WHERE key_id = %s::uuid", (key_id,))
            stored = cur.fetchone() or {}
    stored_hash = str(stored.get("key_hash") or "")
    check(stored_hash and stored_hash != plaintext, "the hash is not the plaintext")
    check(len(stored_hash) == 64, "the hash is a SHA-256 hex digest", f"len={len(stored_hash)}")
    # Review round 1: with no DATA_UI_AUTH_PEPPER in the environment the old
    # code degraded to a bare sha256(plaintext). The persisted installation
    # salt must keep the stored hash salted regardless.
    check(
        stored_hash != hashlib.sha256(plaintext.encode("utf-8")).hexdigest(),
        "the stored hash is not the bare SHA-256 of the plaintext (default env)",
    )
    check(
        stored_hash == hash_api_key(plaintext, salt=installation_salt(DSN)),
        "the stored hash equals the salted hash_api_key(plaintext)",
    )
    check(_parse_scopes(stored.get("scopes")) == ["read"], "the scopes persist as read", str(stored.get("scopes")))

    resolved = resolve_api_key(DSN, plaintext)
    check(bool(resolved) and str((resolved or {}).get("uid")) == admin_uid, "resolve finds the live key by plaintext")
    check(resolve_api_key(DSN, "zgl_does_not_exist_000000") is None, "an unknown key resolves to None")
    check(resolve_api_key(DSN, "") is None, "an empty credential resolves to None")

    listed = list_api_keys(DSN, admin_uid)
    mine = [r for r in listed if str(r.get("key_id")) == key_id]
    check(len(mine) == 1, "the list shows the key exactly once")
    check("plaintext_key" not in (mine[0] if mine else {}), "the list never carries a plaintext")
    check(bool(mine) and str(mine[0].get("key_prefix")) == str(key_row.get("key_prefix")), "the list shows the display prefix")

    # Expiry: a key whose expires_at is in the past does not resolve.
    expired = create_api_key(DSN, admin_uid, "unit-test-expired", ["read"], expires_in_days=1)
    with psycopg.connect(DSN) as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE api_keys SET expires_at = now() - interval '1 day' WHERE key_id = %s::uuid", (expired["key"]["key_id"],))
        conn.commit()
    check(resolve_api_key(DSN, expired["plaintext_key"]) is None, "an expired key does not resolve")

    # Disabled owner: the key stops resolving with the user.
    disabled_uid = str(uuid.uuid4())
    with psycopg.connect(DSN) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO ui_users(uid, username, password_hash, role) VALUES (%s, %s, %s, 'admin')",
                (disabled_uid, f"keydisabled_{uuid.uuid4().hex[:6]}", "x" * 32),
            )
        conn.commit()
    disabled_key = create_api_key(DSN, disabled_uid, "unit-test-disabled", ["read"])
    check(resolve_api_key(DSN, disabled_key["plaintext_key"]) is not None, "a disabled-owner key resolves until the owner is disabled")
    with psycopg.connect(DSN) as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE ui_users SET disabled = true WHERE uid = %s::uuid", (disabled_uid,))
        conn.commit()
    check(resolve_api_key(DSN, disabled_key["plaintext_key"]) is None, "a disabled owner stops the key resolving")

    # Revoke then purge.
    check(revoke_api_key(DSN, key_id, admin_uid) is True, "the first revoke changes a row")
    check(revoke_api_key(DSN, key_id, admin_uid) is False, "a second revoke is a no-op")
    check(resolve_api_key(DSN, plaintext) is None, "a revoked key does not resolve")
    check(get_api_key(DSN, key_id) is not None, "a revoked row stays for audit")
    check(delete_api_key(DSN, key_id, admin_uid) is True, "the purge removes the row")
    check(get_api_key(DSN, key_id) is None, "the purged row is gone")

    # Scope validation.
    try:
        create_api_key(DSN, admin_uid, "", ["read"])
        check(False, "an empty name is refused")
    except ValueError:
        check(True, "an empty name is refused")
    try:
        create_api_key(DSN, admin_uid, "x", ["read", "teleport"])
        check(False, "an unknown scope is refused")
    except ValueError:
        check(True, "an unknown scope is refused")
    try:
        create_api_key(DSN, admin_uid, "x", [])
        check(False, "an empty scope list is refused")
    except ValueError:
        check(True, "an empty scope list is refused")
finally:
    cleanup_uids = [u for u in (admin_uid, plain_user_uid, disabled_uid) if u]
    with psycopg.connect(DSN) as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM api_keys WHERE user_uid = ANY(%s::uuid[])", (cleanup_uids,))
            cur.execute("DELETE FROM ui_users WHERE uid = ANY(%s::uuid[])", (cleanup_uids,))
        conn.commit()

# ---------------------------------------------------------------------------
# Stage: HTTP behaviour through the real middleware (TestClient stages).
# ---------------------------------------------------------------------------

try:
    from fastapi.testclient import TestClient
except Exception as e:  # pragma: no cover
    TestClient = None
    _tc_error = e
else:
    _tc_error = None

if TestClient is None:
    skip("HTTP stages", f"fastapi.testclient unavailable ({_tc_error})")
else:
    print("\n--- HTTP: Bearer / X-API-Key authentication and the scope gates ---")
    # One client per logically independent caller group: TestClient carries a
    # cookie jar, and a jar polluted by one group's session cookies silently
    # authenticates the next group's "anonymous" or "other user" requests.
    def new_client():
        return TestClient(app)

    client = new_client()

    # Fresh credentials for the HTTP leg (the service leg cleaned itself up).
    http_admin_uid = str(uuid.uuid4())
    http_plain_uid = str(uuid.uuid4())
    http_plain2_uid = ""
    with psycopg.connect(DSN) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO ui_users(uid, username, password_hash, role) VALUES (%s, %s, %s, 'admin')",
                (http_admin_uid, f"httpadmin_{uuid.uuid4().hex[:6]}", "x" * 32),
            )
            cur.execute(
                "INSERT INTO ui_users(uid, username, password_hash, role) VALUES (%s, %s, %s, 'user')",
                (http_plain_uid, f"httpuser_{uuid.uuid4().hex[:6]}", "x" * 32),
            )
        conn.commit()

    read_key = create_api_key(DSN, http_admin_uid, "http-read", ["read"])
    read_plain = str(read_key["plaintext_key"])
    admin_key = create_api_key(DSN, http_admin_uid, "http-admin", ["read", "admin"])
    admin_plain = str(admin_key["plaintext_key"])
    plain_write_key = create_api_key(DSN, http_plain_uid, "http-plain-write", ["write"])
    plain_write_plain = str(plain_write_key["plaintext_key"])

    try:
        # Cookie session for the management endpoints (CSRF included).
        sess_token, sess = create_session(DSN, http_admin_uid, ttl_hours=1)
        cookies = {AUTH_COOKIE_NAME: str(sess_token), AUTH_CSRF_COOKIE_NAME: str(sess.get("csrf_token") or "")}
        csrf_headers = {"x-csrf-token": str(sess.get("csrf_token") or "")}

        r = client.post("/api/api-keys", json={"name": "via-http", "scopes": ["read"]}, cookies=cookies, headers=csrf_headers)
        check(r.status_code == 200, "cookie session creates a key", f"status={r.status_code}")
        body = r.json() if r.status_code == 200 else {}
        check(str(body.get("plaintext_key") or "").startswith(API_KEY_PREFIX), "the create response carries the one-time plaintext")
        check(str((body.get("key") or {}).get("key_prefix") or "").startswith(API_KEY_PREFIX), "the create response carries the masked row")

        r = client.post("/api/api-keys", json={"name": "no-csrf", "scopes": ["read"]}, cookies=cookies)
        check(r.status_code == 403, "the cookie flow still enforces CSRF", f"status={r.status_code}")

        r = client.get("/api/api-keys", cookies=cookies, headers=csrf_headers)
        check(r.status_code == 200, "cookie session lists keys", f"status={r.status_code}")
        listed = (r.json() or {}).get("items") if r.status_code == 200 else []
        check(any(str(x.get("name")) == "via-http" for x in (listed or [])), "the freshly created key is listed")

        # Bearer authentication.
        r = client.get("/api/health", headers={"Authorization": f"Bearer {read_plain}"})
        check(r.status_code == 200, "GET /api/health with Bearer read key", f"status={r.status_code}")
        # X-API-Key authentication.
        r = client.get("/api/health", headers={"X-API-Key": read_plain})
        check(r.status_code == 200, "GET /api/health with X-API-Key read key", f"status={r.status_code}")
        r = client.get("/api/health", headers={"X-API-Key": "zgl_bogus_bogus_bogus"})
        check(r.status_code == 401, "an invalid key is a 401", f"status={r.status_code}")

        # Scope gates over HTTP.
        r = client.post("/api/reader/probe/session", json={}, headers={"X-API-Key": read_plain})
        check(r.status_code == 403, "a read key is refused a POST (write method)", f"status={r.status_code}")
        r = client.get("/api/local-lib/meta/list", headers={"X-API-Key": read_plain})
        check(r.status_code == 403, "a read key is refused a management endpoint", f"status={r.status_code}")
        r = client.get("/api/api-keys", headers={"X-API-Key": read_plain})
        check(r.status_code == 403, "a read key is refused the key management surface", f"status={r.status_code}")
        r = client.get("/api/api-keys", headers={"X-API-Key": admin_plain})
        check(r.status_code == 200, "an admin key reaches the key management surface", f"status={r.status_code}")
        r = client.post("/api/home/favorite/toggle", json={}, headers={"X-API-Key": admin_plain})
        check(r.status_code not in (401, 403), "an admin+write-capable key passes the write gate", f"status={r.status_code}")
        r = client.post("/api/home/favorite/toggle", json={}, headers={"X-API-Key": plain_write_plain})
        check(r.status_code == 403, "a write key of a plain user is still admin-gated", f"status={r.status_code}")
        r = client.get("/api/home/local", headers={"X-API-Key": read_plain})
        check(r.status_code == 200, "a read key reaches the library feed", f"status={r.status_code}")

        # The management create endpoint refuses an admin scope from a plain user.
        plain_client = new_client()
        plain_cookies_token, plain_sess = create_session(DSN, http_plain_uid, ttl_hours=1)
        plain_cookies = {AUTH_COOKIE_NAME: str(plain_cookies_token), AUTH_CSRF_COOKIE_NAME: str(plain_sess.get("csrf_token") or "")}
        plain_csrf = {"x-csrf-token": str(plain_sess.get("csrf_token") or "")}
        r = plain_client.post("/api/api-keys", json={"name": "plain-admin-scope", "scopes": ["read", "admin"]}, cookies=plain_cookies, headers=plain_csrf)
        check(r.status_code == 403, "a plain user cannot create an admin-scope key", f"status={r.status_code}")
        r = plain_client.post("/api/api-keys", json={"name": "plain-own-key", "scopes": ["read"]}, cookies=plain_cookies, headers=plain_csrf)
        check(r.status_code == 200, "a plain user creates their own key", f"status={r.status_code}")
        own_key_id = str((r.json() or {}).get("key", {}).get("key_id") or "") if r.status_code == 200 else ""

        # Review round 1: the parameterised self-service path
        # (`DELETE /api/api-keys/<uuid>`) must let an ordinary user manage
        # their OWN keys -- and only those -- with CSRF and anonymity intact.
        http_plain2_uid = str(uuid.uuid4())
        http_plain2_name = f"httpuser2_{uuid.uuid4().hex[:6]}"
        with psycopg.connect(DSN) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "INSERT INTO ui_users(uid, username, password_hash, role) VALUES (%s, %s, %s, 'user')",
                    (http_plain2_uid, http_plain2_name, "x" * 32),
                )
            conn.commit()
        plain2_client = new_client()
        plain2_token, plain2_sess = create_session(DSN, http_plain2_uid, ttl_hours=1)
        plain2_cookies = {AUTH_COOKIE_NAME: str(plain2_token), AUTH_CSRF_COOKIE_NAME: str(plain2_sess.get("csrf_token") or "")}
        plain2_csrf = {"x-csrf-token": str(plain2_sess.get("csrf_token") or "")}
        r = plain2_client.post("/api/api-keys", json={"name": "plain2-key", "scopes": ["read"]}, cookies=plain2_cookies, headers=plain2_csrf)
        check(r.status_code == 200, "the second plain user creates their own key", f"status={r.status_code}")
        other_key_id = str((r.json() or {}).get("key", {}).get("key_id") or "") if r.status_code == 200 else ""

        r = plain_client.delete(f"/api/api-keys/{own_key_id}", cookies=plain_cookies, headers=plain_csrf)
        check(r.status_code == 200, "a plain user revokes their own key (parameterised self-service path)", f"status={r.status_code}")
        r = plain_client.delete(f"/api/api-keys/{other_key_id}", cookies=plain_cookies, headers=plain_csrf)
        check(r.status_code == 403, "a plain user is refused another user's key", f"status={r.status_code}")
        r = plain_client.delete(f"/api/api-keys/{own_key_id}", cookies=plain_cookies)
        check(r.status_code == 403, "the self-service DELETE still enforces CSRF", f"status={r.status_code}")
        r = new_client().delete(f"/api/api-keys/{other_key_id}")
        check(r.status_code == 401, "an anonymous DELETE of a key is 401", f"status={r.status_code}")
        r = plain_client.delete("/api/api-keys/not-a-uuid", cookies=plain_cookies, headers=plain_csrf)
        check(r.status_code == 400, "a malformed key id answers 400, not 500", f"status={r.status_code}")
        r = plain_client.delete(f"/api/api-keys/{own_key_id}?purge=1", cookies=plain_cookies, headers=plain_csrf)
        check(r.status_code == 200 and bool((r.json() or {}).get("purged")), "a plain user purges their own key", f"status={r.status_code}")
        r = plain2_client.delete(f"/api/api-keys/{other_key_id}", cookies=plain2_cookies, headers=plain2_csrf)
        check(r.status_code == 200, "the owner revokes their own key", f"status={r.status_code}")

        # Review round 2: mixed credentials must not switch identity. A
        # key-authenticated request answers from the key's user even while it
        # carries a foreign (or stale) session cookie, and session-scoped
        # routes leave that foreign session alone.
        keyA_plain = plain_write_plain  # the plain user's own write-capable key
        for header_name, header_value in (
            ("X-API-Key", keyA_plain),
            ("Authorization", "Bea" + "rer " + keyA_plain),
        ):
            r = new_client().get("/api/auth/me", headers={header_name: header_value}, cookies=plain2_cookies)
            me_user = (r.json() or {}).get("user") or {}
            check(
                r.status_code == 200
                and me_user.get("auth_method") == "api_key"
                and str(me_user.get("uid")) == http_plain_uid,
                f"{header_name.split()[0] if header_name == 'Authorization' else header_name}: the key identity wins over a foreign cookie",
                f"status={r.status_code} uid={str(me_user.get('uid'))[:8]}",
            )
        stale_token, _stale_sess = create_session(DSN, http_plain2_uid, ttl_hours=1)
        revoke_session(DSN, str(stale_token))
        r = new_client().get(
            "/api/auth/me",
            headers={"X-API-Key": keyA_plain},
            cookies={AUTH_COOKIE_NAME: str(stale_token)},
        )
        me_user = (r.json() or {}).get("user") or {}
        check(
            r.status_code == 200 and me_user.get("auth_method") == "api_key",
            "a stale cookie beside the key does not flip the answer to 401",
            f"status={r.status_code}",
        )
        r = new_client().post("/api/auth/logout", headers={"X-API-Key": keyA_plain}, cookies=plain2_cookies)
        check(
            r.status_code == 200 and (r.json() or {}).get("revoked") is False,
            "logout under a key leaves the foreign session alive",
            f"status={r.status_code} body={str(r.json())[:80]}",
        )
        r = new_client().get("/api/auth/me", cookies=plain2_cookies)
        check(
            r.status_code == 200 and str(((r.json() or {}).get("user") or {}).get("uid")) == http_plain2_uid,
            "the foreign session survived the key-authenticated logout",
            f"status={r.status_code}",
        )
        # One client keeps the cookie jar across the three calls: the first
        # GET /api/auth/csrf rotates the session token into the jar, the key
        # call must not rotate it again, and a cookie mutation with the
        # pre-key token passes the guard only if nothing rotated in between.
        cookie_client = new_client()
        r = cookie_client.get("/api/auth/csrf", cookies=plain2_cookies)
        csrf_b = str((r.json() or {}).get("csrf_token") or "")
        r = cookie_client.get("/api/auth/csrf", headers={"X-API-Key": keyA_plain})
        check(r.status_code == 200 and (r.json() or {}).get("csrf_token") == "", "csrf under a key does not rotate the foreign session's token", f"body={str(r.json())[:60]}")
        r = cookie_client.post(
            "/api/auth/verify-password",
            json={"username": http_plain2_name, "password": "x" * 32},
            headers={"x-csrf-token": csrf_b},
        )
        check(r.status_code != 403, "the foreign session's own CSRF still passes the guard", f"status={r.status_code}")

        # Review round 2: 422 in the unified shape, and the log lines carry no
        # credential marker and no query string.
        import logging as _logging

        cap_records: list[str] = []

        class _CapHandler(_logging.Handler):
            def emit(self, record: _logging.LogRecord) -> None:
                cap_records.append(record.getMessage())

        zing_logger = _logging.getLogger("zinglib.http")
        cap_handler = _CapHandler()
        zing_logger.addHandler(cap_handler)
        try:
            r = new_client().get("/api/home/local", params={"limit": "zgl_fic_marker"}, cookies=cookies, headers=csrf_headers)
            body422 = r.json() if r.status_code == 422 else {}
            check(r.status_code == 422, "a bad parameter answers 422", f"status={r.status_code}")
            check(
                isinstance(body422.get("detail"), list) and bool(body422.get("request_id")),
                "the 422 body carries {detail, request_id}",
                str(body422)[:120],
            )
            check(
                str(body422.get("request_id")) == str(r.headers.get("x-request-id")),
                "the 422 request_id matches the X-Request-Id header",
            )
            check(
                "zgl_fic_marker" not in json.dumps(body422),
                "the echoed validation input is redacted in the 422 body",
                json.dumps(body422)[:160],
            )
            log422 = [m for m in cap_records if "status=422" in m]
            check(
                bool(log422) and "zgl_fic_marker" not in log422[0] and "?" not in log422[0],
                "the 422 log line is redacted and query-free",
                log422[0][:140] if log422 else "",
            )
            r = new_client().delete("/api/api-keys/zgl_fic_marker?purge=1", cookies=cookies, headers=csrf_headers)
            check(r.status_code == 400, "a malformed key id answers 400", f"status={r.status_code}")
            log400 = [m for m in cap_records if "status=400" in m]
            check(
                bool(log400) and "zgl_fic_marker" not in log400[0] and "?" not in log400[0],
                "the 400 log line carries no key marker and no query",
                log400[0][:140] if log400 else "",
            )
        finally:
            zing_logger.removeHandler(cap_handler)

        from webapi.main import _StripQueryFromAccessLog

        access_record = _logging.LogRecord(
            "uvicorn.access",
            _logging.INFO,
            __file__,
            1,
            '%s - "%s %s HTTP/%s" %d',
            ("127.0.0.1:54321", "GET", "/api/home/local?limit=zgl_fic_marker", "1.1", 200),
            None,
        )
        _StripQueryFromAccessLog().filter(access_record)
        check(
            access_record.args[2] == "/api/home/local",
            "the access-log filter strips the query string",
            str(access_record.args[2]),
        )

        # Review round 2, item 3 (second half): the synthetic record proves
        # the filter; this proves the wiring -- a real uvicorn server whose
        # uvicorn.access AND zinglib.http lines are captured and asserted.
        import socket as _socket

        import requests as _requests
        import uvicorn as _uvicorn

        with _socket.socket() as _probe_sock:
            _probe_sock.bind(("127.0.0.1", 0))
            live_port = _probe_sock.getsockname()[1]
        live_server = _uvicorn.Server(_uvicorn.Config(app, host="127.0.0.1", port=live_port))
        live_thread = threading.Thread(target=live_server.run, daemon=True)
        live_thread.start()
        live_base = f"http://127.0.0.1:{live_port}"
        # A distinctive fake credential: nothing below may let it escape into
        # a body or a log line (review round 3's leak vector).
        FAKE_PW = "FAKEPW-9zq-marker"
        live_ready = False
        for _ in range(80):
            try:
                if _requests.get(live_base + "/version.json", timeout=2).status_code == 200:
                    live_ready = True
                    break
            except Exception:
                time.sleep(0.25)
        check(live_ready, "the live log server comes up", live_base)

        live_access_lines: list[str] = []
        live_http_lines: list[str] = []

        class _LiveCap(_logging.Handler):
            def __init__(self, sink: list[str]) -> None:
                super().__init__()
                self._sink = sink

            def emit(self, record: _logging.LogRecord) -> None:
                self._sink.append(record.getMessage())

        access_logger = _logging.getLogger("uvicorn.access")
        zing_logger_live = _logging.getLogger("zinglib.http")
        access_cap = _LiveCap(live_access_lines)
        http_cap = _LiveCap(live_http_lines)
        access_logger.addHandler(access_cap)
        zing_logger_live.addHandler(http_cap)
        try:
            r = _requests.get(
                live_base + "/api/home/local",
                params={"limit": "zgl_live_qmarker"},
                cookies=cookies,
                headers=csrf_headers,
                timeout=15,
            )
            body = r.json() if r.status_code == 422 else {}
            check(
                r.status_code == 422
                and bool(body.get("request_id"))
                and str(body.get("request_id")) == str(r.headers.get("x-request-id")),
                "the live 422 keeps {detail, request_id} matching the header",
                f"status={r.status_code}",
            )
            check("zgl_live_qmarker" not in r.text, "the live 422 body redacts the echoed input", r.text[:120])
            r = _requests.delete(
                live_base + "/api/api-keys/zgl_live_pmarker?purge=1",
                cookies=cookies,
                headers=csrf_headers,
                timeout=15,
            )
            check(r.status_code == 400, "the live 400 carries query + path marker", f"status={r.status_code}")
            r = _requests.delete(
                live_base + "/api/api-keys/zgl_live_pmarker2",
                cookies=cookies,
                headers=csrf_headers,
                timeout=15,
            )
            check(r.status_code == 400, "the live 400 carries a path marker and no query", f"status={r.status_code}")
            # Review round 3, both leak/500 vectors on the login route:
            # a body the router never parsed (text/plain -> bytes input) and
            # a password arriving as a list (bare secret in `input`).
            r = _requests.post(
                live_base + "/api/auth/login",
                data=json.dumps({"username": "abuser", "password": FAKE_PW}),
                headers={"Content-Type": "text/plain;charset=UTF-8"},
                timeout=15,
            )
            check(r.status_code == 422, "a text/plain login body answers 422, not 500", f"status={r.status_code} body={r.text[:100]}")
            body1 = r.json() if r.status_code == 422 else {}
            check(
                r.status_code == 422 and str(body1.get("request_id")) == str(r.headers.get("x-request-id")),
                "the text/plain 422 keeps {detail, request_id} matching the header",
                f"status={r.status_code}",
            )
            check(FAKE_PW not in r.text, "the text/plain 422 body hides the password", r.text[:120])
            r = _requests.post(
                live_base + "/api/auth/login",
                json={"username": "abuser", "password": [FAKE_PW]},
                timeout=15,
            )
            check(r.status_code == 422, "a list-typed password answers 422", f"status={r.status_code} body={r.text[:100]}")
            body2 = r.json() if r.status_code == 422 else {}
            check(
                r.status_code == 422 and str(body2.get("request_id")) == str(r.headers.get("x-request-id")),
                "the list-password 422 request_id matches the header",
                f"status={r.status_code}",
            )
            check(FAKE_PW not in r.text, "the list-password 422 body hides the password", r.text[:120])
        finally:
            access_logger.removeHandler(access_cap)
            zing_logger_live.removeHandler(http_cap)
            live_server.should_exit = True
            live_thread.join(timeout=10)

        live_all_lines = list(live_access_lines) + list(live_http_lines)
        check(
            bool([m for m in live_access_lines if "DELETE /api/api-keys" in m]),
            "uvicorn.access captured the live requests",
            live_access_lines[-1][:100] if live_access_lines else "",
        )
        check(
            bool(live_http_lines),
            "zinglib.http captured the live error lines",
            str(len(live_http_lines)),
        )
        check(
            all("zgl_live_" not in m for m in live_all_lines),
            "no live log line keeps a raw zgl_live_ marker",
            next((m[:120] for m in live_all_lines if "zgl_live_" in m), ""),
        )
        check(
            all("?" not in m for m in live_access_lines),
            "no live access line keeps a query string",
            next((m[:120] for m in live_access_lines if "?" in m), ""),
        )
        check(
            any("/api/api-keys/zgl_***" in m for m in live_access_lines),
            "the access log path is masked like the application log",
            next((m[:120] for m in live_access_lines if "api-keys" in m), ""),
        )
        check(
            all(FAKE_PW not in m for m in live_access_lines + live_http_lines),
            "no live log line keeps the fake login password",
            next((m[:120] for m in live_access_lines + live_http_lines if FAKE_PW in m), ""),
        )
        check(
            all(isinstance(e.get("input"), str) for e in (body1.get("detail") or []) + (body2.get("detail") or [])),
            "every 422 detail entry carries a string mask in place of the raw input",
            str((body1.get("detail") or [{}])[:1])[:120],
        )

        # last_used_at: the throttled touch lands shortly after a keyed request.
        deadline = time.time() + 5.0
        touched = False
        while time.time() < deadline and not touched:
            row = get_api_key(DSN, str(read_key["key"]["key_id"]))
            touched = bool(row and row.get("last_used_at"))
            if not touched:
                time.sleep(0.25)
        check(touched, "last_used_at is written after a keyed request (throttled touch)")

        # Docs gating.
        # Each probe gets its own client: a cookie issued to one request stays
        # in that client's jar and would answer the next "anonymous" probe.
        r = new_client().get("/openapi.json")
        check(r.status_code == 401, "anonymous /openapi.json is 401 by default", f"status={r.status_code}")
        r = new_client().get("/docs")
        check(r.status_code == 401, "anonymous /docs is 401 by default", f"status={r.status_code}")
        r = new_client().get("/openapi.json", cookies=cookies)
        check(r.status_code == 200, "a logged-in session reaches /openapi.json", f"status={r.status_code}")
        r = new_client().get("/docs", headers={"X-API-Key": read_plain})
        check(r.status_code == 200, "a valid API Key reaches /docs", f"status={r.status_code}")
        r = new_client().get("/openapi.json", headers={"X-API-Key": "zgl_bogus_bogus_bogus"})
        check(r.status_code == 401, "an invalid key does not open the docs", f"status={r.status_code}")
        # The switch is a config value, and config precedence is db > json >
        # env -- so the probe exercises it the way the settings page does: a
        # PUT /api/config from the admin session, then back off again.
        # Snapshot app_config + runtime config files so this test never leaves
        # encrypted rows behind for subsequent modules using a different runtime dir.
        from webapi.core.constants import APP_CONFIG_FILE, APP_CONFIG_KEY_FILE, CONFIG_SCOPE

        prev_cfg_bytes = APP_CONFIG_FILE.read_bytes() if APP_CONFIG_FILE.exists() else None
        prev_key_bytes = APP_CONFIG_KEY_FILE.read_bytes() if APP_CONFIG_KEY_FILE.exists() else None
        with psycopg.connect(DSN) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT scope, key, value, value_type, is_secret, description, created_at, updated_at "
                    "FROM app_config WHERE scope = %s",
                    (CONFIG_SCOPE,),
                )
                prev_app_config_rows = cur.fetchall()
        try:
            r = client.put("/api/config", json={"values": {"DATA_UI_DOCS_ANONYMOUS": "1"}}, cookies=cookies, headers=csrf_headers)
            check(r.status_code == 200, "the admin switch saves through PUT /api/config", f"status={r.status_code}")
            r = new_client().get("/openapi.json")
            check(r.status_code == 200, "the admin switch opens the docs to anonymous probes", f"status={r.status_code}")
            r = client.put("/api/config", json={"values": {"DATA_UI_DOCS_ANONYMOUS": "0"}}, cookies=cookies, headers=csrf_headers)
            check(r.status_code == 200, "the switch saves back off", f"status={r.status_code}")
            r = new_client().get("/openapi.json")
            check(r.status_code == 401, "the docs close again when the switch is off", f"status={r.status_code}")
        finally:
            with psycopg.connect(DSN) as conn:
                with conn.cursor() as cur:
                    cur.execute("DELETE FROM app_config WHERE scope = %s", (CONFIG_SCOPE,))
                    for row in prev_app_config_rows:
                        cur.execute(
                            "INSERT INTO app_config(scope, key, value, value_type, is_secret, description, created_at, updated_at) "
                            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                            row,
                        )
                conn.commit()
            if prev_cfg_bytes is None:
                APP_CONFIG_FILE.unlink(missing_ok=True)
            else:
                APP_CONFIG_FILE.write_bytes(prev_cfg_bytes)
            if prev_key_bytes is None:
                APP_CONFIG_KEY_FILE.unlink(missing_ok=True)
            else:
                APP_CONFIG_KEY_FILE.write_bytes(prev_key_bytes)
    finally:
        with psycopg.connect(DSN) as conn:
            with conn.cursor() as cur:
                cleanup_http = [u for u in (http_admin_uid, http_plain_uid, http_plain2_uid) if u]
                cur.execute("DELETE FROM api_keys WHERE user_uid = ANY(%s::uuid[])", (cleanup_http,))
                cur.execute("DELETE FROM ui_sessions WHERE uid = ANY(%s::uuid[])", (cleanup_http,))
                cur.execute("DELETE FROM ui_users WHERE uid = ANY(%s::uuid[])", (cleanup_http,))
            conn.commit()

print("\n" + "=" * 78)
if FAILURES:
    print(f"FAILED {len(FAILURES)}/{CHECKS}")
    for name in FAILURES:
        print("  - " + name)
    sys.exit(1)
print(f"ALL {CHECKS} CHECKS PASSED SUCCESSFULLY!")
sys.exit(0)
