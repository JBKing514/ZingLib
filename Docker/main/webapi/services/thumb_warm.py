"""Low-priority background pre-warming of cover thumbnails for new galleries.

A local scan or an upload commit ingests galleries whose covers are only
rendered when the grid first asks for them -- with BOX resampling that is
still a multi-hundred-millisecond PIL encode per cover, and a bulk import
makes the first grid scroll pay for all of them at once. This service queues
the *new* arcids behind one daemon thread and renders their default-preset
cover in the background, so by the time the user opens the grid the files
are already on disk.

Design constraints:

- one daemon worker, serial: warming must never compete with the request
  path for CPU (the encode happens here, in a thread, never in the loop);
- dedup by ``(arcid, preset)``: a gallery committed twice warms once;
- a missing source, a missing DB row or a corrupt image is a ``debug`` log
  and a skip -- warming never surfaces an error to any request;
- it never writes the database, and the synchronous ``warm_one_work_thumb``
  helper lets tests drive one item without the queue at all.
"""

from __future__ import annotations

import logging
import queue
import threading
from typing import Any

from .config_service import resolve_config
from .local_lib_service import first_local_gallery_image, get_work_source_local_dir
from .thumb_service import build_thumb_cache, normalize_thumb_preset, work_thumb_cache_file

logger = logging.getLogger(__name__)

_warm_queue: "queue.Queue[tuple[str, str]]" = queue.Queue()
_warm_seen: set[tuple[str, str]] = set()
_warm_lock = threading.Lock()
_warm_worker: threading.Thread | None = None
_warm_stop = threading.Event()


def _default_preset() -> str:
    try:
        cfg, _ = resolve_config()
    except Exception:
        cfg = {}
    if not isinstance(cfg, dict):
        cfg = {}
    return normalize_thumb_preset(cfg.get("LOCAL_THUMB_PRESET"), cfg)


def _ensure_worker() -> None:
    global _warm_worker
    with _warm_lock:
        if _warm_worker is not None and _warm_worker.is_alive():
            return
        _warm_stop.clear()
        worker = threading.Thread(target=_warm_worker_loop, name="zinglib-thumb-warm", daemon=True)
        _warm_worker = worker
        worker.start()


def _warm_worker_loop() -> None:
    while not _warm_stop.is_set():
        try:
            arcid, preset = _warm_queue.get(timeout=0.5)
        except queue.Empty:
            continue
        try:
            warm_one_work_thumb(arcid, preset)
        except Exception:
            logger.debug("thumb warm failed for %s/%s", arcid, preset, exc_info=True)
        finally:
            with _warm_lock:
                _warm_seen.discard((arcid, preset))


def enqueue_work_thumb_warm(arcids: Any, preset: str = "") -> int:
    """Queue cover renders for ``arcids``; returns how many were queued.

    Non-blocking by design: the caller (a scan or an upload commit) keeps its
    response latency and the encodes happen in the background thread. An
    empty preset resolves to the configured default once, at enqueue time.
    """
    if isinstance(arcids, str):
        arcids = [arcids]
    arcid_list: list[str] = []
    seen_local: set[str] = set()
    for raw in arcids or []:
        arcid = str(raw or "").strip()
        if not arcid or arcid in seen_local:
            continue
        seen_local.add(arcid)
        arcid_list.append(arcid)
    if not arcid_list:
        return 0
    resolved_preset = normalize_thumb_preset(preset) if preset else _default_preset()
    queued = 0
    _ensure_worker()
    with _warm_lock:
        for arcid in arcid_list:
            key = (arcid, resolved_preset)
            if key in _warm_seen:
                continue
            _warm_seen.add(key)
            _warm_queue.put(key)
            queued += 1
    return queued


def warm_one_work_thumb(arcid: str, preset: str = "") -> bool:
    """Render one cover synchronously; True when a file is now on disk.

    Existing cache files are skipped (idempotent), and every failure mode --
    no DB row, no local source, unreadable image -- returns False after a
    debug log instead of raising.
    """
    safe_arcid = str(arcid or "").strip()
    if not safe_arcid:
        return False
    safe_preset = normalize_thumb_preset(preset)
    cache_file = work_thumb_cache_file(safe_arcid, safe_preset)
    try:
        if cache_file.is_file() and cache_file.stat().st_size > 0:
            return True
    except OSError:
        pass
    try:
        source_kind, local_dir = get_work_source_local_dir(safe_arcid)
        if not local_dir:
            logger.debug("thumb warm skipped %s: no local source", safe_arcid)
            return False
        first = first_local_gallery_image(local_dir)
        if first is None or not first.exists() or not first.is_file():
            logger.debug("thumb warm skipped %s: source image missing", safe_arcid)
            return False
        if first.suffix.lower() in {".zip", ".cbz"}:
            import zipfile

            from .local_lib_service import list_local_gallery_pages

            pages = list_local_gallery_pages(local_dir)
            if not pages:
                return False
            with zipfile.ZipFile(first, "r") as zf:
                img_bytes = zf.read(pages[0])
            build_thumb_cache(img_bytes, cache_file, safe_preset)
        else:
            build_thumb_cache(first, cache_file, safe_preset)
        return True
    except Exception:
        logger.debug("thumb warm failed for %s", safe_arcid, exc_info=True)
        return False
