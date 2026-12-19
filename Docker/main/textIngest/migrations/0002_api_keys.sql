-- 0002_api_keys.sql -- ZingLib 1.3.0-beta (ZING-9): API Key credentials.
--
-- Stateless `Authorization: Bearer <key>` / `X-API-Key: <key>` authentication
-- for the OpenAPI surface and, later, the OPDS feed. The plaintext key is
-- shown exactly once at creation time; the table keeps only a display prefix
-- and a peppered hash, so a leaked database never leaks a usable credential.
--
-- Rules for this file (see migrations/README.md):
--   * one bounded, transactional change;
--   * idempotent: every object is created IF NOT EXISTS;
--   * no plaintext key column, by design.

CREATE TABLE IF NOT EXISTS api_keys (
    key_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_uid     uuid NOT NULL REFERENCES ui_users(uid) ON DELETE CASCADE,
    name         text NOT NULL DEFAULT '',
    key_prefix   text NOT NULL DEFAULT '',
    key_hash     text NOT NULL UNIQUE,
    scopes       jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz,
    expires_at   timestamptz,
    revoked_at   timestamptz
);

CREATE INDEX IF NOT EXISTS idx_api_keys_user_uid ON api_keys (user_uid);