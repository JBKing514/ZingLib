#!/usr/bin/env python3
"""Undecryptable stored secrets must not clobber valid env/json fallbacks.

When `.app_config.key` changes or a fresh runtime volume connects to an
existing PostgreSQL database, `app_config` still holds `enc:v1:...` ciphertexts
encrypted with the old key. Returning an empty string from `_decrypt_secret`
and merging it into `resolve_config()` wiped out `POSTGRES_PASSWORD` from the
environment and broke DB connections with `fe_sendauth: no password supplied`.

Runs without a database:

    python -m webapi.test_config_secret_fallback
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from cryptography.fernet import Fernet

sys.path.insert(0, "/app")

_TMP = tempfile.TemporaryDirectory(prefix="zgl-cfg-fallback-")
os.environ["DATA_UI_RUNTIME_DIR"] = _TMP.name

from webapi.services import config_service  # noqa: E402


class _FakeCursor:
    def __init__(self, rows):
        self._rows = rows

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False

    def execute(self, *_args, **_kwargs):
        pass

    def fetchall(self):
        return list(self._rows)


class _FakeConn:
    def __init__(self, rows):
        self._rows = rows

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False

    def cursor(self):
        return _FakeCursor(self._rows)


class ConfigSecretFallbackTests(unittest.TestCase):
    def setUp(self):
        self.key_dir = tempfile.TemporaryDirectory(prefix="zgl-key-")
        self.addCleanup(self.key_dir.cleanup)
        cfg_file = Path(self.key_dir.name) / "app_config.json"
        key_file = Path(self.key_dir.name) / ".app_config.key"
        self.cfg_file = cfg_file
        self.key_file = key_file
        for p in (
            patch.object(config_service, "APP_CONFIG_FILE", cfg_file),
            patch.object(config_service, "APP_CONFIG_KEY_FILE", key_file),
            patch.dict(os.environ, {"DATA_UI_CONFIG_CRYPT_KEY": ""}, clear=False),
        ):
            p.start()
            self.addCleanup(p.stop)

    def _foreign_cipher(self, plaintext: str) -> str:
        foreign = Fernet(Fernet.generate_key())
        return "enc:v1:" + foreign.encrypt(plaintext.encode("utf-8")).decode("utf-8")

    def test_decrypt_secret_checked_distinguishes_failure_from_empty(self):
        self.assertEqual(config_service._decrypt_secret_checked(""), ("", True))
        self.assertEqual(config_service._decrypt_secret_checked("plain-val"), ("plain-val", True))
        enc = config_service._encrypt_secret("real-secret")
        self.assertEqual(config_service._decrypt_secret_checked(enc), ("real-secret", True))
        foreign = self._foreign_cipher("unreachable-secret")
        self.assertEqual(config_service._decrypt_secret_checked(foreign), ("", False))

    def test_undecryptable_db_secret_preserves_env_dsn_password(self):
        rows = [
            ("POSTGRES_HOST", "localhost", False),
            ("POSTGRES_PORT", "5432", False),
            ("POSTGRES_USER", "postgres", False),
            ("POSTGRES_DB", "lrr_library", False),
            ("POSTGRES_SSLMODE", "disable", False),
            ("POSTGRES_PASSWORD", self._foreign_cipher("old-pass"), True),
            ("POSTGRES_DSN", self._foreign_cipher("postgresql://postgres:old-pass@localhost:5432/lrr_library"), True),
            ("LLM_API_KEY", "", True),
        ]
        env = {
            "POSTGRES_DSN": "postgresql://postgres:env-pass@localhost:5432/lrr_library?sslmode=disable",
            "LLM_API_KEY": "env-llm-key",
        }
        with patch.dict(os.environ, env, clear=False), patch.object(
            config_service.psycopg, "connect", return_value=_FakeConn(rows)
        ):
            cfg, meta = config_service.resolve_config()
        self.assertTrue(meta["db_connected"])
        self.assertEqual(cfg["POSTGRES_PASSWORD"], "env-pass")
        self.assertIn(":env-pass@", cfg["POSTGRES_DSN"])
        # Intentional empty secret stored in DB still takes precedence over env.
        self.assertEqual(cfg["LLM_API_KEY"], "")

    def test_decryptable_db_secret_still_wins_over_env(self):
        # Generate active key first and encrypt with it.
        db_pass_enc = config_service._encrypt_secret("db-pass")
        rows = [
            ("POSTGRES_HOST", "localhost", False),
            ("POSTGRES_PORT", "5432", False),
            ("POSTGRES_USER", "postgres", False),
            ("POSTGRES_DB", "lrr_library", False),
            ("POSTGRES_SSLMODE", "disable", False),
            ("POSTGRES_PASSWORD", db_pass_enc, True),
        ]
        env = {
            "POSTGRES_DSN": "postgresql://postgres:env-pass@localhost:5432/lrr_library?sslmode=disable",
        }
        with patch.dict(os.environ, env, clear=False), patch.object(
            config_service.psycopg, "connect", return_value=_FakeConn(rows)
        ):
            cfg, _ = config_service.resolve_config()
        self.assertEqual(cfg["POSTGRES_PASSWORD"], "db-pass")
        self.assertIn(":db-pass@", cfg["POSTGRES_DSN"])

    def test_undecryptable_json_secret_preserves_env_password(self):
        payload = {
            "version": 1,
            "values": {
                "POSTGRES_HOST": "localhost",
                "POSTGRES_PORT": "5432",
                "POSTGRES_USER": "postgres",
                "POSTGRES_DB": "lrr_library",
                "POSTGRES_PASSWORD": self._foreign_cipher("old-json-pass"),
                "POSTGRES_DSN": self._foreign_cipher("postgresql://postgres:old-json-pass@localhost:5432/lrr_library"),
            },
        }
        self.cfg_file.write_text(json.dumps(payload), encoding="utf-8")
        env = {
            "POSTGRES_DSN": "postgresql://postgres:env-pass@localhost:5432/lrr_library?sslmode=disable",
        }
        with patch.dict(os.environ, env, clear=False), patch.object(
            config_service, "_load_db_config", return_value=({}, "db skipped")
        ):
            cfg, _ = config_service.resolve_config()
        self.assertEqual(cfg["POSTGRES_PASSWORD"], "env-pass")
        self.assertIn(":env-pass@", cfg["POSTGRES_DSN"])


if __name__ == "__main__":
    unittest.main()
