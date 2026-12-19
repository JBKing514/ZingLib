#!/usr/bin/env python3
"""The ZING-10 OPDS catalog, end to end at the unit level.

Covers, per the task's test requirements:

  * Atom XML correctness: strict `xml.etree.ElementTree` parsing of every
    feed, the exact OPDS content types, and round-trip escaping of titles
    carrying `<>&"'`;
  * navigation: the root catalog (all / recently updated / recently read /
    favorites / categories / tags / folders + the search link), the
    category / tag / folder indexes and folder sub-directory navigation;
  * pagination: `page` / `size` with self / first / previous / next links
    that preserve the feed's parameters, and no `next` on the last page;
  * OpenSearch: the description document and `/opds/search?q=` results;
  * OPDS-PSE: page-by-page reads for BOTH a folder gallery and a CBZ
    gallery (with ETag / 304 revalidation and an out-of-range 404), covers
    and thumbnails, and the download endpoint -- archive pass-through and
    the folder gallery's dynamically packed .cbz;
  * the auth boundary: 401 + `WWW-Authenticate` without credentials, right
    and wrong Basic passwords, API-Key passwords (valid / revoked /
    expired / wrong scope, account username or the `opds` placeholder),
    Bearer / X-API-Key headers, the read-only method gate, the cookie
    no-bypass rule, and `OPDS_ENABLED=false` answering 404;
  * read-only behaviour: no `works` / `read_events` writes during a whole
    catalog session.

Runs with a database (CI injects POSTGRES_DSN; stages needing one SKIP
without it) and with the test extra for the TestClient stages:

    python -m webapi.test_opds
"""

from __future__ import annotations

import base64
import os
import shutil
import sys
import tempfile
import uuid
import zipfile
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree as ET

sys.path.insert(0, "/app")

# Isolated runtime directories BEFORE any webapi import: `core/constants.py`
# reads the environment at import time, and the switch test below writes the
# app config file, which must not touch a shared CI runtime dir's neighbours.
_TMP_ROOT = Path(tempfile.mkdtemp(prefix="zing10-test-"))
os.environ["DATA_UI_RUNTIME_DIR"] = str(_TMP_ROOT / "runtime")
os.environ["DATA_UI_LOCAL_LIB_DIR"] = str(_TMP_ROOT / "local_lib")
os.environ["DATA_UI_THUMB_GALLARY_DIR"] = str(_TMP_ROOT / "thumb_gallery")

FAILURES: list[str] = []
CHECKS = 0


def check(ok: bool, label: str, detail: str = "") -> None:
    global CHECKS
    CHECKS += 1
    if ok:
        print(f"PASS  {label}" + (f"  |  {detail}" if detail else ""))
    else:
        print(f"FAIL  {label}" + (f"  |  {detail}" if detail else ""))
        FAILURES.append(label)


def skip(stage: str, reason: str) -> None:
    print(f"SKIP  {stage}: {reason}")


from fastapi.testclient import TestClient  # noqa: E402

from webapi.main import app  # noqa: E402
from webapi.routers.opds import (  # noqa: E402
    ATOM_ACQ_TYPE,
    ATOM_NAV_TYPE,
    ATOM_NS,
    OPENSEARCH_NS,
    OPENSEARCH_TYPE,
    PSE_NS,
    _download_filename,
    _epoch_iso,
    _page_size,
)

# ---------------------------------------------------------------------------
# Stage: pure helpers (no database needed).
# ---------------------------------------------------------------------------

print("=" * 78)
print("ZingLib OPDS suite @ webapi.test_opds")
print("=" * 78)

print("\n--- pure helpers ---")
check(_epoch_iso(1700000001).endswith("Z") and "T" in _epoch_iso(1700000001), "epoch seconds become RFC 3339")
check(_epoch_iso(None) == "" and _epoch_iso("x") == "" and _epoch_iso(0) == "", "absent/invalid epochs give an empty string")
check(_download_filename('Bad/Name: * ? " <> | X', "arc-1") == "Bad Name X.cbz", "the filename sanitiser collapses the reserved characters")
check(_download_filename("", "arc-1") == "arc-1.cbz", "an empty title falls back to the arcid")
check(_download_filename("  ..  ", "arc-2") == "arc-2.cbz", "punctuation-only titles fall back to the arcid")
check(_page_size(0, 0) == (1, 20), "page/size clamp to sane defaults")
check(_page_size(5, 999) == (5, 100), "size caps at the maximum")

DSN = ""
try:
    from webapi.services.db_service import db_dsn

    DSN = db_dsn()
except Exception:
    DSN = ""

if not DSN:
    skip("database / HTTP stages", "no POSTGRES_DSN configured")
    print("\n" + "=" * 78)
    if FAILURES:
        print(f"FAILED {len(FAILURES)}/{CHECKS}")
        for name in FAILURES:
            print(f"  - {name}")
        sys.exit(1)
    print(f"ALL {CHECKS} CHECKS PASSED SUCCESSFULLY!")
    sys.exit(0)

import psycopg  # noqa: E402
from psycopg.rows import dict_row  # noqa: E402

from webapi.services.api_key_service import create_api_key, revoke_api_key  # noqa: E402
from webapi.services.auth_service import _hash_password, auth_pepper, create_session  # noqa: E402
from webapi.services.db_service import query_rows  # noqa: E402

from PIL import Image  # noqa: E402

LOCAL_LIB = Path(os.environ["DATA_UI_LOCAL_LIB_DIR"])

# ---------------------------------------------------------------------------
# Fixtures: three galleries (folder, CBZ, nested folder), one missing row,
# one admin account and five API keys covering every credential shape.
# ---------------------------------------------------------------------------

ALPHA_TITLE = 'Alpha <T>&"Q\'s" Gallery'  # the escaping torture title


def _make_png(path: Path, color: tuple[int, int, int]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGB", (24, 32), color)
    img.save(path, format="PNG")


alpha_dir = LOCAL_LIB / "zing10-alpha"
for i, color in enumerate([(200, 30, 30), (30, 200, 30), (30, 30, 200)]):
    _make_png(alpha_dir / f"page-{i + 1}.png", color)

beta_cbz = LOCAL_LIB / "zing10-beta.cbz"
with zipfile.ZipFile(beta_cbz, "w", zipfile.ZIP_STORED) as zf:
    _make_png(_TMP_ROOT / "_beta_src" / "p1.png", (200, 200, 30))
    _make_png(_TMP_ROOT / "_beta_src" / "p2.png", (30, 200, 200))
    zf.write(_TMP_ROOT / "_beta_src" / "p1.png", arcname="p1.png")
    zf.write(_TMP_ROOT / "_beta_src" / "p2.png", arcname="p2.png")

gamma_dir = LOCAL_LIB / "zing10-parent" / "child-gamma"
_make_png(gamma_dir / "page-1.png", (120, 30, 120))

ADMIN_UID = str(uuid.uuid4())
ADMIN_NAME = f"opdsadmin_{uuid.uuid4().hex[:6]}"
ADMIN_PASS = "opds-secret-1"
OPDS_UID = str(uuid.uuid4())
OPDS_USER = f"opdsuser_{uuid.uuid4().hex[:6]}"
OPDS_PASS = "opds-secret-2"

with psycopg.connect(DSN) as conn:
    with conn.cursor() as cur:
        # Re-runnable: a previous crashed run may have left fixture rows behind.
        cur.execute("DELETE FROM works WHERE arcid LIKE 'zing10-%'")
        cur.execute(
            "INSERT INTO works(arcid, title, tags, source, local_dir, date_added, lastreadtime) "
            "VALUES (%s, %s, %s, 'local', %s, %s, %s)",
            ("zing10-alpha", ALPHA_TITLE, ["category:testcat", "zing10tag", "favorited"], "zing10-alpha", 1700000001, 1700000500),
        )
        cur.execute(
            "INSERT INTO works(arcid, title, tags, source, local_dir, date_added, lastreadtime) "
            "VALUES (%s, %s, %s, 'local', %s, %s, %s)",
            ("zing10-beta", "Beta CBZ Gallery", ["zing10tag", "zing10tag/slash"], "zing10-beta.cbz", 1700000002, None),
        )
        cur.execute(
            "INSERT INTO works(arcid, title, tags, source, local_dir, date_added, lastreadtime) "
            "VALUES (%s, %s, %s, 'local', %s, %s, %s)",
            ("zing10-gamma", "Gamma Child Gallery", ["zt-gamma-1", "zt-gamma-2"], "zing10-parent/child-gamma", 1700000003, None),
        )
        cur.execute(
            "INSERT INTO works(arcid, title, tags, source, local_dir, date_added) "
            "VALUES (%s, %s, %s, 'missing', '', %s)",
            ("zing10-missing", "Missing Gallery", ["zing10tag"], 1700000004),
        )
        cur.execute(
            "INSERT INTO ui_users(uid, username, password_hash, role) VALUES (%s, %s, %s, 'admin')",
            (ADMIN_UID, ADMIN_NAME, _hash_password(ADMIN_PASS, pepper=auth_pepper())),
        )
        cur.execute(
            "INSERT INTO ui_users(uid, username, password_hash, role) VALUES (%s, %s, %s, 'user')",
            (OPDS_UID, OPDS_USER, _hash_password(OPDS_PASS, pepper=auth_pepper())),
        )
    conn.commit()

opds_key = create_api_key(DSN, ADMIN_UID, "opds-key", ["opds"])
read_key = create_api_key(DSN, ADMIN_UID, "read-key", ["read"])
write_key = create_api_key(DSN, ADMIN_UID, "write-key", ["write"])
revoked_key = create_api_key(DSN, ADMIN_UID, "revoked-key", ["opds"])
expired_key = create_api_key(DSN, ADMIN_UID, "expired-key", ["opds"], expires_in_days=1)
OPDS_KEY_PLAIN = str(opds_key["plaintext_key"])
READ_KEY_PLAIN = str(read_key["plaintext_key"])
WRITE_KEY_PLAIN = str(write_key["plaintext_key"])
REVOKED_KEY_PLAIN = str(revoked_key["plaintext_key"])
EXPIRED_KEY_PLAIN = str(expired_key["plaintext_key"])
with psycopg.connect(DSN) as conn:
    with conn.cursor() as cur:
        cur.execute("UPDATE api_keys SET revoked_at = now() WHERE key_id = %s::uuid", (str(revoked_key["key"]["key_id"]),))
        cur.execute("UPDATE api_keys SET expires_at = now() - interval '1 day' WHERE key_id = %s::uuid", (str(expired_key["key"]["key_id"]),))
    conn.commit()

client = TestClient(app)


def basic(user: str, password: str) -> dict[str, str]:
    token = base64.b64encode(f"{user}:{password}".encode("utf-8")).decode("ascii")
    return {"Authorization": f"Basic {token}"}


def parse(body: bytes) -> ET.Element:
    return ET.fromstring(body)


ATOM = f"{{{ATOM_NS}}}"


def entry_titles(root: ET.Element) -> list[str]:
    return [str(e.findtext(f"{ATOM}title") or "") for e in root.findall(f"{ATOM}entry")]


def link_map(root: ET.Element) -> dict[str, list[ET.Element]]:
    out: dict[str, list[ET.Element]] = {}
    for link in root.findall(f"{ATOM}link"):
        out.setdefault(str(link.get("rel") or ""), []).append(link)
    return out


# ---------------------------------------------------------------------------
# Stage: navigation root.
# ---------------------------------------------------------------------------

print("\n--- navigation root ---")
r = client.get("/opds", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r.status_code == 200, "GET /opds answers 200 with Basic credentials", f"status={r.status_code}")
check(
    r.headers.get("content-type") == ATOM_NAV_TYPE,
    "the root carries the exact navigation content type",
    r.headers.get("content-type"),
)
root = parse(r.content)
check(root.tag == f"{ATOM}feed", "the root parses as an Atom feed")
titles = entry_titles(root)
for wanted in ("All Works", "Recently Updated", "Recently Read", "Favorites", "Categories", "Tags", "Folders"):
    check(wanted in titles, f"the root navigates to {wanted}", str(titles))
links = link_map(root)
check(
    any(l.get("type") == OPENSEARCH_TYPE for l in links.get("search", [])),
    "the root declares the OpenSearch description link",
)
check(any(l.get("rel") == "self" for l in links.get("self", [])), "the root carries a self link")

r12 = client.get("/opds/v1.2", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r12.status_code == 200, "GET /opds/v1.2 is the same catalog", f"status={r12.status_code}")
check(
    entry_titles(parse(r12.content)) == titles,
    "/opds/v1.2 mirrors the root feed",
)
r12_self = link_map(parse(r12.content)).get("self", [])
check(
    bool(r12_self) and "/opds/v1.2" in str(r12_self[0].get("href") or ""),
    "the /opds/v1.2 self link stays on /opds/v1.2",
    str(r12_self[0].get("href") if r12_self else ""),
)

# ---------------------------------------------------------------------------
# Stage: navigation feed pagination (root /opds).
# ---------------------------------------------------------------------------

print("\n--- navigation feed pagination ---")
r = client.get("/opds?page=1&size=2", headers=basic(ADMIN_NAME, ADMIN_PASS))
nav_p1 = parse(r.content)
nav_rels1 = set(link_map(nav_p1))
check(len(nav_p1.findall(f"{ATOM}entry")) == 2, "root page 1 holds exactly `size` entries")
check({"self", "first", "next"} <= nav_rels1, "root page 1 carries self / first / next", str(sorted(nav_rels1)))
check("previous" not in nav_rels1, "root page 1 carries no previous link")

r = client.get("/opds?page=4&size=2", headers=basic(ADMIN_NAME, ADMIN_PASS))
nav_p4 = parse(r.content)
nav_rels4 = set(link_map(nav_p4))
check(len(nav_p4.findall(f"{ATOM}entry")) == 1, "the root's last page holds the remainder (7 entries / size 2)")
check({"self", "first", "previous"} <= nav_rels4, "the root's last page carries self / first / previous", str(sorted(nav_rels4)))
check("next" not in nav_rels4, "the root's last page carries no next link")

r = client.get("/opds/tags?page=1&size=2", headers=basic(ADMIN_NAME, ADMIN_PASS))
tags_p1 = parse(r.content)
tags_rels1 = set(link_map(tags_p1))
check(len(tags_p1.findall(f"{ATOM}entry")) == 2, "the tags feed paginates (page 1, size 2)")
check({"self", "first", "next"} <= tags_rels1, "the tags feed page 1 carries self / first / next", str(sorted(tags_rels1)))
r = client.get("/opds/tags?page=2&size=2", headers=basic(ADMIN_NAME, ADMIN_PASS))
tags_p2 = parse(r.content)
tags_rels2 = set(link_map(tags_p2))
check(len(tags_p2.findall(f"{ATOM}entry")) == 2, "the tags feed page 2 holds the remainder")
check("next" not in tags_rels2 and "previous" in tags_rels2, "the tags feed's last page has previous but no next")

r = client.get("/opds/categories?page=1&size=1", headers=basic(ADMIN_NAME, ADMIN_PASS))
cats_p1 = parse(r.content)
check(len(cats_p1.findall(f"{ATOM}entry")) == 1, "the categories feed paginates")
check("next" not in set(link_map(cats_p1)), "a single-category feed's page 1 has no next")

# ---------------------------------------------------------------------------
# Stage: acquisition feeds + escaping.
# ---------------------------------------------------------------------------

print("\n--- acquisition feeds ---")
r = client.get("/opds/all", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r.status_code == 200, "GET /opds/all answers 200", f"status={r.status_code}")
check(
    r.headers.get("content-type") == ATOM_ACQ_TYPE,
    "the works feed carries the exact acquisition content type",
    r.headers.get("content-type"),
)
all_feed = parse(r.content)
all_titles = entry_titles(all_feed)
check(ALPHA_TITLE in all_titles, "a title with <>&\"' survives the XML round trip unchanged", ALPHA_TITLE)
check("Beta CBZ Gallery" in all_titles and "Gamma Child Gallery" in all_titles, "all local galleries are listed")
check("Missing Gallery" not in all_titles, "a `missing` row stays out of the catalog")

alpha_entry = next(
    e for e in all_feed.findall(f"{ATOM}entry")
    if str(e.findtext(f"{ATOM}title") or "") == ALPHA_TITLE
)
alpha_links = link_map(alpha_entry)
check(any(l.get("rel") == "http://opds-spec.org/image" for l in alpha_links.get("http://opds-spec.org/image", [])), "the entry carries an image link")
check(any(l.get("rel") == "http://opds-spec.org/image/thumbnail" for l in alpha_links.get("http://opds-spec.org/image/thumbnail", [])), "the entry carries a thumbnail link")
check(any(l.get("rel") == "http://opds-spec.org/acquisition" for l in alpha_links.get("http://opds-spec.org/acquisition", [])), "the entry carries an acquisition link")
pse_links = alpha_links.get("http://vaemendis.net/opds-pse/stream", [])
check(bool(pse_links), "the entry carries a PSE stream link")
if pse_links:
    pse_href = str(pse_links[0].get("href") or "")
    check("{pageNumber}" in pse_href, "the PSE href is a {pageNumber} template", pse_href)
    check(
        str(pse_links[0].get(f"{{{PSE_NS}}}count") or "") == "3",
        "pse:count is the accurate page count (3)",
        str(pse_links[0].get(f"{{{PSE_NS}}}count")),
    )
    check(
        str(pse_links[0].get("type") or "") == "image/jpeg",
        "the PSE stream link advertises image/jpeg (the PSE 1.0 allowed set)",
        str(pse_links[0].get("type")),
    )

r = client.get("/opds/favorites", headers=basic(ADMIN_NAME, ADMIN_PASS))
fav_titles = entry_titles(parse(r.content))
check(fav_titles == [ALPHA_TITLE], "the favorites feed holds exactly the favorited gallery", str(fav_titles))

r = client.get("/opds/categories", headers=basic(ADMIN_NAME, ADMIN_PASS))
cat_titles = entry_titles(parse(r.content))
check("testcat" in cat_titles, "the categories index lists the category", str(cat_titles))
check("favorited" not in [t for t in cat_titles], "the categories index holds categories only")

r = client.get("/opds/categories/testcat", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(entry_titles(parse(r.content)) == [ALPHA_TITLE], "the category feed filters by category")

r = client.get("/opds/tags", headers=basic(ADMIN_NAME, ADMIN_PASS))
tag_titles = entry_titles(parse(r.content))
check("zing10tag" in tag_titles, "the tags index lists the tag", str(tag_titles))
check("favorited" not in tag_titles and not any(t.startswith("category:") for t in tag_titles), "the tags index excludes favorited and category: tags")

r = client.get("/opds/tags/zing10tag", headers=basic(ADMIN_NAME, ADMIN_PASS))
tag_feed_titles = sorted(entry_titles(parse(r.content)))
check(tag_feed_titles == sorted([ALPHA_TITLE, "Beta CBZ Gallery"]), "the tag feed filters by tag", str(tag_feed_titles))
r = client.get("/opds/tags/zing10tag/slash", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(
    r.status_code == 200 and entry_titles(parse(r.content)) == ["Beta CBZ Gallery"],
    "a tag carrying `/` stays browsable (path-converter route)",
    f"status={r.status_code} titles={entry_titles(parse(r.content)) if r.status_code == 200 else ''}",
)

# ---------------------------------------------------------------------------
# Stage: folders.
# ---------------------------------------------------------------------------

print("\n--- folder navigation ---")
r = client.get("/opds/folders", headers=basic(ADMIN_NAME, ADMIN_PASS))
folder_titles = entry_titles(parse(r.content))
check("zing10-parent" in folder_titles, "the folder index lists the top-level folder", str(folder_titles))
check(
    ALPHA_TITLE in folder_titles and "Beta CBZ Gallery" in folder_titles,
    "the folder index lists root-level direct galleries AND archives too",
    str(folder_titles),
)

# The combined stream paginates: sub-folder navigation entries come first,
# then the direct works -- and the nav batch is never repeated on later pages.
r = client.get("/opds/folders?page=1&size=1", headers=basic(ADMIN_NAME, ADMIN_PASS))
fp1_entries = parse(r.content).findall(f"{ATOM}entry")
check(len(fp1_entries) == 1, "the folders feed paginates (page 1, size 1)")
if fp1_entries:
    fp1_title = str(fp1_entries[0].findtext(f"{ATOM}title") or "")
    fp1_sub = fp1_entries[0].find(f"{ATOM}link[@rel='subsection']")
    check(fp1_title == "zing10-parent" and fp1_sub is not None, "page 1 is the sub-folder navigation entry", fp1_title)
r = client.get("/opds/folders?page=2&size=1", headers=basic(ADMIN_NAME, ADMIN_PASS))
fp2_entries = parse(r.content).findall(f"{ATOM}entry")
check(len(fp2_entries) == 1, "folders page 2 holds the next entry")
if fp2_entries:
    fp2_title = str(fp2_entries[0].findtext(f"{ATOM}title") or "")
    fp2_sub = fp2_entries[0].find(f"{ATOM}link[@rel='subsection']")
    fp2_acq = fp2_entries[0].find(f"{ATOM}link[@rel='http://opds-spec.org/acquisition']")
    check(
        fp2_title == ALPHA_TITLE and fp2_sub is None and fp2_acq is not None,
        "page 2 is a root-level work entry -- the nav batch did not repeat",
        fp2_title,
    )

r = client.get("/opds/folders/zing10-parent", headers=basic(ADMIN_NAME, ADMIN_PASS))
parent_feed = parse(r.content)
child_titles = entry_titles(parent_feed)
check("child-gamma" in child_titles, "the parent folder navigates into its sub-folder", str(child_titles))
parent_rels = set(link_map(parent_feed))
check("next" not in parent_rels, "the parent folder's single-entry page carries no next link")

r = client.get("/opds/folders/zing10-parent/child-gamma", headers=basic(ADMIN_NAME, ADMIN_PASS))
leaf_titles = entry_titles(parse(r.content))
check(leaf_titles == ["Gamma Child Gallery"], "the leaf folder lists exactly its gallery", str(leaf_titles))

# ---------------------------------------------------------------------------
# Stage: pagination.
# ---------------------------------------------------------------------------

print("\n--- pagination ---")
r = client.get("/opds/all?page=1&size=2", headers=basic(ADMIN_NAME, ADMIN_PASS))
page1 = parse(r.content)
rels1 = {rel for rel in link_map(page1)}
check(len(page1.findall(f"{ATOM}entry")) == 2, "page 1 holds exactly `size` entries")
check({"self", "first", "next"} <= rels1, "page 1 carries self / first / next", str(sorted(rels1)))
check("previous" not in rels1, "page 1 carries no previous link")
next_href = str(link_map(page1)["next"][0].get("href") or "")
check("page=2" in next_href and "size=2" in next_href, "the next link preserves page and size", next_href)

r = client.get("/opds/all?page=2&size=2", headers=basic(ADMIN_NAME, ADMIN_PASS))
page2 = parse(r.content)
rels2 = set(link_map(page2))
check(len(page2.findall(f"{ATOM}entry")) == 1, "the last page holds the remainder")
check({"self", "first", "previous"} <= rels2, "the last page carries self / first / previous", str(sorted(rels2)))
check("next" not in rels2, "the last page carries no next link")

r = client.get("/opds/search?q=Gamma&page=1&size=1", headers=basic(ADMIN_NAME, ADMIN_PASS))
search_page = parse(r.content)
search_self = link_map(search_page).get("self", [])
check(bool(search_self) and "q=Gamma" in str(search_self[0].get("href") or ""), "search pagination preserves the query", str(search_self[0].get("href") if search_self else ""))

# ---------------------------------------------------------------------------
# Stage: OpenSearch.
# ---------------------------------------------------------------------------

print("\n--- OpenSearch ---")
r = client.get("/opds/opensearch.xml", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r.status_code == 200, "GET /opds/opensearch.xml answers 200", f"status={r.status_code}")
check(
    r.headers.get("content-type") == OPENSEARCH_TYPE,
    "the description carries the OpenSearch media type",
    r.headers.get("content-type"),
)
os_root = parse(r.content)
check(os_root.tag == f"{{{OPENSEARCH_NS}}}OpenSearchDescription", "the description parses as an OpenSearch document")
url_el = os_root.find(f"{{{OPENSEARCH_NS}}}Url")
check(url_el is not None and "{searchTerms}" in str(url_el.get("template") or ""), "the Url template carries {searchTerms}")

r = client.get("/opds/search?q=Gamma", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(entry_titles(parse(r.content)) == ["Gamma Child Gallery"], "search matches a title", str(entry_titles(parse(r.content))))
r = client.get("/opds/search?q=zing10tag", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(len(entry_titles(parse(r.content))) == 2, "search matches tags too")
r = client.get("/opds/search?q=nomatchatall", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(entry_titles(parse(r.content)) == [], "a search without matches is an empty feed")

# ---------------------------------------------------------------------------
# Stage: OPDS-PSE pages, covers, downloads.
# ---------------------------------------------------------------------------

AUTH_H = basic(ADMIN_NAME, ADMIN_PASS)
print("\n--- OPDS-PSE pages (0-based, image/jpeg) ---")
r = client.get("/opds/books/zing10-alpha/page/0", headers=AUTH_H)
check(r.status_code == 200, "page 0 is the FIRST page (PSE 1.0 numbers 0..N-1)", f"status={r.status_code}")
check(
    str(r.headers.get("content-type") or "") == "image/jpeg",
    "the PSE page is image/jpeg -- exactly the link's advertised type",
    str(r.headers.get("content-type")),
)
etag = str(r.headers.get("etag") or "")
check(bool(etag) and bool(r.headers.get("cache-control")), "the page carries ETag and Cache-Control", f"etag={etag}")
r304 = client.get(
    "/opds/books/zing10-alpha/page/0",
    headers={**AUTH_H, "If-None-Match": etag},
)
check(r304.status_code == 304, "a matching If-None-Match turns into a 304", f"status={r304.status_code}")
r = client.get("/opds/books/zing10-alpha/page/2", headers=AUTH_H)
check(r.status_code == 200, "page 2 is the LAST page of a 3-page gallery", f"status={r.status_code}")
r = client.get("/opds/books/zing10-alpha/page/3", headers=AUTH_H)
check(r.status_code == 404, "page 3 (== count) of a 3-page gallery is a 404", f"status={r.status_code}")
r = client.get("/opds/books/zing10-alpha/page/-1", headers=AUTH_H)
check(r.status_code == 404, "a negative page number is a 404", f"status={r.status_code}")
r = client.get("/opds/books/zing10-beta/page/0", headers=AUTH_H)
check(r.status_code == 200 and str(r.headers.get("content-type") or "") == "image/jpeg", "a CBZ gallery serves page 0 as image/jpeg", f"status={r.status_code} ct={r.headers.get('content-type')}")
r = client.get("/opds/books/zing10-beta/page/1", headers=AUTH_H)
check(r.status_code == 200, "a CBZ gallery serves its last page (1 of 2)", f"status={r.status_code}")
r = client.get("/opds/books/zing10-beta/page/2", headers=AUTH_H)
check(r.status_code == 404, "page 2 (== count) of a 2-page CBZ is a 404", f"status={r.status_code}")

print("\n--- covers ---")
r = client.get("/opds/books/zing10-alpha/cover", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r.status_code == 200 and str(r.headers.get("content-type") or "") == "image/webp", "the cover serves a WebP image", f"status={r.status_code}")
cover_etag = str(r.headers.get("etag") or "")
r = client.get("/opds/books/zing10-alpha/cover", headers={**basic(ADMIN_NAME, ADMIN_PASS), "If-None-Match": cover_etag})
check(r.status_code == 304, "the cover revalidates to a 304", f"status={r.status_code}")
r = client.get("/opds/books/zing10-beta/thumbnail", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r.status_code == 200 and str(r.headers.get("content-type") or "") == "image/webp", "a CBZ gallery serves its thumbnail", f"status={r.status_code}")
r = client.get("/opds/books/zing10-missing/cover", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r.status_code == 404, "a missing row has no cover", f"status={r.status_code}")

print("\n--- downloads ---")
r = client.get("/opds/books/zing10-alpha/download", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r.status_code == 200, "a folder gallery downloads as .cbz", f"status={r.status_code}")
check(
    str(r.headers.get("content-type") or "") == "application/vnd.comicbook+zip",
    "the download carries the comicbook-zip media type",
    str(r.headers.get("content-type")),
)
check("attachment" in str(r.headers.get("content-disposition") or ""), "the download is an attachment", str(r.headers.get("content-disposition")))
with zipfile.ZipFile(BytesIO(r.content)) as zf:
    check(len(zf.namelist()) == 3, "the dynamic .cbz holds every gallery page", str(zf.namelist()))

r = client.get("/opds/books/zing10-beta/download", headers=basic(ADMIN_NAME, ADMIN_PASS))
with zipfile.ZipFile(BytesIO(r.content)) as zf:
    check(r.status_code == 200 and len(zf.namelist()) == 2, "a CBZ gallery downloads as its archive", str(zf.namelist()))
r = client.get("/opds/books/zing10-gamma/download", headers=basic(ADMIN_NAME, ADMIN_PASS))
with zipfile.ZipFile(BytesIO(r.content)) as zf:
    check(r.status_code == 200 and len(zf.namelist()) == 1, "a nested folder gallery downloads", str(zf.namelist()))
leftovers = [p.name for p in Path(tempfile.gettempdir()).glob("opds-download-*")]
check(not leftovers, "the dynamic .cbz temp file is cleaned up after the stream ends", str(leftovers))

# ---------------------------------------------------------------------------
# Stage: Atom author coverage (feed level AND every entry).
# ---------------------------------------------------------------------------

print("\n--- Atom author coverage ---")
for feed_url in (
    "/opds",
    "/opds/v1.2",
    "/opds/all",
    "/opds/recent",
    "/opds/recently-read",
    "/opds/favorites",
    "/opds/categories",
    "/opds/tags",
    "/opds/folders",
    "/opds/search?q=zing10tag",
):
    feed_root = parse(client.get(feed_url, headers=AUTH_H).content)
    feed_author = feed_root.find(f"{ATOM}author")
    check(
        feed_author is not None and bool(feed_author.findtext(f"{ATOM}name")),
        f"{feed_url} carries a feed-level author",
    )
    entries_without_author = [
        str(e.findtext(f"{ATOM}title") or "?")
        for e in feed_root.findall(f"{ATOM}entry")
        if not (e.find(f"{ATOM}author") is not None and (e.find(f"{ATOM}author").findtext(f"{ATOM}name") or ""))
    ]
    check(not entries_without_author, f"{feed_url}: every entry carries an author", str(entries_without_author))

# ---------------------------------------------------------------------------
# Stage: the auth boundary.
# ---------------------------------------------------------------------------

print("\n--- authentication boundary ---")
r = client.get("/opds")
check(r.status_code == 401, "no credentials is a 401", f"status={r.status_code}")
check(
    r.headers.get("www-authenticate") == 'Basic realm="ZingLib OPDS"',
    "the 401 carries the Basic challenge",
    str(r.headers.get("www-authenticate")),
)
r = client.get("/opds", headers=basic(ADMIN_NAME, "wrong-password"))
check(r.status_code == 401, "a wrong Basic password is a 401", f"status={r.status_code}")
r = client.get("/opds", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r.status_code == 200, "the account password works", f"status={r.status_code}")
r = client.get("/opds", headers=basic(OPDS_USER, OPDS_PASS))
check(r.status_code == 200, "a second account's password works", f"status={r.status_code}")

r = client.get("/opds", headers=basic(ADMIN_NAME, OPDS_KEY_PLAIN))
check(r.status_code == 200, "an opds-scope API Key works as the Basic password (account username)", f"status={r.status_code}")
r = client.get("/opds", headers=basic("opds", OPDS_KEY_PLAIN))
check(r.status_code == 200, "the `opds` placeholder username works", f"status={r.status_code}")
r = client.get("/opds", headers=basic(OPDS_USER, OPDS_KEY_PLAIN))
check(r.status_code == 401, "a foreign username with a key password is refused", f"status={r.status_code}")
r = client.get("/opds", headers=basic("opds", READ_KEY_PLAIN))
check(r.status_code == 200, "a read-scope key also passes", f"status={r.status_code}")
r = client.get("/opds", headers=basic("opds", WRITE_KEY_PLAIN))
check(r.status_code == 401, "a write-only key does NOT pass the OPDS gate", f"status={r.status_code}")
r = client.get("/opds", headers=basic("opds", REVOKED_KEY_PLAIN))
check(r.status_code == 401, "a revoked key does not resolve", f"status={r.status_code}")
r = client.get("/opds", headers=basic("opds", EXPIRED_KEY_PLAIN))
check(r.status_code == 401, "an expired key does not resolve", f"status={r.status_code}")
r = client.get("/opds", headers=basic("opds", "zgl_bogus_bogus_bogus"))
check(r.status_code == 401, "an unknown key password is refused", f"status={r.status_code}")

r = client.get("/opds", headers={"Authorization": f"Bearer {OPDS_KEY_PLAIN}"})
check(r.status_code == 200, "Bearer authentication works", f"status={r.status_code}")
r = client.get("/opds", headers={"X-API-Key": READ_KEY_PLAIN})
check(r.status_code == 200, "X-API-Key authentication works", f"status={r.status_code}")
r = client.get("/opds", headers={"Authorization": f"Bearer {WRITE_KEY_PLAIN}"})
check(r.status_code == 401, "a Bearer write-only key is refused", f"status={r.status_code}")

r = client.post("/opds/all", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r.status_code == 405, "a write method is refused (OPDS is read-only)", f"status={r.status_code}")

# Cookie sessions deliberately do not bypass the OPDS gate.
sess_token, sess = create_session(DSN, ADMIN_UID, ttl_hours=1)
r = client.get("/opds", cookies={"zgl_session": str(sess_token)})
check(r.status_code == 401, "a cookie session does not bypass the OPDS gate", f"status={r.status_code}")

# ---------------------------------------------------------------------------
# Stage: the OPDS_ENABLED switch.
# ---------------------------------------------------------------------------

print("\n--- OPDS_ENABLED switch ---")
# Flip it through the real settings route: `PUT /api/config` writes the JSON
# copy AND the database copy, and the resolver ranks the DB above the JSON --
# a JSON-only write would be shadowed by the stored value. This is also the
# exact path the settings page's auto-saver takes.
switch_token, switch_sess = create_session(DSN, ADMIN_UID, ttl_hours=1)
switch_cookies = {"zgl_session": str(switch_token), "zgl_csrf": str(switch_sess.get("csrf_token") or "")}
switch_headers = {"x-csrf-token": str(switch_sess.get("csrf_token") or "")}
r = client.put("/api/config", json={"values": {"OPDS_ENABLED": "false"}}, cookies=switch_cookies, headers=switch_headers)
check(r.status_code == 200, "PUT /api/config flips OPDS_ENABLED off", f"status={r.status_code}")
r = client.get("/opds", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r.status_code == 404, "OPDS_ENABLED=false answers 404 even with credentials", f"status={r.status_code}")
r = client.get("/opds")
check(r.status_code == 404, "OPDS_ENABLED=false is checked before authentication", f"status={r.status_code}")
r = client.head("/opds/all", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r.status_code == 404, "HEAD while disabled is 404 (the switch precedes the method gate)", f"status={r.status_code}")
r = client.post("/opds/all", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r.status_code == 404, "POST while disabled is 404, not 405 (switch first)", f"status={r.status_code}")
r = client.put("/api/config", json={"values": {"OPDS_ENABLED": "true"}}, cookies=switch_cookies, headers=switch_headers)
check(r.status_code == 200, "PUT /api/config flips OPDS_ENABLED back on", f"status={r.status_code}")
r = client.get("/opds", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r.status_code == 200, "flipping the switch back on restores the catalog", f"status={r.status_code}")
r = client.post("/opds/all", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r.status_code == 405, "with the switch on, a write method is 405", f"status={r.status_code}")

# ---------------------------------------------------------------------------
# Stage: read-only.
# ---------------------------------------------------------------------------

print("\n--- read-only side effects ---")
before_events = int((query_rows("SELECT count(*) AS n FROM read_events") or [{}])[0].get("n") or 0)
before_works = int((query_rows("SELECT count(*) AS n FROM works") or [{}])[0].get("n") or 0)
for url in (
    "/opds/all",
    "/opds/recent",
    "/opds/recently-read",
    "/opds/favorites",
    "/opds/categories",
    "/opds/tags",
    "/opds/folders",
    "/opds/search?q=zing10tag",
    "/opds/books/zing10-alpha/page/0",
    "/opds/books/zing10-alpha/page/1",
    "/opds/books/zing10-alpha/page/2",
    "/opds/books/zing10-beta/page/0",
    "/opds/books/zing10-alpha/cover",
    "/opds/books/zing10-alpha/thumbnail",
    "/opds/books/zing10-alpha/download",
    "/opds/books/zing10-beta/download",
):
    client.get(url, headers=basic(ADMIN_NAME, ADMIN_PASS))
after_events = int((query_rows("SELECT count(*) AS n FROM read_events") or [{}])[0].get("n") or 0)
after_works = int((query_rows("SELECT count(*) AS n FROM works") or [{}])[0].get("n") or 0)
check(after_events == before_events, "a whole catalog session writes no read_events", f"{before_events} -> {after_events}")
check(after_works == before_works, "a whole catalog session writes no works rows", f"{before_works} -> {after_works}")

# ---------------------------------------------------------------------------
# Cleanup.
# ---------------------------------------------------------------------------

with psycopg.connect(DSN) as conn:
    with conn.cursor() as cur:
        cur.execute("DELETE FROM works WHERE arcid LIKE 'zing10-%'")
        cur.execute("DELETE FROM api_keys WHERE user_uid = %s::uuid", (ADMIN_UID,))
        cur.execute("DELETE FROM ui_sessions WHERE uid = %s::uuid", (ADMIN_UID,))
        cur.execute("DELETE FROM ui_users WHERE uid = ANY(%s::uuid[])", ([ADMIN_UID, OPDS_UID],))
    conn.commit()
shutil.rmtree(_TMP_ROOT, ignore_errors=True)

print("\n" + "=" * 78)
if FAILURES:
    print(f"FAILED {len(FAILURES)}/{CHECKS}")
    for name in FAILURES:
        print(f"  - {name}")
    sys.exit(1)
print(f"ALL {CHECKS} CHECKS PASSED SUCCESSFULLY!")
sys.exit(0)
