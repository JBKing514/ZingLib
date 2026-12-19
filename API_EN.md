# ZingLib Web API guide (API_EN.md)

> Chinese version → [API.md](API.md) · Interactive docs: `/docs` (Swagger UI), `/redoc` and `/openapi.json` of your instance.

The ZingLib Web API is served by FastAPI; every business route lives under `/api/*`. This guide covers the three ways to call it: **browser sessions (Cookie + CSRF)**, **API Keys (stateless)**, and the permission boundary between them. The endpoint list is the instance's own `/openapi.json` (its version is the `version.json` application version).

## 1. Authentication

### 1.1 Browser sessions (default)

The settings page and the frontend use the original session mechanism, unchanged since 1.0:

- `POST /api/auth/login` issues the `zgl_session` (HttpOnly) and `zgl_csrf` (JS-readable) cookies;
- every `POST` / `PUT` / `PATCH` / `DELETE` must carry an `x-csrf-token` header matching the `zgl_csrf` cookie;
- protected routes answer `401` when logged out and `403` for an ordinary user on management/write routes (self-service routes excepted, e.g. changing your own password).

### 1.2 API Keys (stateless)

Create one under **Settings → API Keys** (or `POST /api/api-keys`). The plaintext key is returned **exactly once** at creation; the database keeps only a salted hash and a display prefix (`zgl_xxxx…`). The salt is a random per-installation value persisted in `ui_meta`, layered with the optional `DATA_UI_AUTH_PEPPER`, so the stored hash is never the bare SHA-256 of the plaintext on any deployment. Present it either way:

```bash
curl -H "Authorization: Bearer zgl_xxxxxxxx" http://<host>:8501/api/health
# or
curl -H "X-API-Key: zgl_xxxxxxxx" http://<host>:8501/api/health
```

API Key requests skip cookies and CSRF (they are stateless) and are constrained by the scope table below. Keys may carry an expiry; a revoked, expired, or disabled-owner key stops resolving (`401`). `last_used_at` is updated with a per-minute throttle and shown as "last used" in the list.

With mixed credentials the key wins: a key-authenticated request answers `GET /api/auth/me` with the key's user even while it carries a foreign (or stale) session cookie, and `POST /api/auth/logout` / `GET /api/auth/csrf` under a key leave that cookie session untouched (no revocation, no CSRF rotation). Cookie-only flows behave exactly as before.

### 1.3 Docs endpoint access control

`/docs`, `/redoc` and `/openapi.json` **require a logged-in session or a valid API Key by default**; anonymous probes get `401`. An administrator can open the switch under **Settings → API Keys → API docs visibility** (`DATA_UI_DOCS_ANONYMOUS`, default off) to allow anonymous access.

## 2. Scope table

Scopes chosen at creation (`read` / `opds` / `write` / `admin`) are evaluated centrally by the middleware per (method, path):

| Scope | Reaches | Notes |
|---|---|---|
| `read` | The stable external read surface (GET): `/api/health*`, `/api/home/{history,local,favorite}`, `/api/home/filter/*`, `/api/reader/*` (GET), `/api/thumb/*`, `/api/xp-map`, `/api/auth/me`, `/api/auth/csrf` (always empty for key requests) | Any write method and any config/system/management route answers `403` |
| `opds` | Same as `read` | The read-only credential reserved for the OPDS feed; same surface as `read` |
| `write` | The read surface above + mutating routes (POST/PUT/PATCH/DELETE) | Writes still pass the existing administrator gate: the owning user must be `admin` (self-service routes excepted) |
| `admin` | Everything, including config/system/management (`/api/config*`, `/api/setup/*`, `/api/system/*`, `/api/tasks*`, `/api/audit/*`, `/api/models/*`, `/api/provider/*`, `/api/translation/*`, `/api/internal/*`, `/api/visual-task/*`, `/api/db/*`, `/api/local-lib/*`, `/api/api-keys*`) | Requires BOTH the `admin` scope on the key AND an `admin` role on the owning user |

Further rules:

- `write` / `admin` imply reading; a `read` / `opds`-only key touching any write method (including POST-shaped queries such as `/api/home/search/*`) is refused.
- An ordinary user creates/revokes/deletes only **their own** keys and cannot grant the `admin` scope; an administrator may list every key with `GET /api/api-keys?include_all=true`.
- Calling the `/api/api-keys*` management surface *with* an API Key requires the `admin` scope and an admin user.

## 3. Pagination / filtering conventions

- List endpoints (`/api/home/*`, `/api/reader/{arcid}/similar`, ...) answer `{items, next_cursor, has_more, meta}`;
- paging uses `cursor` (an opaque string -- the previous `next_cursor`) and `limit` (1-100);
- filters (`include_categories`, `include_tags`, `min_rating`, ...) are comma-separated strings or scalars; see each endpoint's OpenAPI description;
- invalid sort values (`sort_by`, `sort_order`) fall back to the default instead of erroring.

## 4. Error shape

Every error is:

```json
{ "detail": "human readable reason", "request_id": "a1b2c3d4e5f6" }
```

- `request_id` is echoed in the `X-Request-Id` response header and matches the server log line;
- `detail` may be a string or a structured object (e.g. `{code, field, min_length, message}` for credential errors);
- `422` validation errors use the same shape: `detail` is FastAPI's compatible list of `{loc, msg, type, input}` entries (echoed inputs redacted) plus the same `request_id`;
- tracebacks stay out unless `DATA_UI_EXPOSE_TRACEBACK` is on (then a `traceback` field is added);
- common codes: `401` not logged in / invalid key, `403` scope or role gate, `404` missing resource, `422` validation, `503` database not configured.

## 5. Examples

### 5.1 curl

```bash
BASE=http://<host>:8501
KEY=zgl_xxxxxxxx

# Health probe (any scope)
curl -H "X-API-Key: $KEY" "$BASE/api/health"

# Library feed (first page, 24 items)
curl -H "Authorization: Bearer $KEY" "$BASE/api/home/local?limit=24"

# Reader manifest -- the core endpoint for OPDS-style clients
curl -H "X-API-Key: $KEY" "$BASE/api/reader/<arcid>/manifest"

# Create a read-only key (session + CSRF, see 1.1)
curl -X POST "$BASE/api/api-keys" \
  -H "Content-Type: application/json" \
  -H "x-csrf-token: <csrf>" -b "zgl_session=<token>; zgl_csrf=<csrf>" \
  -d '{"name": "opds-client", "scopes": ["read", "opds"]}'
# -> {"ok": true, "key": {...}, "plaintext_key": "zgl_...", "notice": "..."}
```

### 5.2 Python

```python
import requests

BASE = "http://<host>:8501"
KEY = "zgl_xxxxxxxx"
s = requests.Session()
s.headers["X-API-Key"] = KEY

health = s.get(f"{BASE}/api/health").json()
cursor, page = "", []
while True:
    data = s.get(f"{BASE}/api/home/local", params={"limit": 24, "cursor": cursor}).json()
    page.extend(data["items"])
    if not data.get("has_more"):
        break
    cursor = data["next_cursor"]
```

## 6. OpenAPI tag conventions

The `/openapi.json` tags split the surface in two:

- **Stable external API**: `home`, `health`, `media`, `reader`, `search`, `xp`, `auth` -- what the `read` / `opds` scopes unlock; OPDS (ZING-10) builds on top.
- **Internal management API**: `local-lib`, `settings`, `system`, `tasks`, `api-keys` -- governed by the `write` / `admin` scopes and the administrator gate.

Security schemes: `BearerAuth` (HTTP bearer) and `ApiKeyAuth` (the `X-API-Key` header) are both registered in `components.securitySchemes` and usable directly from `/docs`.
