"""Lightweight in-memory page-count index for works list feeds.

The dashboard feeds used to learn a gallery's page count one ``/manifest``
request per card: every freshly rendered card asked the reader for its
manifest, and every answer replaced the whole ``pageCountCache`` object, so
scrolling to N cards cost O(N^2) requests and O(N^2) re-renders (ZING-12:
504 cards -> 312 manifests, 127s on a Snapdragon 835).

The fix starts here. The authoritative page count of a local gallery is
``len(list_local_gallery_pages(local_dir))`` -- the same list the reader's
manifest serves -- but computing it on every list request would put a disk
walk in front of every feed page. This module keeps the count in three
cheap layers instead:

1. ``works.raw.page_count`` -- persisted at scan/ingest time, read by
   ``_item_from_work`` in O(1);
2. an in-memory ``arcid -> int`` cache (including a ``0`` negative cache for
   empty/failed lookups, so a gallery that cannot be counted is not counted
   again on every request);
3. a bounded lazy resolve -- only for the response slice being served, and a
   serial background warm queue (``enqueue_page_count_warm``) that computes
   missing counts off the request path, mirroring ``thumb_warm``.

Design constraints (shared with ``thumb_warm``):

- one daemon worker, serial: warming never competes with the request path;
- dedup by arcid: a gallery queued twice warms once;
- a missing source or an unreadable gallery resolves to ``0`` and is
  negative-cached -- the feed then shows no page count instead of guessing;
- it never writes the database: persistence of ``raw.page_count`` belongs to
  ``scan_local_lib`` / the upload commit, the cache only mirrors disk state.
"""

from __future__ import annotations

import logging
import queue
import secrets
import threading
from typing import Any

logger = logging.getLogger(__name__)

_page_count_lock = threading.Lock()
# arcid -> page count. A stored 0 is a negative cache (empty gallery, missing
# source or a failed lookup), not "unknown": callers use
# ``has_cached_page_count`` to tell the two apart.
_page_count_cache: dict[str, int] = {}

_warm_queue: "queue.Queue[tuple[str, str]]" = queue.Queue()
_warm_seen: set[str] = set()
_warm_lock = threading.Lock()
_warm_worker: threading.Thread | None = None
_warm_stop = threading.Event()

# ZING-19: a shared per-gallery CONTENT REVISION token. The reader manifest
# and the feed rows both stamp it as their cache-version (`v=`), so a preview
# card's `mode=thumb` URL and the reader wheel's URL are the SAME cache key
# and share the browser disk cache plus the backend wheel-thumb cache. One
# lazy token per arcid, stable until invalidation: every gallery mutation
# already funnels through ``invalidate_reader_caches`` ->
# ``invalidate_page_count_cache``, which drops the token here (and on restart
# the in-memory map is empty, so every token mints fresh -- the same contract
# the manifest revision had before).
_gallery_revision_lock = threading.Lock()
_gallery_revisions: dict[str, str] = {}


def gallery_revision(arcid: str) -> str:
    """Stable opaque content token for one gallery; "" for a blank arcid."""
    key = str(arcid or "").strip()
    if not key:
        return ""
    with _gallery_revision_lock:
        token = _gallery_revisions.get(key)
        if token is None:
            token = secrets.token_urlsafe(8)
            _gallery_revisions[key] = token
        return token


def invalidate_gallery_revisions(arcid: str = "") -> None:
    """Drop one gallery's revision token, or all of them when arcid is ""."""
    key = str(arcid or "").strip()
    with _gallery_revision_lock:
        if key:
            _gallery_revisions.pop(key, None)
        else:
            _gallery_revisions.clear()


def _positive_int(value: Any) -> int:
    """A finite positive int from a JSON-ish value, else 0."""
    if isinstance(value, bool):
        return 0
    if isinstance(value, int):
        n = value
    elif isinstance(value, float):
        try:
            n = int(value)
        except (OverflowError, ValueError):
            return 0
    elif isinstance(value, str):
        text = value.strip()
        if not text:
            return 0
        try:
            n = int(text)
        except ValueError:
            try:
                n = int(float(text))
            except (OverflowError, ValueError):
                return 0
    elif isinstance(value, (list, tuple)):
        n = len(value)
    else:
        return 0
    return n if n > 0 else 0


def raw_page_count(raw: Any) -> int:
    """Page count carried by a ``works.raw`` JSON object, or 0 when unknown.

    Accepts the spellings that have appeared in stored rows (``page_count``,
    ``pagecount``, or a ``pages`` list) and normalises strings/floats; a
    non-positive or unparseable value means "unknown".
    """
    if not isinstance(raw, dict):
        return 0
    for key in ("page_count", "pagecount", "pages"):
        n = _positive_int(raw.get(key))
        if n > 0:
            return n
    return 0


def cached_page_count(arcid: str) -> int:
    """Cached page count for one gallery; 0 when unknown or negative-cached."""
    key = str(arcid or "").strip()
    if not key:
        return 0
    with _page_count_lock:
        return int(_page_count_cache.get(key) or 0)


def has_cached_page_count(arcid: str) -> bool:
    """True when the cache already knows this arcid (including a 0 entry).

    Callers use it to tell "resolved, keep it" from "never looked up": a
    negative cache must stop the warm queue from re-resolving a gallery on
    every request, while an unknown arcid still needs one enqueue.
    """
    key = str(arcid or "").strip()
    if not key:
        return False
    with _page_count_lock:
        return key in _page_count_cache


def remember_page_count(arcid: str, total: Any) -> int:
    """Store one gallery's page count; ``0`` is the negative cache."""
    key = str(arcid or "").strip()
    n = _positive_int(total)
    if not key:
        return n
    with _page_count_lock:
        _page_count_cache[key] = n
    return n


def invalidate_page_count_cache(arcid: str = "") -> None:
    """Drop one gallery's cached count, or all of them when arcid is "".

    Called alongside ``invalidate_reader_caches`` whenever a gallery's files
    or row change (scan, delete, rebuild, upload commit), and whenever the
    reader recomputes a manifest: the arcid is a hash of the gallery's
    *path*, so a gallery deleted and re-uploaded under the same name reuses
    the key and must not keep serving the previous gallery's count.
    """
    key = str(arcid or "").strip()
    with _page_count_lock:
        if key:
            _page_count_cache.pop(key, None)
        else:
            _page_count_cache.clear()
    # The shared content revision rotates with the page count: whatever changes
    # a gallery's files or row must also change the `v=` stamp on its cached
    # images, or strong-cached URLs would keep serving the previous gallery.
    invalidate_gallery_revisions(key)
    # The warm-queue dedup set must forget the arcid too, otherwise a
    # re-uploaded gallery could never be re-warmed (seen set keeps it out).
    with _warm_lock:
        if key:
            _warm_seen.discard(key)
        else:
            _warm_seen.clear()


def resolve_local_page_count(local_dir: str) -> int:
    """Authoritative page count for one gallery: ``len(list_local_gallery_pages)``.

    The single source of truth shared with the reader manifest, so the feed's
    "NP" label and the progress capsule's denominator can never disagree with
    what the reader actually serves. Lazy-imported because
    ``local_lib_service`` imports this module at load time.
    """
    text = str(local_dir or "").strip()
    if not text:
        return 0
    from .local_lib_service import list_local_gallery_pages

    try:
        return max(0, len(list_local_gallery_pages(text)))
    except Exception:
        logger.debug("page-count resolve failed for %s", text, exc_info=True)
        return 0


def _ensure_warm_worker() -> None:
    global _warm_worker
    with _warm_lock:
        if _warm_worker is not None and _warm_worker.is_alive():
            return
        _warm_stop.clear()
        worker = threading.Thread(target=_warm_worker_loop, name="zinglib-page-count-warm", daemon=True)
        _warm_worker = worker
        worker.start()


def _warm_worker_loop() -> None:
    while not _warm_stop.is_set():
        try:
            arcid, local_dir = _warm_queue.get(timeout=0.5)
        except queue.Empty:
            continue
        try:
            _warm_one(arcid, local_dir)
        except Exception:
            logger.debug("page-count warm failed for %s", arcid, exc_info=True)
        finally:
            with _warm_lock:
                _warm_seen.discard(arcid)


def _warm_one(arcid: str, local_dir: str) -> None:
    key = str(arcid or "").strip()
    if not key:
        return
    if has_cached_page_count(key):
        # Known -- including the 0 negative cache: invalidation is what
        # changes the contents, and it clears both caches together.
        return
    text = str(local_dir or "").strip()
    if not text:
        # Bare arcid (no row context): resolve the gallery's directory from
        # the DB so the queue also serves list callers that lack it.
        from .local_lib_service import get_work_source_local_dir

        try:
            _source_kind, text = get_work_source_local_dir(key)
        except Exception:
            text = ""
    remember_page_count(key, resolve_local_page_count(text))


def enqueue_page_count_warm(items: Any) -> int:
    """Queue background page-count resolution; returns how many were queued.

    Non-blocking by design: list requests trigger it and never wait. Accepts
    a list of item dicts (reads ``arcid`` + ``local_dir``) or bare arcid
    strings (the worker then resolves the directory from the DB). Dedup is
    per arcid while an entry is queued or being processed.
    """
    if items is None:
        return 0
    if isinstance(items, (str, dict)):
        items = [items]
    pairs: list[tuple[str, str]] = []
    seen_local: set[str] = set()
    for raw in items or []:
        if isinstance(raw, dict):
            arcid = str(raw.get("arcid") or "").strip()
            local_dir = str(raw.get("local_dir") or "").strip()
        else:
            arcid = str(raw or "").strip()
            local_dir = ""
        if not arcid or arcid in seen_local:
            continue
        seen_local.add(arcid)
        pairs.append((arcid, local_dir))
    if not pairs:
        return 0
    queued = 0
    _ensure_warm_worker()
    with _warm_lock:
        for arcid, local_dir in pairs:
            if arcid in _warm_seen:
                continue
            _warm_seen.add(arcid)
            _warm_queue.put((arcid, local_dir))
            queued += 1
    return queued


def hydrate_page_counts(items: Any) -> list[dict[str, Any]]:
    """Backfill ``page_count`` on the works items of ONE response slice.

    Priority per item: the inline positive value -> ``raw`` -> the memory
    cache -> a lazy disk resolve (remembered afterwards). Bounded by the
    slice (a feed page is at most ``MAX_HOME_FEED_LIMIT`` rows), so a
    response never walks the whole library; the XP recommendation build calls
    ``_item_from_work`` over every candidate row and stays O(1) per row
    because the disk work is queued here or by the warm worker, never by
    ``_item_from_work`` itself.

    Mutates the items in place on purpose: the XP route serves slices of the
    shared ``rec_service_local._local_cache`` payload, so refreshing a slice
    in place also refreshes the cached rows -- a library cached before the
    scan persisted ``raw.page_count`` must not keep answering 0 forever.
    """
    out: list[dict[str, Any]] = list(items or [])
    for item in out:
        if not isinstance(item, dict):
            continue
        if str(item.get("source") or "works").strip().lower() != "works":
            continue
        n = _positive_int(item.get("page_count"))
        if n <= 0:
            n = raw_page_count(item.get("raw"))
        arcid = str(item.get("arcid") or "").strip()
        if n <= 0 and arcid and has_cached_page_count(arcid):
            n = cached_page_count(arcid)
        if n <= 0 and arcid and not has_cached_page_count(arcid):
            local_dir = str(item.get("local_dir") or "").strip()
            if local_dir:
                # Resolve once and remember the answer -- 0 included: an empty
                # or failed gallery is negative-cached so the next slice does
                # not pay for the same lookup. An item without a local_dir
                # learns nothing here and stays uncached, so the warm queue
                # can still resolve it from the DB later.
                n = resolve_local_page_count(local_dir)
                remember_page_count(arcid, n)
        item["page_count"] = int(n)
    return out
