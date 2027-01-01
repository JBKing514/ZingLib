"""OPDS 1.2 catalog, OPDS-PSE page streaming and OpenSearch (ZING-10).

A read-only catalog surface for third-party reading clients (Tachiyomi /
Mihon, Panels, KyBook, Moon+ Reader):

* **Atom 1.0 / OPDS 1.2 feeds** for navigation (root, categories, tags,
  folders) and acquisition (all / recent / recently-read / favorites /
  per-category / per-tag / per-folder / search). EVERY feed -- navigation
  included -- paginates with ``page`` / ``size`` and the standard
  ``self`` / ``first`` / ``previous`` / ``next`` links built on the
  requested path in its raw percent-encoded form (so ``/opds/v1.2``'s self
  link stays on /opds/v1.2 and a tag's encoded slash survives the revisit)
  and keeping the feed's other query parameters. Every feed and every entry
  carries the Atom author construct and meaningful ``atom:content`` text.
* **OPDS-PSE 1.0** page streaming: every work entry carries a
  ``rel="http://vaemendis.net/opds-pse/stream"`` link template with an
  accurate ``pse:count``. PSE numbers pages from 0 to N-1, and the spec
  requires the link ``type`` to be an image MIME that matches what the
  endpoint actually returns -- so pages are served as ``image/jpeg``
  (JPEG sources pass through, anything else converts once into a
  metadata-keyed derivative cache; all blocking work rides
  ``asyncio.to_thread``) with ETag / Cache-Control conditional caching.
* **Covers and downloads**: ``opds-spec`` image / image/thumbnail links
  ride the shared cover thumbnail service and cache, and the acquisition
  link streams ``.cbz`` / ``.zip`` archives chunk by chunk -- a folder
  gallery is packed into a temp ``.cbz`` one page at a time, so memory
  stays bounded regardless of the book's size. Folder feeds mirror the
  file manager's classification: a folder WITH sub-folders serves a
  navigation feed (sub-folder entries plus a "works at this level" entry
  at ``/opds/works``), a folder WITHOUT sub-folders serves the acquisition
  feed of its direct works -- the two streams paginate independently and
  every directory / gallery appears exactly once.
* **OpenSearch**: ``/opds/opensearch.xml`` plus the root's ``rel="search"``
  link, so clients can search the library in-app.

Authentication, the ``OPDS_ENABLED`` switch and the read-only method gate
live in ``core/middleware.py`` (the /opds branch of ``auth_guard``); this
module only serves what the guard let through. All XML is built with
``xml.etree.ElementTree`` -- escaping of ``<>&"'`` in titles and tags is the
parser's job, never a string-concatenation one. Single-segment identifiers
(tags, categories, arcids) may legitimately contain ``/``, so their routes
use Starlette's ``{...:path}`` converter instead of a single segment.
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import logging
import os
import re
import secrets
import tempfile
import urllib.parse
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from PIL import Image, UnidentifiedImageError

from ..core.constants import GALLERY_CACHE_DIR
from ..services.config_service import resolve_config
from ..services.db_service import query_rows
from ..services.http_cache import (
    READER_REVALIDATE_CACHE_CONTROL,
    THUMB_CACHE_CONTROL,
    conditional_cache_response,
)
from ..services.local_lib_service import (
    SCAN_SKIP_PREFIXES,
    _safe_join_local_dir,
    first_local_gallery_image,
    get_work_source_local_dir,
    list_local_gallery_pages,
)
from ..services.page_count_index import cached_page_count, raw_page_count
from ..services.thumb_service import (
    build_thumb_cache as _build_thumb_cache,
    work_thumb_cache_file as _work_thumb_cache_file,
)
from .reader import (
    _arcid_bucket,
    _locate_reader_page_source_sync,
    _read_reader_page_bytes_sync,
    _reader_derivative_epoch,
    _reader_manifest_entry,
)

router = APIRouter(tags=["opds"])
logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Namespaces and content types (the exact strings the clients match on).
# ---------------------------------------------------------------------------

ATOM_NS = "http://www.w3.org/2005/Atom"
OPDS_NS = "http://opds-spec.org/2010/catalog"
DC_NS = "http://purl.org/dc/elements/1.1/"
DCTERMS_NS = "http://purl.org/dc/terms/"
PSE_NS = "http://vaemendis.net/opds-pse/ns"
OPENSEARCH_NS = "http://a9.com/-/spec/opensearch/1.1/"

ATOM_NAV_TYPE = "application/atom+xml;profile=opds-catalog;kind=navigation;charset=utf-8"
ATOM_ACQ_TYPE = "application/atom+xml;profile=opds-catalog;kind=acquisition;charset=utf-8"
# The OpenSearch description is its own media type (no charset suffix: the
# spec's Url template type attribute carries the bare acquisition type).
OPENSEARCH_TYPE = "application/opensearchdescription+xml"
OPENSEARCH_ACQ_TYPE = "application/atom+xml;profile=opds-catalog;kind=acquisition"

PSE_STREAM_REL = "http://vaemendis.net/opds-pse/stream"
# PSE 1.0: the stream link's `type` MUST be image/jpeg, image/gif or
# image/png, and it MUST describe what the endpoint returns. The PSE route
# therefore always answers image/jpeg (see `_pse_jpeg_sync`), and every
# entry advertises exactly that.
PSE_STREAM_TYPE = "image/jpeg"
PSE_JPEG_QUALITY = 85
CBZ_TYPE = "application/vnd.comicbook+zip"

# Pagination bounds for every feed.
DEFAULT_FEED_SIZE = 20
MAX_FEED_SIZE = 100

# Download streaming chunk: big enough to keep syscalls rare, small enough
# that a client disconnect frees the memory immediately.
DOWNLOAD_CHUNK_BYTES = 256 * 1024

# Bounded LRU for the PSE JPEG derivatives: same governance shape as the
# reader's derivative cache, with a much smaller ceiling (one page per
# gallery revision; stale revisions age out through the prune).
_PSE_CACHE_ROOT = GALLERY_CACHE_DIR / "opds_pse"
_PSE_CACHE_MAX_FILES = 1024
_PSE_PRUNE_EVERY_WRITES = 32
_pse_write_counter = 0

# Prefixes every registered namespace gets, so the serialized XML uses the
# conventional short prefixes instead of ns0/ns1.
ET.register_namespace("", ATOM_NS)
ET.register_namespace("opds", OPDS_NS)
ET.register_namespace("dc", DC_NS)
ET.register_namespace("dcterms", DCTERMS_NS)
ET.register_namespace("pse", PSE_NS)
ET.register_namespace("os", OPENSEARCH_NS)


# ---------------------------------------------------------------------------
# Small helpers.
# ---------------------------------------------------------------------------


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _epoch_iso(value: Any) -> str:
    """RFC 3339 from an epoch-seconds column, or "" when absent/invalid."""
    try:
        seconds = int(value)
    except (TypeError, ValueError):
        return ""
    if seconds <= 0:
        return ""
    return datetime.fromtimestamp(seconds, tz=timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _base_origin(request: Request) -> str:
    return str(request.base_url).rstrip("/")


def _request_encoded_path(request: Request) -> str:
    """The request path AS THE CLIENT WROTE IT (percent-encoding preserved).

    `request.url.path` is the DECODED path: rebuilding pagination hrefs from
    it would rewrite a tag's `a%2Fb` back into `a/b` on every self/next link
    (and leave bare spaces in hrefs for tags containing spaces). The scope's
    `raw_path` is the encoded form both uvicorn and the test client carry,
    so the self/first/previous/next links revisit the feed byte for byte.
    """
    scope = getattr(request, "scope", None)
    if isinstance(scope, dict):
        raw = scope.get("raw_path")
        if isinstance(raw, (bytes, bytearray)) and raw:
            try:
                return raw.decode("ascii")
            except UnicodeDecodeError:
                pass
        elif isinstance(raw, str) and raw:
            return raw
    return str(getattr(getattr(request, "url", None), "path", "") or "/opds")


def _link_href(request: Request, path: str, params: dict[str, Any] | None = None) -> str:
    """An absolute, parameter-preserving href for one catalog path."""
    url = _base_origin(request) + str(path or "")
    clean = {k: v for k, v in (params or {}).items() if v not in (None, "")}
    if clean:
        url += "?" + urllib.parse.urlencode(clean)
    return url


def _xml_response(root: ET.Element, content_type: str) -> Response:
    body = '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode")
    return Response(content=body, media_type=content_type)


def _feed_element(feed_id: str, title: str, updated: str) -> ET.Element:
    """A feed element with the Atom 1.0 metadata every feed needs.

    RFC 4287: a feed SHOULD carry an author (and every entry here carries
    one too -- the feed-level author is what makes navigation entries, which
    have no natural author of their own, strictly compliant).
    """
    feed = ET.Element(f"{{{ATOM_NS}}}feed")
    ET.SubElement(feed, f"{{{ATOM_NS}}}id").text = feed_id
    ET.SubElement(feed, f"{{{ATOM_NS}}}title").text = title
    ET.SubElement(feed, f"{{{ATOM_NS}}}updated").text = updated
    author = ET.SubElement(feed, f"{{{ATOM_NS}}}author")
    ET.SubElement(author, f"{{{ATOM_NS}}}name").text = "ZingLib"
    return feed


def _add_link(parent: ET.Element, rel: str, href: str, type_: str = "", title: str = "", extra: dict[str, str] | None = None) -> None:
    attrs: dict[str, str] = {"rel": rel, "href": href}
    if type_:
        attrs["type"] = type_
    if title:
        attrs["title"] = title
    if extra:
        attrs.update(extra)
    ET.SubElement(parent, f"{{{ATOM_NS}}}link", attrs)


def _nav_entry_element(entry_id: str, title: str, href: str, link_type: str, updated: str) -> ET.Element:
    """One navigation entry: id/title/updated/author/content plus a `subsection` link.

    `rel="subsection"` is the OPDS navigation rel every catalog client
    (Tachiyomi / Mihon included) follows to descend into a sub-feed. The
    element is standalone -- the feed builder appends it into whichever page
    of a paginated feed it lands on.
    """
    entry = ET.Element(f"{{{ATOM_NS}}}entry")
    ET.SubElement(entry, f"{{{ATOM_NS}}}id").text = entry_id
    ET.SubElement(entry, f"{{{ATOM_NS}}}title").text = title
    ET.SubElement(entry, f"{{{ATOM_NS}}}updated").text = updated
    author = ET.SubElement(entry, f"{{{ATOM_NS}}}author")
    ET.SubElement(author, f"{{{ATOM_NS}}}name").text = "ZingLib"
    # RFC 4287: an entry carries meaningful text (atom:content) -- a title or
    # an author alone does not satisfy the entry constraints.
    content = ET.SubElement(entry, f"{{{ATOM_NS}}}content", {"type": "text"})
    content.text = f"ZingLib OPDS catalog: {title}."
    _add_link(entry, "subsection", href, link_type)
    return entry


def _page_size(page: Any, size: Any) -> tuple[int, int]:
    try:
        page_n = max(1, int(page))
    except (TypeError, ValueError):
        page_n = 1
    try:
        size_n = int(size)
    except (TypeError, ValueError):
        size_n = 0
    if size_n <= 0:
        size_n = DEFAULT_FEED_SIZE
    return page_n, max(1, min(MAX_FEED_SIZE, size_n))


def _feed_links(feed: ET.Element, request: Request, page: int, size: int, total: int, content_type: str) -> None:
    """self / first / previous / next over the REQUESTED path.

    The links are built on the REQUESTED path in its raw, percent-encoded
    form (see `_request_encoded_path`), so `/opds/v1.2` paginates against
    /opds/v1.2, a folder feed's links keep its concrete path, and a tag's
    encoded slash / space survives the revisit unchanged; the feed's other
    query parameters (search `q`, ...) are preserved. `next` is emitted only
    when a page exists beyond this one -- a client following it blindly must
    not land on an empty repeat of the last page.
    """
    path = _request_encoded_path(request)
    base_params = {
        k: v
        for k, v in dict(getattr(request, "query_params", {}) or {}).items()
        if k not in {"page", "size"}
    }

    def _url_for(target_page: int) -> str:
        merged = {**base_params, "page": target_page, "size": size}
        clean = {k: v for k, v in merged.items() if v not in (None, "")}
        return _base_origin(request) + path + "?" + urllib.parse.urlencode(clean)

    _add_link(feed, "self", _url_for(page), content_type)
    _add_link(feed, "first", _url_for(1), content_type)
    if page > 1:
        _add_link(feed, "previous", _url_for(page - 1), content_type)
    if page * size < total:
        _add_link(feed, "next", _url_for(page + 1), content_type)


# ---------------------------------------------------------------------------
# Work rows -> entries.
# ---------------------------------------------------------------------------

_WORK_COLS = (
    "w.arcid, w.title, w.tags, w.eh_posted, w.date_added, w.lastreadtime, "
    "w.local_dir, w.source, w.raw, w.description"
)

# Orderings: the COALESCE fallbacks keep "by date added / by activity" stable
# when one timestamp column is empty -- a bare `date_added` order would dump
# every NULL-timestamp row into a 0 tie and reshuffle the library on ties.
_NOT_MISSING = "COALESCE(w.source, 'lrr') <> 'missing'"
_DATE_ADDED_DESC = "COALESCE(w.date_added, w.lastreadtime, w.eh_posted, 0) DESC, w.arcid ASC"
_LAST_ACTIVITY_DESC = "COALESCE(w.lastreadtime, w.date_added, w.eh_posted, 0) DESC, w.arcid ASC"
_FOLDER_ORDER = "lower(COALESCE(NULLIF(btrim(w.title), ''), w.arcid)), w.arcid ASC"


def _row_arcid(row: dict[str, Any]) -> str:
    return str(row.get("arcid") or "").strip()


async def _pse_page_count(arcid: str, row: dict[str, Any]) -> int:
    """The accurate page count behind one entry's ``pse:count``.

    Order of authority: the row's own persisted count, the shared page-count
    index, and finally the reader manifest (which is cached per arcid and
    remembers its answer back into the index). A gallery with no pages gets
    0 and simply carries no PSE link.
    """
    n = raw_page_count(row.get("raw"))
    if n <= 0:
        n = cached_page_count(arcid)
    if n <= 0:
        try:
            entry = await _reader_manifest_entry(arcid)
            n = len(entry.get("pages") or [])
        except Exception:
            logger.debug("opds pse count failed for %s", arcid, exc_info=True)
            n = 0
    return n


async def _work_entry(feed: ET.Element, row: dict[str, Any], request: Request) -> None:
    arcid = _row_arcid(row)
    if not arcid:
        return
    title = str(row.get("title") or "").strip() or arcid
    local_dir = str(row.get("local_dir") or "").strip()

    entry = ET.SubElement(feed, f"{{{ATOM_NS}}}entry")
    ET.SubElement(entry, f"{{{ATOM_NS}}}id").text = f"urn:zinglib:work:{arcid}"
    ET.SubElement(entry, f"{{{ATOM_NS}}}title").text = title
    updated = (
        _epoch_iso(row.get("lastreadtime"))
        or _epoch_iso(row.get("date_added"))
        or _epoch_iso(row.get("eh_posted"))
        or _now_iso()
    )
    ET.SubElement(entry, f"{{{ATOM_NS}}}updated").text = updated
    author = ET.SubElement(entry, f"{{{ATOM_NS}}}author")
    ET.SubElement(author, f"{{{ATOM_NS}}}name").text = "ZingLib"

    # RFC 4287: meaningful entry text. A stored description (when the library
    # has one) is the best candidate; otherwise a title + tag summary -- not
    # an empty content element.
    description = str(row.get("description") or "").strip()
    if description:
        content_text = description[:500]
    else:
        shown_tags = [
            str(t).strip()
            for t in (row.get("tags") or [])
            if str(t).strip() and str(t).strip().lower() != "favorited"
        ]
        content_text = f"ZingLib gallery: {title}."
        if shown_tags:
            content_text += f" Tags: {', '.join(shown_tags[:10])}."
    content = ET.SubElement(entry, f"{{{ATOM_NS}}}content", {"type": "text"})
    content.text = content_text

    for tag in row.get("tags") or []:
        tag_s = str(tag or "").strip()
        if not tag_s or tag_s.lower() == "favorited":
            continue
        ET.SubElement(entry, f"{{{ATOM_NS}}}category", {"term": tag_s})

    if not local_dir:
        # A row without local files has nothing to stream, cover or download;
        # emitting links that all 404 would only confuse the clients.
        return

    # `quote` keeps `/` intact: an arcid carrying a slash stays one readable
    # path, and the book routes use the `{...:path}` converter to accept it.
    book_url = _link_href(request, f"/opds/books/{urllib.parse.quote(arcid)}")
    _add_link(entry, "http://opds-spec.org/image", f"{book_url}/cover", "image/webp")
    _add_link(entry, "http://opds-spec.org/image/thumbnail", f"{book_url}/thumbnail", "image/webp")
    _add_link(entry, "http://opds-spec.org/acquisition", f"{book_url}/download", CBZ_TYPE)

    count = await _pse_page_count(arcid, row)
    if count > 0:
        # The `{pageNumber}` placeholder is the PSE spec's own: clients
        # substitute it per page (0..N-1), which is what keeps one entry one
        # link. `type` is the image MIME the endpoint actually returns.
        _add_link(
            entry,
            PSE_STREAM_REL,
            f"{book_url}/page/{{pageNumber}}",
            PSE_STREAM_TYPE,
            extra={f"{{{PSE_NS}}}count": str(count)},
        )


# ---------------------------------------------------------------------------
# Feed builders: one pagination model for navigation AND acquisition feeds.
# ---------------------------------------------------------------------------


async def _paged_nav_feed(
    request: Request,
    *,
    feed_id: str,
    title: str,
    nav_elements: list[ET.Element],
    page: int,
    size: int,
    extra_feed_links: list[ET.Element] | None = None,
) -> Response:
    """A navigation feed: its entries paginate like any acquisition feed."""
    page_n, size_n = _page_size(page, size)
    total = len(nav_elements)
    start = (page_n - 1) * size_n
    feed = _feed_element(feed_id, title, _now_iso())
    _feed_links(feed, request, page_n, size_n, total, ATOM_NAV_TYPE)
    for link_el in extra_feed_links or []:
        feed.append(link_el)
    for entry_el in nav_elements[start:start + size_n]:
        feed.append(entry_el)
    return _xml_response(feed, ATOM_NAV_TYPE)


async def _mixed_feed_response(
    request: Request,
    *,
    feed_id: str,
    title: str,
    content_type: str,
    where_sql: str,
    where_params: tuple[Any, ...],
    order_sql: str,
    page: int,
    size: int,
    nav_elements: list[ET.Element] | None = None,
    from_sql: str = "",
    extra_feed_links: list[ET.Element] | None = None,
) -> Response:
    """One paginated feed over (sub-folder navigation entries + work rows).

    The nav entries and the work rows form ONE entry stream: a folder's
    sub-folders come first, then its direct galleries, and `page` / `size`
    slice that combined stream -- so the same navigation batch is never
    repeated on every page, and `has_more` accounts for both kinds.
    Acquisition feeds simply pass no nav entries.
    """
    page_n, size_n = _page_size(page, size)
    offset = (page_n - 1) * size_n
    nav = nav_elements or []

    count_rows = query_rows(
        f"SELECT COUNT(*) AS n FROM works w {from_sql} WHERE {where_sql}".replace("  ", " "),
        tuple(where_params),
    )
    total_works = int((count_rows[0] or {}).get("n") or 0) if count_rows else 0
    total = len(nav) + total_works

    nav_slice: list[ET.Element] = []
    work_offset = offset
    work_limit = size_n
    if offset < len(nav):
        # This page starts inside the navigation block: take what fits, then
        # continue with the work rows.
        take = min(size_n, len(nav) - offset)
        nav_slice = nav[offset:offset + take]
        work_offset = 0
        work_limit = size_n - take
    else:
        # Past the navigation block: the work stream continues where the nav
        # entries left off -- the offset must lose the nav block's length.
        work_offset = offset - len(nav)
        work_limit = size_n
    rows: list[dict[str, Any]] = []
    if work_limit > 0:
        rows = query_rows(
            f"SELECT {_WORK_COLS} FROM works w {from_sql} "
            f"WHERE {where_sql} "
            f"ORDER BY {order_sql} "
            "OFFSET %s LIMIT %s".replace("  ", " "),
            tuple([*where_params, work_offset, work_limit]),
        )

    feed = _feed_element(feed_id, title, _now_iso())
    _feed_links(feed, request, page_n, size_n, total, content_type)
    for link_el in extra_feed_links or []:
        feed.append(link_el)
    for entry_el in nav_slice:
        feed.append(entry_el)
    for row in rows:
        await _work_entry(feed, row, request)
    return _xml_response(feed, content_type)


# ---------------------------------------------------------------------------
# Navigation root.
# ---------------------------------------------------------------------------


def _root_nav_elements(request: Request, updated: str) -> list[ET.Element]:
    origin = _base_origin(request)
    # The Folders entry's link type matches the target feed's kind: the root
    # folder feed is a navigation feed while the root owns sub-folders, and
    # the acquisition feed of root-level works when it does not.
    folders_type = ATOM_NAV_TYPE if _folder_children("") else ATOM_ACQ_TYPE
    return [
        _nav_entry_element("urn:zinglib:feed:all", "All Works", f"{origin}/opds/all", ATOM_ACQ_TYPE, updated),
        _nav_entry_element("urn:zinglib:feed:recent", "Recently Updated", f"{origin}/opds/recent", ATOM_ACQ_TYPE, updated),
        _nav_entry_element("urn:zinglib:feed:recently-read", "Recently Read", f"{origin}/opds/recently-read", ATOM_ACQ_TYPE, updated),
        _nav_entry_element("urn:zinglib:feed:favorites", "Favorites", f"{origin}/opds/favorites", ATOM_ACQ_TYPE, updated),
        _nav_entry_element("urn:zinglib:feed:categories", "Categories", f"{origin}/opds/categories", ATOM_NAV_TYPE, updated),
        _nav_entry_element("urn:zinglib:feed:tags", "Tags", f"{origin}/opds/tags", ATOM_NAV_TYPE, updated),
        _nav_entry_element("urn:zinglib:feed:folders", "Folders", f"{origin}/opds/folders", folders_type, updated),
    ]


async def _root_feed(request: Request, page: int, size: int) -> Response:
    origin = _base_origin(request)
    updated = _now_iso()
    nav = _root_nav_elements(request, updated)
    # OPDS 1.2 section 2.1: `start` references the OPDS Catalog Root
    # Resource itself. Both /opds and /opds/v1.2 share this builder, so
    # each root's start stays on its own origin /opds (same-origin,
    # navigation kind) while self / search links stay unchanged.
    start_el = ET.Element(f"{{{ATOM_NS}}}link", {"rel": "start", "href": f"{origin}/opds", "type": ATOM_NAV_TYPE})
    search_el = ET.Element(
        f"{{{ATOM_NS}}}link",
        {"rel": "search", "href": f"{origin}/opds/opensearch.xml", "type": OPENSEARCH_TYPE},
    )
    return await _paged_nav_feed(
        request,
        feed_id="urn:zinglib:feed:root",
        title="ZingLib",
        nav_elements=nav,
        page=page,
        size=size,
        extra_feed_links=[start_el, search_el],
    )


@router.get("/opds", summary="OPDS navigation root", include_in_schema=True)
async def opds_root(
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    return await _root_feed(request, page, size)


@router.get("/opds/v1.2", summary="OPDS navigation root (versioned alias)", include_in_schema=True)
async def opds_root_v12(
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    return await _root_feed(request, page, size)


# ---------------------------------------------------------------------------
# Acquisition feeds: all / recent / recently-read / favorites.
# ---------------------------------------------------------------------------


@router.get("/opds/all", summary="All works", responses={401: {"description": "Authentication required."}})
async def opds_all(
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    return await _mixed_feed_response(
        request,
        feed_id="urn:zinglib:feed:all",
        title="All Works",
        content_type=ATOM_ACQ_TYPE,
        where_sql=_NOT_MISSING,
        where_params=(),
        order_sql=_DATE_ADDED_DESC,
        page=page,
        size=size,
    )


@router.get("/opds/recent", summary="Recently updated works")
async def opds_recent(
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    return await _mixed_feed_response(
        request,
        feed_id="urn:zinglib:feed:recent",
        title="Recently Updated",
        content_type=ATOM_ACQ_TYPE,
        where_sql=_NOT_MISSING,
        where_params=(),
        order_sql=_LAST_ACTIVITY_DESC,
        page=page,
        size=size,
    )


@router.get("/opds/recently-read", summary="Recently read works")
async def opds_recently_read(
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    # The reading-history order: the newest read event per gallery wins.
    return await _mixed_feed_response(
        request,
        feed_id="urn:zinglib:feed:recently-read",
        title="Recently Read",
        content_type=ATOM_ACQ_TYPE,
        where_sql=_NOT_MISSING,
        where_params=(),
        order_sql="le.rt DESC, w.arcid ASC",
        from_sql=(
            "JOIN (SELECT arcid, max(read_time) AS rt FROM read_events GROUP BY arcid) le "
            "ON le.arcid = w.arcid"
        ),
        page=page,
        size=size,
    )


@router.get("/opds/favorites", summary="Favorite works")
async def opds_favorites(
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    return await _mixed_feed_response(
        request,
        feed_id="urn:zinglib:feed:favorites",
        title="Favorites",
        content_type=ATOM_ACQ_TYPE,
        where_sql=(
            f"{_NOT_MISSING} AND EXISTS (SELECT 1 FROM unnest(w.tags) fav(tag) "
            "WHERE lower(fav.tag) = 'favorited')"
        ),
        where_params=(),
        order_sql=_LAST_ACTIVITY_DESC,
        page=page,
        size=size,
    )


# ---------------------------------------------------------------------------
# Categories / tags browse.
# ---------------------------------------------------------------------------


@router.get("/opds/categories", summary="Category browse")
async def opds_categories(
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    rows = query_rows(
        "SELECT DISTINCT lower(t.tag) AS cat "
        "FROM works w, unnest(w.tags) t(tag) "
        f"WHERE {_NOT_MISSING} AND lower(t.tag) LIKE 'category:%%' "
        "ORDER BY cat"
    )
    origin = _base_origin(request)
    updated = _now_iso()
    nav: list[ET.Element] = []
    for row in rows:
        cat = str((row or {}).get("cat") or "").strip()
        if not cat:
            continue
        label = cat.split(":", 1)[1].strip() or cat
        href = f"{origin}/opds/categories/{urllib.parse.quote(label)}"
        nav.append(_nav_entry_element(f"urn:zinglib:cat:{_quote_id(label)}", label, href, ATOM_ACQ_TYPE, updated))
    return await _paged_nav_feed(
        request,
        feed_id="urn:zinglib:feed:categories",
        title="Categories",
        nav_elements=nav,
        page=page,
        size=size,
    )


@router.get("/opds/categories/{category:path}", summary="One category's works")
async def opds_category_feed(
    category: str,
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    # `{category:path}`: a category name may legitimately carry "/" (and XML
    # special characters -- the href quotes them), which a single-segment
    # route would split into extra segments and 404.
    tag_val = f"category:{str(category or '').strip()}"
    # The feed-level id must be a legal IRI (RFC 4287 section 4.2.6): encode
    # the dynamic part once; the SQL lookup keeps the original query value.
    feed_id = f"urn:zinglib:feed:category:{_quote_id(str(category or '').strip())}"
    return await _mixed_feed_response(
        request,
        feed_id=feed_id,
        title=f"Category: {category}",
        content_type=ATOM_ACQ_TYPE,
        where_sql=(
            f"{_NOT_MISSING} AND EXISTS (SELECT 1 FROM unnest(w.tags) t(tag) "
            "WHERE lower(t.tag) = lower(%s))"
        ),
        where_params=(tag_val,),
        order_sql=_DATE_ADDED_DESC,
        page=page,
        size=size,
    )


@router.get("/opds/tags", summary="Tag browse")
async def opds_tags(
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    rows = query_rows(
        "SELECT DISTINCT lower(t.tag) AS tag "
        "FROM works w, unnest(w.tags) t(tag) "
        f"WHERE {_NOT_MISSING} AND lower(t.tag) <> '' "
        "AND lower(t.tag) NOT LIKE 'category:%%' AND lower(t.tag) <> 'favorited' "
        "ORDER BY tag"
    )
    origin = _base_origin(request)
    updated = _now_iso()
    nav: list[ET.Element] = []
    for row in rows:
        tag = str((row or {}).get("tag") or "").strip()
        if not tag:
            continue
        href = f"{origin}/opds/tags/{urllib.parse.quote(tag)}"
        nav.append(_nav_entry_element(f"urn:zinglib:tag:{_quote_id(tag)}", tag, href, ATOM_ACQ_TYPE, updated))
    return await _paged_nav_feed(
        request,
        feed_id="urn:zinglib:feed:tags",
        title="Tags",
        nav_elements=nav,
        page=page,
        size=size,
    )


@router.get("/opds/tags/{tag:path}", summary="One tag's works")
async def opds_tag_feed(
    tag: str,
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    tag_val = str(tag or "").strip()
    return await _mixed_feed_response(
        request,
        feed_id=f"urn:zinglib:feed:tag:{_quote_id(tag_val)}",
        title=f"Tag: {tag}",
        content_type=ATOM_ACQ_TYPE,
        where_sql=(
            f"{_NOT_MISSING} AND EXISTS (SELECT 1 FROM unnest(w.tags) t(tag) "
            "WHERE lower(t.tag) = lower(%s))"
        ),
        where_params=(tag_val,),
        order_sql=_DATE_ADDED_DESC,
        page=page,
        size=size,
    )


# ---------------------------------------------------------------------------
# Folders browse (local library, sub-directory navigation).
# ---------------------------------------------------------------------------


def _folder_children(rel: str) -> list[tuple[str, bool]]:
    """Immediate children of `rel`: ``(name, is_subfolder)``.

    The file manager's classification (`local_lib.py::_folder_list_payload`):
    strip the parent prefix; a child whose remaining path is a SINGLE
    segment is a DIRECT gallery / archive -- a work of `rel`'s works feed,
    never a navigation entry. A child whose remaining path continues with
    '/' owns a deeper tree and is a sub-FOLDER -- a navigation entry.
    `rel` "" is the library root (its children are all sub-folders by
    definition: the query only matches nested local_dirs). The scanner's
    hidden prefixes (.staging / .zinglib_meta) stay invisible.
    """
    if not rel:
        rows = query_rows(
            "SELECT split_part(local_dir, '/', 1) AS child, local_dir AS rest "
            "FROM works "
            "WHERE source = 'local' AND COALESCE(local_dir, '') <> '' "
            "AND position('/' in local_dir) > 0"
        )
    else:
        rows = query_rows(
            "SELECT split_part(substring(local_dir from %s), '/', 1) AS child, "
            "substring(local_dir from %s) AS rest "
            "FROM works "
            "WHERE source = 'local' AND COALESCE(local_dir, '') <> '' "
            "AND substring(local_dir from 1 for %s) = %s "
            "AND substring(local_dir from %s for 1) = '/'",
            (len(rel) + 2, len(rel) + 2, len(rel), rel, len(rel) + 1),
        )
    grouped: dict[str, bool] = {}
    for row in rows:
        child = str((row or {}).get("child") or "").strip()
        rest = str((row or {}).get("rest") or "")
        if not child:
            continue
        # `rest` is the child's own path minus the parent prefix: longer than
        # the child name means the child's path continues -- it owns deeper
        # rows and is a sub-folder; equal means a single-segment gallery.
        grouped[child] = grouped.get(child, False) or len(rest) > len(child)
    skipped = {str(p).strip().strip("/").lower() for p in SCAN_SKIP_PREFIXES}
    return sorted(
        [(child, is_subfolder) for child, is_subfolder in grouped.items() if child.lower() not in skipped],
        key=lambda item: item[0].lower(),
    )


def _direct_gallery_sql(rel: str) -> tuple[str, tuple[Any, ...]]:
    """The works that live DIRECTLY in the folder `rel`.

    The file manager's "galleries in this folder" rule: the folder's own
    exact local_dir, plus children whose remaining path holds no further
    '/' (a sub-folder's galleries live one level deeper and belong to that
    sub-folder's feed). For the root (rel "") it is every local_dir with no
    '/' -- root-level folder galleries AND root-level .cbz/.zip archives --
    with the file manager's empty-local_dir exclusion.
    """
    if not rel:
        return (
            "w.source = 'local' AND COALESCE(w.local_dir, '') <> '' "
            "AND position('/' in w.local_dir) = 0",
            (),
        )
    return (
        "w.source = 'local' AND ("
        "w.local_dir = %s OR ("
        "substring(w.local_dir from 1 for %s) = %s "
        "AND substring(w.local_dir from %s for 1) = '/' "
        "AND position('/' in substring(w.local_dir from %s)) = 0"
        "))",
        (rel, len(rel), rel, len(rel) + 1, len(rel) + 2),
    )


def _works_feed_title(rel: str) -> str:
    return f"Works in {rel}" if rel else "Works at library root"


def _quote_id(value: str) -> str:
    """A dynamic id component as a stable, legal IRI reference (no bare
    spaces, no double-decoding traps: the id is never re-parsed)."""
    return urllib.parse.quote(str(value or ""), safe="")


def _folder_feed_payload(
    request: Request, rel: str, updated: str
) -> tuple[list[tuple[str, bool]], list[ET.Element], int]:
    """Build one folder's (sub-folder list, nav entries, direct-work count).

    The nav entries are the SUB-FOLDER navigation entries -- each one's
    `subsection` link type matches the TARGET feed's kind (a child that owns
    sub-folders serves navigation, a child that does not serves the
    acquisition feed of its direct works) -- plus, when the folder has
    direct works, one "works at this level" entry pointing at the folder's
    /opds/works feed. Single-segment children (galleries / archives) are
    never nav entries: they belong to the works stream, so every directory
    and gallery appears exactly once and the pagination totals count each
    item once. The two streams then paginate independently.
    """
    origin = _base_origin(request)
    children = _folder_children(rel)
    subfolder_children = [(child, is_sub) for child, is_sub in children if is_sub]
    where_sql, where_params = _direct_gallery_sql(rel)
    count_rows = query_rows(f"SELECT COUNT(*) AS n FROM works w WHERE {where_sql}", where_params)
    works_total = int((count_rows[0] or {}).get("n") or 0) if count_rows else 0

    nav: list[ET.Element] = []
    for child, _is_sub in subfolder_children:
        child_rel = f"{rel}/{child}" if rel else child
        href = f"{origin}/opds/folders/{urllib.parse.quote(child_rel)}"
        # Does the child own sub-folders of its own? That decides the child's
        # feed kind, and therefore this entry's link type.
        child_own_subfolders = any(
            is_sub for _grandchild, is_sub in _folder_children(child_rel)
        )
        link_type = ATOM_NAV_TYPE if child_own_subfolders else ATOM_ACQ_TYPE
        nav.append(
            _nav_entry_element(
                f"urn:zinglib:folder:{_quote_id(child_rel)}",
                child,
                href,
                link_type,
                updated,
            )
        )
    if works_total > 0:
        works_path = f"/opds/works/{urllib.parse.quote(rel)}" if rel else "/opds/works"
        works_id = f"urn:zinglib:feed:works:{_quote_id(rel)}" if rel else "urn:zinglib:feed:works"
        nav.append(
            _nav_entry_element(
                works_id,
                _works_feed_title(rel),
                f"{origin}{works_path}",
                ATOM_ACQ_TYPE,
                updated,
            )
        )
    return subfolder_children, nav, works_total


async def _works_feed_route(request: Request, rel: str, page: int, size: int) -> Response:
    """The acquisition feed of one folder's DIRECT works (paginated alone)."""
    where_sql, where_params = _direct_gallery_sql(rel)
    origin = _base_origin(request)
    start_el = ET.Element(
        f"{{{ATOM_NS}}}link",
        {"rel": "start", "href": f"{origin}/opds", "type": ATOM_NAV_TYPE},
    )
    return await _mixed_feed_response(
        request,
        feed_id=f"urn:zinglib:feed:works:{_quote_id(rel)}" if rel else "urn:zinglib:feed:works",
        title=_works_feed_title(rel),
        content_type=ATOM_ACQ_TYPE,
        where_sql=where_sql,
        where_params=where_params,
        order_sql=_FOLDER_ORDER,
        page=page,
        size=size,
        extra_feed_links=[start_el],
    )


@router.get("/opds/folders", summary="Folder browse (library root)")
async def opds_folders(
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    # OPDS 1.2 §2: a folder WITH sub-folders serves a navigation feed (the
    # sub-entries plus a "works at this level" entry); a folder WITHOUT
    # sub-folders serves the acquisition feed of its direct works. The root
    # is the file manager's root: root-level galleries stay reachable through
    # the works entry (and through /opds/all).
    updated = _now_iso()
    children, nav, _works_total = _folder_feed_payload(request, "", updated)
    if children:
        origin = _base_origin(request)
        start_el = ET.Element(
            f"{{{ATOM_NS}}}link",
            {"rel": "start", "href": f"{origin}/opds", "type": ATOM_NAV_TYPE},
        )
        return await _paged_nav_feed(
            request,
            feed_id="urn:zinglib:feed:folders",
            title="Folders",
            nav_elements=nav,
            page=page,
            size=size,
            extra_feed_links=[start_el],
        )
    where_sql, where_params = _direct_gallery_sql("")
    return await _mixed_feed_response(
        request,
        feed_id="urn:zinglib:feed:folders",
        title="Folders",
        content_type=ATOM_ACQ_TYPE,
        where_sql=where_sql,
        where_params=where_params,
        order_sql=_FOLDER_ORDER,
        page=page,
        size=size,
    )


@router.get("/opds/folders/{folder:path}", summary="One folder's sub-folders and works")
async def opds_folder_feed(
    folder: str,
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    rel = str(folder or "").strip().strip("/").replace("\\", "/")
    updated = _now_iso()
    children, nav, _works_total = _folder_feed_payload(request, rel, updated)
    title = f"Folder: {rel}" if rel else "Folders"
    # Every feed-level dynamic id goes through the same IRI encoder once.
    folder_feed_id = f"urn:zinglib:feed:folder:{_quote_id(rel)}" if rel else "urn:zinglib:feed:folders"
    if children:
        origin = _base_origin(request)
        start_el = ET.Element(
            f"{{{ATOM_NS}}}link",
            {"rel": "start", "href": f"{origin}/opds", "type": ATOM_NAV_TYPE},
        )
        return await _paged_nav_feed(
            request,
            feed_id=folder_feed_id,
            title=title,
            nav_elements=nav,
            page=page,
            size=size,
            extra_feed_links=[start_el],
        )
    where_sql, where_params = _direct_gallery_sql(rel)
    return await _mixed_feed_response(
        request,
        feed_id=folder_feed_id,
        title=title,
        content_type=ATOM_ACQ_TYPE,
        where_sql=where_sql,
        where_params=where_params,
        order_sql=_FOLDER_ORDER,
        page=page,
        size=size,
    )


@router.get("/opds/works", summary="Direct works at the library root")
async def opds_works(
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    return await _works_feed_route(request, "", page, size)


@router.get("/opds/works/{folder:path}", summary="Direct works of one folder")
async def opds_works_folder(
    folder: str,
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    rel = str(folder or "").strip().strip("/").replace("\\", "/")
    return await _works_feed_route(request, rel, page, size)


# ---------------------------------------------------------------------------
# OpenSearch + search.
# ---------------------------------------------------------------------------


@router.get("/opds/opensearch.xml", summary="OpenSearch description", response_class=Response)
async def opds_opensearch(request: Request) -> Response:
    origin = _base_origin(request)
    el = ET.Element(f"{{{OPENSEARCH_NS}}}OpenSearchDescription")
    ET.SubElement(el, f"{{{OPENSEARCH_NS}}}ShortName").text = "ZingLib"
    ET.SubElement(el, f"{{{OPENSEARCH_NS}}}Description").text = (
        "Search the ZingLib library by title or tag."
    )
    ET.SubElement(
        el,
        f"{{{OPENSEARCH_NS}}}Url",
        {
            "type": OPENSEARCH_ACQ_TYPE,
            "template": f"{origin}/opds/search?q={{searchTerms}}",
        },
    )
    ET.SubElement(el, f"{{{OPENSEARCH_NS}}}Query", {"role": "example", "searchTerms": "gallery"})
    return _xml_response(el, OPENSEARCH_TYPE)


@router.get("/opds/search", summary="Search by title or tag")
async def opds_search(
    request: Request,
    q: str = Query(default=""),
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    needle = f"%{str(q or '').strip()}%"
    return await _mixed_feed_response(
        request,
        feed_id="urn:zinglib:feed:search",
        title=f"Search: {q}" if str(q or "").strip() else "Search",
        content_type=ATOM_ACQ_TYPE,
        where_sql=(
            f"{_NOT_MISSING} AND (w.title ILIKE %s "
            "OR EXISTS (SELECT 1 FROM unnest(w.tags) st(tag) WHERE st.tag ILIKE %s))"
        ),
        where_params=(needle, needle),
        order_sql=_DATE_ADDED_DESC,
        page=page,
        size=size,
    )


# ---------------------------------------------------------------------------
# Book media: PSE pages, covers, downloads.
# ---------------------------------------------------------------------------


def _pse_cache_digest(source: Any) -> str:
    """Source-metadata key for one page's JPEG derivative (no content hash:
    a hit costs one stat-free file read and never touches the source image).

    The reader's derivative epoch is part of the key: an archive member
    rewritten in place keeps its mtime/size, and only the explicit epoch
    invalidation covers that -- without the epoch here the OPDS JPEG cache
    would keep serving the previous generation's page bytes.
    """
    payload = (
        f"{source.arcid}|{source.page_path}|{source.mtime_ns}|{source.size}"
        f"|{_reader_derivative_epoch(source.arcid)}|psev1|jpeg{PSE_JPEG_QUALITY}"
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:40]


def _prune_pse_cache() -> None:
    """Bound the PSE derivative directory by file count (oldest access first)."""
    try:
        files = [p for p in _PSE_CACHE_ROOT.rglob("*.jpg") if p.is_file()]
    except OSError:
        return
    if len(files) <= _PSE_CACHE_MAX_FILES:
        return

    def _atime(p: Path) -> int:
        try:
            return int(p.stat().st_atime_ns)
        except OSError:
            return 0

    files.sort(key=_atime)
    for stale in files[: len(files) - _PSE_CACHE_MAX_FILES]:
        try:
            stale.unlink()
        except OSError:
            pass


def _pse_jpeg_sync(arcid: str, page_path: str, local_dir_hint: str) -> tuple[bytes, int]:
    """One PSE page as image/jpeg -- the type every PSE link advertises.

    A JPEG source passes through untouched (already the right type); every
    other format converts once into a metadata-keyed derivative cache, so
    the conversion cost is paid once per gallery revision. All of it (DB
    lookup, stat, zip/file read, PIL encode, cache write) runs in the
    caller's ``asyncio.to_thread`` -- the event loop never blocks.
    """
    src, _src_kind = _locate_reader_page_source_sync(arcid, page_path, local_dir_hint)
    if src is None:
        raise HTTPException(status_code=404, detail="reader page missing")
    ctype = str(src.ctype or "").strip().lower()
    if ctype == "image/jpeg":
        data, _ = _read_reader_page_bytes_sync(src)
        return data, int(src.mtime_ns or 0)

    cache_path = _PSE_CACHE_ROOT / _arcid_bucket(arcid) / f"{_pse_cache_digest(src)}.jpg"
    try:
        if cache_path.is_file():
            stat = cache_path.stat()
            return cache_path.read_bytes(), int(stat.st_mtime_ns)
    except OSError:
        pass

    data, _ = _read_reader_page_bytes_sync(src)
    with Image.open(io.BytesIO(data)) as img:
        frame = img.convert("RGB")
        bio = io.BytesIO()
        frame.save(bio, format="JPEG", quality=PSE_JPEG_QUALITY, optimize=False)
        rendered = bio.getvalue()

    cache_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = cache_path.with_name(f"{cache_path.name}.{secrets.token_hex(4)}.tmp")
    try:
        tmp_path.write_bytes(rendered)
        os.replace(tmp_path, cache_path)
    except OSError:
        logger.debug("opds pse derivative cache write failed", exc_info=True)
        try:
            tmp_path.unlink()
        except OSError:
            pass
        return rendered, int(src.mtime_ns or 0)

    global _pse_write_counter
    _pse_write_counter += 1
    if _pse_write_counter % _PSE_PRUNE_EVERY_WRITES == 0:
        _prune_pse_cache()
    try:
        return cache_path.read_bytes(), int(cache_path.stat().st_mtime_ns)
    except OSError:
        return rendered, int(src.mtime_ns or 0)


@router.get("/opds/books/{arcid:path}/page/{page_number}", summary="OPDS-PSE one page", response_class=Response)
async def opds_pse_page(arcid: str, page_number: int, request: Request) -> Response:
    safe_arcid = str(arcid or "").strip().strip("/")
    if not safe_arcid:
        raise HTTPException(status_code=400, detail="arcid required")
    entry = await _reader_manifest_entry(safe_arcid)
    pages = entry.get("pages") if isinstance(entry.get("pages"), list) else []
    total = len(pages)
    # OPDS-PSE 1.0 numbers pages from 0 to N-1 -- a spec client asking for
    # page 0 must get the FIRST page, and page N is one past the end.
    if int(page_number) < 0 or int(page_number) >= total:
        raise HTTPException(status_code=404, detail="page out of range")
    page_path = str(pages[int(page_number)] or "").strip()
    if not page_path:
        raise HTTPException(status_code=404, detail="page path missing")
    data, mtime_ns = await asyncio.to_thread(
        _pse_jpeg_sync, safe_arcid, page_path, str(entry.get("local_dir") or "")
    )
    return conditional_cache_response(
        request,
        content=data,
        media_type="image/jpeg",
        mtime_ns=mtime_ns,
        cache_control=READER_REVALIDATE_CACHE_CONTROL,
        extra_headers={"X-Opds-Route": "pse-page"},
    )


def _build_cover_sync(local_dir: str, cache_file: Path, preset: str) -> bytes:
    """Locate the cover source, decode and encode -- all blocking I/O."""
    src = first_local_gallery_image(local_dir)
    if src is None or not src.exists() or not src.is_file():
        return b""
    if src.suffix.lower() in {".zip", ".cbz"}:
        pages = list_local_gallery_pages(local_dir)
        if not pages:
            return b""
        with zipfile.ZipFile(src, "r") as zf:
            img_bytes = zf.read(pages[0])
        return _build_thumb_cache(img_bytes, cache_file, preset)
    return _build_thumb_cache(src, cache_file, preset)


async def _serve_cover(arcid: str, preset: str, request: Request) -> Response:
    safe_arcid = str(arcid or "").strip().strip("/")
    if not safe_arcid:
        raise HTTPException(status_code=400, detail="arcid required")
    cache_file = _work_thumb_cache_file(safe_arcid, preset)

    def _hit() -> Response | None:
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
            cache_control=THUMB_CACHE_CONTROL,
            extra_headers={"X-Thumb-Cache": "HIT", "X-Opds-Route": "cover"},
        )

    hit = await asyncio.to_thread(_hit)
    if hit is not None:
        return hit

    source_kind, local_dir = await asyncio.to_thread(get_work_source_local_dir, safe_arcid)
    if not local_dir:
        raise HTTPException(status_code=404, detail="work thumbnail missing")
    try:
        data = await asyncio.to_thread(_build_cover_sync, local_dir, cache_file, preset)
    except UnidentifiedImageError:
        raise HTTPException(status_code=422, detail="unsupported local image")
    except (OSError, zipfile.BadZipFile):
        raise HTTPException(status_code=404, detail="work thumbnail missing")
    if not data:
        raise HTTPException(status_code=404, detail="work thumbnail missing")
    try:
        mtime_ns = int(cache_file.stat().st_mtime_ns)
    except OSError:
        mtime_ns = 0
    return conditional_cache_response(
        request,
        content=data,
        media_type="image/webp",
        mtime_ns=mtime_ns,
        cache_control=THUMB_CACHE_CONTROL,
        extra_headers={"X-Thumb-Cache": "MISS", "X-Opds-Route": "cover"},
    )


@router.get("/opds/books/{arcid:path}/cover", summary="Gallery cover", response_class=Response)
async def opds_cover(arcid: str, request: Request) -> Response:
    # `image` is the full cover: the high preset (900px), the same cache the
    # web UI's bigger covers share. OPDS 1.2 suggests GIF/JPEG/PNG for cover
    # resources; the shared thumbnail service renders WebP, which every
    # current client family (Tachiyomi / Mihon / Panels / modern Moon+ /
    # KyBook) accepts -- the compatibility boundary is documented in API.md.
    return await _serve_cover(arcid, "high", request)


@router.get("/opds/books/{arcid:path}/thumbnail", summary="Gallery cover thumbnail", response_class=Response)
async def opds_cover_thumbnail(arcid: str, request: Request) -> Response:
    return await _serve_cover(arcid, "low", request)


def _download_filename(title: str, arcid: str) -> str:
    name = re.sub(r'[\\/:*?"<>|\r\n\t]+', " ", str(title or "")).strip()
    name = re.sub(r"\s+", " ", name)
    name = name[:80].strip(" .")
    if not name:
        name = str(arcid or "gallery")
    return f"{name}.cbz"


def _content_disposition(filename: str) -> str:
    ascii_name = filename.encode("ascii", "ignore").decode("ascii").strip() or "download.cbz"
    quoted = urllib.parse.quote(filename)
    return f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{quoted}'


def _iter_file(path: Path) -> Any:
    """Chunked file iterator -- the archive never enters memory whole."""
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(DOWNLOAD_CHUNK_BYTES)
            if not chunk:
                break
            yield chunk


def _iter_file_then_remove(path: Path) -> Any:
    """Same, but the temp file is removed when the stream ends or dies."""
    try:
        with path.open("rb") as fh:
            while True:
                chunk = fh.read(DOWNLOAD_CHUNK_BYTES)
                if not chunk:
                    break
                yield chunk
    finally:
        try:
            path.unlink()
        except OSError:
            pass


def _build_cbz_sync(base: Path, pages: list[str], tmp_path: Path) -> None:
    """Pack one folder gallery into a temp .cbz, one page at a time.

    `ZipFile.write` copies each member in chunks, so peak memory stays at one
    page's worth of buffering no matter how large the book is -- the OOM the
    task text forbids is a whole-book-bytes approach, not this one. STORED
    (no deflate): comic pages are already compressed images, and recompressing
    them only buys a few percent at a large CPU cost.
    """
    with zipfile.ZipFile(tmp_path, "w", zipfile.ZIP_STORED) as zf:
        for rel in pages:
            zf.write(base / rel, arcname=rel)


@router.get("/opds/books/{arcid:path}/download", summary="Download as .cbz", response_class=Response)
async def opds_download(arcid: str) -> Response:
    safe_arcid = str(arcid or "").strip().strip("/")
    if not safe_arcid:
        raise HTTPException(status_code=400, detail="arcid required")
    source_kind, local_dir = await asyncio.to_thread(get_work_source_local_dir, safe_arcid)
    if not local_dir:
        raise HTTPException(status_code=404, detail="download source missing")
    try:
        base = _safe_join_local_dir(local_dir)
    except ValueError:
        raise HTTPException(status_code=404, detail="download source missing")
    if not base.exists():
        raise HTTPException(status_code=404, detail="download source missing")

    title_rows = query_rows("SELECT title FROM works WHERE arcid = %s LIMIT 1", (safe_arcid,))
    title = str((title_rows[0] if title_rows else {}).get("title") or "")
    headers = {"Content-Disposition": _content_disposition(_download_filename(title, safe_arcid))}

    if base.is_file() and base.suffix.lower() in {".zip", ".cbz"}:
        # The archive itself IS the .cbz: stream the original bytes.
        return StreamingResponse(_iter_file(base), media_type=CBZ_TYPE, headers=headers)

    if base.is_dir():
        pages = await asyncio.to_thread(list_local_gallery_pages, local_dir)
        if not pages:
            raise HTTPException(status_code=404, detail="gallery has no pages")
        fd, tmp_name = tempfile.mkstemp(suffix=".cbz", prefix="opds-download-")
        os.close(fd)
        tmp_path = Path(tmp_name)
        try:
            await asyncio.to_thread(_build_cbz_sync, base, pages, tmp_path)
        except Exception:
            tmp_path.unlink(missing_ok=True)
            raise
        return StreamingResponse(_iter_file_then_remove(tmp_path), media_type=CBZ_TYPE, headers=headers)

    raise HTTPException(status_code=404, detail="download source missing")