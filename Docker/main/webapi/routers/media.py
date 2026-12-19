import asyncio
import os
from typing import Any
from fastapi import APIRouter, HTTPException, Query, Request, Response
from PIL import UnidentifiedImageError

from ..services.config_service import resolve_config
from ..services.http_cache import (
    THUMB_CACHE_CONTROL,
    THUMB_VERSIONED_CACHE_CONTROL,
    conditional_cache_response,
)
from ..services.local_lib_service import first_local_gallery_image, get_work_source_local_dir
from ..services.thumb_service import (
    build_thumb_cache as _build_work_thumb_cache,
    normalize_thumb_preset as _normalize_thumb_preset,
    work_thumb_version as _work_thumb_version,
    work_thumb_cache_file as _work_thumb_cache_file,
)
from ..core.schemas import ErrorResponse

router = APIRouter(tags=["media"])


def _count_open_fds() -> int:
    try:
        return len(os.listdir("/proc/self/fd"))
    except Exception:
        return -1


def _build_local_thumb_sync(local_dir: str, cache_file, safe_preset: str) -> bytes:
    """Locate the source, decode and encode the cover -- all blocking I/O.

    The whole miss path (DB-backed source lookup, zip open, PIL decode and
    encode, cache write) runs inside one ``asyncio.to_thread`` call so none
    of it stalls the event loop; the event loop only ever sees the finished
    bytes.
    """
    from ..services.local_lib_service import list_local_gallery_pages

    local_thumb = first_local_gallery_image(local_dir)
    if local_thumb is None or not local_thumb.exists() or not local_thumb.is_file():
        return b""
    if local_thumb.suffix.lower() in {".zip", ".cbz"}:
        import zipfile

        pages = list_local_gallery_pages(local_dir)
        if not pages:
            raise HTTPException(status_code=404, detail="no images found in zip")
        with zipfile.ZipFile(local_thumb, "r") as zf:
            img_bytes = zf.read(pages[0])
        return _build_work_thumb_cache(img_bytes, cache_file, safe_preset)
    return _build_work_thumb_cache(local_thumb, cache_file, safe_preset)


def _thumb_hit_response(
    request: Request,
    cache_file,
    safe_preset: str,
    cache_control: str = THUMB_CACHE_CONTROL,
) -> Response | None:
    """Conditional response over an existing cache file, or None to rebuild."""
    try:
        stat = cache_file.stat()
        cached = cache_file.read_bytes()
    except OSError:
        return None
    if not cached:
        return None
    return conditional_cache_response(
        request,
        content=cached,
        media_type="image/webp",
        mtime_ns=stat.st_mtime_ns,
        cache_control=cache_control,
        extra_headers={"X-Thumb-Cache": "HIT", "X-Thumb-Preset": safe_preset},
    )


@router.get(
    "/api/thumb/work/{arcid}",
    summary="Gallery cover thumbnail",
    description=(
        "The cover thumbnail for one gallery, WebP. A `v` revision token turns the URL into a "
        "content-versioned cache key (immutable); without it the response revalidates. "
        "A read/opds API Key is accepted."
    ),
    responses={
        401: {"model": ErrorResponse, "description": "Not logged in / invalid API Key."},
        403: {"model": ErrorResponse, "description": "Scope gate refused the request."},
        404: {"model": ErrorResponse, "description": "Thumbnail missing."},
    },
)
async def thumb_work(
    arcid: str,
    preset: str = Query(default=""),
    v: str = Query(default=""),
    request: Request = None,
) -> Response:
    safe_arcid = str(arcid or "").strip()
    if not safe_arcid:
        raise HTTPException(status_code=400, detail="arcid required")
    cfg, _ = resolve_config()
    safe_preset = _normalize_thumb_preset(preset, cfg)

    # ZING-19: a `v` that equals the CURRENT cover fingerprint makes the URL a
    # content-versioned cache key -> `immutable` strong caching (200 AND 304
    # alike, the 304 keeps the headers). A missing / stale / mismatched `v`
    # keeps the revalidating `no-cache` semantics, so an old feed row can never
    # strong-cache the previous gallery's cover bytes.
    versioned = str(v or "").strip() != "" and str(v).strip() == _work_thumb_version(safe_arcid, safe_preset)
    cache_control = THUMB_VERSIONED_CACHE_CONTROL if versioned else THUMB_CACHE_CONTROL

    cache_file = _work_thumb_cache_file(safe_arcid, safe_preset)
    # Cache hit: read + stat in a thread, then the shared conditional helper
    # decides 200 vs 304. The source image is never touched on this path.
    hit = await asyncio.to_thread(_thumb_hit_response, request, cache_file, safe_preset, cache_control)
    if hit is not None:
        return hit

    source_kind, local_dir = await asyncio.to_thread(get_work_source_local_dir, safe_arcid)
    if local_dir:
        try:
            data = await asyncio.to_thread(_build_local_thumb_sync, local_dir, cache_file, safe_preset)
        except UnidentifiedImageError:
            raise HTTPException(status_code=422, detail="unsupported local image")
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"build local thumbnail failed: {e}")
        if data:
            try:
                stat = cache_file.stat()
                mtime_ns = stat.st_mtime_ns
            except OSError:
                mtime_ns = 0
            return conditional_cache_response(
                request,
                content=data,
                media_type="image/webp",
                mtime_ns=mtime_ns,
                cache_control=cache_control,
                extra_headers={"X-Thumb-Cache": "MISS", "X-Thumb-Preset": safe_preset},
            )
    if source_kind == "local":
        raise HTTPException(status_code=404, detail="local thumbnail missing")
    raise HTTPException(status_code=404, detail="work thumbnail missing")


@router.get("/api/thumb/runtime-stats")
def thumb_runtime_stats() -> dict[str, Any]:
    return {
        "ok": True,
        "thumb_client": {
            "active": False,
            "age_s": 0.0,
            "rotate_s": 0.0,
            "rotations": 0,
            "errors": 0,
            "pool_resets": 0,
        },
        "limits": {"open_fds": _count_open_fds()},
    }
