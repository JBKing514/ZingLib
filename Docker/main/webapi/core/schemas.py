from typing import Any

from pydantic import BaseModel, ConfigDict, Field


# ---------------------------------------------------------------------------
# ZING-9: OpenAPI response models.
#
# The rule for this file's response models is "annotate, never clip": the
# 104 `/api/*` routes predate them and their bodies are the contract, so the
# models below declare only the fields that are structurally guaranteed and
# carry `extra="allow"` -- a response with fields nobody thought of yet still
# serialises in full. `ErrorResponse` pins the one error shape every route
# answers with: `{detail, request_id}`.
# ---------------------------------------------------------------------------


class _LenientModel(BaseModel):
    """Base for response models that must not clip unknown fields."""

    model_config = ConfigDict(extra="allow", protected_namespaces=())


class ErrorResponse(_LenientModel):
    """The unified error body: a human detail plus the log-correlating id."""

    detail: Any = ""
    request_id: str = ""


class ValidationErrorResponse(_LenientModel):
    """The 422 body: FastAPI's validation entries (redacted) plus the id.

    `detail` keeps FastAPI's own compatible shape -- a list of
    {loc, msg, type, input} entries -- so clients that read the standard
    validation error keep working; the echoed `input` values are masked at
    the boundary and `request_id` matches the X-Request-Id header.
    """

    detail: list[dict[str, Any]] = Field(default_factory=list)
    request_id: str = ""


class HealthResponse(_LenientModel):
    database: dict[str, Any] = Field(default_factory=dict)
    services: dict[str, Any] = Field(default_factory=dict)


class ConfigResponse(_LenientModel):
    """GET /api/config: every known setting plus the secret-presence flags."""

    values: dict[str, Any] = Field(default_factory=dict)
    secret_state: dict[str, bool] = Field(default_factory=dict)
    meta: dict[str, Any] = Field(default_factory=dict)


class FeedResponse(_LenientModel):
    """The shape every paginated list endpoint answers with."""

    items: list[dict[str, Any]] = Field(default_factory=list)
    next_cursor: str = ""
    has_more: bool = False
    meta: dict[str, Any] = Field(default_factory=dict)


class ReaderManifestResponse(_LenientModel):
    arcid: str = ""
    title: str = ""
    page_count: int = 0
    bookmark: int = 1
    revision: str = ""


class TaskListResponse(_LenientModel):
    tasks: list[dict[str, Any]] = Field(default_factory=list)


class AuthMeResponse(_LenientModel):
    ok: bool = True
    user: dict[str, Any] = Field(default_factory=dict)
    initialized: bool = False


class BootstrapResponse(_LenientModel):
    ok: bool = True
    db_ready: bool = False
    configured: bool = False
    initialized: bool = False
    user_configured: bool = False
    user_count: int = 0
    is_admin_session: bool = False
    setup_required: bool = True


class ApiKeyPublic(_LenientModel):
    """One API Key as the management endpoints list it -- never plaintext."""

    key_id: str = ""
    user_uid: str = ""
    username: str = ""
    name: str = ""
    key_prefix: str = ""
    scopes: list[str] = Field(default_factory=list)
    created_at: str = ""
    last_used_at: str | None = None
    expires_at: str | None = None
    revoked_at: str | None = None


class ApiKeyCreateRequest(BaseModel):
    name: str = ""
    scopes: list[str] = Field(default_factory=lambda: ["read"])
    expires_in_days: int | None = None


class ApiKeyCreateResponse(_LenientModel):
    ok: bool = True
    key: ApiKeyPublic = Field(default_factory=ApiKeyPublic)
    plaintext_key: str = ""
    notice: str = ""


class ApiKeyListResponse(_LenientModel):
    ok: bool = True
    items: list[ApiKeyPublic] = Field(default_factory=list)


class ApiKeyRevokeResponse(_LenientModel):
    ok: bool = True
    key_id: str = ""
    purged: bool = False


class ConfigUpdateRequest(BaseModel):
    values: dict[str, Any] = Field(default_factory=dict)


class ScheduleUpdateRequest(BaseModel):
    schedule: dict[str, dict[str, Any]]


class TaskRunRequest(BaseModel):
    task: str
    args: str = ""


class TaskStopRequest(BaseModel):
    task_id: str


class ProviderModelsRequest(BaseModel):
    base_url: str = ""
    api_key: str = ""


class HomeImageSearchRequest(BaseModel):
    arcid: str = ""
    scope: str = "works"
    limit: int = 24
    include_categories: list[str] = []
    include_tags: list[str] = []
    min_rating: float = 0.0


class HomeTextSearchRequest(BaseModel):
    query: str = ""
    scope: str = "works"
    limit: int = 24
    use_llm: bool = False
    ui_lang: str = "zh"
    include_categories: list[str] = []
    include_tags: list[str] = []
    min_rating: float = 0.0


class HomeHybridSearchRequest(BaseModel):
    query: str = ""
    arcid: str = ""
    scope: str = "works"
    limit: int = 24
    text_weight: float | None = None
    visual_weight: float | None = None
    use_llm: bool = False
    ui_lang: str = "zh"
    include_categories: list[str] = []
    include_tags: list[str] = []
    min_rating: float = 0.0


class ReaderReadEventRequest(BaseModel):
    arcid: str = ""
    read_time: int | None = None
    source_file: str = "reader-ui"
    ingested_at: str = ""
    raw: dict[str, Any] | None = None


class ChatMessageRequest(BaseModel):
    session_id: str = "default"
    text: str = ""
    image_arcid: str = ""
    mode: str = "chat"
    intent: str = "auto"
    ui_lang: str = "zh"
    context: dict[str, Any] | None = None


class ChatMessageEditRequest(BaseModel):
    session_id: str = "default"
    index: int = 0
    text: str = ""
    regenerate: bool = False


class ChatMessageDeleteRequest(BaseModel):
    session_id: str = "default"
    index: int = 0


class AuthRegisterRequest(BaseModel):
    username: str = ""
    password: str = ""


class AuthLoginRequest(BaseModel):
    username: str = ""
    password: str = ""


class AuthUpdateProfileRequest(BaseModel):
    username: str = ""


class AuthChangePasswordRequest(BaseModel):
    username: str = ""
    old_password: str = ""
    new_password: str = ""


class AuthRecoveryPasswordChangeRequest(BaseModel):
    """Regain control with a burn-after-use recovery code.

    The old password is deliberately absent: the recovery code *is* the
    credential, and the whole point of the flow is that the user cannot produce
    the old one. `username` names the account to reset (a recovery code is not
    bound to one).
    """

    username: str = ""
    recovery_code: str = ""
    new_password: str = ""


class AuthDeleteAccountRequest(BaseModel):
    password: str = ""


class SetupValidateDbRequest(BaseModel):
    host: str = ""
    port: int = 5432
    db: str = ""
    user: str = ""
    password: str = ""
    sslmode: str = "prefer"
