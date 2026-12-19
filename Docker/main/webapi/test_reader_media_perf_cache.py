"""ZING-8: perf/cache regression for cover thumbnails and reader page images.

Covers the five optimisation areas of the task:

1. HTTP conditional caching (ETag / Last-Modified / Cache-Control / 304) on
   `/api/thumb/work/{arcid}` and both reader page routes;
2. source-change and explicit-invalidation correctness (metadata-keyed
   derivative cache, epoch bump for same-stat overwrites, cover invalidation);
3. the async read pipeline: derivative hits never re-read the source, the
   event loop is never blocked by page I/O, concurrent requests coalesce
   through the single-flight lock, and the session worker pre-encodes;
4. bounded LRU governance of `gallery_cache/reader_derivatives`;
5. background cover pre-warming of newly ingested galleries.

Run directly:  python test_reader_media_perf_cache.py
As a module:   python -m webapi.test_reader_media_perf_cache
"""

from __future__ import annotations

import asyncio
import io
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

_temp = tempfile.TemporaryDirectory(prefix="zing8-perf-")
os.environ["DATA_UI_RUNTIME_DIR"] = str(Path(_temp.name) / "runtime")
os.environ["DATA_UI_LOCAL_LIB_DIR"] = str(Path(_temp.name) / "library")
os.environ["DATA_UI_THUMB_GALLARY_DIR"] = str(Path(_temp.name) / "thumb")

from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from webapi.routers import media, reader
from webapi.routers import local_lib as local_lib_router
from webapi.services import (
    http_cache,
    local_lib_service as lib,
    page_count_index,
    search_service,
    thumb_service,
    thumb_warm,
)

APP_DIR = Path(os.environ["DATA_UI_LOCAL_LIB_DIR"])


def build_page(width: int = 900, height: int = 1300, color=(70, 110, 200), quality: int = 92) -> bytes:
    img = Image.new("RGB", (width, height), color)
    bio = io.BytesIO()
    img.save(bio, format="JPEG", quality=quality)
    return bio.getvalue()


def write_dir_gallery(rel: str, pages: list[bytes]) -> str:
    base = APP_DIR / rel
    base.mkdir(parents=True, exist_ok=True)
    for i, data in enumerate(pages, start=1):
        (base / f"{i}.jpg").write_bytes(data)
    return rel


def write_cbz_gallery(rel: str, pages: list[bytes]) -> str:
    base = APP_DIR / rel
    base.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(base, "w") as zf:
        for i, data in enumerate(pages, start=1):
            zf.writestr(f"pages/{i}.jpg", data)
    return rel


def make_rows(rows_by_arcid: dict[str, dict]) -> dict[str, dict]:
    return dict(rows_by_arcid)


def fake_query_factory(rows_by_arcid: dict[str, dict]):
    """A query_rows stand-in that answers the reader/media SQL shapes."""

    def fake(sql: str, params=()):
        text = str(sql)
        if params:
            arcid = str(params[0])
            row = rows_by_arcid.get(arcid)
            if not row:
                return []
            if text.startswith("SELECT source, local_dir"):
                return [{"source": row.get("source", "local"), "local_dir": row.get("local_dir", "")}]
            if "raw->>'bookmark'" in text:
                return [{"title": row.get("title", "T"), "bookmark": row.get("bookmark", "")}]
            if text.startswith("SELECT title FROM works"):
                return [{"title": row.get("title", "T")}]
            return [dict(row)]
        return []

    return fake


class PerfCacheBase:
    """Shared fixtures: two directory galleries and one CBZ gallery."""

    DIR_KEY = "zing8-dir"
    DIR2_KEY = "zing8-dir2"
    CBZ_KEY = "zing8-cbz"

    @classmethod
    def setUpClass(cls):
        APP_DIR.mkdir(parents=True, exist_ok=True)
        pages = [build_page(color=(60 + 30 * i, 110, 200)) for i in range(4)]
        cls.dir_rel = write_dir_gallery("Zing8Dir", pages)
        cls.dir2_rel = write_dir_gallery("Zing8Dir2", [build_page(color=(200, 60, 60)) for _ in range(3)])
        cls.cbz_rel = write_cbz_gallery("Zing8Cbz.cbz", pages)
        cls.rows = {
            cls.DIR_KEY: {"source": "local", "local_dir": cls.dir_rel, "title": "Zing8 Dir"},
            cls.DIR2_KEY: {"source": "local", "local_dir": cls.dir2_rel, "title": "Zing8 Dir2"},
            cls.CBZ_KEY: {"source": "local", "local_dir": cls.cbz_rel, "title": "Zing8 Cbz"},
        }
        cls.app = FastAPI()
        cls.app.include_router(reader.router)
        cls.app.include_router(media.router)

    def client(self) -> TestClient:
        fake = fake_query_factory(self.rows)
        client = TestClient(self.app)
        self._patches = [
            patch.object(lib, "query_rows", side_effect=fake),
            patch.object(reader, "query_rows", side_effect=fake),
            patch.object(reader, "resolve_config", return_value=({}, {})),
            patch.object(media, "resolve_config", return_value=({}, {})),
        ]
        for p in self._patches:
            p.start()
        return client

    def tearDown(self):
        for p in getattr(self, "_patches", []):
            p.stop()
        self._patches = []


class TestHttpCacheHelper(unittest.TestCase):
    def _request(self, headers: dict[str, str]):
        from starlette.requests import Request

        raw = [(k.lower().encode(), v.encode()) for k, v in headers.items()]
        return Request({"type": "http", "headers": raw})

    def test_strong_etag_is_quoted_stable_and_content_bound(self):
        etag = http_cache.strong_etag(b"abc")
        self.assertTrue(etag.startswith('"') and etag.endswith('"'))
        self.assertEqual(etag, http_cache.strong_etag(b"abc"))
        self.assertNotEqual(etag, http_cache.strong_etag(b"abd"))

    def test_http_date_is_rfc1123_gmt(self):
        date = http_cache.http_date_from_mtime(1_734_400_000 * 1_000_000_000 + 999_999_999)
        self.assertTrue(date.endswith("GMT"))
        self.assertIn("2024", date)

    def test_etag_matching_handles_weak_star_and_lists(self):
        self.assertTrue(http_cache._etag_matches('"a"', '"a"'))
        self.assertTrue(http_cache._etag_matches('W/"a"', '"a"'))
        self.assertTrue(http_cache._etag_matches('*', '"a"'))
        self.assertTrue(http_cache._etag_matches('"x", "a", "y"', '"a"'))
        self.assertFalse(http_cache._etag_matches('"x", "y"', '"a"'))
        self.assertFalse(http_cache._etag_matches('""', '"a"'))

    def test_conditional_response_304_and_200_paths(self):
        content = b"payload"
        mtime = 1_734_400_000_500_000_000
        kwargs = dict(content=content, media_type="image/webp", mtime_ns=mtime, cache_control="private, no-cache", extra_headers={"X-Test": "1"})

        # Matching If-None-Match -> 304, empty body, cache + business headers kept.
        resp = http_cache.conditional_cache_response(self._request({"If-None-Match": http_cache.strong_etag(content)}), **kwargs)
        self.assertEqual(resp.status_code, 304)
        self.assertEqual(resp.body, b"")
        self.assertEqual(resp.headers["etag"], http_cache.strong_etag(content))
        self.assertEqual(resp.headers["cache-control"], "private, no-cache")
        self.assertEqual(resp.headers["x-test"], "1")

        # Mismatched If-None-Match beats a fresh If-Modified-Since -> full 200.
        resp = http_cache.conditional_cache_response(
            self._request({"If-None-Match": '"stale"', "If-Modified-Since": "Wed, 31 Dec 2099 23:55:55 GMT"}), **kwargs
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.body, content)

        # Fresh If-Modified-Since alone -> 304; malformed date ignored -> 200.
        resp = http_cache.conditional_cache_response(self._request({"If-Modified-Since": "Wed, 31 Dec 2099 23:55:55 GMT"}), **kwargs)
        self.assertEqual(resp.status_code, 304)
        resp = http_cache.conditional_cache_response(self._request({"If-Modified-Since": "not-a-date"}), **kwargs)
        self.assertEqual(resp.status_code, 200)

        # No conditionals -> 200 with every header.
        resp = http_cache.conditional_cache_response(self._request({}), **kwargs)
        self.assertEqual(resp.status_code, 200)
        self.assertIn("last-modified", resp.headers)


class TestThumbRouteCaching(PerfCacheBase, unittest.TestCase):
    def test_cover_etag_304_and_headers(self):
        with self.client() as client:
            first = client.get(f"/api/thumb/work/{self.DIR_KEY}?preset=mid")
            self.assertEqual(first.status_code, 200)
            self.assertEqual(first.headers["content-type"], "image/webp")
            etag = first.headers["etag"]
            self.assertTrue(etag.startswith('"') and etag.endswith('"'))
            self.assertIn("last-modified", first.headers)
            self.assertEqual(first.headers["cache-control"], "private, no-cache")
            self.assertEqual(first.headers["x-thumb-cache"], "MISS")
            self.assertEqual(first.headers["x-thumb-preset"], "600")

            again = client.get(f"/api/thumb/work/{self.DIR_KEY}?preset=mid", headers={"If-None-Match": etag})
            self.assertEqual(again.status_code, 304)
            self.assertEqual(again.content, b"")
            # The 304 keeps the business headers and the cache directives.
            self.assertEqual(again.headers["etag"], etag)
            self.assertEqual(again.headers["cache-control"], "private, no-cache")
            self.assertEqual(again.headers["x-thumb-cache"], "HIT")

            stale = client.get(f"/api/thumb/work/{self.DIR_KEY}?preset=mid", headers={"If-None-Match": '"nope"'})
            self.assertEqual(stale.status_code, 200)
            self.assertEqual(stale.headers["x-thumb-cache"], "HIT")

    def test_cover_hit_does_not_touch_the_source(self):
        with self.client() as client:
            client.get(f"/api/thumb/work/{self.DIR_KEY}?preset=mid")
            calls = {"n": 0}
            real = media.get_work_source_local_dir

            def counting(arcid):
                calls["n"] += 1
                return real(arcid)

            with patch.object(media, "get_work_source_local_dir", side_effect=counting):
                hit = client.get(f"/api/thumb/work/{self.DIR_KEY}?preset=mid")
                self.assertEqual(hit.headers["x-thumb-cache"], "HIT")
                self.assertEqual(calls["n"], 0, "a cover cache hit must not resolve the source")

    def test_cover_invalidation_after_source_overwrite(self):
        with self.client() as client:
            first = client.get(f"/api/thumb/work/{self.DIR2_KEY}?preset=mid")
            etag = first.headers["etag"]
            # Overwrite the source, then invalidate: the next request must serve
            # the NEW cover, and the old ETag must no longer match.
            (APP_DIR / self.dir2_rel / "1.jpg").write_bytes(build_page(color=(10, 220, 40)))
            thumb_service.invalidate_work_thumb_cache(self.DIR2_KEY)
            second = client.get(f"/api/thumb/work/{self.DIR2_KEY}?preset=mid")
            self.assertEqual(second.status_code, 200)
            self.assertEqual(second.headers["x-thumb-cache"], "MISS")
            self.assertNotEqual(second.headers["etag"], etag)
            stale = client.get(f"/api/thumb/work/{self.DIR2_KEY}?preset=mid", headers={"If-None-Match": etag})
            self.assertEqual(stale.status_code, 200)


class TestReaderPageCaching(PerfCacheBase, unittest.TestCase):
    def test_page_etag_304_and_derivative_hit_without_source_read(self):
        with self.client() as client:
            first = client.get(f"/api/reader/{self.DIR_KEY}/page/1?mode=high")
            self.assertEqual(first.status_code, 200)
            etag = first.headers["etag"]
            self.assertIn("last-modified", first.headers)
            self.assertEqual(first.headers["cache-control"], "private, max-age=0, must-revalidate")
            self.assertEqual(first.headers["x-reader-derivative-cache"], "MISS")

            # The revision-gated URL picks the immutable header instead.
            # ZING-19 review: the token is validated against the CURRENT
            # manifest revision -- the current token strong-caches, a stale
            # token (a feed row built before a gallery update) revalidates.
            revision = str(client.get(f"/api/reader/{self.DIR_KEY}/manifest").json().get("revision") or "")
            self.assertTrue(revision)
            versioned = client.get(f"/api/reader/{self.DIR_KEY}/page/1?mode=high&v={revision}")
            self.assertEqual(versioned.headers["cache-control"], "private, max-age=31536000, immutable")
            self.assertEqual(versioned.headers["etag"], etag)
            stale_token = client.get(f"/api/reader/{self.DIR_KEY}/page/1?mode=high&v=old-rev-token")
            self.assertEqual(stale_token.status_code, 200)
            self.assertEqual(stale_token.headers["cache-control"], "private, max-age=0, must-revalidate")
            self.assertEqual(stale_token.headers["etag"], etag, "the bytes are unchanged -- only the header picks")

            # A derivative hit serves the cached bytes: no source read, no encode.
            reads = {"n": 0}
            real_read = reader._read_reader_page_bytes_sync

            def counting_read(source):
                reads["n"] += 1
                return real_read(source)

            with patch.object(reader, "_read_reader_page_bytes_sync", side_effect=counting_read):
                hit = client.get(f"/api/reader/{self.DIR_KEY}/page/1?mode=high", headers={"If-None-Match": etag})
                self.assertEqual(hit.status_code, 304)
                self.assertEqual(hit.content, b"")
                self.assertEqual(hit.headers["etag"], etag)
                self.assertIn("cache-control", hit.headers)
                self.assertEqual(reads["n"], 0, "a derivative hit must not read the source page")

            fresh = client.get(f"/api/reader/{self.DIR_KEY}/page/1?mode=high")
            self.assertEqual(fresh.status_code, 200)
            self.assertEqual(fresh.content, first.content)
            self.assertEqual(fresh.headers["x-reader-derivative-cache"], "HIT")
            self.assertEqual(reads["n"], 0)

    def test_passthrough_and_session_routes(self):
        with self.client() as client:
            # `original` passes the source bytes through, flagged as such.
            original = client.get(f"/api/reader/{self.DIR_KEY}/page/1?mode=original")
            self.assertEqual(original.status_code, 200)
            self.assertEqual(original.headers["content-type"], "image/jpeg")
            self.assertEqual(original.headers["x-reader-derivative-cache"], "PASSTHROUGH")

            session = client.post(f"/api/reader/{self.DIR_KEY}/session?page=1&ahead=1&mode=high")
            self.assertEqual(session.status_code, 200, session.text)
            sid = session.json()["session_id"]
            page = client.get(f"/api/reader/session/{sid}/page/1?mode=high")
            self.assertEqual(page.status_code, 200)
            self.assertIn(page.headers.get("x-reader-session-cache", ""), {"HIT", "MISS", "THUMB"})
            self.assertIn("etag", page.headers)
            conditional = client.get(f"/api/reader/session/{sid}/page/1?mode=high", headers={"If-None-Match": page.headers["etag"]})
            self.assertEqual(conditional.status_code, 304)
            client.delete(f"/api/reader/session/{sid}")

    def test_source_change_and_same_stat_overwrite(self):
        gallery = "Zing8Mutate"
        rel = write_dir_gallery(gallery, [build_page(color=(30, 30, 220))])
        self.rows["mutate"] = {"source": "local", "local_dir": rel, "title": "Mutate"}
        page_file = APP_DIR / rel / "1.jpg"
        # Two visibly different covers at the SAME encoded size, so the second
        # overwrite can be pinned to the first file's exact stat.
        red = build_page(color=(220, 30, 30), quality=92)
        green = build_page(color=(30, 220, 30), quality=92)
        if len(green) < len(red):
            green += b"\x00" * (len(red) - len(green))  # trailing bytes after EOI are ignored
        with self.client() as client:
            first = client.get("/api/reader/mutate/page/1?mode=high")
            etag_first = first.headers["etag"]

            # A real source change (new mtime/size) -> new key -> new image.
            page_file.write_bytes(red)
            changed = client.get("/api/reader/mutate/page/1?mode=high")
            self.assertEqual(changed.status_code, 200)
            self.assertEqual(changed.headers["x-reader-derivative-cache"], "MISS")
            self.assertNotEqual(changed.headers["etag"], etag_first)
            stale = client.get("/api/reader/mutate/page/1?mode=high", headers={"If-None-Match": etag_first})
            self.assertEqual(stale.status_code, 200)

            # Same-stat overwrite: restore the previous mtime AND keep the size
            # identical so the metadata key cannot change by itself -- only the
            # explicit epoch invalidation may.
            st = page_file.stat()
            page_file.write_bytes(green)
            os.utime(page_file, ns=(st.st_atime_ns, st.st_mtime_ns))
            same_stat = client.get("/api/reader/mutate/page/1?mode=high")
            self.assertEqual(same_stat.headers["etag"], changed.headers["etag"], "same stat must keep the same key")
            self.assertEqual(same_stat.headers["x-reader-derivative-cache"], "HIT")
            reader.invalidate_reader_caches("mutate")
            invalidated = client.get("/api/reader/mutate/page/1?mode=high")
            self.assertNotEqual(invalidated.headers["etag"], changed.headers["etag"], "epoch invalidation must force a new derivative")
            self.assertEqual(invalidated.headers["x-reader-derivative-cache"], "MISS")

    def test_archive_gallery_pages_and_missing_page_404(self):
        with self.client() as client:
            page = client.get(f"/api/reader/{self.CBZ_KEY}/page/2?mode=mid")
            self.assertEqual(page.status_code, 200)
            self.assertEqual(page.headers["content-type"], "image/webp")
            hit = client.get(f"/api/reader/{self.CBZ_KEY}/page/2?mode=mid", headers={"If-None-Match": page.headers["etag"]})
            self.assertEqual(hit.status_code, 304)
            missing = client.get(f"/api/reader/{self.CBZ_KEY}/page/99?mode=mid")
            self.assertEqual(missing.status_code, 404)

    def test_manifest_revision_stable_until_invalidation(self):
        with self.client() as client:
            first = client.get(f"/api/reader/{self.DIR_KEY}/manifest")
            second = client.get(f"/api/reader/{self.DIR_KEY}/manifest")
            self.assertTrue(first.json().get("revision"))
            self.assertEqual(first.json()["revision"], second.json()["revision"])
            reader.invalidate_reader_caches(self.DIR_KEY)
            third = client.get(f"/api/reader/{self.DIR_KEY}/manifest")
            self.assertNotEqual(third.json()["revision"], first.json()["revision"])


class TestAsyncPipeline(PerfCacheBase, unittest.TestCase):
    def _async_patches(self):
        # The AsyncClient scenarios drive the app directly (no TestClient), so
        # the DB/config patches must be applied around them explicitly.
        fake = fake_query_factory(self.rows)
        return [
            patch.object(lib, "query_rows", side_effect=fake),
            patch.object(reader, "query_rows", side_effect=fake),
            patch.object(reader, "resolve_config", return_value=({}, {})),
            patch.object(media, "resolve_config", return_value=({}, {})),
        ]

    def test_event_loop_is_not_blocked_by_page_io(self):
        real_read = reader._read_reader_page_bytes_sync

        def slow_read(source):
            time.sleep(0.08)
            return real_read(source)

        async def scenario():
            ticks = 0

            async def heartbeat():
                nonlocal ticks
                while True:
                    ticks += 1
                    await asyncio.sleep(0.005)

            import httpx2

            hb = asyncio.create_task(heartbeat())
            try:
                with patch.object(reader, "_read_reader_page_bytes_sync", side_effect=slow_read):
                    async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=self.app), base_url="http://zing8") as ac:
                        await ac.get(f"/api/reader/{self.DIR2_KEY}/page/2?mode=high")
            finally:
                hb.cancel()
            return ticks

        patches = self._async_patches()
        for p in patches:
            p.start()
        try:
            ticks = asyncio.run(scenario())
        finally:
            for p in patches:
                p.stop()
        # A blocking 80ms read on the loop would tick the heartbeat ~0-1 times;
        # off-loop it ticks many times while the read is in flight.
        self.assertGreaterEqual(ticks, 5, "the event loop must keep running during page I/O")

    def test_concurrent_same_key_requests_coealesce(self):
        reads = {"n": 0}
        real_read = reader._read_reader_page_bytes_sync

        def counting_read(source):
            reads["n"] += 1
            time.sleep(0.02)
            return real_read(source)

        async def scenario():
            import httpx2

            with patch.object(reader, "_read_reader_page_bytes_sync", side_effect=counting_read):
                async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=self.app), base_url="http://zing8") as ac:
                    responses = await asyncio.gather(*[ac.get(f"/api/reader/{self.DIR2_KEY}/page/1?mode=high") for _ in range(6)])
            return responses

        patches = self._async_patches()
        for p in patches:
            p.start()
        try:
            responses = asyncio.run(scenario())
        finally:
            for p in patches:
                p.stop()
        self.assertEqual(len({r.content for r in responses}), 1, "all concurrent responses must be byte-identical")
        self.assertEqual(reads["n"], 1, "single-flight must read the source exactly once")

    def test_session_worker_pre_encodes_and_quality_switch_rebuilds(self):
        with self.client() as client:
            session = client.post(f"/api/reader/{self.DIR_KEY}/session?page=1&ahead=2&mode=mid")
            sid = session.json()["session_id"]
            deadline = time.time() + 10.0
            status = {}
            while time.time() < deadline:
                status = client.get(f"/api/reader/session/{sid}/status").json()
                if status.get("preload_cached_count", 0) >= status.get("preload_target_count", 1) and status["preload_target_count"] > 0:
                    break
                time.sleep(0.1)
            self.assertGreaterEqual(status.get("preload_cached_count", 0), status.get("preload_target_count", 1))

            # The worker stored pre-encoded display bytes: a session page hit
            # serves them without a transcode, and the direct route finds the
            # derivative already on disk.
            derivative_dir = Path(os.environ["DATA_UI_RUNTIME_DIR"]) / "gallery_cache" / "reader_derivatives"
            mid_files = list(derivative_dir.rglob("mid/*.webp"))
            self.assertTrue(mid_files, "the prefetch worker must write derivative files to disk")

            reads = {"n": 0}
            real_read = reader._read_reader_page_bytes_sync

            def counting_read(source):
                reads["n"] += 1
                return real_read(source)

            with patch.object(reader, "_read_reader_page_bytes_sync", side_effect=counting_read):
                direct = client.get(f"/api/reader/{self.DIR_KEY}/page/2?mode=mid")
                self.assertEqual(direct.headers["x-reader-derivative-cache"], "HIT")
                self.assertEqual(reads["n"], 0, "a worker-preloaded page must not re-read the source")

            session_page = client.get(f"/api/reader/session/{sid}/page/2?mode=mid")
            self.assertEqual(session_page.headers.get("x-reader-session-cache"), "HIT")
            self.assertEqual(session_page.content, direct.content)

            # Quality switch through the cursor: stale-context rows are dropped
            # and the page is rebuilt under the new context.
            client.post(f"/api/reader/session/{sid}/cursor?page=2&ahead=2&mode=low")
            low = client.get(f"/api/reader/session/{sid}/page/2?mode=low")
            self.assertEqual(low.status_code, 200)
            self.assertNotEqual(low.content, direct.content)
            client.delete(f"/api/reader/session/{sid}")

    def test_thumb_requests_are_read_only(self):
        with self.client() as client:
            session = client.post(f"/api/reader/{self.DIR_KEY}/session?page=2&ahead=1&mode=high")
            sid = session.json()["session_id"]
            # Let the worker settle first: a concurrent prefetch would change
            # `cached_count` underneath the comparison and prove nothing.
            deadline = time.time() + 10.0
            status = {}
            while time.time() < deadline:
                status = client.get(f"/api/reader/session/{sid}/status").json()
                if status.get("preload_cached_count", 0) >= status.get("preload_target_count", 1):
                    break
                time.sleep(0.1)
            before = status
            thumb = client.get(f"/api/reader/session/{sid}/page/3?mode=thumb")
            self.assertEqual(thumb.status_code, 200)
            self.assertEqual(thumb.headers["x-reader-session-cache"], "THUMB")
            with Image.open(io.BytesIO(thumb.content)) as img:
                self.assertLessEqual(max(img.size), 200)
            after = client.get(f"/api/reader/session/{sid}/status").json()
            self.assertEqual(after["cursor"], before["cursor"], "a thumb must not move the cursor")
            self.assertEqual(after["cached_count"], before["cached_count"], "a thumb must not write the session cache")
            client.delete(f"/api/reader/session/{sid}")

    def test_no_fd_leak_across_many_page_requests(self):
        with self.client() as client:
            for i in range(1, 5):
                client.get(f"/api/reader/{self.CBZ_KEY}/page/{i}?mode=high")
            baseline = len(os.listdir("/proc/self/fd"))
            for _ in range(3):
                for i in range(1, 5):
                    client.get(f"/api/reader/{self.CBZ_KEY}/page/{i}?mode=high")
            after = len(os.listdir("/proc/self/fd"))
            self.assertLessEqual(after - baseline, 4, "zip reads must not leak file descriptors")


class TestDerivativeLru(PerfCacheBase, unittest.TestCase):
    def test_prune_bounds_bytes_and_files_lru_order(self):
        root = Path(os.environ["DATA_UI_RUNTIME_DIR"]) / "gallery_cache" / "reader_derivatives"
        if root.exists():
            shutil.rmtree(root)
        root.mkdir(parents=True)
        now_ns = time.time_ns()
        files = []
        for i in range(6):
            path = root / f"f{i}.webp"
            path.write_bytes(b"x" * 100)  # equal sizes: eviction order is pure LRU
            os.utime(path, ns=(now_ns - (6 - i) * 10**9, now_ns - (6 - i) * 10**9))
            files.append(path)
        # f5 is the most recently used; touch it to prove atime drives eviction.
        os.utime(files[-1], ns=(now_ns, now_ns))

        summary = reader.prune_reader_derivative_cache(max_bytes=350, max_files=3)
        self.assertLessEqual(summary["total_bytes"], 350)
        self.assertLessEqual(summary["total_files"], 3)
        self.assertEqual(summary["removed_files"], 3)
        self.assertEqual(summary["removed_bytes"], 300)
        # Oldest first: f0..f2 gone, f3..f5 (the recent window incl. the touched one) kept.
        surviving = {p.name for p in root.iterdir() if p.is_file()}
        self.assertNotIn("f0.webp", surviving)
        self.assertIn("f5.webp", surviving)
        self.assertEqual(surviving, {"f3.webp", "f4.webp", "f5.webp"})

    def test_prune_keeps_sources_and_covers_and_survives_concurrency(self):
        root = Path(os.environ["DATA_UI_RUNTIME_DIR"]) / "gallery_cache" / "reader_derivatives"
        root.mkdir(parents=True, exist_ok=True)
        stop = threading.Event()
        errors: list[BaseException] = []

        def writer():
            try:
                i = 0
                while not stop.is_set():
                    i += 1
                    path = root / f"race{i}.webp"
                    path.write_bytes(b"y" * 64)
            except BaseException as exc:  # noqa: BLE001
                errors.append(exc)

        thread = threading.Thread(target=writer, daemon=True)
        thread.start()
        try:
            for _ in range(5):
                reader.prune_reader_derivative_cache(max_bytes=512, max_files=16)
        finally:
            stop.set()
            thread.join(timeout=5)
        self.assertEqual(errors, [])
        # Sources and covers live outside the derivative tree and are untouched.
        self.assertTrue((APP_DIR / self.dir_rel / "1.jpg").is_file())
        cover = thumb_service.work_thumb_cache_file(self.DIR_KEY, "mid")
        thumb_service.build_thumb_cache(APP_DIR / self.dir_rel / "1.jpg", cover, "mid")
        reader.prune_reader_derivative_cache(max_bytes=1, max_files=1)
        self.assertTrue(cover.is_file(), "prune must not touch cover thumbnails")

    def test_invalidate_work_thumb_cache_scope(self):
        thumb_dir = Path(os.environ["DATA_UI_THUMB_GALLARY_DIR"])
        thumb_dir.mkdir(parents=True, exist_ok=True)
        (thumb_dir / "scopeA_cover_600_box.webp").write_bytes(b"a")
        (thumb_dir / "scopeA_cover_900_box.webp").write_bytes(b"a")
        (thumb_dir / "scopeA_cover_600_box.webp.deadbeef.tmp").write_bytes(b"a")
        (thumb_dir / "scopeB_cover_600_box.webp").write_bytes(b"b")
        (thumb_dir / "staged_deadbeef_cover_600.webp").write_bytes(b"s")
        removed = thumb_service.invalidate_work_thumb_cache("scopeA")
        self.assertEqual(removed, 3)
        self.assertFalse((thumb_dir / "scopeA_cover_600_box.webp").exists())
        self.assertTrue((thumb_dir / "scopeB_cover_600_box.webp").exists())
        self.assertTrue((thumb_dir / "staged_deadbeef_cover_600.webp").exists())
        removed_all = thumb_service.invalidate_work_thumb_cache("")
        # The thumb directory is shared with the cover-route tests, so the
        # global sweep may also reclaim their covers; assert this scope's effect.
        self.assertGreaterEqual(removed_all, 1)
        self.assertFalse((thumb_dir / "scopeB_cover_600_box.webp").exists())
        self.assertTrue((thumb_dir / "staged_deadbeef_cover_600.webp").exists())


class TestCoverWarm(PerfCacheBase, unittest.TestCase):
    def test_warm_one_and_enqueue_dedup(self):
        key = "zing8-warm"
        rel = write_dir_gallery("Zing8Warm", [build_page(color=(240, 200, 60)) for _ in range(2)])
        self.rows[key] = {"source": "local", "local_dir": rel, "title": "Warm"}
        fake = fake_query_factory(self.rows)
        with patch.object(lib, "query_rows", side_effect=fake), patch.object(reader, "query_rows", side_effect=fake):
            cache_file = thumb_service.work_thumb_cache_file(key, "mid")
            if cache_file.exists():
                cache_file.unlink()
            self.assertTrue(thumb_warm.warm_one_work_thumb(key, "mid"))
            self.assertTrue(cache_file.is_file())
            mtime = cache_file.stat().st_mtime_ns
            # Second call skips: the file is already there.
            self.assertTrue(thumb_warm.warm_one_work_thumb(key, "mid"))
            self.assertEqual(cache_file.stat().st_mtime_ns, mtime)
            # A missing source is a silent skip, not an error.
            self.assertFalse(thumb_warm.warm_one_work_thumb("zing8-absent", "mid"))

        # Dedup is deterministic while the worker is still holding an item:
        # block the worker so (key, preset) stays in the seen set across both
        # enqueue calls.
        release = threading.Event()
        with patch.object(thumb_warm, "warm_one_work_thumb", side_effect=lambda a, p: release.wait(2.0) or True):
            queued = thumb_warm.enqueue_work_thumb_warm([key, key, "other"], preset="mid")
            self.assertEqual(queued, 2)
            again = thumb_warm.enqueue_work_thumb_warm([key], preset="mid")
            self.assertEqual(again, 0, "enqueue must dedup by (arcid, preset)")
            release.set()

    def test_scan_local_lib_reports_new_arcids(self):
        lib_root = APP_DIR
        tracked_rel = "Zing8Dir"
        tracked_arcid = lib.local_arcid_from_dir(tracked_rel)
        fake_rows = [
            # ZING-19: the tracked-directory query now carries `source` --
            # only rows the scan serves as 'local' are tracked (a 'missing'
            # row is re-upserted by the next scan).
            {"arcid": tracked_arcid, "local_dir": tracked_rel, "source": "local"},
            {"arcid": "stale", "local_dir": "Gone", "source": "local"},
        ]

        def fake(sql, params=()):
            text = str(sql)
            if "SELECT arcid, local_dir" in text:
                return [dict(r) for r in fake_rows]
            if text.startswith("SELECT source FROM works"):
                return []
            return []

        with patch.object(lib, "query_rows", side_effect=fake), \
             patch.object(lib, "enrich_local_work_metadata", return_value={"ok": True, "skipped": True}), \
             patch.object(lib, "LOCAL_LIB_DIR", lib_root):
            result = lib.scan_local_lib()
        new_ids = result.get("new_arcids") or []
        # The two pre-existing tracked galleries are NOT new; every gallery the
        # scan walks for the first time is.
        self.assertNotIn(tracked_arcid, new_ids)
        self.assertTrue(new_ids, "a fresh scan of the library must report its untracked galleries")
        self.assertEqual(len(new_ids), len(set(new_ids)), "new_arcids must be deduplicated")
        for arcid in new_ids:
            self.assertTrue(str(arcid).startswith("local-"))


class TestWebpMethodDowngrade(unittest.TestCase):
    def test_method_constant_is_shared_and_applied(self):
        self.assertEqual(thumb_service.WEBP_ENCODE_METHOD, 2)
        source = (Path(__file__).parent / "routers" / "reader.py").read_text(encoding="utf-8")
        self.assertNotIn("method=6", source)
        thumb_source = (Path(__file__).parent / "services" / "thumb_service.py").read_text(encoding="utf-8")
        self.assertNotIn("method=6", thumb_source)
        self.assertIn("method=WEBP_ENCODE_METHOD", thumb_source)


class TestThumbVersionFingerprint(PerfCacheBase, unittest.TestCase):
    """ZING-19: cover fingerprint strong caching + the shared gallery revision.

    A thumb URL carrying the CURRENT cover fingerprint (`v=`) is a
    content-versioned cache key -> `immutable` strong caching on both the 200
    and the 304; a missing / stale fingerprint keeps the revalidating
    `no-cache` semantics. The fingerprint rotates with every cover
    invalidation (overwrite, global sweep, explicit thumb-cache clear), and
    the feed row pins it while also carrying the gallery's SHARED revision
    token -- the same one the reader manifest stamps, so the PreviewCard's
    `mode=thumb` strip and the reader wheel share one browser cache key.
    """

    def test_versioned_thumb_url_gets_immutable_strong_cache(self):
        with self.client() as client:
            version = thumb_service.work_thumb_version(self.DIR_KEY, "mid")
            self.assertTrue(version)
            self.assertEqual(
                version,
                thumb_service.work_thumb_version(self.DIR_KEY, "mid"),
                "the fingerprint must be stable across calls within one version",
            )
            first = client.get(f"/api/thumb/work/{self.DIR_KEY}?preset=mid&v={version}")
            self.assertEqual(first.status_code, 200)
            self.assertEqual(first.headers["cache-control"], "private, max-age=86400, immutable")
            etag = first.headers["etag"]
            # The 304 keeps the strong-cache headers AND the ETag alike.
            again = client.get(
                f"/api/thumb/work/{self.DIR_KEY}?preset=mid&v={version}",
                headers={"If-None-Match": etag},
            )
            self.assertEqual(again.status_code, 304)
            self.assertEqual(again.headers["cache-control"], "private, max-age=86400, immutable")
            self.assertEqual(again.headers["etag"], etag)

    def test_missing_or_stale_v_keeps_revalidating_semantics(self):
        with self.client() as client:
            version = thumb_service.work_thumb_version(self.DIR_KEY, "mid")
            plain = client.get(f"/api/thumb/work/{self.DIR_KEY}?preset=mid")
            self.assertEqual(plain.status_code, 200)
            self.assertEqual(plain.headers["cache-control"], "private, no-cache")
            # An old / wrong fingerprint serves the CURRENT bytes but revalidates.
            stale = client.get(f"/api/thumb/work/{self.DIR_KEY}?preset=mid&v=old-token")
            self.assertEqual(stale.status_code, 200)
            self.assertEqual(stale.headers["cache-control"], "private, no-cache")
            self.assertEqual(stale.headers["x-thumb-cache"], "HIT")
            self.assertTrue(version)

    def test_fingerprint_rotates_on_invalidation_and_global_clear(self):
        with self.client() as client:
            before = thumb_service.work_thumb_version(self.DIR_KEY, "mid")
            client.get(f"/api/thumb/work/{self.DIR_KEY}?preset=mid&v={before}")
            thumb_service.invalidate_work_thumb_cache(self.DIR_KEY)
            after = thumb_service.work_thumb_version(self.DIR_KEY, "mid")
            self.assertNotEqual(after, before, "invalidation must mint a new fingerprint")
            # The old versioned URL degrades to revalidation (no stale strong
            # cache can keep the previous gallery's cover).
            old = client.get(f"/api/thumb/work/{self.DIR_KEY}?preset=mid&v={before}")
            self.assertEqual(old.headers["cache-control"], "private, no-cache")
            fresh = client.get(f"/api/thumb/work/{self.DIR_KEY}?preset=mid&v={after}")
            self.assertEqual(fresh.headers["cache-control"], "private, max-age=86400, immutable")
            # A global sweep rotates every gallery's fingerprints.
            other_before = thumb_service.work_thumb_version(self.DIR2_KEY, "mid")
            thumb_service.invalidate_work_thumb_cache("")
            self.assertNotEqual(thumb_service.work_thumb_version(self.DIR2_KEY, "mid"), other_before)

    def test_clear_local_thumb_cache_rotates_fingerprints(self):
        before = thumb_service.work_thumb_version(self.DIR_KEY, "mid")
        result = local_lib_router.clear_local_thumb_cache()
        self.assertTrue(result.get("ok"))
        self.assertNotEqual(
            thumb_service.work_thumb_version(self.DIR_KEY, "mid"),
            before,
            "the explicit thumb-cache clear must also drop the fingerprints",
        )

    def test_item_from_work_pins_thumb_version_and_shared_revision(self):
        row = {
            "arcid": self.DIR_KEY,
            "source": "local",
            "local_dir": self.dir_rel,
            "title": "Zing8 Dir",
            "raw": {},
        }
        item = search_service._item_from_work(row, {})
        version = thumb_service.work_thumb_version(self.DIR_KEY, "mid")
        self.assertIn(f"&v={version}", item["thumb_url"])
        revision = page_count_index.gallery_revision(self.DIR_KEY)
        self.assertTrue(revision)
        self.assertEqual(item["revision"], revision, "the feed row carries the shared token")
        # The reader manifest stamps the SAME token: preview strip and wheel
        # then pin one identical cache-version URL.
        with self.client() as client:
            manifest = client.get(f"/api/reader/{self.DIR_KEY}/manifest")
            self.assertEqual(manifest.json().get("revision"), revision)
        # Invalidating the gallery rotates the revision (feed and manifest with
        # it); an untouched gallery keeps its token.
        page_count_index.invalidate_page_count_cache(self.DIR_KEY)
        self.assertNotEqual(page_count_index.gallery_revision(self.DIR_KEY), revision)
        stable = page_count_index.gallery_revision(self.DIR2_KEY)
        self.assertEqual(page_count_index.gallery_revision(self.DIR2_KEY), stable)

    def test_preview_strip_shares_the_wheel_thumb_cache_key(self):
        # ZING-19 review: the PreviewCard strip and the reader wheel pin the
        # SAME revision token -- the mode=thumb URL of the shared token picks
        # the immutable header and the wheel-thumb route, and a stale token
        # (an old feed row surviving a gallery update) revalidates instead of
        # strong-caching year-old imagery.
        with self.client() as client:
            # The CURRENT manifest entry's token -- the very token the route
            # validates against (a row built from it pins the same key).
            revision = str(client.get(f"/api/reader/{self.DIR_KEY}/manifest").json().get("revision") or "")
            self.assertTrue(revision)
            current = client.get(f"/api/reader/{self.DIR_KEY}/page/2?mode=thumb&v={revision}")
            self.assertEqual(current.status_code, 200)
            self.assertEqual(current.headers["cache-control"], "private, max-age=31536000, immutable")
            self.assertEqual(current.headers["x-reader-session-cache"], "THUMB")
            stale = client.get(f"/api/reader/{self.DIR_KEY}/page/2?mode=thumb&v=old-row-token")
            self.assertEqual(stale.status_code, 200)
            self.assertEqual(stale.headers["cache-control"], "private, max-age=0, must-revalidate")
            self.assertEqual(stale.headers["x-reader-session-cache"], "THUMB")


class TestDsnRoundTrip(unittest.TestCase):
    """ZING-19 review: parse -> build is the identity for any credential."""

    def test_round_trip_special_characters(self):
        from webapi.services.db_service import _build_dsn, _parse_dsn_components
        # `*_build_dsn` strips the credential first (pre-existing): the space
        # case uses an INTERNAL space -- `unquote_plus` (not `unquote`) is the
        # inverse that turns the DSN's `+` back into it.
        for password in ("postgres", "p@ss*w%rd", "a b c", "100%%", "*@%", "x y*z%w@q", "日本語"):
            values = {
                "POSTGRES_HOST": "db.example",
                "POSTGRES_DB": "zinglib_test",
                "POSTGRES_USER": "zinguser",
                "POSTGRES_PASSWORD": password,
                "POSTGRES_PORT": "5432",
                "POSTGRES_SSLMODE": "prefer",
            }
            dsn = _build_dsn(values)
            parsed = _parse_dsn_components(dsn)
            self.assertEqual(parsed.get("POSTGRES_PASSWORD"), password, f"password round trip: {password!r} -> {dsn}")
            self.assertEqual(parsed.get("POSTGRES_USER"), "zinguser")
            self.assertEqual(parsed.get("POSTGRES_HOST"), "db.example")
            self.assertEqual(parsed.get("POSTGRES_DB"), "zinglib_test")
            # And the cycle is stable: a second parse -> build adds no layer.
            rebuilt = _build_dsn({**values, **parsed})
            self.assertEqual(rebuilt, dsn, "parse -> build must be idempotent")


if __name__ == "__main__":
    unittest.main()
