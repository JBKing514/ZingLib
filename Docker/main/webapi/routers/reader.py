import asyncio
import hashlib
import io
import json
import logging
import mimetypes
import os
import re
import secrets
import shutil
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import psycopg
from fastapi import APIRouter, HTTPException, Query, Request, Response
from PIL import Image, UnidentifiedImageError

from ..core.constants import GALLERY_CACHE_DIR
from ..core.schemas import ErrorResponse, FeedResponse, ReaderManifestResponse, ReaderReadEventRequest
from ..core.config_values import as_bool as _as_bool
import zipfile
from ..services.config_service import resolve_config
from ..services.db_service import db_dsn, query_rows
from ..services.http_cache import (
    READER_REVALIDATE_CACHE_CONTROL,
    READER_VERSIONED_CACHE_CONTROL,
    conditional_cache_response,
)
from ..services.local_lib_service import first_local_gallery_image, get_work_source_local_dir, list_local_gallery_pages, _safe_join_local_dir
from ..services.page_count_index import (
    gallery_revision,
    invalidate_page_count_cache,
    remember_page_count,
)
from ..services.rec_service_local import similar_items_for_gallery
from ..services.thumb_service import WEBP_ENCODE_METHOD, invalidate_work_thumb_cache

router = APIRouter(tags=["reader"])
logger = logging.getLogger(__name__)

_reader_manifest_lock = asyncio.Lock()
_reader_manifest_cache: dict[str, dict[str, Any]] = {}
_reader_session_lock = asyncio.Lock()
_reader_sessions: dict[str, dict[str, Any]] = {}
_reader_session_ttl_s = 1800.0
_reader_session_max_cache_pages = 48

# The nav wheel's thumbnails get their own cache, deliberately separate from the
# session's page cache. Sharing the session cache made a drag push the reader's
# preloaded full-size neighbours out of `_reader_trim_cache`; keeping them apart
# means a thumbnail is still built only once per page, but never at the reader's
# expense. Bounded by count, not by arcid, so it cannot grow with the library.
_reader_wheel_thumb_lock = asyncio.Lock()
_reader_wheel_thumb_cache: dict[tuple[str, int, str], tuple[bytes, str, int]] = {}
_reader_wheel_thumb_max = 256


# ---------------------------------------------------------------------------
# Derivative cache: source-metadata keys, epochs, single-flight, LRU governance
# ---------------------------------------------------------------------------

# Bump when the key layout or the encoder semantics change, so derivatives
# built by an older build can never be served under a new contract. The old
# sha256-of-content files simply age out through the LRU prune.
READER_CACHE_SCHEMA = "rdv2"

# Bounds for the derivative cache directory. Env-overridable so a test (or an
# operator on a small disk) can shrink them without touching CONFIG_SPECS --
# they are governance constants, not user settings, and get no settings UI.
READER_DERIVATIVE_CACHE_MAX_BYTES = int(os.getenv("DATA_UI_READER_DERIVATIVE_CACHE_MAX_MB", "512")) * 1024 * 1024
READER_DERIVATIVE_CACHE_MAX_FILES = int(os.getenv("DATA_UI_READER_DERIVATIVE_CACHE_MAX_FILES", "4096"))
READER_DERIVATIVE_CACHE_PRUNE_INTERVAL_S = float(os.getenv("DATA_UI_READER_DERIVATIVE_CACHE_PRUNE_INTERVAL_S", "600"))
# A background prune is also woken this many derivative writes early, so a
# burst of new galleries does not sit over the cap for a whole interval.
READER_DERIVATIVE_PRUNE_WAKE_EVERY_WRITES = 32

_reader_derivative_epochs: dict[str, str] = {}
_reader_derivative_locks: dict[str, asyncio.Lock] = {}
_reader_derivative_locks_max = 256
_reader_derivative_data_lock = threading.RLock()
_reader_derivative_write_count = 0
_reader_prune_wake = threading.Event()
_reader_maintenance_thread: threading.Thread | None = None
_reader_maintenance_start_lock = threading.Lock()


@dataclass(frozen=True)
class ReaderPageSource:
    """Where one page lives, plus the file metadata that identifies its bytes.

    The derivative cache key is built from these fields *instead of* a hash of
    the page bytes: a hit therefore costs one stat-free file read and never
    touches the source image. Directory galleries key on the page file's own
    stat; archive galleries key on the archive file's stat (members rewritten
    in place keep the archive's mtime/size, which is what the explicit epoch
    invalidation covers).
    """

    arcid: str
    page_path: str
    kind: str  # "archive" | "file"
    path: str
    mtime_ns: int
    size: int
    ctype: str


def _arcid_bucket(arcid: str) -> str:
    """Fixed, traversal-safe directory bucket for one arcid's derivatives."""
    digest = hashlib.sha1(str(arcid or "").encode("utf-8")).hexdigest()
    return digest[:16] or "work"


def _reader_derivative_epoch(arcid: str) -> str:
    # The default epoch is a *constant* ("base"), never a per-boot random:
    # the derivative files persist across restarts and a stable default keeps
    # them hittable. Invalidations bump an arcid to a fresh random epoch.
    return str(_reader_derivative_epochs.get(str(arcid or ""), "") or "base")


def _reader_derivative_cache_path(source: ReaderPageSource, safe_mode: str, res_key: str, quality: int, max_edge: int) -> Path | None:
    """Metadata-keyed derivative path; None when the mode never derivatives."""
    if safe_mode == "original":
        return None
    epoch = _reader_derivative_epoch(source.arcid)
    key_payload = [
        READER_CACHE_SCHEMA,
        source.arcid,
        source.page_path,
        source.mtime_ns,
        source.size,
        safe_mode,
        res_key,
        quality,
        max_edge,
    ]
    digest = hashlib.sha256(
        json.dumps(key_payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    ).hexdigest()
    return GALLERY_CACHE_DIR / "reader_derivatives" / _arcid_bucket(source.arcid) / epoch / safe_mode / f"{digest}.webp"


def _reader_derivative_key_params(safe_mode: str, res_raw: str) -> tuple[str, int, int] | None:
    """Normalise (res_key, quality, max_edge) for the derivative key.

    None means "no derivative is ever written": `original` passes the source
    bytes through, and `auto` without a usable screen hint degrades to the
    same pass-through. Manual tiers key on their spec's edge+quality so a
    future tier retune cannot keep serving derivatives made under old
    numbers (the bug the old filename scheme existed to prevent).
    """
    if safe_mode == "auto":
        parsed = _parse_reader_res(res_raw)
        if parsed is None:
            return None
        return f"{parsed[0]}x{parsed[1]}", _AUTO_RES_WEBP_QUALITY, 0
    spec = _reader_quality_spec(safe_mode)
    if spec is None:
        return None
    return "", spec[1], spec[0]


def _touch_derivative(path: Path) -> None:
    """Refresh a derivative's atime for the LRU, keeping its mtime intact."""
    try:
        st = path.stat()
        os.utime(path, ns=(time.time_ns(), st.st_mtime_ns))
    except OSError:
        pass


def _reader_derivative_lock_for(path_str: str) -> asyncio.Lock:
    """One single-flight lock per derivative path, bounded and idle-trimmable."""
    lock = _reader_derivative_locks.get(path_str)
    if lock is not None:
        return lock
    lock = asyncio.Lock()
    if len(_reader_derivative_locks) >= _reader_derivative_locks_max:
        for stale_key in [k for k, v in _reader_derivative_locks.items() if not v.locked()]:
            _reader_derivative_locks.pop(stale_key, None)
            if len(_reader_derivative_locks) < _reader_derivative_locks_max:
                break
        if len(_reader_derivative_locks) >= _reader_derivative_locks_max:
            oldest_key = next(iter(_reader_derivative_locks))
            _reader_derivative_locks.pop(oldest_key, None)
    _reader_derivative_locks[path_str] = lock
    return lock


def _read_derivative_if_exists(path: Path) -> bytes:
    try:
        cached = path.read_bytes()
    except OSError:
        return b""
    if cached:
        _touch_derivative(path)
    return cached


def _write_derivative_atomic(path: Path, rendered: bytes) -> bool:
    """Unique-temp + os.replace: concurrent writers never see half a file."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        temp_path = path.with_name(f"{path.name}.{secrets.token_hex(4)}.tmp")
        temp_path.write_bytes(rendered)
        os.replace(temp_path, path)
        return True
    except OSError:
        logger.debug("reader derivative cache write failed", exc_info=True)
        return False


def _note_derivative_write() -> None:
    global _reader_derivative_write_count
    with _reader_derivative_data_lock:
        _reader_derivative_write_count += 1
        count = _reader_derivative_write_count
    _ensure_reader_derivative_maintenance()
    if count % READER_DERIVATIVE_PRUNE_WAKE_EVERY_WRITES == 0:
        _reader_prune_wake.set()


def prune_reader_derivative_cache(max_bytes: int | None = None, max_files: int | None = None) -> dict[str, int]:
    """Bound the derivative directory by total bytes and file count (LRU).

    Oldest-accessed first (atime, refreshed on every hit; mtime as tiebreak),
    until both caps hold. Legacy-schema files and stale `.tmp` remnants are
    reclaimed by the same sweep; source images, covers and the database are
    never touched. Errors during unlink are swallowed -- a file being read or
    re-written concurrently must not fail the sweep.
    """
    limit_bytes = int(max_bytes if max_bytes is not None else READER_DERIVATIVE_CACHE_MAX_BYTES)
    limit_files = int(max_files if max_files is not None else READER_DERIVATIVE_CACHE_MAX_FILES)
    root = GALLERY_CACHE_DIR / "reader_derivatives"
    summary = {"removed_files": 0, "removed_bytes": 0, "total_files": 0, "total_bytes": 0}
    with _reader_derivative_data_lock:
        try:
            candidates = [p for p in root.rglob("*") if p.is_file()]
        except OSError:
            return summary
        entries: list[tuple[int, int, Path]] = []
        total_bytes = 0
        for path in candidates:
            try:
                st = path.stat()
            except OSError:
                continue
            total_bytes += int(st.st_size)
            entries.append((int(st.st_atime_ns), int(st.st_mtime_ns), path))
        entries.sort(key=lambda item: (item[0], item[1]))
        total_files = len(entries)
        removed_files = 0
        removed_bytes = 0
        for _atime_ns, _mtime_ns, path in entries:
            if total_bytes <= limit_bytes and total_files <= limit_files:
                break
            try:
                size = int(path.stat().st_size)
            except OSError:
                size = 0
            try:
                path.unlink()
            except OSError:
                continue
            removed_files += 1
            removed_bytes += size
            total_files -= 1
            total_bytes -= size
        for directory in sorted((p for p in root.rglob("*") if p.is_dir()), key=lambda p: len(p.parts), reverse=True):
            try:
                directory.rmdir()
            except OSError:
                pass
        summary.update(
            {"removed_files": removed_files, "removed_bytes": removed_bytes, "total_files": total_files, "total_bytes": total_bytes}
        )
    return summary


def _reader_derivative_maintenance_loop() -> None:
    while True:
        _reader_prune_wake.wait(READER_DERIVATIVE_CACHE_PRUNE_INTERVAL_S)
        _reader_prune_wake.clear()
        try:
            prune_reader_derivative_cache()
        except Exception:
            logger.debug("reader derivative cache prune failed", exc_info=True)


def _ensure_reader_derivative_maintenance() -> None:
    """Start the bounded-LRU maintenance daemon once, lazily, on first write."""
    global _reader_maintenance_thread
    with _reader_maintenance_start_lock:
        if _reader_maintenance_thread is not None and _reader_maintenance_thread.is_alive():
            return
        thread = threading.Thread(target=_reader_derivative_maintenance_loop, name="zinglib-reader-prune", daemon=True)
        _reader_maintenance_thread = thread
        thread.start()


def _reader_cleanup_epoch_dir(arcid: str, epoch: str) -> None:
    """Best-effort removal of one arcid's orphaned epoch directory."""
    if not epoch:
        return
    target = GALLERY_CACHE_DIR / "reader_derivatives" / _arcid_bucket(arcid) / str(epoch)
    try:
        if target.is_dir():
            shutil.rmtree(target, ignore_errors=True)
    except OSError:
        pass


def _reader_bump_derivative_epoch(arcid: str) -> None:
    """Give one gallery a fresh derivative epoch and reclaim the old files.

    Needed when the bytes changed but the source stat did not (a zip member
    rewritten in place), and to guarantee no stale derivative survives an
    explicit invalidation even when mtime/size happen to match.
    """
    old_epoch = _reader_derivative_epochs.get(arcid, "base")
    _reader_derivative_epochs[arcid] = secrets.token_hex(6)
    _reader_cleanup_epoch_dir(arcid, old_epoch)


def invalidate_reader_caches(arcid: str = "") -> None:
    """Drop cached reader state for one gallery, or all of it when arcid is "".

    Call this whenever a gallery's files or row change. Both caches are keyed by
    arcid, and a local arcid is a hash of the gallery's *path* -- so a gallery
    deleted and then re-uploaded under the same folder name reuses the same key.
    Left alone, the manifest cache keeps answering with the previous gallery's
    page list, and every page request then 404s ("local reader page missing")
    because those page names do not exist in the new gallery.

    A targeted invalidation also bumps that gallery's derivative epoch (so
    same-stat overwrites cannot keep serving old derivatives), reclaims the
    orphaned epoch directory, and drops the gallery's cover thumbnails. A
    global ("" ) invalidation clears every in-memory cache and every cover but
    leaves the on-disk derivatives alone: their keys carry the source
    metadata, so an unchanged source keeps hitting and a changed one misses
    by itself.

    Deliberately synchronous: the callers are sync endpoints running in a
    threadpool, so they must not await the event loop's locks. The mutations are
    plain dict operations, which are atomic under the GIL, and the file
    cleanups are bounded (one gallery's directories).
    """
    key = str(arcid or "").strip()
    # The page-count index is keyed by the same arcid (a hash of the gallery
    # path): whatever changes a gallery's files or row must drop its cached
    # count too, or a re-uploaded gallery keeps answering with the previous
    # gallery's page count.
    invalidate_page_count_cache(key)
    if not key:
        _reader_manifest_cache.clear()
        _reader_wheel_thumb_cache.clear()
        doomed = list(_reader_sessions.keys())
        invalidate_work_thumb_cache("")
    else:
        _reader_manifest_cache.pop(key, None)
        for cache_key in [k for k in _reader_wheel_thumb_cache if k[0] == key]:
            _reader_wheel_thumb_cache.pop(cache_key, None)
        doomed = [
            sid for sid, session in _reader_sessions.items()
            if isinstance(session, dict) and str(session.get("arcid") or "") == key
        ]
        _reader_bump_derivative_epoch(key)
        invalidate_work_thumb_cache(key)
    for sid in doomed:
        session = _reader_sessions.pop(sid, None)
        if not isinstance(session, dict):
            continue
        task = session.get("task")
        if isinstance(task, asyncio.Task) and not task.done():
            task.cancel()


def _normalize_reader_quality_mode(raw: Any, cfg: dict[str, Any] | None = None) -> str:
    text = str(raw or "").strip().lower()
    if not text and isinstance(cfg, dict):
        text = str(cfg.get("READER_IMAGE_QUALITY_MODE") or "high").strip().lower()
    # `auto` is the auto-resolution tier (feat-16): the client pairs it with a
    # `res=<W>x<H>` screen hint, and `_reader_auto_res_bytes` downsamples pages
    # larger than that hint. Without a usable hint (older client, curl, a
    # test) it degrades to a byte-for-byte pass-through, exactly like
    # `original` -- it must never fall back to guessing a tier, because the
    # reader chose auto precisely to keep pages that fit the screen intact.
    return text if text in {"thumb", "low", "mid", "high", "original", "auto"} else "high"


def _reader_quality_spec(mode: str) -> tuple[int, int] | None:
    # `thumb` is not a reading quality: it is the nav wheel's strip. It has to be
    # far cheaper than `low` (360px) because a single drag can ask for dozens of
    # them at once, and it is never shown larger than a thumbnail, so the detail
    # `low` keeps would be thrown away by the browser anyway.
    return {
        "thumb": (200, 55),
        "low": (360, 60),
        "mid": (720, 75),
        "high": (1080, 85),
        "original": None,
    }.get(str(mode or "high"), (1080, 85))


def _parse_reader_res(raw: Any) -> tuple[int, int] | None:
    """Parse the client's `res=<W>x<H>` screen hint.

    Anything malformed or outside a sane screen range is "no hint", and `auto`
    then degrades to a pass-through rather than to a guess: a bogus hint must
    never turn into a surprise downscale (or a surprise 400).
    """
    match = re.fullmatch(r"(\d{3,5})x(\d{3,5})", str(raw or "").strip())
    if not match:
        return None
    width, height = int(match.group(1)), int(match.group(2))
    if not (100 <= width <= 20000 and 100 <= height <= 20000):
        return None
    return (width, height)


# Auto-resolution derivatives are quality-90 webp: the tier exists to cap the
# pixel count at the screen, not to squeeze bytes, so it stays visibly clean.
_AUTO_RES_WEBP_QUALITY = 90


def _reader_encode_for_tier(data: bytes, ctype: str, safe_mode: str, res: tuple[int, int] | None, quality: int, max_edge: int) -> tuple[bytes, str, bool]:
    """Pure encode: (bytes, ctype, produced_derivative). No cache I/O here.

    `auto` downsamples only pages that EXCEED the screen hint and never
    upscales, serves animations and unfit pages as the source bytes, and
    degrades to pass-through on unidentifiable input. Manual tiers Lanczos-
    thumbnail to their edge and encode WebP at the tier's quality.
    """
    if not isinstance(data, (bytes, bytearray)) or not data:
        return data, ctype, False
    try:
        if safe_mode == "auto":
            if res is None:
                return data, ctype, False
            with Image.open(io.BytesIO(data)) as img:
                # Resizing an animation means re-encoding every frame, which this
                # path deliberately does not attempt: oversized animations are
                # served as-is rather than flattened to their first frame.
                if getattr(img, "is_animated", False):
                    return data, ctype, False
                # Only shrink. A page that already fits the screen keeps its
                # original bytes.
                if img.width <= res[0] and img.height <= res[1]:
                    return data, ctype, False
                # Contain-fit: the smaller ratio wins, and it is necessarily < 1
                # here (the fits check above failed), so both target edges are
                # strictly below the source -- this path can never upscale.
                scale = min(res[0] / img.width, res[1] / img.height)
                target = (max(1, round(img.width * scale)), max(1, round(img.height * scale)))
                resampling = getattr(Image, "Resampling", Image)
                frame = img.convert("RGB").resize(target, resample=resampling.LANCZOS)
                bio = io.BytesIO()
                frame.save(bio, format="WEBP", quality=quality, method=WEBP_ENCODE_METHOD)
                return bio.getvalue(), "image/webp", True
        with Image.open(io.BytesIO(data)) as img:
            frame = img.convert("RGB")
            resampling = getattr(Image, "Resampling", Image)
            frame.thumbnail((max_edge, max_edge), resample=resampling.LANCZOS)
            bio = io.BytesIO()
            frame.save(bio, format="WEBP", quality=quality, method=WEBP_ENCODE_METHOD)
            return bio.getvalue(), "image/webp", True
    except (UnidentifiedImageError, OSError):
        return data, ctype, False


def _reader_auto_res_bytes(data: bytes, ctype: str, res: tuple[int, int] | None) -> tuple[bytes, str]:
    """feat-16 auto resolution: shrink oversized pages to the screen, serve the
    rest untouched.

    Only pages whose pixel dimensions EXCEED the client's screen hint are
    Lanczos-downsampled to a contain-fit of it; everything else -- smaller
    pages, animation, unidentifiable bytes, a missing hint -- is returned as
    the original bytes. `auto` therefore can only save bandwidth and decode
    cost, never cost quality, and never upscales.

    Legacy content-hash cache path (kept for callers without a source
    descriptor; the route hot path uses the metadata-keyed pipeline instead).
    """
    if res is None:
        return data, ctype
    if not isinstance(data, (bytes, bytearray)) or not data:
        return data, ctype
    cache_dir = GALLERY_CACHE_DIR / "reader_derivatives" / "auto"
    cache_key = hashlib.sha256(bytes(data)).hexdigest()
    # The producing parameters are part of the key. Keying by source hash alone
    # bit the dev container for real: one beta build changed `low` from 360px
    # to 480px and back, and the 480px derivatives kept being served after the
    # revert because the old files still matched the bare source hash.
    cache_path = cache_dir / f"{cache_key}_{res[0]}x{res[1]}_q{_AUTO_RES_WEBP_QUALITY}.webp"
    try:
        cached = cache_path.read_bytes()
        if cached:
            return cached, "image/webp"
    except OSError:
        pass
    rendered, out_type, produced = _reader_encode_for_tier(data, ctype, "auto", res, _AUTO_RES_WEBP_QUALITY, 0)
    if not produced:
        return data, ctype
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        temp_path = cache_path.with_suffix(f".{secrets.token_hex(4)}.tmp")
        temp_path.write_bytes(rendered)
        temp_path.replace(cache_path)
    except OSError:
        logger.debug("reader derivative cache write failed", exc_info=True)
    return rendered, out_type


def _reader_transform_image_bytes(data: bytes, ctype: str, mode: str, res: str = "") -> tuple[bytes, str]:
    """Legacy content-hash transform entry point (no source descriptor).

    The routes and the session worker go through `_load_reader_page_image`,
    which keys derivatives on source metadata and never hashes the page
    bytes; this stays for direct callers and the phase-6.4 regression.
    """
    safe_mode = _normalize_reader_quality_mode(mode)
    if safe_mode == "auto":
        return _reader_auto_res_bytes(data, ctype, _parse_reader_res(res))
    spec = _reader_quality_spec(safe_mode)
    if spec is None:
        return data, ctype
    if not isinstance(data, (bytes, bytearray)) or not data:
        return data, ctype
    max_edge, quality = spec
    cache_dir = GALLERY_CACHE_DIR / "reader_derivatives" / safe_mode
    cache_key = hashlib.sha256(bytes(data)).hexdigest()
    # Spec values in the key, same reason as the auto path: a tier whose
    # numbers change in a future build must not keep serving derivatives made
    # under the old ones.
    cache_path = cache_dir / f"{cache_key}_{max_edge}_{quality}.webp"
    try:
        cached = cache_path.read_bytes()
        if cached:
            return cached, "image/webp"
    except OSError:
        pass
    rendered, out_type, produced = _reader_encode_for_tier(data, ctype, safe_mode, None, quality, max_edge)
    if not produced:
        return data, ctype
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        temp_path = cache_path.with_suffix(f".{secrets.token_hex(4)}.tmp")
        temp_path.write_bytes(rendered)
        temp_path.replace(cache_path)
    except OSError:
        logger.debug("reader derivative cache write failed", exc_info=True)
    return rendered, out_type


def _locate_reader_page_source_sync(arcid: str, page_path: str, local_dir_hint: str = "") -> tuple[ReaderPageSource | None, str]:
    """Resolve where a page lives and stat its source -- without reading it.

    Returns ``(source_or_None, source_kind)``; the caller turns None into the
    historical 404 details. Only stat/path checks happen here, so the hot
    path can build a derivative key for a page it never decodes. A stale
    manifest hint that fails to resolve falls back to the database row.
    """
    safe_arcid = str(arcid or "").strip()
    p = str(page_path or "").strip()
    if not safe_arcid or not p:
        return None, ""

    def _resolve(local_dir: str) -> ReaderPageSource | None:
        if not local_dir:
            return None
        try:
            base = _safe_join_local_dir(local_dir)
        except Exception:
            return None
        if base is None or not base.exists():
            return None
        if base.is_file() and base.suffix.lower() in {".zip", ".cbz"}:
            try:
                st = base.stat()
                mtime_ns, size = int(st.st_mtime_ns), int(st.st_size)
            except OSError:
                mtime_ns, size = 0, 0
            return ReaderPageSource(
                arcid=safe_arcid, page_path=p, kind="archive", path=str(base),
                mtime_ns=mtime_ns, size=size,
                ctype=str(mimetypes.guess_type(p)[0] or "image/jpeg"),
            )
        if base.is_dir():
            cand = (base / p).resolve()
            try:
                cand.relative_to(base)
            except Exception:
                return None
            if cand.exists() and cand.is_file():
                try:
                    st = cand.stat()
                    mtime_ns, size = int(st.st_mtime_ns), int(st.st_size)
                except OSError:
                    mtime_ns, size = 0, 0
                return ReaderPageSource(
                    arcid=safe_arcid, page_path=p, kind="file", path=str(cand),
                    mtime_ns=mtime_ns, size=size,
                    ctype=str(mimetypes.guess_type(str(cand))[0] or "image/jpeg"),
                )
        return None

    hint = str(local_dir_hint or "").strip()
    if hint:
        hinted = _resolve(hint)
        if hinted is not None:
            return hinted, "local"
    source_kind, local_dir = get_work_source_local_dir(safe_arcid)
    resolved = _resolve(local_dir)
    if resolved is not None:
        return resolved, source_kind or "local"
    return None, source_kind or ("local" if hint else "")


def _read_reader_page_bytes_sync(source: ReaderPageSource) -> tuple[bytes, str]:
    """Read one page's source bytes; short-opened archive handles, no FD cache.

    ZipFile is not thread-safe and long-lived handles would pile up against
    the FD cap, so every read opens and closes its own context.
    """
    if source.kind == "archive":
        try:
            with zipfile.ZipFile(source.path, "r") as zf:
                data = zf.read(source.page_path)
        except KeyError as e:
            raise HTTPException(status_code=404, detail=f"read zip page failed: {e}") from e
        except zipfile.BadZipFile as e:
            raise HTTPException(status_code=404, detail=f"read zip page failed: {e}") from e
        return data, source.ctype
    path = Path(source.path)
    try:
        data = path.read_bytes()
    except OSError as e:
        raise HTTPException(status_code=404, detail=f"read page file failed: {e}") from e
    return data, source.ctype


async def _load_reader_page_image(
    arcid: str,
    page_path: str,
    mode: str = "",
    res: str = "",
    *,
    source: ReaderPageSource | None = None,
    local_dir_hint: str = "",
) -> dict[str, Any]:
    """One page, one display form -- the single pipeline every route shares.

    Returns ``{bytes, ctype, mtime_ns, cache_hit, passthrough, cache_path}``:

    - derivative cache hit: the cached file's bytes, ``cache_hit=True``, and
      the source image is never read or decoded;
    - pass-through (`original`, or `auto` without a usable hint): the source
      bytes, ``passthrough=True``;
    - miss: one source read + one encode under a per-path single-flight lock
      (concurrent requests and the prefetch worker coalesce), written
      atomically to the metadata-keyed derivative path.

    All blocking work (DB lookup, stat, zip/file read, PIL encode, cache
    write) runs in ``asyncio.to_thread``; the event loop only awaits.
    """
    safe_arcid = str(arcid or "").strip()
    p = str(page_path or "").strip()
    if not safe_arcid or not p:
        raise HTTPException(status_code=404, detail="reader page path missing")
    cfg, _ = resolve_config()
    safe_mode = _normalize_reader_quality_mode(mode, cfg)
    key_params = _reader_derivative_key_params(safe_mode, res)

    def _hit_scan() -> tuple[ReaderPageSource | None, str, Path | None, bytes, int]:
        src, src_kind = _locate_reader_page_source_sync(safe_arcid, p, local_dir_hint)
        if src is None:
            return None, src_kind, None, b"", 0
        if key_params is None:
            return src, src_kind, None, b"", 0
        res_key, quality, max_edge = key_params
        cache_path = _reader_derivative_cache_path(src, safe_mode, res_key, quality, max_edge)
        cached = _read_derivative_if_exists(cache_path) if cache_path is not None else b""
        if cached:
            try:
                cache_mtime = int(cache_path.stat().st_mtime_ns)
            except OSError:
                cache_mtime = src.mtime_ns
            return src, src_kind, cache_path, cached, cache_mtime
        return src, src_kind, cache_path, b"", 0

    src, src_kind, cache_path, cached, cache_mtime = await asyncio.to_thread(_hit_scan)
    if src is None:
        detail = "local reader page missing" if src_kind == "local" else "reader page missing from local library"
        raise HTTPException(status_code=404, detail=detail)
    if cached:
        return {"bytes": cached, "ctype": "image/webp", "mtime_ns": cache_mtime, "cache_hit": True, "passthrough": False, "cache_path": cache_path}
    if key_params is None:
        # Pass-through: original bytes, no derivative file is ever written.
        data, out_ctype = await asyncio.to_thread(_read_reader_page_bytes_sync, src)
        return {"bytes": data, "ctype": out_ctype, "mtime_ns": src.mtime_ns, "cache_hit": False, "passthrough": True, "cache_path": None}

    res_key, quality, max_edge = key_params
    if cache_path is None:
        cache_path = _reader_derivative_cache_path(src, safe_mode, res_key, quality, max_edge)

    # Single-flight: a concurrent prefetch or user request on the same key
    # waits here instead of decoding and encoding the same page twice.
    lock = _reader_derivative_lock_for(str(cache_path))
    async with lock:
        again = await asyncio.to_thread(_read_derivative_if_exists, cache_path)
        if again:
            try:
                again_mtime = int(cache_path.stat().st_mtime_ns)
            except OSError:
                again_mtime = src.mtime_ns
            return {"bytes": again, "ctype": "image/webp", "mtime_ns": again_mtime, "cache_hit": True, "passthrough": False, "cache_path": cache_path}
        data, out_ctype = await asyncio.to_thread(_read_reader_page_bytes_sync, src)
        rendered, out_type, produced = await asyncio.to_thread(
            _reader_encode_for_tier, data, out_ctype, safe_mode, _parse_reader_res(res) if safe_mode == "auto" else None, quality, max_edge
        )
        if produced and rendered:
            wrote = await asyncio.to_thread(_write_derivative_atomic, cache_path, rendered)
            if wrote:
                _note_derivative_write()
            try:
                out_mtime = int(cache_path.stat().st_mtime_ns)
            except OSError:
                out_mtime = src.mtime_ns
            return {"bytes": rendered, "ctype": out_type, "mtime_ns": out_mtime, "cache_hit": False, "passthrough": False, "cache_path": cache_path}
        return {"bytes": rendered, "ctype": out_type, "mtime_ns": src.mtime_ns, "cache_hit": False, "passthrough": True, "cache_path": cache_path}


def _safe_json_dump(obj: Any) -> str:
    if isinstance(obj, dict):
        return json.dumps(obj, ensure_ascii=False)
    return "{}"


def _process_read_event_sync(req_obj: dict[str, Any]) -> None:
    try:
        safe_arcid = str(req_obj.get("arcid") or "").strip()
        if not safe_arcid:
            return
        read_time = int(req_obj.get("read_time") or int(time.time()))
        source_file = str(req_obj.get("source_file") or "reader-ui").strip() or "reader-ui"
        ingested_at = str(req_obj.get("ingested_at") or "").strip() or None
        raw = req_obj.get("raw") if isinstance(req_obj.get("raw"), dict) else {}
        dsn = str(db_dsn() or "").strip()
        if not dsn:
            logger.warning("reader read-event ignored: POSTGRES_DSN missing")
            return

        sql = (
            "INSERT INTO read_events (arcid, read_time, source_file, ingested_at, raw) "
            "VALUES (%s, %s, %s, COALESCE(%s::timestamptz, now()), %s::jsonb) "
            "ON CONFLICT (arcid, read_time) DO NOTHING"
        )
        with psycopg.connect(dsn) as conn:
            with conn.cursor() as cur:
                cur.execute(sql, (safe_arcid, read_time, source_file, ingested_at, _safe_json_dump(raw)))
            conn.commit()

        # Keep this gallery's sidecar history current. A read is the only event
        # that changes `read_events`, so it is also the only cheap moment to
        # refresh the backup -- but it must never *create* the sidecar (that
        # belongs to the embedding run, the first moment there is anything
        # expensive to protect), hence `only_if_exists`.
        try:
            from ..services.gallery_metadata_backup import write_sidecar

            write_sidecar(safe_arcid, only_if_exists=True)
        except Exception:
            logger.exception("reader sidecar refresh failed")
    except Exception:
        logger.exception("reader read-event background task failed")


async def _reader_manifest_entry(arcid: str, *, force: bool = False) -> dict[str, Any]:
    """The cached manifest entry: pages, local_dir hint and a stable revision.

    The revision is the gallery's SHARED content token (ZING-19, the same one
    the feed rows carry as `revision`): it changes when the entry is
    invalidated (or the process restarts), which is exactly when the reader's
    versioned image URLs must change -- and it lets the PreviewCard's
    `mode=thumb` strip pin the very same cache-version token the wheel uses,
    so both hit one browser disk-cache key. Within one gallery generation it
    is stable, so browser strong caching survives reader reloads.
    """
    key = str(arcid or "").strip()
    if not key:
        return {"pages": [], "mode": "local", "local_dir": "", "revision": ""}
    if not force:
        async with _reader_manifest_lock:
            cached = _reader_manifest_cache.get(key)
            if cached and isinstance(cached.get("pages"), list) and cached.get("pages"):
                return cached

    def _load_sync() -> tuple[str, str, list[str]]:
        source_kind, local_dir = get_work_source_local_dir(key)
        local_pages = list_local_gallery_pages(local_dir) if local_dir else []
        return source_kind, local_dir, local_pages

    source_kind, local_dir, local_pages = await asyncio.to_thread(_load_sync)
    # Share the computed page count with the feed's page-count index: the
    # manifest is the reader's own authoritative count, so the feed can stop
    # requesting manifests just to learn a number it already has.
    remember_page_count(key, len(local_pages))
    entry = {
        "pages": list(local_pages),
        "mode": "local",
        "local_dir": str(local_dir or ""),
        "revision": gallery_revision(key),
    }
    async with _reader_manifest_lock:
        _reader_manifest_cache[key] = entry
    return entry


async def _load_reader_manifest(arcid: str, *, force: bool = False) -> list[str]:
    entry = await _reader_manifest_entry(arcid, force=force)
    return list(entry.get("pages") or [])


def _reader_ahead(v: Any, default: int = 10) -> int:
    try:
        n = int(v)
    except Exception:
        n = int(default)
    return max(1, min(20, n))


def _reader_page(v: Any, total: int) -> int:
    try:
        n = int(v)
    except Exception:
        n = 1
    return max(1, min(max(1, int(total)), n))


def _reader_session_quality_context(mode_raw: Any, res_raw: Any, cfg: dict[str, Any] | None) -> tuple[str, str]:
    """Normalise a session's quality context to (safe_mode, res_key)."""
    safe_mode = _normalize_reader_quality_mode(mode_raw, cfg)
    parsed = _parse_reader_res(res_raw)
    res_key = f"{parsed[0]}x{parsed[1]}" if parsed else ""
    return safe_mode, res_key


async def _fetch_reader_page_bytes(arcid: str, page_path: str) -> tuple[bytes, str]:
    """Source bytes for one page, fully off the event loop (compat entry)."""
    safe_arcid = str(arcid or "").strip()
    p = str(page_path or "").strip()
    if not safe_arcid or not p:
        raise HTTPException(status_code=404, detail="reader page path missing")

    def _sync() -> tuple[bytes, str]:
        src, src_kind = _locate_reader_page_source_sync(safe_arcid, p)
        if src is None:
            detail = "local reader page missing" if src_kind == "local" else "reader page missing from local library"
            raise HTTPException(status_code=404, detail=detail)
        return _read_reader_page_bytes_sync(src)

    return await asyncio.to_thread(_sync)


def _reader_session_targets(session: dict[str, Any]) -> list[int]:
    total = max(1, int(session.get("page_count") or 1))
    cursor = _reader_page(session.get("cursor") or 1, total)
    ahead = _reader_ahead(session.get("ahead") or 10)
    targets: list[int] = []
    for idx in range(cursor, min(total, cursor + ahead) + 1):
        targets.append(int(idx))
    back = cursor - 1
    if back >= 1:
        targets.insert(0, int(back))
    return targets


def _reader_trim_cache(session: dict[str, Any]) -> None:
    cache = session.get("cache")
    if not isinstance(cache, dict):
        session["cache"] = {}
        return
    total = max(1, int(session.get("page_count") or 1))
    cursor = _reader_page(session.get("cursor") or 1, total)
    ahead = _reader_ahead(session.get("ahead") or 10)
    keep_min = max(1, cursor - 2)
    keep_max = min(total, cursor + ahead + 2)
    drop_keys = [k for k in cache.keys() if int(k) < keep_min or int(k) > keep_max]
    for k in drop_keys:
        cache.pop(int(k), None)
    if len(cache) <= _reader_session_max_cache_pages:
        return
    rows = sorted(cache.items(), key=lambda kv: float((kv[1] or {}).get("last_access") or 0.0))
    to_drop = len(cache) - _reader_session_max_cache_pages
    for k, _ in rows[: max(0, to_drop)]:
        cache.pop(int(k), None)


def _reader_trim_wheel_thumb_cache() -> None:
    """Bound the wheel cache by count. Plain dicts, so this is safe to call under
    the GIL from the sync trim path and from the async route alike."""
    overflow = len(_reader_wheel_thumb_cache) - _reader_wheel_thumb_max
    if overflow <= 0:
        return
    for cache_key in list(_reader_wheel_thumb_cache.keys())[:overflow]:
        _reader_wheel_thumb_cache.pop(cache_key, None)


async def _reader_wheel_thumb_bytes(arcid: str, page_path: str, page_no: int) -> tuple[bytes, str, int]:
    """The wheel's copy of one page, built once and kept out of the session cache.

    A drag asks for the same handful of pages over and over, so the decompression
    is done once; because this cache is separate, those builds never evict the
    full-size pages the reader is actually reading. The build rides the shared
    metadata-keyed derivative pipeline (disk cache + single-flight), and the
    entry carries the source mtime so the route can emit Last-Modified/304.
    """
    cache_key = (str(arcid or "").strip(), int(page_no), "thumb")
    async with _reader_wheel_thumb_lock:
        hit = _reader_wheel_thumb_cache.get(cache_key)
        if isinstance(hit, tuple) and hit and hit[0]:
            return hit[0], hit[1], int(hit[2] or 0) if len(hit) > 2 else 0
    result = await _load_reader_page_image(arcid, page_path, "thumb", "")
    entry = (bytes(result.get("bytes") or b""), str(result.get("ctype") or "image/webp"), int(result.get("mtime_ns") or 0))
    if entry[0]:
        async with _reader_wheel_thumb_lock:
            _reader_wheel_thumb_cache[cache_key] = entry
            _reader_trim_wheel_thumb_cache()
    return entry


def _reader_session_view(session: dict[str, Any]) -> dict[str, Any]:
    cache_obj = session.get("cache")
    cache: dict[int, dict[str, Any]] = cache_obj if isinstance(cache_obj, dict) else {}
    fetching_obj = session.get("fetching")
    fetching: set[int] = fetching_obj if isinstance(fetching_obj, set) else set()
    target_pages = sorted({int(p) for p in _reader_session_targets(session) if int(p) >= 1})
    cached_pages = sorted(int(k) for k in cache.keys())
    cached_target_pages = sorted(p for p in target_pages if p in cache)
    pending_target_pages = sorted(p for p in target_pages if p not in cache)
    target_count = len(target_pages)
    preload_percent = int(round((len(cached_target_pages) / target_count) * 100.0)) if target_count > 0 else 100
    return {
        "session_id": str(session.get("session_id") or ""),
        "arcid": str(session.get("arcid") or ""),
        "title": str(session.get("title") or ""),
        "page_count": int(session.get("page_count") or 0),
        "cursor": int(session.get("cursor") or 1),
        "ahead": int(session.get("ahead") or 10),
        "cached_pages": cached_pages,
        "cached_count": len(cache),
        "fetching_pages": sorted(int(x) for x in fetching),
        "fetching_count": len(fetching),
        "preload_target_pages": target_pages,
        "preload_target_count": target_count,
        "preload_cached_pages": cached_target_pages,
        "preload_cached_count": len(cached_target_pages),
        "preload_pending_pages": pending_target_pages,
        "preload_pending_count": len(pending_target_pages),
        "preload_percent": max(0, min(100, preload_percent)),
        "status": str(session.get("status") or "idle"),
        "error": str(session.get("error") or ""),
        "created_at": float(session.get("created_at") or 0.0),
        "last_touch": float(session.get("last_touch") or 0.0),
    }


async def _prune_reader_sessions_locked(now_ts: float) -> None:
    stale: list[str] = []
    for sid, s in _reader_sessions.items():
        last_touch = float(s.get("last_touch") or 0.0)
        if now_ts - last_touch > _reader_session_ttl_s:
            stale.append(sid)
    for sid in stale:
        session = _reader_sessions.pop(sid, None)
        task = session.get("task") if isinstance(session, dict) else None
        if isinstance(task, asyncio.Task) and not task.done():
            task.cancel()


async def _reader_session_worker(session_id: str) -> None:
    """Prefetch neighbouring pages AND pre-encode them in the reader's quality.

    Each page goes through `_load_reader_page_image`, so the derivative file
    is on disk before the frontend asks for it and the session cache row
    already holds display bytes -- a cache hit no longer means an on-the-spot
    transcode. Rows are tagged with the quality context they were built for;
    a context change (quality switch, cursor move) drops them and the worker
    rebuilds under the new one. Late writes from a cancelled/invalidated
    session are discarded instead of polluting the new state.
    """
    sid = str(session_id or "").strip()
    if not sid:
        return
    while True:
        page_idx = 0
        page_path = ""
        arcid = ""
        quality_ctx: tuple[str, str] = ("high", "")
        local_dir_hint = ""
        await asyncio.sleep(0)
        async with _reader_session_lock:
            now_ts = time.monotonic()
            await _prune_reader_sessions_locked(now_ts)
            session = _reader_sessions.get(sid)
            if not isinstance(session, dict):
                return
            session["status"] = "running"
            session["last_touch"] = now_ts
            cache_obj = session.get("cache")
            cache: dict[int, dict[str, Any]] = cache_obj if isinstance(cache_obj, dict) else {}
            session["cache"] = cache
            fetching_obj = session.get("fetching")
            fetching: set[int] = fetching_obj if isinstance(fetching_obj, set) else set()
            session["fetching"] = fetching
            quality_ctx = (str(session.get("quality_mode") or "high"), str(session.get("res_key") or ""))
            local_dir_hint = str(session.get("local_dir") or "")
            targets = _reader_session_targets(session)
            for p in targets:
                if p in cache or p in fetching:
                    continue
                pages_obj = session.get("pages")
                pages: list[str] = pages_obj if isinstance(pages_obj, list) else []
                if p < 1 or p > len(pages):
                    continue
                page_idx = int(p)
                page_path = str(pages[p - 1] or "").strip()
                arcid = str(session.get("arcid") or "").strip()
                fetching.add(page_idx)
                break
        if page_idx <= 0:
            await asyncio.sleep(0.22)
            continue

        ok = False
        err_txt = ""
        result: dict[str, Any] | None = None
        try:
            result = await _load_reader_page_image(
                arcid, page_path, quality_ctx[0], quality_ctx[1], local_dir_hint=local_dir_hint
            )
            ok = bool(result and result.get("bytes"))
        except Exception as e:
            err_txt = str(e)

        async with _reader_session_lock:
            session = _reader_sessions.get(sid)
            if not isinstance(session, dict):
                continue
            fetching_obj = session.get("fetching")
            fetching: set[int] = fetching_obj if isinstance(fetching_obj, set) else set()
            fetching.discard(page_idx)
            session["fetching"] = fetching
            if ok and result is not None:
                current_ctx = (str(session.get("quality_mode") or "high"), str(session.get("res_key") or ""))
                if current_ctx != quality_ctx:
                    # The quality context moved while this page was in flight;
                    # its bytes belong to the old context -- drop them.
                    continue
                cache_obj = session.get("cache")
                cache: dict[int, dict[str, Any]] = cache_obj if isinstance(cache_obj, dict) else {}
                cache[int(page_idx)] = {
                    "data": result.get("bytes"),
                    "ctype": str(result.get("ctype") or "image/jpeg"),
                    "mtime_ns": int(result.get("mtime_ns") or 0),
                    "quality": quality_ctx,
                    "created_at": time.monotonic(),
                    "last_access": time.monotonic(),
                }
                session["cache"] = cache
                session["error"] = ""
                _reader_trim_cache(session)
            else:
                session["error"] = err_txt


@router.get(
    "/api/reader/{arcid}/manifest",
    response_model=ReaderManifestResponse,
    summary="Gallery reading manifest",
    description="Page count, title, bookmark and the revision token for one gallery. A read/opds API Key is accepted -- this is the endpoint an OPDS client builds on.",
    responses={
        401: {"model": ErrorResponse, "description": "Not logged in / invalid API Key."},
        403: {"model": ErrorResponse, "description": "Scope gate refused the request."},
    },
)
async def reader_manifest(arcid: str) -> dict[str, Any]:
    safe_arcid = str(arcid or "").strip()
    if not safe_arcid:
        raise HTTPException(status_code=400, detail="arcid required")
    entry = await _reader_manifest_entry(safe_arcid)
    pages = entry.get("pages") if isinstance(entry.get("pages"), list) else []
    row = query_rows("SELECT title, raw->>'bookmark' AS bookmark FROM works WHERE arcid = %s LIMIT 1", (safe_arcid,))
    title = str((row[0] if row else {}).get("title") or "")
    bookmark_raw = str((row[0] if row else {}).get("bookmark") or "").strip()
    try:
        bookmark = max(1, int(bookmark_raw)) if bookmark_raw else 1
    except Exception:
        bookmark = 1
    return {
        "arcid": safe_arcid,
        "title": title,
        "page_count": len(pages),
        "bookmark": int(bookmark),
        "revision": str(entry.get("revision") or ""),
    }


@router.get(
    "/api/reader/{arcid}/similar",
    response_model=FeedResponse,
    summary="Similar-gallery candidates",
    description="The end-of-gallery recommendation strip. A read/opds API Key is accepted.",
    responses={
        401: {"model": ErrorResponse, "description": "Not logged in / invalid API Key."},
        403: {"model": ErrorResponse, "description": "Scope gate refused the request."},
    },
)
def reader_similar_galleries(
    arcid: str,
    limit: int = Query(default=6, ge=1, le=12),
) -> dict[str, Any]:
    """Candidates for the end-of-gallery "guess you like" strip.

    Scored from this gallery's own cover vector + tags, normalised against each
    other -- see `rec_service_local.similar_items_for_gallery` for why the page
    vectors and the XP profile are deliberately not part of it.
    """
    safe_arcid = str(arcid or "").strip()
    if not safe_arcid:
        raise HTTPException(status_code=400, detail="arcid required")
    cfg, _ = resolve_config()
    if not _as_bool(cfg.get("READER_REC_ENABLED"), True):
        return {"items": [], "next_cursor": "", "has_more": False, "meta": {"mode": "reader_similar", "disabled": True}}
    return similar_items_for_gallery(safe_arcid, limit=int(limit), cfg=cfg)


@router.post("/api/reader/{arcid}/session")
async def reader_session_start(
    arcid: str,
    page: int = Query(default=1, ge=1),
    ahead: int = Query(default=10, ge=1, le=20),
    mode: str = Query(default=""),
    res: str = Query(default=""),
) -> dict[str, Any]:
    safe_arcid = str(arcid or "").strip()
    if not safe_arcid:
        raise HTTPException(status_code=400, detail="arcid required")
    entry = await _reader_manifest_entry(safe_arcid)
    pages = entry.get("pages") if isinstance(entry.get("pages"), list) else []
    if not pages:
        raise HTTPException(status_code=404, detail="manifest pages empty")
    row = query_rows("SELECT title FROM works WHERE arcid = %s LIMIT 1", (safe_arcid,))
    title = str((row[0] if row else {}).get("title") or "")

    cfg, _ = resolve_config()
    quality_mode, res_key = _reader_session_quality_context(mode, res, cfg)

    sid = secrets.token_urlsafe(12)
    now_ts = time.monotonic()
    total = len(pages)
    session = {
        "session_id": sid,
        "arcid": safe_arcid,
        "title": title,
        "pages": list(pages),
        "page_count": int(total),
        "cursor": _reader_page(page, total),
        "ahead": _reader_ahead(ahead),
        "quality_mode": quality_mode,
        "res_key": res_key,
        "local_dir": str(entry.get("local_dir") or ""),
        "cache": {},
        "fetching": set(),
        "status": "running",
        "error": "",
        "created_at": now_ts,
        "last_touch": now_ts,
        "task": None,
    }
    async with _reader_session_lock:
        await _prune_reader_sessions_locked(now_ts)
        _reader_sessions[sid] = session
        task = asyncio.create_task(_reader_session_worker(sid))
        session["task"] = task
    return {"ok": True, **_reader_session_view(session)}


@router.post("/api/reader/session/{session_id}/cursor")
async def reader_session_cursor(
    session_id: str,
    page: int = Query(default=1, ge=1),
    ahead: int = Query(default=10, ge=1, le=20),
    mode: str = Query(default=""),
    res: str = Query(default=""),
) -> dict[str, Any]:
    sid = str(session_id or "").strip()
    if not sid:
        raise HTTPException(status_code=400, detail="session_id required")
    cfg, _ = resolve_config()
    quality_mode, res_key = _reader_session_quality_context(mode, res, cfg)
    async with _reader_session_lock:
        now_ts = time.monotonic()
        await _prune_reader_sessions_locked(now_ts)
        session = _reader_sessions.get(sid)
        if not isinstance(session, dict):
            raise HTTPException(status_code=404, detail="reader session not found")
        total = max(1, int(session.get("page_count") or 1))
        session["cursor"] = _reader_page(page, total)
        session["ahead"] = _reader_ahead(ahead)
        session["last_touch"] = now_ts
        prev_ctx = (str(session.get("quality_mode") or ""), str(session.get("res_key") or ""))
        session["quality_mode"] = quality_mode
        session["res_key"] = res_key
        if prev_ctx != (quality_mode, res_key):
            # The quality context changed: cached rows built for the old one
            # are no longer what this session would serve. Drop them and let
            # the worker rebuild the window under the new context.
            cache_obj = session.get("cache")
            cache: dict[int, dict[str, Any]] = cache_obj if isinstance(cache_obj, dict) else {}
            for cache_page in [k for k, row in cache.items() if tuple((row or {}).get("quality") or ()) != (quality_mode, res_key)]:
                cache.pop(cache_page, None)
            session["cache"] = cache
        _reader_trim_cache(session)
        view = _reader_session_view(session)
    return {"ok": True, **view}


@router.get("/api/reader/session/{session_id}/status")
async def reader_session_status(session_id: str) -> dict[str, Any]:
    sid = str(session_id or "").strip()
    if not sid:
        raise HTTPException(status_code=400, detail="session_id required")
    async with _reader_session_lock:
        now_ts = time.monotonic()
        await _prune_reader_sessions_locked(now_ts)
        session = _reader_sessions.get(sid)
        if not isinstance(session, dict):
            raise HTTPException(status_code=404, detail="reader session not found")
        session["last_touch"] = now_ts
        view = _reader_session_view(session)
    return {"ok": True, **view}


@router.delete("/api/reader/session/{session_id}")
async def reader_session_close(session_id: str) -> dict[str, Any]:
    sid = str(session_id or "").strip()
    if not sid:
        raise HTTPException(status_code=400, detail="session_id required")
    async with _reader_session_lock:
        session = _reader_sessions.pop(sid, None)
    task = session.get("task") if isinstance(session, dict) else None
    if isinstance(task, asyncio.Task) and not task.done():
        task.cancel()
    return {"ok": True, "closed": bool(session)}


@router.get("/api/reader/session/{session_id}/page/{index}")
async def reader_session_page(
    session_id: str,
    index: int,
    mode: str = Query(default=""),
    res: str = Query(default=""),
    request: Request = None,
) -> Response:
    sid = str(session_id or "").strip()
    if not sid:
        raise HTTPException(status_code=400, detail="session_id required")
    idx = int(index)
    if idx < 1:
        raise HTTPException(status_code=400, detail="index must be >= 1")

    cfg, _ = resolve_config()
    safe_mode = _normalize_reader_quality_mode(mode, cfg)
    res_parsed = _parse_reader_res(res)
    res_key = f"{res_parsed[0]}x{res_parsed[1]}" if res_parsed else ""
    # The nav wheel's strip rides this same route, but it must not behave like a
    # reading request: a drag can ask for dozens of pages at once, and if those
    # ran through the session cache they would move the cursor, grow the cache
    # with pages the reader is not on, and evict the full-size neighbours the
    # session had already preloaded. A thumb is therefore read-only: no cursor
    # move, no cache write, no trim.
    is_thumb = safe_mode == "thumb"

    arcid = ""
    page_path = ""
    local_dir_hint = ""
    cached_data: bytes | None = None
    cached_ctype = "image/jpeg"
    cached_mtime = 0
    async with _reader_session_lock:
        now_ts = time.monotonic()
        await _prune_reader_sessions_locked(now_ts)
        session = _reader_sessions.get(sid)
        if not isinstance(session, dict):
            raise HTTPException(status_code=404, detail="reader session not found")
        total = max(1, int(session.get("page_count") or 1))
        if idx > total:
            raise HTTPException(status_code=404, detail="page out of range")
        if not is_thumb:
            session["cursor"] = _reader_page(idx, total)
            session["last_touch"] = now_ts
        cache_obj = session.get("cache")
        cache: dict[int, dict[str, Any]] = cache_obj if isinstance(cache_obj, dict) else {}
        row = cache.get(idx)
        # A cached row is only servable when it was built for exactly this
        # quality context: the worker and this route tag rows with theirs.
        row_quality = tuple((row or {}).get("quality") or ()) if isinstance(row, dict) else ()
        if (
            isinstance(row, dict)
            and isinstance(row.get("data"), (bytes, bytearray))
            and row_quality == (safe_mode, res_key)
        ):
            row["last_access"] = time.monotonic()
            cached_data = bytes(row.get("data") or b"")
            cached_ctype = str(row.get("ctype") or "image/jpeg")
            cached_mtime = int(row.get("mtime_ns") or 0)
        pages_obj = session.get("pages")
        pages: list[str] = pages_obj if isinstance(pages_obj, list) else []
        page_path = str(pages[idx - 1] or "").strip() if idx - 1 < len(pages) else ""
        arcid = str(session.get("arcid") or "").strip()
        local_dir_hint = str(session.get("local_dir") or "")

    if is_thumb:
        # Read-only path: the wheel's pages come from their own cache and never
        # enter (or evict from) the session's full-size cache.
        thumb, thumb_type, thumb_mtime = await _reader_wheel_thumb_bytes(arcid, page_path, idx)
        return conditional_cache_response(
            request,
            content=thumb,
            media_type=thumb_type,
            mtime_ns=thumb_mtime,
            cache_control=READER_REVALIDATE_CACHE_CONTROL,
            extra_headers={"X-Reader-Session-Cache": "THUMB"},
        )

    if cached_data is not None and cached_data:
        # Session hit: the row already holds display bytes (pre-encoded by the
        # worker or an earlier request) -- serve them, no transcode.
        return conditional_cache_response(
            request,
            content=cached_data,
            media_type=cached_ctype,
            mtime_ns=cached_mtime,
            cache_control=READER_REVALIDATE_CACHE_CONTROL,
            extra_headers={"X-Reader-Session-Cache": "HIT"},
        )

    result = await _load_reader_page_image(arcid, page_path, safe_mode, res, local_dir_hint=local_dir_hint)
    async with _reader_session_lock:
        session = _reader_sessions.get(sid)
        if isinstance(session, dict):
            cache_obj = session.get("cache")
            cache: dict[int, dict[str, Any]] = cache_obj if isinstance(cache_obj, dict) else {}
            cache[idx] = {
                "data": result.get("bytes"),
                "ctype": str(result.get("ctype") or "image/jpeg"),
                "mtime_ns": int(result.get("mtime_ns") or 0),
                "quality": (safe_mode, res_key),
                "created_at": time.monotonic(),
                "last_access": time.monotonic(),
            }
            session["cache"] = cache
            session["error"] = ""
            _reader_trim_cache(session)
    derivative_state = "HIT" if result.get("cache_hit") else ("PASSTHROUGH" if result.get("passthrough") else "MISS")
    return conditional_cache_response(
        request,
        content=result.get("bytes") or b"",
        media_type=str(result.get("ctype") or "image/jpeg"),
        mtime_ns=int(result.get("mtime_ns") or 0),
        cache_control=READER_REVALIDATE_CACHE_CONTROL,
        extra_headers={"X-Reader-Session-Cache": "MISS", "X-Reader-Derivative-Cache": derivative_state},
    )


@router.get("/api/reader/{arcid}/page/{index}")
async def reader_page(
    arcid: str,
    index: int,
    mode: str = Query(default=""),
    res: str = Query(default=""),
    v: str = Query(default=""),
    request: Request = None,
) -> Response:
    safe_arcid = str(arcid or "").strip()
    if not safe_arcid:
        raise HTTPException(status_code=400, detail="arcid required")
    if int(index) < 1:
        raise HTTPException(status_code=400, detail="index must be >= 1")
    entry = await _reader_manifest_entry(safe_arcid)
    pages = entry.get("pages") if isinstance(entry.get("pages"), list) else []
    if int(index) > len(pages):
        raise HTTPException(status_code=404, detail="page out of range")

    page_path = str(pages[int(index) - 1] or "").strip()
    if not page_path:
        raise HTTPException(status_code=404, detail="page path missing")
    cfg, _ = resolve_config()
    safe_mode = _normalize_reader_quality_mode(mode, cfg)
    local_dir_hint = str(entry.get("local_dir") or "")
    # A URL carrying the manifest revision (`v`) is a content-versioned URL:
    # the revision changes exactly when the gallery is updated or invalidated,
    # so the browser may keep those bytes for a year. Without `v` (older
    # clients, session URLs) the response revalidates instead. The revision
    # never gates correctness -- the server answers from the real source and
    # derivative keys either way; `v` only picks the cache header.
    # ZING-19 review: the token is VALIDATED against the current manifest
    # entry -- a stale `v` (a feed row built before a gallery update / cache
    # clear still strong-caching its old bytes) falls back to the revalidating
    # header instead of pinning a year of stale imagery.
    current_revision = str(entry.get("revision") or "").strip()
    versioned = str(v or "").strip() != "" and str(v).strip() == current_revision
    cache_control = READER_VERSIONED_CACHE_CONTROL if versioned else READER_REVALIDATE_CACHE_CONTROL
    # Same wheel strip as the session route, for the case where the reader has no
    # session id yet: served from the shared wheel cache so the two routes agree.
    if safe_mode == "thumb":
        thumb, thumb_type, thumb_mtime = await _reader_wheel_thumb_bytes(safe_arcid, page_path, int(index))
        return conditional_cache_response(
            request,
            content=thumb,
            media_type=thumb_type,
            mtime_ns=thumb_mtime,
            cache_control=cache_control,
            extra_headers={"X-Reader-Session-Cache": "THUMB"},
        )
    result = await _load_reader_page_image(safe_arcid, page_path, safe_mode, res, local_dir_hint=local_dir_hint)
    derivative_state = "HIT" if result.get("cache_hit") else ("PASSTHROUGH" if result.get("passthrough") else "MISS")
    return conditional_cache_response(
        request,
        content=result.get("bytes") or b"",
        media_type=str(result.get("ctype") or "image/jpeg"),
        mtime_ns=int(result.get("mtime_ns") or 0),
        cache_control=cache_control,
        extra_headers={"X-Reader-Derivative-Cache": derivative_state},
    )


@router.post("/api/reader/read-event")
async def reader_read_event(req: ReaderReadEventRequest) -> dict[str, Any]:
    safe_arcid = str(req.arcid or "").strip()
    if not safe_arcid:
        raise HTTPException(status_code=400, detail="arcid required")
    try:
        payload = {
            "arcid": safe_arcid,
            "read_time": int(req.read_time or int(time.time())),
            "source_file": str(req.source_file or "reader-ui").strip() or "reader-ui",
            "ingested_at": str(req.ingested_at or ""),
            "raw": req.raw if isinstance(req.raw, dict) else {},
        }
        asyncio.create_task(asyncio.to_thread(_process_read_event_sync, payload))
        return {"ok": True, "queued": True}
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"queue read_event failed: {e}")


@router.post("/api/reader/bookmark/set")
async def reader_bookmark_set(
    arcid: str = Query(default=""),
    page: int = Query(default=1, ge=1),
) -> dict[str, Any]:
    safe_arcid = str(arcid or "").strip()
    safe_page = max(1, int(page or 1))

    if safe_arcid:
        rows = query_rows(
            "UPDATE works "
            "SET raw = jsonb_set(COALESCE(raw, '{}'::jsonb), '{bookmark}', %s::jsonb), "
            "last_seen_at = now() "
            "WHERE arcid = %s "
            "RETURNING arcid",
            (json.dumps(str(safe_page), ensure_ascii=False), safe_arcid),
        )
        if not rows:
            raise HTTPException(status_code=404, detail="work not found")
        return {"ok": True, "scope": "works", "arcid": safe_arcid, "bookmark": safe_page}

    raise HTTPException(status_code=400, detail="arcid required")
