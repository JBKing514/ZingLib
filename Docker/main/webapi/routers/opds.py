"""OPDS 1.2 catalog, OPDS-PSE page streaming and OpenSearch (ZING-10).

A read-only catalog surface for third-party reading clients (Tachiyomi /
Mihon, Panels, KyBook, Moon+ Reader):

* **Atom 1.0 / OPDS 1.2 feeds** for navigation (root, categories, tags,
  folders) and acquisition (all / recent / recently-read / favorites /
  per-category / per-tag / per-folder / search), every one paginated with
  the standard ``self`` / ``first`` / ``previous`` / ``next`` links.
* **OPDS-PSE 1.0** page streaming: every work entry carries a
  ``rel="http://vaemendis.net/opds-pse/stream"`` link template with an
  accurate ``pse:count``, served page by page through the reader's async
  pipeline and its ETag / Cache-Control conditional caching.
* **Covers and downloads**: ``opds-spec`` image / image/thumbnail links ride
  the shared cover thumbnail service and cache, and the acquisition link
  streams ``.cbz`` / ``.zip`` archives chunk by chunk -- a folder gallery is
  packed into a temp ``.cbz`` one page at a time, so memory stays bounded
  regardless of the book's size.
* **OpenSearch**: ``/opds/opensearch.xml`` plus the root's ``rel="search"``
  link, so clients can search the library in-app.

Authentication, the ``OPDS_ENABLED`` switch and the read-only method gate
live in ``core/middleware.py`` (the /opds branch of ``auth_guard``); this
module only serves what the guard let through. All XML is built with
``xml.etree.ElementTree`` -- escaping of ``<>&"'`` in titles and tags is the
parser's job, never a string-concatenation one.
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
import tempfile
import urllib.parse
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from PIL import UnidentifiedImageError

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
    _load_reader_page_image,
    _normalize_reader_quality_mode,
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
PSE_STREAM_TYPE = "application/atom+xml;profile=opds-pse-entry;kind=navigation"
CBZ_TYPE = "application/vnd.comicbook+zip"

# Pagination bounds for every feed.
DEFAULT_FEED_SIZE = 20
MAX_FEED_SIZE = 100

# Download streaming chunk: big enough to keep syscalls rare, small enough
# that a client disconnect frees the memory immediately.
DOWNLOAD_CHUNK_BYTES = 256 * 1024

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
    # Prefixes come from the module-level `ET.register_namespace` calls: this
    # build's `ET.Element` takes no per-element nsmap (it would land in the
    # attrib dict), so the registry is the one source of the short prefixes.
    feed = ET.Element(f"{{{ATOM_NS}}}feed")
    ET.SubElement(feed, f"{{{ATOM_NS}}}id").text = feed_id
    ET.SubElement(feed, f"{{{ATOM_NS}}}title").text = title
    ET.SubElement(feed, f"{{{ATOM_NS}}}updated").text = updated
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


def _nav_entry(feed: ET.Element, entry_id: str, title: str, href: str, link_type: str, updated: str) -> None:
    """One navigation entry: an id/title/updated plus a `subsection` link.

    `rel="subsection"` is the OPDS navigation rel every catalog client
    (Tachiyomi / Mihon included) follows to descend into a sub-feed.
    """
    entry = ET.SubElement(feed, f"{{{ATOM_NS}}}entry")
    ET.SubElement(entry, f"{{{ATOM_NS}}}id").text = entry_id
    ET.SubElement(entry, f"{{{ATOM_NS}}}title").text = title
    ET.SubElement(entry, f"{{{ATOM_NS}}}updated").text = updated
    _add_link(entry, "subsection", href, link_type)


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


def _add_pagination_links(
    feed: ET.Element,
    request: Request,
    path: str,
    extra_params: dict[str, Any],
    page: int,
    size: int,
    has_more: bool,
    content_type: str,
) -> None:
    """self / first / previous / next, each preserving the feed's other params.

    `next` is emitted only when another page exists -- a client that follows
    it blindly must not land on an empty repeat of the last page.
    """
    def _url_for(target_page: int) -> str:
        params = {**extra_params, "page": target_page, "size": size}
        clean = {k: v for k, v in params.items() if v not in (None, "")}
        return _base_origin(request) + path + "?" + urllib.parse.urlencode(clean)

    _add_link(feed, "self", _url_for(page), content_type)
    _add_link(feed, "first", _url_for(1), content_type)
    if page > 1:
        _add_link(feed, "previous", _url_for(page - 1), content_type)
    if has_more:
        _add_link(feed, "next", _url_for(page + 1), content_type)


# ---------------------------------------------------------------------------
# Work rows -> entries.
# ---------------------------------------------------------------------------

_WORK_COLS = (
    "w.arcid, w.title, w.tags, w.eh_posted, w.date_added, w.lastreadtime, "
    "w.local_dir, w.source, w.raw"
)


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

    for tag in row.get("tags") or []:
        tag_s = str(tag or "").strip()
        if not tag_s or tag_s.lower() == "favorited":
            continue
        ET.SubElement(entry, f"{{{ATOM_NS}}}category", {"term": tag_s})

    if not local_dir:
        # A row without local files has nothing to stream, cover or download;
        # emitting links that all 404 would only confuse the clients.
        return

    book_url = _link_href(request, f"/opds/books/{urllib.parse.quote(arcid)}")
    _add_link(entry, "http://opds-spec.org/image", f"{book_url}/cover", "image/webp")
    _add_link(entry, "http://opds-spec.org/image/thumbnail", f"{book_url}/thumbnail", "image/webp")
    _add_link(entry, "http://opds-spec.org/acquisition", f"{book_url}/download", CBZ_TYPE)

    count = await _pse_page_count(arcid, row)
    if count > 0:
        # The `{pageNumber}` placeholder is the PSE spec's own: clients
        # substitute it per page, which is what keeps one entry one link.
        _add_link(
            entry,
            PSE_STREAM_REL,
            f"{book_url}/page/{{pageNumber}}",
            PSE_STREAM_TYPE,
            extra={f"{{{PSE_NS}}}count": str(count)},
        )


async def _acquisition_feed(
    request: Request,
    *,
    feed_id: str,
    title: str,
    where_sql: str,
    where_params: tuple[Any, ...],
    order_sql: str,
    page: int,
    size: int,
    extra_params: dict[str, Any] | None = None,
    path: str = "",
    nav_entries: list[tuple[str, str, str]] | None = None,
) -> Response:
    """One paginated acquisition feed: SQL rows -> Atom entries.

    `nav_entries` (id, title, href) are prepended as subsection entries --
    folder feeds use them for sub-directory navigation, which is why a
    folder feed carries both navigation and acquisition content.
    """
    page_n, size_n = _page_size(page, size)
    offset = (page_n - 1) * size_n
    sql = (
        f"SELECT {_WORK_COLS} FROM works w "
        f"WHERE {where_sql} "
        f"ORDER BY {order_sql} "
        "OFFSET %s LIMIT %s"
    )
    rows = query_rows(sql, tuple([*where_params, offset, size_n + 1]))
    has_more = len(rows) > size_n
    rows = rows[:size_n]

    origin = _base_origin(request)
    updated = _now_iso()
    feed = _feed_element(feed_id, title, updated)
    _add_pagination_links(
        feed, request, path or f"/opds", extra_params or {}, page_n, size_n, has_more, ATOM_ACQ_TYPE
    )
    for entry_id, entry_title, href in nav_entries or []:
        _nav_entry(feed, entry_id, entry_title, href, ATOM_ACQ_TYPE, updated)
    for row in rows:
        await _work_entry(feed, row, request)
    return _xml_response(feed, ATOM_ACQ_TYPE)


# ---------------------------------------------------------------------------
# Navigation root.
# ---------------------------------------------------------------------------


async def _root_feed(request: Request) -> Response:
    origin = _base_origin(request)
    updated = _now_iso()
    feed = _feed_element("urn:zinglib:feed:root", "ZingLib", updated)
    _add_link(feed, "self", f"{origin}/opds", ATOM_NAV_TYPE)
    _add_link(feed, "start", f"{origin}/opds/all", ATOM_ACQ_TYPE)
    _nav_entry(feed, "urn:zinglib:feed:all", "All Works", f"{origin}/opds/all", ATOM_ACQ_TYPE, updated)
    _nav_entry(feed, "urn:zinglib:feed:recent", "Recently Updated", f"{origin}/opds/recent", ATOM_ACQ_TYPE, updated)
    _nav_entry(feed, "urn:zinglib:feed:recently-read", "Recently Read", f"{origin}/opds/recently-read", ATOM_ACQ_TYPE, updated)
    _nav_entry(feed, "urn:zinglib:feed:favorites", "Favorites", f"{origin}/opds/favorites", ATOM_ACQ_TYPE, updated)
    _nav_entry(feed, "urn:zinglib:feed:categories", "Categories", f"{origin}/opds/categories", ATOM_NAV_TYPE, updated)
    _nav_entry(feed, "urn:zinglib:feed:tags", "Tags", f"{origin}/opds/tags", ATOM_NAV_TYPE, updated)
    _nav_entry(feed, "urn:zinglib:feed:folders", "Folders", f"{origin}/opds/folders", ATOM_NAV_TYPE, updated)
    # The OpenSearch description the clients read to build their search box.
    _add_link(feed, "search", f"{origin}/opds/opensearch.xml", OPENSEARCH_TYPE)
    return _xml_response(feed, ATOM_NAV_TYPE)


@router.get("/opds", summary="OPDS navigation root", include_in_schema=True)
async def opds_root(request: Request) -> Response:
    return await _root_feed(request)


@router.get("/opds/v1.2", summary="OPDS navigation root (versioned alias)", include_in_schema=True)
async def opds_root_v12(request: Request) -> Response:
    return await _root_feed(request)


# ---------------------------------------------------------------------------
# Acquisition feeds: all / recent / recently-read / favorites.
# ---------------------------------------------------------------------------

_NOT_MISSING = "COALESCE(w.source, 'lrr') <> 'missing'"
_DATE_ADDED_DESC = "COALESCE(w.date_added, 0) DESC, w.arcid ASC"
_LAST_ACTIVITY_DESC = "COALESCE(w.lastreadtime, w.date_added, w.eh_posted, 0) DESC, w.arcid ASC"


@router.get("/opds/all", summary="All works", responses={401: {"description": "Authentication required."}})
async def opds_all(
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    return await _acquisition_feed(
        request,
        feed_id="urn:zinglib:feed:all",
        title="All Works",
        where_sql=_NOT_MISSING,
        where_params=(),
        order_sql=_DATE_ADDED_DESC,
        page=page,
        size=size,
        path="/opds/all",
    )


@router.get("/opds/recent", summary="Recently updated works")
async def opds_recent(
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    return await _acquisition_feed(
        request,
        feed_id="urn:zinglib:feed:recent",
        title="Recently Updated",
        where_sql=_NOT_MISSING,
        where_params=(),
        order_sql=_LAST_ACTIVITY_DESC,
        page=page,
        size=size,
        path="/opds/recent",
    )


@router.get("/opds/recently-read", summary="Recently read works")
async def opds_recently_read(
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    # The reading-history order: the newest read event per gallery wins.
    join_sql = (
        "JOIN (SELECT arcid, max(read_time) AS rt FROM read_events GROUP BY arcid) le "
        "ON le.arcid = w.arcid"
    )
    sql = f"SELECT {_WORK_COLS} FROM works w {join_sql} WHERE {_NOT_MISSING}"
    page_n, size_n = _page_size(page, size)
    offset = (page_n - 1) * size_n
    rows = query_rows(
        sql + " ORDER BY le.rt DESC, w.arcid ASC OFFSET %s LIMIT %s",
        (offset, size_n + 1),
    )
    has_more = len(rows) > size_n
    rows = rows[:size_n]
    updated = _now_iso()
    feed = _feed_element("urn:zinglib:feed:recently-read", "Recently Read", updated)
    _add_pagination_links(feed, request, "/opds/recently-read", {}, page_n, size_n, has_more, ATOM_ACQ_TYPE)
    for row in rows:
        await _work_entry(feed, row, request)
    return _xml_response(feed, ATOM_ACQ_TYPE)


@router.get("/opds/favorites", summary="Favorite works")
async def opds_favorites(
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    return await _acquisition_feed(
        request,
        feed_id="urn:zinglib:feed:favorites",
        title="Favorites",
        where_sql=(
            f"{_NOT_MISSING} AND EXISTS (SELECT 1 FROM unnest(w.tags) fav(tag) "
            "WHERE lower(fav.tag) = 'favorited')"
        ),
        where_params=(),
        order_sql=_LAST_ACTIVITY_DESC,
        page=page,
        size=size,
        path="/opds/favorites",
    )


# ---------------------------------------------------------------------------
# Categories / tags browse.
# ---------------------------------------------------------------------------


@router.get("/opds/categories", summary="Category browse")
async def opds_categories(request: Request) -> Response:
    rows = query_rows(
        "SELECT DISTINCT lower(t.tag) AS cat "
        "FROM works w, unnest(w.tags) t(tag) "
        f"WHERE {_NOT_MISSING} AND lower(t.tag) LIKE 'category:%%' "
        "ORDER BY cat"
    )
    origin = _base_origin(request)
    updated = _now_iso()
    feed = _feed_element("urn:zinglib:feed:categories", "Categories", updated)
    _add_link(feed, "self", f"{origin}/opds/categories", ATOM_NAV_TYPE)
    for row in rows:
        cat = str((row or {}).get("cat") or "").strip()
        if not cat:
            continue
        label = cat.split(":", 1)[1].strip() or cat
        href = f"{origin}/opds/categories/{urllib.parse.quote(label)}"
        _nav_entry(feed, f"urn:zinglib:cat:{label}", label, href, ATOM_ACQ_TYPE, updated)
    return _xml_response(feed, ATOM_NAV_TYPE)


@router.get("/opds/categories/{category}", summary="One category's works")
async def opds_category_feed(
    category: str,
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    tag_val = f"category:{str(category or '').strip()}"
    return await _acquisition_feed(
        request,
        feed_id=f"urn:zinglib:feed:category:{tag_val}",
        title=f"Category: {category}",
        where_sql=(
            f"{_NOT_MISSING} AND EXISTS (SELECT 1 FROM unnest(w.tags) t(tag) "
            "WHERE lower(t.tag) = lower(%s))"
        ),
        where_params=(tag_val,),
        order_sql=_DATE_ADDED_DESC,
        page=page,
        size=size,
        extra_params=None,
        path=f"/opds/categories/{urllib.parse.quote(str(category or '').strip())}",
    )


@router.get("/opds/tags", summary="Tag browse")
async def opds_tags(request: Request) -> Response:
    rows = query_rows(
        "SELECT DISTINCT lower(t.tag) AS tag "
        "FROM works w, unnest(w.tags) t(tag) "
        f"WHERE {_NOT_MISSING} AND lower(t.tag) <> '' "
        "AND lower(t.tag) NOT LIKE 'category:%%' AND lower(t.tag) <> 'favorited' "
        "ORDER BY tag"
    )
    origin = _base_origin(request)
    updated = _now_iso()
    feed = _feed_element("urn:zinglib:feed:tags", "Tags", updated)
    _add_link(feed, "self", f"{origin}/opds/tags", ATOM_NAV_TYPE)
    for row in rows:
        tag = str((row or {}).get("tag") or "").strip()
        if not tag:
            continue
        href = f"{origin}/opds/tags/{urllib.parse.quote(tag)}"
        _nav_entry(feed, f"urn:zinglib:tag:{tag}", tag, href, ATOM_ACQ_TYPE, updated)
    return _xml_response(feed, ATOM_NAV_TYPE)


@router.get("/opds/tags/{tag}", summary="One tag's works")
async def opds_tag_feed(
    tag: str,
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    tag_val = str(tag or "").strip()
    return await _acquisition_feed(
        request,
        feed_id=f"urn:zinglib:feed:tag:{tag_val}",
        title=f"Tag: {tag}",
        where_sql=(
            f"{_NOT_MISSING} AND EXISTS (SELECT 1 FROM unnest(w.tags) t(tag) "
            "WHERE lower(t.tag) = lower(%s))"
        ),
        where_params=(tag_val,),
        order_sql=_DATE_ADDED_DESC,
        page=page,
        size=size,
        extra_params=None,
        path=f"/opds/tags/{urllib.parse.quote(tag_val)}",
    )


# ---------------------------------------------------------------------------
# Folders browse (local library, sub-directory navigation).
# ---------------------------------------------------------------------------


def _folder_child_rows(rel: str) -> list[dict[str, Any]]:
    """Direct sub-folder names under one relative folder path, with counts.

    Mirrors the file manager's rule set: only `local` rows with a local_dir
    count, and the scanner's hidden prefixes (.staging / .zinglib_meta) stay
    invisible. `rel` "" is the library root.
    """
    # NB: the child expression is computed in a subquery and grouped on the
    # resulting column. Grouping on the expression itself does not survive the
    # driver's parameter positions (two `%s` slots of "the same" expression are
    # not textually equal to PostgreSQL), and an output alias is invisible to
    # ORDER BY expression matching.
    if not rel:
        rows = query_rows(
            "SELECT child, COUNT(*)::bigint AS n FROM ("
            "SELECT split_part(local_dir, '/', 1) AS child "
            "FROM works "
            "WHERE source = 'local' AND COALESCE(local_dir, '') <> '' "
            "AND position('/' in local_dir) > 0"
            ") sub GROUP BY child ORDER BY lower(child)"
        )
    else:
        rows = query_rows(
            "SELECT child, COUNT(*)::bigint AS n FROM ("
            "SELECT split_part(substring(local_dir from %s), '/', 1) AS child "
            "FROM works "
            "WHERE source = 'local' AND COALESCE(local_dir, '') <> '' "
            "AND substring(local_dir from 1 for %s) = %s "
            "AND substring(local_dir from %s for 1) = '/'"
            ") sub GROUP BY child ORDER BY lower(child)",
            (len(rel) + 2, len(rel), rel, len(rel) + 1),
        )
    skipped = {str(p).strip().strip("/").lower() for p in SCAN_SKIP_PREFIXES}
    return [r for r in rows if str((r or {}).get("child") or "").strip().lower() not in skipped]


@router.get("/opds/folders", summary="Folder browse (library root)")
async def opds_folders(request: Request) -> Response:
    origin = _base_origin(request)
    updated = _now_iso()
    feed = _feed_element("urn:zinglib:feed:folders", "Folders", updated)
    _add_link(feed, "self", f"{origin}/opds/folders", ATOM_NAV_TYPE)
    for row in _folder_child_rows(""):
        child = str((row or {}).get("child") or "").strip()
        if not child:
            continue
        href = f"{origin}/opds/folders/{urllib.parse.quote(child)}"
        _nav_entry(feed, f"urn:zinglib:folder:{child}", child, href, ATOM_ACQ_TYPE, updated)
    return _xml_response(feed, ATOM_NAV_TYPE)


@router.get("/opds/folders/{folder:path}", summary="One folder's sub-folders and galleries")
async def opds_folder_feed(
    folder: str,
    request: Request,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=DEFAULT_FEED_SIZE, ge=1, le=MAX_FEED_SIZE),
) -> Response:
    rel = str(folder or "").strip().strip("/").replace("\\", "/")
    origin = _base_origin(request)
    updated = _now_iso()
    nav_entries: list[tuple[str, str, str]] = []
    for row in _folder_child_rows(rel):
        child = str((row or {}).get("child") or "").strip()
        if not child:
            continue
        child_rel = f"{rel}/{child}" if rel else child
        href = f"{origin}/opds/folders/{urllib.parse.quote(child_rel)}"
        nav_entries.append((f"urn:zinglib:folder:{child_rel}", child, href))
    title = f"Folder: {rel}" if rel else "Folders"
    # Pagination links must point at THIS folder's concrete path (the route
    # is `{folder:path}`), not at a query-parameter reconstruction.
    folder_path = f"/opds/folders/{urllib.parse.quote(rel)}" if rel else "/opds/folders"
    return await _acquisition_feed(
        request,
        feed_id=f"urn:zinglib:feed:folder:{rel}" if rel else "urn:zinglib:feed:folders",
        title=title,
        where_sql="w.source = 'local' AND w.local_dir = %s",
        where_params=(rel,),
        order_sql="lower(COALESCE(NULLIF(btrim(w.title), ''), w.arcid)), w.arcid ASC",
        page=page,
        size=size,
        extra_params=None,
        path=folder_path,
        nav_entries=nav_entries,
    )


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
    return await _acquisition_feed(
        request,
        feed_id="urn:zinglib:feed:search",
        title=f"Search: {q}" if str(q or "").strip() else "Search",
        where_sql=(
            f"{_NOT_MISSING} AND (w.title ILIKE %s "
            "OR EXISTS (SELECT 1 FROM unnest(w.tags) st(tag) WHERE st.tag ILIKE %s))"
        ),
        where_params=(needle, needle),
        order_sql=_DATE_ADDED_DESC,
        page=page,
        size=size,
        extra_params={"q": q} if str(q or "").strip() else None,
        path="/opds/search",
    )


# ---------------------------------------------------------------------------
# Book media: PSE pages, covers, downloads.
# ---------------------------------------------------------------------------


@router.get("/opds/books/{arcid}/page/{page_number}", summary="OPDS-PSE one page", response_class=Response)
async def opds_pse_page(arcid: str, page_number: int, request: Request) -> Response:
    safe_arcid = str(arcid or "").strip()
    if not safe_arcid:
        raise HTTPException(status_code=400, detail="arcid required")
    if int(page_number) < 1:
        raise HTTPException(status_code=404, detail="page out of range")
    entry = await _reader_manifest_entry(safe_arcid)
    pages = entry.get("pages") if isinstance(entry.get("pages"), list) else []
    if int(page_number) > len(pages):
        raise HTTPException(status_code=404, detail="page out of range")
    page_path = str(pages[int(page_number) - 1] or "").strip()
    if not page_path:
        raise HTTPException(status_code=404, detail="page path missing")
    # The reader's default quality tier: an OPDS client has no quality UI of
    # its own, so it gets exactly what the web reader serves by default.
    cfg, _ = resolve_config()
    safe_mode = _normalize_reader_quality_mode("", cfg)
    result = await _load_reader_page_image(
        safe_arcid,
        page_path,
        safe_mode,
        "",
        local_dir_hint=str(entry.get("local_dir") or ""),
    )
    return conditional_cache_response(
        request,
        content=result.get("bytes") or b"",
        media_type=str(result.get("ctype") or "image/jpeg"),
        mtime_ns=int(result.get("mtime_ns") or 0),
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
    safe_arcid = str(arcid or "").strip()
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


@router.get("/opds/books/{arcid}/cover", summary="Gallery cover", response_class=Response)
async def opds_cover(arcid: str, request: Request) -> Response:
    # `image` is the full cover: the high preset (900px), the same cache the
    # web UI's bigger covers share.
    return await _serve_cover(arcid, "high", request)


@router.get("/opds/books/{arcid}/thumbnail", summary="Gallery cover thumbnail", response_class=Response)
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


@router.get("/opds/books/{arcid}/download", summary="Download as .cbz", response_class=Response)
async def opds_download(arcid: str) -> Response:
    safe_arcid = str(arcid or "").strip()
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