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

Security schemes: `BearerAuth` (HTTP bearer), `ApiKeyAuth` (the `X-API-Key` header) and `BasicAuth` (HTTP Basic -- the ZING-10 OPDS credential) are all registered in `components.securitySchemes` and usable directly from `/docs`.

## 7. The OPDS catalog (`/opds`)

ZING-10 ships an **OPDS 1.2 + OPDS-PSE 1.0 + OpenSearch** catalog for third-party reading clients (Tachiyomi / Mihon, Panels, KyBook, Moon+ Reader): browse, search, paginate and read page by page without downloading whole books. Every route is **read-only** (GET/HEAD) and governed by the `OPDS_ENABLED` switch (on by default; when off, every `/opds/*` path answers `404`, checked before authentication); the switch lives on the settings page under **API Keys -> OPDS access**.

### 7.1 Authentication

`/opds/*` does not take the cookie-session bypass and accepts three credentials (a missing or invalid one answers `401` + `WWW-Authenticate: Basic realm="ZingLib OPDS"`):

1. **HTTP Basic**: the password may be an API Key (needs the `opds` or `read` scope; a `write`/`admin`-only key does not pass), with the username being the key's owning account name or the agreed placeholder `opds`; it may also be a `ui_users` username + password (for traditional clients).
2. `Authorization: Bearer <api_key>`;
3. `X-API-Key: <api_key>` (same scope rule as 2).

```bash
curl -u "opds:zgl_xxxxxxxx" http://<host>:8501/opds     # an API Key as the password
curl -u "jbking:********"   http://<host>:8501/opds     # an account password
```

### 7.2 Catalog layout

| Path | What it is |
|---|---|
| `GET /opds` (alias `/opds/v1.2`) | The navigation root: all works, recently updated, recently read, favorites, categories, tags, folders, plus the `rel="search"` OpenSearch declaration |
| `GET /opds/all` / `/opds/recent` / `/opds/recently-read` / `/opds/favorites` | Acquisition feeds (paginated) |
| `GET /opds/categories` / `/opds/categories/{cat}` | Category browse / one category's feed |
| `GET /opds/tags` / `/opds/tags/{tag}` | Tag browse / one tag's feed |
| `GET /opds/folders` / `/opds/folders/{path}` | Local-folder browse: a NAVIGATION feed while the folder owns sub-folders (sub-folder entries plus a "works at this level" entry), the acquisition feed of its direct works when it does not |
| `GET /opds/works` / `/opds/works/{path}` | The direct-works feed of one level (root-level galleries / archives and every folder's direct galleries, paginated on its own) |
| `GET /opds/search?q=...` | Title + tag search (paginated) |
| `GET /opds/opensearch.xml` | The OpenSearch description document (template `/opds/search?q={searchTerms}`) |
| `GET /opds/books/{arcid}/page/{n}` | OPDS-PSE page streaming: PSE 1.0 numbers pages from **0** (0..N-1, out of range 404); pages always answer `image/jpeg` (a PSE-allowed MIME that matches the entry link's `type`; non-JPEG sources convert once through a derivative cache), with ETag / Cache-Control / 304 on the reader's async page pipeline |
| `GET /opds/books/{arcid}/cover` / `.../thumbnail` | Cover and thumbnail (the shared thumb service and conditional caching) |
| `GET /opds/books/{arcid}/download` | `.cbz` download: archives stream chunk by chunk; folder galleries are packed into a temp `.cbz` on demand, one page at a time (bounded memory) |

Pagination: EVERY feed -- navigation feeds included (root, categories, tags, folders) -- takes `page` (default 1) / `size` (default 20, max 100) and emits `rel="self"` / `"first"` / `"previous"` / `"next"` links (no `next` on the last page); the links are built on the requested path in its raw percent-encoded form (`/opds/v1.2`'s self stays on /opds/v1.2; a tag's `%2F` / `%20` survive the revisit unchanged) and keep the feed's other query parameters. A folder's navigation stream (sub-folders + the works entry) and its works stream (`/opds/works`) paginate independently; every directory / gallery appears exactly once (a "directory that is a gallery" belongs to the works stream, never to both).

Every feed and entry carries the Atom 1.0 `author` construct and meaningful `atom:content` text (the RFC 4287 entry constraints). Every work entry carries: cover links (`http://opds-spec.org/image`, `image/thumbnail` -- the shared thumbnail service, which renders WebP; every current client family accepts it, the only format difference from the GIF/JPEG/PNG the OPDS 1.2 guideline suggests), an acquisition link (`http://opds-spec.org/acquisition`) and a PSE stream link template (`http://vaemendis.net/opds-pse/stream`, accurate `pse:count`, `type="image/jpeg"`). Folder browse follows the file manager's classification: a single-segment child is a direct gallery / archive (works stream), a child whose path continues with `/` is a sub-folder (navigation entry); dynamic ids (tags / categories / folders) are encoded, legal IRIs. Tags / categories / arcids may contain `/` (the routes accept path segments). Note: standard OPDS 1.2 has **no client-to-server reading-progress sync** -- progress lives in each client locally.
