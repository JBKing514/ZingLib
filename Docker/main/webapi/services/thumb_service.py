"""Shared thumbnail rendering used by both the work and staging routers.

The thumbnail pipeline was originally private to ``routers/media.py``. The
staged-upload review list needs exactly the same resize/encode/cache behaviour
for files that have no ``works`` row yet, and importing one router from another
would invert the intended layering (routers depend on services, not on each
other). The helpers therefore live here and both routers import them.

Nothing in this module touches the network.
"""

from __future__ import annotations

import io
import logging
import os
import re
import secrets
import threading
from pathlib import Path
from typing import Any

from PIL import Image

from ..core.constants import THUMB_GALLARY_DIR

logger = logging.getLogger(__name__)

# libwebp's compression effort. 6 is the slowest setting and dominated the
# cold-start wall time of every cover and reader derivative (the encode runs
# on first view, in front of the user); 2 keeps the visual difference under
# normal comic-page content while cutting the CPU cost several-fold. One
# constant so the cover grid and the reader can never drift apart again.
WEBP_ENCODE_METHOD = 2

# Preset name -> longest edge in pixels. "mid" is the default everywhere.
_PRESET_ALIASES: dict[str, str] = {
    "low": "300",
    "mid": "600",
    "high": "900",
    "ultra": "1200",
    "300": "300",
    "600": "600",
    "900": "900",
    "1200": "1200",
}


def normalize_thumb_preset(raw: str | int | None, cfg: dict[str, Any] | None = None) -> str:
    """Resolve a preset name/number to a concrete pixel width."""
    text = str(raw or "").strip().lower()
    if not text and isinstance(cfg, dict):
        text = str(cfg.get("LOCAL_THUMB_PRESET") or "mid").strip().lower()
    return _PRESET_ALIASES.get(text, "600")


def thumb_quality_for_preset(preset: str) -> int:
    return {
        "300": 64,
        "600": 76,
        "900": 84,
        "1200": 90,
    }.get(str(preset or "600"), 76)


def thumb_size_for_preset(preset: str) -> tuple[int, int]:
    width = int(str(preset or "600") or 600)
    return width, int(round(width * 1.5))


def work_thumb_cache_file(arcid: str, preset: str) -> Path:
    safe = re.sub(r"[^0-9A-Za-z._-]+", "_", str(arcid or "").strip())
    if not safe:
        safe = "work"
    safe_preset = normalize_thumb_preset(preset)
    return THUMB_GALLARY_DIR / f"{safe}_cover_{safe_preset}_box.webp"


# ZING-19: a lightweight per-(arcid, preset) content fingerprint for the cover
# cache. Lazily generated once per version and stable afterwards, so a feed row
# can pin its thumb URL with `v=<fingerprint>` and the browser strong-caches
# the bytes; `invalidate_work_thumb_cache` drops the fingerprint, which makes
# the next URL (and therefore the cache key) change by itself. Plain dict
# operations under one lock -- no disk work on the request path.
_thumb_version_lock = threading.Lock()
_thumb_versions: dict[tuple[str, str], str] = {}


def work_thumb_version(arcid: str, preset: str) -> str:
    """Stable short content token for one gallery cover cache entry."""
    safe = re.sub(r"[^0-9A-Za-z._-]+", "_", str(arcid or "").strip())
    if not safe:
        safe = "work"
    key = (safe, normalize_thumb_preset(preset))
    with _thumb_version_lock:
        token = _thumb_versions.get(key)
        if token is None:
            token = secrets.token_urlsafe(8)
            _thumb_versions[key] = token
        return token


def invalidate_work_thumb_cache(arcid: str = "") -> int:
    """Drop cached cover thumbnails, and return how many files were removed.

    Call this whenever a gallery's files change: a re-uploaded gallery reuses
    the path-derived arcid, so the old cover would otherwise keep rendering
    over the new files. With a non-empty arcid only that gallery's covers
    (every preset) and any leftover ``.tmp`` are removed; with "" every work
    cover goes. Staged-review thumbnails (``staged_*``) live in the same
    directory under a different naming scheme and are deliberately untouched.

    The per-(arcid, preset) version fingerprints are dropped together with the
    files: the next ``work_thumb_version`` call mints a fresh token, so every
    versioned thumb URL changes and the browser strong cache cannot keep
    serving the previous gallery's cover (ZING-19).
    """
    removed = 0
    try:
        THUMB_GALLARY_DIR.mkdir(parents=True, exist_ok=True)
    except OSError:
        return 0
    safe = re.sub(r"[^0-9A-Za-z._-]+", "_", str(arcid or "").strip())
    for path in THUMB_GALLARY_DIR.iterdir():
        if not path.is_file():
            continue
        name = path.name
        if name.startswith("staged_"):
            continue
        if "_cover_" not in name or not name.endswith((".webp", ".tmp")):
            continue
        if safe and not name.startswith(f"{safe}_cover_"):
            continue
        try:
            path.unlink()
            removed += 1
        except OSError:
            logger.debug("cover cache unlink failed for %s", path, exc_info=True)
    with _thumb_version_lock:
        if safe:
            for version_key in [k for k in _thumb_versions if k[0] == safe]:
                _thumb_versions.pop(version_key, None)
        else:
            _thumb_versions.clear()
    return removed


def thumbnail_resample_filter() -> int:
    """Cheap, high-quality area downsampling for scrolling cover grids."""
    resampling = getattr(Image, "Resampling", Image)
    return resampling.BOX


def build_thumb_cache(src: Path | bytes, cache_file: Path, preset: str) -> bytes:
    """Render ``src`` to a cached WebP cover and return the encoded bytes."""
    THUMB_GALLARY_DIR.mkdir(parents=True, exist_ok=True)
    safe_preset = normalize_thumb_preset(preset)
    target_size = thumb_size_for_preset(safe_preset)
    quality = thumb_quality_for_preset(safe_preset)
    fp = io.BytesIO(src) if isinstance(src, bytes) else src
    with Image.open(fp) as img:
        frame = img.convert("RGB")
        frame.thumbnail(target_size, resample=thumbnail_resample_filter())
        bio = io.BytesIO()
        frame.save(bio, format="WEBP", quality=quality, method=WEBP_ENCODE_METHOD)
        data = bio.getvalue()
    # A unique temp name: the background warmer and an on-demand request can
    # race on the same cover, and a fixed `.tmp` would let one rename the
    # other's half-written file.
    tmp = cache_file.with_name(f"{cache_file.name}.{secrets.token_hex(4)}.tmp")
    tmp.write_bytes(data)
    os.replace(tmp, cache_file)
    return data
