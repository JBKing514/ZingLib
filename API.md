# ZingLib Web API 使用文档（API.md）

> 英文版 → [API_EN.md](API_EN.md) · 交互文档：部署实例的 `/docs`（Swagger UI）、`/redoc` 与 `/openapi.json`。

ZingLib 的 Web API 由 FastAPI 提供，全部业务路由位于 `/api/*` 下。本文档说明三种调用姿势：**浏览器会话（Cookie + CSRF）**、**API Key（无状态）**、以及两者的权限边界。接口清单以实例自身的 `/openapi.json` 为准（版本号即 `version.json` 的应用版本）。

## 1. 鉴权方式

### 1.1 浏览器会话（默认）

设置页与前端使用既有的会话机制，行为自 1.0 起保持不变：

- 登录（`POST /api/auth/login`）下发 `zgl_session`（HttpOnly）与 `zgl_csrf`（JS 可读）两个 Cookie；
- 所有 `POST` / `PUT` / `PATCH` / `DELETE` 请求必须携带与 `zgl_csrf` Cookie 一致的 `x-csrf-token` 头；
- 未登录访问受保护接口返回 `401`；普通用户访问管理/写接口返回 `403`（自助类接口除外，如修改自己的密码）。

### 1.2 API Key（无状态）

在 **设置 → API Keys** 中创建（也可 `POST /api/api-keys`）。明文 Key **只在创建时返回一次**，库中只保存加盐哈希与展示前缀（`zgl_xxxx…`）：盐为每安装随机、持久化于 `ui_meta`，并叠加可选的 `DATA_UI_AUTH_PEPPER`，因此落库哈希在任何部署下都不是明文的裸 SHA-256。请求时二选一：

```bash
curl -H "Authorization: Bearer zgl_xxxxxxxx" http://<host>:8501/api/health
# 或
curl -H "X-API-Key: zgl_xxxxxxxx" http://<host>:8501/api/health
```

API Key 请求**免 Cookie 与 CSRF 校验**（无状态），并受 Scope 权限表约束（见下）。Key 可设有效期；吊销、过期或所属用户被禁用后立即失效（`401`）。`last_used_at` 按分钟节流更新，供列表页展示"最近使用"。

混合凭证时身份以 Key 为准：Key 鉴权成功的请求即使携带（他人或过期的）会话 Cookie，`GET /api/auth/me` 也返回 Key 的用户；`POST /api/auth/logout` 与 `GET /api/auth/csrf` 在 Key 请求下不触碰会话 Cookie（不吊销、不轮换其 CSRF）。纯 Cookie 流程行为不变。

### 1.3 文档端点的访问控制

`/docs`、`/redoc`、`/openapi.json` **默认要求已登录会话或有效 API Key**，匿名探测返回 `401`。管理员可在 **设置 → API Keys → API 文档可见性** 打开开关（`DATA_UI_DOCS_ANONYMOUS`，默认关闭），显式开启后允许匿名访问。

## 2. Scope 权限表

创建 Key 时勾选 Scope（`read` / `opds` / `write` / `admin`），中间件按"方法 + 路径"集中判定：

| Scope | 可访问 | 说明 |
|---|---|---|
| `read` | 稳定对外只读接口（GET）：`/api/health*`、`/api/home/{history,local,favorite}`、`/api/home/filter/*`、`/api/reader/*`（GET）、`/api/thumb/*`、`/api/xp-map`、`/api/auth/me`、`/api/auth/csrf`（Key 请求下恒为空） | 任何写方法与配置/系统/管理接口一律 `403` |
| `opds` | 同 `read` | 预留给 OPDS 阅读端的只读凭证，权限面与 `read` 相同 |
| `write` | 上述读接口 + 写接口（POST/PUT/PATCH/DELETE） | 写接口仍受既有管理员门禁：所属用户须为 `admin`（自助类接口除外） |
| `admin` | 全部，含配置/系统/管理接口（`/api/config*`、`/api/setup/*`、`/api/system/*`、`/api/tasks*`、`/api/audit/*`、`/api/models/*`、`/api/provider/*`、`/api/translation/*`、`/api/internal/*`、`/api/visual-task/*`、`/api/db/*`、`/api/local-lib/*`、`/api/api-keys*`） | 须同时满足：Key 含 `admin` Scope **且**所属用户角色为 `admin` |

补充规则：

- `write` / `admin` 隐含读能力；仅含 `read` / `opds` 的 Key 访问任何写方法（含 POST 型查询，如 `/api/home/search/*`）会被拒绝。
- 普通用户只能创建/吊销/删除**自己的** Key；不能授予 `admin` Scope；管理员可 `GET /api/api-keys?include_all=true` 查看全实例的 Key。
- 用 API Key 调用 `/api/api-keys*` 管理接口本身，需要 `admin` Scope 且用户为管理员。

## 3. 分页 / 筛选约定

- 列表类接口（`/api/home/*`、`/api/reader/{arcid}/similar` 等）统一返回 `{items, next_cursor, has_more, meta}`；
- 翻页用 `cursor`（不透明字符串，上一页的 `next_cursor`）与 `limit`（1–100）；
- 筛选参数（`include_categories`、`include_tags`、`min_rating` 等）为逗号分隔的字符串或标量，详见各接口的 OpenAPI 描述；
- 排序类参数（`sort_by`、`sort_order`）非法值回落默认，不报错。

## 4. 错误结构

所有错误统一为：

```json
{ "detail": "human readable reason", "request_id": "a1b2c3d4e5f6" }
```

- `request_id` 同时出现在响应头 `X-Request-Id`，与服务端日志一一对应；
- `detail` 可能是字符串或结构化对象（如登录凭证错误的 `{code, field, min_length, message}`）；
- `422` 参数校验沿用同一结构：`detail` 为 FastAPI 兼容的 `{loc, msg, type, input}` 条目列表（回显的 input 已脱敏），并带同一 `request_id`；
- 默认不回传堆栈；`DATA_UI_EXPOSE_TRACEBACK` 开启时附带 `traceback` 字段。
- 常见状态码：`401` 未登录/Key 无效、`403` Scope 或角色门禁、`404` 资源不存在、`422` 参数校验、`503` 数据库未配置。

## 5. 调用示例

### 5.1 curl

```bash
BASE=http://<host>:8501
KEY=zgl_xxxxxxxx

# 健康检查（read/opds/write/admin 任意 Scope）
curl -H "X-API-Key: $KEY" "$BASE/api/health"

# 库列表（第一页 24 条）
curl -H "Authorization: Bearer $KEY" "$BASE/api/home/local?limit=24"

# 阅读器清单（OPDS 类客户端的核心接口）
curl -H "X-API-Key: $KEY" "$BASE/api/reader/<arcid>/manifest"

# 创建一把只读 Key（会话 + CSRF，见 1.1）
curl -X POST "$BASE/api/api-keys" \
  -H "Content-Type: application/json" \
  -H "x-csrf-token: <csrf>" -b "zgl_session=<token>; zgl_csrf=<csrf>" \
  -d '{"name": "opds-client", "scopes": ["read", "opds"]}'
# → {"ok": true, "key": {...}, "plaintext_key": "zgl_...", "notice": "..."}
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

## 6. OpenAPI 标签约定

`/openapi.json` 的 tags 把接口面分为两组：

- **对外稳定 API**：`home`、`health`、`media`、`reader`、`search`、`xp`、`auth` —— `read` / `opds` Scope 的底座，OPDS（ZING-10）在其上扩展；
- **内部管理 API**：`local-lib`、`settings`、`system`、`tasks`、`api-keys` —— 由 `write` / `admin` Scope 与管理员门禁约束。

Security Schemes：`BearerAuth`（HTTP Bearer）、`ApiKeyAuth`（`X-API-Key` 头）与 `BasicAuth`（HTTP Basic，ZING-10 的 OPDS 凭证）均已在 `components.securitySchemes` 注册，可在 `/docs` 中直接试用。

## 7. OPDS 目录（`/opds`）

ZING-10 提供 **OPDS 1.2 + OPDS-PSE 1.0 + OpenSearch** 目录，供 Tachiyomi / Mihon、Panels、KyBook、Moon+ Reader 等第三方阅读客户端浏览、搜索、分页与逐页流式阅读（无需整包下载）。全部路由**只读**（GET/HEAD），受 `OPDS_ENABLED` 开关约束（默认开启；关闭时 `/opds/*` 一律 `404`，且先于鉴权判定）；开关在 **设置 → API Keys → OPDS 接入** 卡片中随时切换。

### 7.1 鉴权

`/opds/*` 不走 Cookie 会话旁路，接受三类凭证（缺失或无效时返回 `401` + `WWW-Authenticate: Basic realm="ZingLib OPDS"`）：

1. **HTTP Basic**：密码可以是 API Key（须具备 `opds` 或 `read` Scope；仅含 `write` / `admin` 的 Key 不放行），用户名填 Key 所属账号名或约定占位符 `opds`；也可以是 `ui_users` 的账号用户名 + 密码（兼容传统客户端）。
2. `Authorization: Bearer <api_key>`；
3. `X-API-Key: <api_key>`（与 2 同一 Scope 规则）。

```bash
curl -u "opds:zgl_xxxxxxxx" http://<host>:8501/opds     # API Key 作密码
curl -u "jbking:********"   http://<host>:8501/opds     # 账号密码
```

### 7.2 目录结构

| 路径 | 说明 |
|---|---|
| `GET /opds`（等价 `/opds/v1.2`） | 导航根：全部作品、最近更新、最近阅读、收藏、分类、标签、文件夹，以及 `rel="search"` 的 OpenSearch 声明 |
| `GET /opds/all` / `/opds/recent` / `/opds/recently-read` / `/opds/favorites` | Acquisition feed（分页） |
| `GET /opds/categories` / `/opds/categories/{cat}` | 分类浏览 / 分类 feed |
| `GET /opds/tags` / `/opds/tags/{tag}` | 标签浏览 / 标签 feed |
| `GET /opds/folders` / `/opds/folders/{path}` | 本地文件夹浏览：有子目录时为导航 feed（子目录条目 + 「本层作品」入口），无子目录时直接输出直属作品的 acquisition feed |
| `GET /opds/works` / `/opds/works/{path}` | 某一层级的直属作品 feed（根级画廊 / 归档与各文件夹直属画廊，独立分页） |
| `GET /opds/search?q=...` | 标题 + 标签检索（分页） |
| `GET /opds/opensearch.xml` | OpenSearch 描述文档（模板 `/opds/search?q={searchTerms}`） |
| `GET /opds/books/{arcid}/page/{n}` | OPDS-PSE 流式读页：PSE 1.0 页号从 **0** 开始（0..N-1，越界 404），统一输出 `image/jpeg`（PSE 规范允许的 MIME 且与条目链接 `type` 一致；非 JPEG 源页经派生缓存一次性转码），ETag / Cache-Control / 304，复用阅读器异步读页 |
| `GET /opds/books/{arcid}/cover` / `.../thumbnail` | 封面与缩略图（复用缩略图服务与条件缓存） |
| `GET /opds/books/{arcid}/download` | `.cbz` 下载：归档分块流式直出；文件夹画廊按需动态打包为 `.cbz`（逐页写入临时文件，内存有上界） |

分页约定：**所有 feed（含导航 feed：根目录、分类、标签、文件夹）** 支持 `page`（默认 1）/ `size`（默认 20，上限 100），输出 `rel="self"` / `"first"` / `"previous"` / `"next"` 链接（无下页时不输出 `next`），链接基于**请求的原始编码路径**生成（`/opds/v1.2` 的 self 即 `/opds/v1.2`；标签中的 `%2F` / `%20` 回访不变形）并保留其余查询参数。文件夹的导航流（子目录 + 本层作品入口）与作品流（`/opds/works`）各自独立分页；每个目录 / 画廊只出现一次（"目录即画廊"时归直属作品，不再重复发导航条目）。

每个 feed 与条目均携带 Atom 1.0 的 `author` 与有意义的 `atom:content` 文本（RFC 4287 条目约束）。每个作品条目携带：封面链接（`http://opds-spec.org/image`、`image/thumbnail`，复用缩略图服务，输出 WebP——Tachiyomi / Mihon / Panels 及新版 Moon+ / KyBook 均支持；OPDS 1.2 建议的 GIF/JPEG/PNG 之外这是唯一的格式差异）、下载链接（`http://opds-spec.org/acquisition`）与 PSE 流链接模板（`http://vaemendis.net/opds-pse/stream`，`pse:count` 为准确页数，`type` 为 `image/jpeg`）。文件夹浏览与文件管理器分类规则一致：单段路径的子项是直属画廊 / 归档（作品流），剩余路径仍含 `/` 的子项才是子目录（导航条目）；动态 id（标签 / 分类 / 文件夹）为编码后的合法 IRI。标签 / 分类 / arcid 允许含 `/`（路由按 path 段接收）。注意：标准 OPDS 1.2 **不包含客户端到服务端的双向阅读进度回写**，进度只保存在各客户端本地。
