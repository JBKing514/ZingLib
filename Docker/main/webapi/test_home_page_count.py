"""ZING-14: the `page_count` contract for every works list feed.

The dashboard used to learn a gallery's page count one `/manifest` request
per card (O(N^2) across a scroll, per the ZING-12 baseline). The fix has
three backend halves, each pinned here:

  1. ``_item_from_work`` carries ``page_count`` -- read-only and O(1):
     persisted ``raw`` first, then the memory cache, an unknown arcid is
     queued for the background warm worker and never resolved on disk inside
     the item build (the XP recommendation build calls it over every
     candidate row);
  2. ``hydrate_page_counts`` backfills only the served slice, remembers what
     it resolves, and refreshes the shared XP cache in place so a stale 0
     cannot outlive one response;
  3. ``scan_local_lib`` persists ``raw.page_count`` at ingest (merging, never
     clobbering ``bookmark``/``user_meta``), the reader manifest shares its
     count with the cache, and invalidation clears it.

Runs against the suite's database (mocked where a row would be noise, real
for the scan/enrich/folder-list contract) and a throwaway library directory.
"""

from __future__ import annotations

import asyncio
import json
import shutil
import time
import unittest
import zipfile
from pathlib import Path
from tempfile import mkdtemp
from types import SimpleNamespace
from unittest.mock import patch

from webapi.routers import local_lib as local_lib_router
from webapi.routers import reader as reader_router
from webapi.routers import system
from webapi.services import local_lib_service
from webapi.services import page_count_index as pci
from webapi.services import rec_service_local
from webapi.services import search_service
from webapi.services.db_service import query_rows


COMICINFO_XML = """<?xml version="1.0" encoding="UTF-8"?>
<ComicInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <Title>Alpha Gallery</Title>
  <Tags>test:alpha</Tags>
  <Genre>manga</Genre>
</ComicInfo>
"""


class HomePageSizeCountTest(unittest.TestCase):
    """Shared fixture: a throwaway library scanned through the real path."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(mkdtemp(prefix="zing14-pagecount-"))
        cls.lib = cls.tmp / "local_lib"
        cls.lib.mkdir(parents=True)
        # A directory gallery (5 images + a ComicInfo for the enrich merge).
        (cls.lib / "alpha").mkdir()
        for i in range(5):
            (cls.lib / "alpha" / f"{i + 1:02d}.png").write_bytes(b"")
        (cls.lib / "alpha" / "ComicInfo.xml").write_text(COMICINFO_XML, encoding="utf-8")
        # An archive gallery (3 image members + a directory entry + __MACOSX).
        with zipfile.ZipFile(cls.lib / "beta.zip", "w") as zf:
            for i in range(3):
                zf.writestr(f"p{i + 1}.png", b"")
            zf.writestr("__MACOSX/", b"")
        # NOTE: the warm-queue directory is created inside its own test, after
        # the scan, so the scan ingests exactly the two galleries above.

        cls.arcid_alpha = local_lib_service.local_arcid_from_dir("alpha")
        cls.arcid_beta = local_lib_service.local_arcid_from_dir("beta.zip")
        # Created by test_scan_persists_and_remembers_page_count mid-class.
        cls.arcid_gamma = local_lib_service.local_arcid_from_dir("gamma")

        # A row that already exists for alpha's arcid but is NOT tracked by
        # local_dir: the scan upsert must hit its ON CONFLICT branch and
        # merge `page_count` into the existing raw without clobbering the
        # bookmark / user_meta that are already there.
        query_rows(
            "INSERT INTO works (arcid, title, tags, raw, local_dir, source, last_seen_at) "
            "VALUES (%s, 'Old Alpha', ARRAY[]::text[], %s::jsonb, '', 'local', now()) "
            "ON CONFLICT (arcid) DO NOTHING",
            (
                cls.arcid_alpha,
                json.dumps({"bookmark": 2, "user_meta": {"title": "KeepMe"}, "eh_raw": {"category": "manga"}}),
            ),
        )

        cls.lib_patch = patch.object(local_lib_service, "LOCAL_LIB_DIR", cls.lib)
        cls.lib_patch.start()
        pci.invalidate_page_count_cache("")
        cls.scan_result = local_lib_service.scan_local_lib()

    @classmethod
    def tearDownClass(cls):
        for arcid in (cls.arcid_alpha, cls.arcid_beta, cls.arcid_gamma, "pc-warm-2"):
            query_rows("DELETE FROM read_events WHERE arcid = %s", (arcid,))
            query_rows("DELETE FROM works WHERE arcid = %s", (arcid,))
        pci.invalidate_page_count_cache("")
        cls.lib_patch.stop()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    # -- 1. _item_from_work: O(1), read-only --------------------------------

    def test_item_from_work_returns_persisted_page_count_without_disk(self):
        row = {
            "arcid": "pc-raw-1",
            "title": "T",
            "tags": [],
            "local_dir": "alpha",
            "source": "local",
            "raw": {
                "page_count": 24,
                "bookmark": 3,
                "rating": "4.5",
                "user_meta": {"title": "U"},
                "eh_raw": {"category": "manga"},
            },
            "rating": "4.5",
            "bookmark": "3",
        }
        with patch.object(pci, "resolve_local_page_count") as resolve_mock, \
             patch.object(search_service, "enqueue_page_count_warm") as enqueue_mock:
            item = search_service._item_from_work(row, {})
        self.assertEqual(item["page_count"], 24)
        resolve_mock.assert_not_called()
        enqueue_mock.assert_not_called()
        # Backward compatibility: every other field keeps its shape.
        self.assertEqual(item["source"], "works")
        self.assertEqual(item["arcid"], "pc-raw-1")
        self.assertEqual(item["local_dir"], "alpha")
        self.assertEqual(item["raw"], {"rating": "4.5", "bookmark": 3})
        self.assertEqual(item["meta"]["rating"], 4.5)
        for key in ("id", "source_kind", "title", "tags", "category", "thumb_url", "score", "meta", "raw", "page_count"):
            self.assertIn(key, item)

    def test_item_from_work_accepts_every_persisted_spelling(self):
        cases = (
            ({"page_count": 7}, 7),
            ({"pagecount": 9}, 9),
            ({"pages": ["a.png", "b.png", "c.png"]}, 3),
            ({"page_count": "11"}, 11),
        )
        for raw, expected in cases:
            item = search_service._item_from_work({"arcid": "pc-sp", "raw": raw}, {})
            self.assertEqual(item["page_count"], expected, f"raw={raw}")

    def test_item_from_work_falls_back_to_cache_then_queues_without_disk(self):
        pci.invalidate_page_count_cache("")
        pci.remember_page_count("pc-cached", 12)
        with patch.object(search_service, "enqueue_page_count_warm") as enqueue_mock, \
             patch.object(pci, "resolve_local_page_count") as resolve_mock:
            item = search_service._item_from_work({"arcid": "pc-cached", "raw": {}, "local_dir": "alpha"}, {})
        self.assertEqual(item["page_count"], 12)
        enqueue_mock.assert_not_called()
        resolve_mock.assert_not_called()

        # Unknown: queued for the background worker, still 0 in this response,
        # and -- the whole point -- zero synchronous disk work.
        with patch.object(search_service, "enqueue_page_count_warm", return_value=1) as enqueue_mock, \
             patch.object(pci, "resolve_local_page_count") as resolve_mock:
            item = search_service._item_from_work({"arcid": "pc-unknown", "raw": {}, "local_dir": "alpha"}, {})
        self.assertEqual(item["page_count"], 0)
        enqueue_mock.assert_called_once_with([{"arcid": "pc-unknown", "local_dir": "alpha"}])
        resolve_mock.assert_not_called()

        # The XP build walks EVERY candidate row through this function: 50
        # unknown rows must cost 50 queue appends and zero disk reads.
        with patch.object(search_service, "enqueue_page_count_warm", return_value=1) as enqueue_mock, \
             patch.object(pci, "resolve_local_page_count") as resolve_mock:
            for i in range(50):
                search_service._item_from_work({"arcid": f"pc-bulk-{i}", "raw": {}, "local_dir": ""}, {})
        self.assertEqual(enqueue_mock.call_count, 50)
        resolve_mock.assert_not_called()

    # -- 2. hydrate_page_counts: bounded slice, remembered, priority ---------

    def test_hydrate_is_slice_bounded_remembered_and_priority_ordered(self):
        pci.invalidate_page_count_cache("")
        items = [
            {"source": "works", "arcid": f"pc-h-{i}", "page_count": 0, "local_dir": f"dir-{i}", "raw": {}}
            for i in range(3)
        ]
        items.append({"source": "folder", "id": "folder:x", "meta": {"folder_gallery_count": 2}})
        items.append({"source": "works", "arcid": "pc-inline", "page_count": 5, "local_dir": "", "raw": {}})
        calls: list[str] = []

        def fake_resolve(local_dir: str) -> int:
            calls.append(str(local_dir or ""))
            return 8 if local_dir else 0

        with patch.object(pci, "resolve_local_page_count", side_effect=fake_resolve):
            pci.hydrate_page_counts(items)
        # Only the slice's unknowns hit the resolver: the inline item and the
        # folder entry never do.
        self.assertEqual(calls, ["dir-0", "dir-1", "dir-2"])
        self.assertEqual([it["page_count"] for it in items[:3]], [8, 8, 8])
        self.assertNotIn("page_count", items[3])
        self.assertEqual(items[4]["page_count"], 5)
        for i in range(3):
            self.assertTrue(pci.has_cached_page_count(f"pc-h-{i}"))

        # A second pass over the same slice is cache-only: the remembered
        # counts answer without any disk work.
        for it in items[:3]:
            it["page_count"] = 0
        calls.clear()
        with patch.object(pci, "resolve_local_page_count", side_effect=fake_resolve):
            pci.hydrate_page_counts(items[:3])
        self.assertEqual(calls, [])
        self.assertEqual([it["page_count"] for it in items[:3]], [8, 8, 8])

    def test_hydrate_negative_caches_a_failed_lookup(self):
        pci.invalidate_page_count_cache("")
        items = [{"source": "works", "arcid": "pc-neg", "page_count": 0, "local_dir": "gone", "raw": {}}]
        with patch.object(pci, "resolve_local_page_count", return_value=0) as resolve_mock:
            pci.hydrate_page_counts(items)
        self.assertEqual(items[0]["page_count"], 0)
        self.assertTrue(pci.has_cached_page_count("pc-neg"))
        # The negative cache stops the next slice from re-resolving.
        with patch.object(pci, "resolve_local_page_count", return_value=0) as resolve_mock:
            pci.hydrate_page_counts(items)
        resolve_mock.assert_not_called()
        self.assertEqual(items[0]["page_count"], 0)

    # -- 3. scan persists raw.page_count, merges, remembers ------------------

    def test_scan_persists_and_remembers_page_count(self):
        self.assertEqual(int(self.scan_result["upserts"]), 2)
        rows = {str(r["arcid"]): r for r in query_rows(
            "SELECT arcid, raw FROM works WHERE arcid = ANY(%s::text[])",
            ([self.arcid_alpha, self.arcid_beta],),
        )}
        alpha_raw = rows[self.arcid_alpha]["raw"]
        beta_raw = rows[self.arcid_beta]["raw"]
        self.assertEqual(int(alpha_raw["page_count"]), 5)
        self.assertEqual(int(beta_raw["page_count"]), 3)
        # The conflict-merge kept what the pre-existing row owned...
        self.assertEqual(int(alpha_raw["bookmark"]), 2)
        self.assertEqual(alpha_raw["user_meta"]["title"], "KeepMe")
        self.assertEqual(alpha_raw["eh_raw"]["category"], "manga")
        # A gallery scanned NOW is persisted AND remembered by the scan
        # itself (the shared fixture's cache entries may since have been
        # cleared by other tests' invalidations; this one is observed at
        # once, which is what pins "scan also writes the page-count cache").
        (self.lib / "gamma").mkdir()
        for i in range(6):
            (self.lib / "gamma" / f"{i + 1}.jpg").write_bytes(b"")
        fresh = local_lib_service.scan_local_lib(path_hint="gamma")
        self.assertEqual(int(fresh["upserts"]), 1)
        self.assertEqual(pci.cached_page_count(self.arcid_gamma), 6)
        gamma_row = query_rows("SELECT raw FROM works WHERE arcid = %s", (self.arcid_gamma,))
        self.assertEqual(int(gamma_row[0]["raw"]["page_count"]), 6)

    def test_scan_recovers_a_missing_gallery_whose_directory_exists(self):
        # ZING-19: a row a previous scan marked 'missing' (its directory was
        # not visible to that scan -- e.g. a container restart against a
        # freshly mounted volume) must come back on the NEXT scan: the
        # tracked-directory skip only protects rows the scan already serves
        # as 'local', so the missing row's directory is re-upserted and the
        # `recovered` counter reports it. Before the fix the tracked set
        # included missing rows, the walk skipped their directories and the
        # row stayed missing forever -- an empty feed after a remount.
        query_rows("UPDATE works SET source = 'missing' WHERE arcid = %s", (self.arcid_alpha,))
        result = local_lib_service.scan_local_lib()
        self.assertGreaterEqual(int(result.get("recovered") or 0), 1, "the missing gallery recovers")
        row = query_rows("SELECT source FROM works WHERE arcid = %s", (self.arcid_alpha,))
        self.assertEqual(str((row[0] or {}).get("source") or ""), "local")
        # And a truly absent directory still marks its row missing.
        query_rows("UPDATE works SET source = 'missing' WHERE arcid = %s", (self.arcid_beta,))
        (self.lib / "beta.zip").unlink(missing_ok=True)
        gone = local_lib_service.scan_local_lib()
        self.assertEqual(int(gone.get("upserts") or 0), 0, "an absent directory upserts nothing")
        beta_row = query_rows("SELECT source FROM works WHERE arcid = %s", (self.arcid_beta,))
        self.assertEqual(str((beta_row[0] or {}).get("source") or ""), "missing")
        # Restore the fixture for the tests that run after this one.
        with zipfile.ZipFile(self.lib / "beta.zip", "w") as zf:
            for i in range(3):
                zf.writestr(f"p{i + 1}.png", b"")
            zf.writestr("__MACOSX/", b"")
        local_lib_service.scan_local_lib(path_hint="beta.zip")
        beta_restored = query_rows("SELECT source FROM works WHERE arcid = %s", (self.arcid_beta,))
        self.assertEqual(str((beta_restored[0] or {}).get("source") or ""), "local")

    def test_enrich_merge_keeps_page_count(self):
        res = local_lib_service.enrich_local_work_metadata(self.arcid_alpha, force=True)
        self.assertTrue(bool(res.get("ok")))
        row = query_rows("SELECT raw FROM works WHERE arcid = %s", (self.arcid_alpha,))
        raw = row[0]["raw"]
        self.assertEqual(int(raw["page_count"]), 5)
        self.assertEqual(int(raw["bookmark"]), 2)

    def test_folder_list_returns_page_count_for_works_items(self):
        payload = local_lib_router.local_lib_folder_list(path="", cursor="", limit=24, lite=False)
        galleries = {str(g.get("arcid")): g for g in payload.get("galleries") or []}
        self.assertIn(self.arcid_alpha, galleries)
        self.assertIn(self.arcid_beta, galleries)
        self.assertEqual(int(galleries[self.arcid_alpha]["page_count"]), 5)
        self.assertEqual(int(galleries[self.arcid_beta]["page_count"]), 3)
        # The lite shape is unchanged (no page field there by design).
        lite = local_lib_router.local_lib_folder_list(path="", cursor="", limit=24, lite=True)
        lite_galleries = {str(g.get("arcid")): g for g in lite.get("galleries") or []}
        self.assertNotIn("page_count", lite_galleries[self.arcid_alpha])

    def test_reader_manifest_shares_and_invalidation_clears_the_count(self):
        reader_router.invalidate_reader_caches(self.arcid_alpha)
        self.assertFalse(pci.has_cached_page_count(self.arcid_alpha))
        entry = asyncio.run(reader_router._reader_manifest_entry(self.arcid_alpha, force=True))
        self.assertEqual(len(entry["pages"]), 5)
        self.assertEqual(pci.cached_page_count(self.arcid_alpha), len(entry["pages"]))
        reader_router.invalidate_reader_caches(self.arcid_alpha)
        self.assertFalse(pci.has_cached_page_count(self.arcid_alpha))
        reader_router.invalidate_reader_caches("")
        self.assertFalse(pci.has_cached_page_count(self.arcid_beta))

    def test_warm_queue_resolves_in_background_and_dedups(self):
        pci.invalidate_page_count_cache("")
        # Created after the scan so the scan report above stays exact.
        (self.lib / "warm").mkdir(exist_ok=True)
        for i in range(4):
            (self.lib / "warm" / f"{i + 1}.png").write_bytes(b"")
        self.assertEqual(pci.enqueue_page_count_warm([{"arcid": "pc-warm-1", "local_dir": "warm"}]), 1)
        deadline = time.time() + 5.0
        while time.time() < deadline and not pci.has_cached_page_count("pc-warm-1"):
            time.sleep(0.05)
        self.assertEqual(pci.cached_page_count("pc-warm-1"), 4)
        # A bare arcid string resolves its directory from the DB instead.
        query_rows(
            "INSERT INTO works (arcid, title, tags, raw, local_dir, source, last_seen_at) "
            "VALUES ('pc-warm-2', 'W2', ARRAY[]::text[], '{}'::jsonb, 'warm', 'local', now()) "
            "ON CONFLICT (arcid) DO UPDATE SET local_dir = 'warm'",
        )
        pci.enqueue_page_count_warm("pc-warm-2")
        deadline = time.time() + 5.0
        while time.time() < deadline and not pci.has_cached_page_count("pc-warm-2"):
            time.sleep(0.05)
        self.assertEqual(pci.cached_page_count("pc-warm-2"), 4)


class HomeFeedPageCountContractTest(unittest.TestCase):
    """Endpoint contract: every works list exit carries page_count."""

    def _row(self, arcid: str, page_count: int) -> dict:
        return {
            "arcid": arcid,
            "title": "T",
            "tags": ["favorited"],
            "local_dir": "alpha",
            "source": "local",
            "raw": {"page_count": page_count, "bookmark": 4},
            "rating": "4.0",
            "bookmark": "4",
            "date_added": 1710000000,
            "eh_posted": 1710000000,
            "lastreadtime": 1710000000,
        }

    def test_home_history_and_favorite_carry_page_count(self):
        row = self._row("pc-feed-h", 17)
        with patch.object(system, "resolve_config", return_value=({}, {})), \
             patch.object(system, "query_rows", return_value=[row]):
            history = system.home_history(cursor="", limit=24, include_categories="", include_tags="", min_rating=0.0)
            favorite = system.home_favorite(cursor="", limit=24, include_categories="", include_tags="", min_rating=0.0)
        self.assertEqual(history["meta"], {"mode": "history"})
        self.assertEqual(favorite["meta"], {"mode": "favorite"})
        self.assertEqual(history["next_cursor"], "")
        self.assertFalse(history["has_more"])
        self.assertEqual(int(history["items"][0]["page_count"]), 17)
        self.assertEqual(int(favorite["items"][0]["page_count"]), 17)
        # Backward compatibility of the served item.
        item = history["items"][0]
        self.assertEqual(item["source"], "works")
        self.assertEqual(item["raw"], {"rating": "4.0", "bookmark": 4})

    def test_home_local_db_fallback_carries_page_count(self):
        row = self._row("pc-feed-d", 23)
        request = SimpleNamespace(state=SimpleNamespace(auth_user={"uid": "t"}))
        with patch.object(system, "resolve_config", return_value=({}, {})), \
             patch.object(system, "query_rows", return_value=[row]):
            payload = system.home_local(
                request, cursor="", limit=24, sort_by="date_added", sort_order="desc",
                include_categories="", include_tags="", min_rating=0.0,
            )
        self.assertEqual(int(payload["items"][0]["page_count"]), 23)
        self.assertFalse(payload["meta"]["fallback"])
        self.assertEqual(payload["meta"]["sort_by"], "date_added")

    def test_home_local_xp_refreshes_a_stale_shared_cache(self):
        # The XP ranking cache is shared across requests and may have been
        # built before the scan persisted raw.page_count: its items carry 0.
        # The served slice must come back with the resolved count, and the
        # cached row dicts must be refreshed in place (no permanent 0).
        stale = {"source": "works", "arcid": "pc-feed-x", "page_count": 0, "local_dir": "", "raw": {}}
        ranked = {"items": [stale], "meta": {"mode": "local_xp_sort"}}
        pci.invalidate_page_count_cache("")
        pci.remember_page_count("pc-feed-x", 21)
        request = SimpleNamespace(state=SimpleNamespace(auth_user={"uid": "t"}))
        with patch.object(system, "resolve_config", return_value=({}, {})), \
             patch.object(system, "get_local_recommendation_items_cached", return_value=ranked), \
             patch.object(system, "query_rows", return_value=[]), \
             patch.object(system, "_local_feed_tail_rows", return_value=[]):
            payload = system.home_local(
                request, cursor="", limit=24, sort_by="xp", sort_order="desc",
                include_categories="", include_tags="", min_rating=0.0,
            )
        self.assertEqual(int(payload["items"][0]["page_count"]), 21)
        self.assertEqual(int(stale["page_count"]), 21, "the shared cache row is refreshed in place")
        self.assertEqual(payload["next_cursor"], "")

    def test_text_and_image_and_nl_search_carry_page_count(self):
        row = self._row("pc-search-1", 13)
        with patch.object(search_service, "_fuzzy_tags", return_value=[]), \
             patch.object(search_service, "query_rows", return_value=[row]):
            text = search_service._search_text_non_llm("T", "works", 24, {})
        self.assertEqual(int(text["items"][0]["page_count"]), 13)

        with patch.object(search_service, "query_rows", return_value=[row]):
            visual = search_service._search_by_visual_vector([0.1], "works", 24, {})
        self.assertEqual(int(visual["items"][0]["page_count"]), 13)

        with patch.object(search_service, "_hot_tags", return_value=[]), \
             patch.object(search_service, "_extract_tags_by_llm", return_value=[]), \
             patch.object(search_service, "_provider_embedding", return_value=[]), \
             patch.object(search_service, "_embed_text_siglip", return_value=[0.2]), \
             patch.object(search_service, "query_rows", side_effect=[
                 [{"arcid": "pc-search-1"}],  # text channel
                 [],                          # visual channel
                 [],                          # page-visual channel
                 [row],                       # materialisation
             ]):
            nl = search_service._agent_nl_search("T", "works", 24, {}, include_categories=[], include_tags=[], ui_lang="zh")
        self.assertEqual(int(nl["items"][0]["page_count"]), 13)

    def test_rec_service_candidate_build_stays_disk_free(self):
        # `build_local_recommendation_items` feeds every candidate row through
        # `_item_from_work`; the page-count read must not drag a disk walk (or
        # a blocking resolve) into that whole-library build.
        rows = [
            {"arcid": f"pc-rec-{i}", "title": "T", "tags": [], "local_dir": "", "source": "local", "raw": {}}
            for i in range(20)
        ]
        with patch.object(rec_service_local, "query_rows", return_value=rows), \
             patch.object(rec_service_local, "_tag_profile_scores", return_value={}), \
             patch.object(rec_service_local, "_parse_rec_tag_zero_set", return_value=set()), \
             patch.object(rec_service_local, "get_user_profile_vector", return_value=[]), \
             patch.object(search_service, "enqueue_page_count_warm", return_value=1), \
             patch.object(pci, "resolve_local_page_count", return_value=7) as resolve_mock:
            payload = rec_service_local.build_local_recommendation_items({}, user_id="t")
        self.assertEqual(len(payload["items"]), 20)
        for item in payload["items"]:
            self.assertIn("page_count", item)
            self.assertEqual(int(item["page_count"]), 0)
        resolve_mock.assert_not_called()


if __name__ == "__main__":
    unittest.main()
