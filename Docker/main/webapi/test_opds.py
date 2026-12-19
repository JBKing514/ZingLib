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
import urllib.parse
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

# Two root-level works sharing ONE title but different arcids: the catalog
# must keep them distinct (ids, links, downloads).
dup1_dir = LOCAL_LIB / "zing10-dup-one"
_make_png(dup1_dir / "page-1.png", (60, 60, 60))
dup2_cbz = LOCAL_LIB / "zing10-dup-two.cbz"
with zipfile.ZipFile(dup2_cbz, "w", zipfile.ZIP_STORED) as zf:
    _make_png(_TMP_ROOT / "_dup_src.png", (90, 60, 30))
    zf.write(_TMP_ROOT / "_dup_src.png", arcname="p1.png")

gamma_dir = LOCAL_LIB / "zing10-parent" / "child-gamma"
_make_png(gamma_dir / "page-1.png", (120, 30, 120))

# A genuinely deep directory: zing10-deep owns BOTH the sub-folder level2
# (which owns level3-gal) and a direct archive (deep-archive.cbz) -- the
# file manager's exact classification case.
level3_dir = LOCAL_LIB / "zing10-deep" / "level2" / "level3-gal"
_make_png(level3_dir / "page-1.png", (30, 120, 90))
deep_cbz = LOCAL_LIB / "zing10-deep" / "deep-archive.cbz"
with zipfile.ZipFile(deep_cbz, "w", zipfile.ZIP_STORED) as zf:
    _make_png(_TMP_ROOT / "_deep_src.png", (150, 30, 90))
    zf.write(_TMP_ROOT / "_deep_src.png", arcname="p1.png")

# Tags exercising the XML-escaping and the URL-encoding boundaries.
SPECIAL_TAG = 'sp<e>&"q\'r'
SPACED_TAG = "spaced tag"
LITERAL_PCT2F_TAG = "literal%2Fslash"  # a real '%' in the tag: URL is %252F

# A folder whose name contains a space, and a category with a space:
# both feed-level ids must be legal IRIs (R1).
space_dir = LOCAL_LIB / "one two" / "child"
_make_png(space_dir / "page-1.png", (70, 130, 40))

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
            ("zing10-alpha", ALPHA_TITLE, ["category:testcat", "category:two words", "zing10tag", "favorited", "zing10tag/slash", SPECIAL_TAG], "zing10-alpha", 1700000001, 1700000500),
        )
        cur.execute(
            "INSERT INTO works(arcid, title, tags, source, local_dir, date_added, lastreadtime) "
            "VALUES (%s, %s, %s, 'local', %s, %s, %s)",
            ("zing10-beta", "Beta CBZ Gallery", ["zing10tag", LITERAL_PCT2F_TAG], "zing10-beta.cbz", 1700000002, None),
        )
        cur.execute(
            "INSERT INTO works(arcid, title, tags, source, local_dir, date_added) "
            "VALUES (%s, %s, %s, 'local', %s, %s)",
            ("zing10-dup-one", "Dup Title Gallery", [], "zing10-dup-one", 1700000005),
        )
        cur.execute(
            "INSERT INTO works(arcid, title, tags, source, local_dir, date_added) "
            "VALUES (%s, %s, %s, 'local', %s, %s)",
            ("zing10-dup-two", "Dup Title Gallery", [], "zing10-dup-two.cbz", 1700000006),
        )
        cur.execute(
            "INSERT INTO works(arcid, title, tags, source, local_dir, date_added, lastreadtime) "
            "VALUES (%s, %s, %s, 'local', %s, %s, %s)",
            ("zing10-gamma", "Gamma Child Gallery", ["zt-gamma-1", "zt-gamma-2", SPACED_TAG], "zing10-parent/child-gamma", 1700000003, None),
        )
        cur.execute(
            "INSERT INTO works(arcid, title, tags, source, local_dir, date_added) "
            "VALUES (%s, %s, %s, 'local', %s, %s)",
            ("zing10-level3", "Level3 Deep Gallery", [], "zing10-deep/level2/level3-gal", 1700000007),
        )
        cur.execute(
            "INSERT INTO works(arcid, title, tags, source, local_dir, date_added) "
            "VALUES (%s, %s, %s, 'local', %s, %s)",
            ("zing10-deep-arch", "Deep Archive Gallery", [], "zing10-deep/deep-archive.cbz", 1700000008),
        )
        cur.execute(
            "INSERT INTO works(arcid, title, tags, source, local_dir, date_added) "
            "VALUES (%s, %s, %s, 'local', %s, %s)",
            ("zing10-space", "Space Folder Gallery", [], "one two/child", 1700000009),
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


# Shared Basic header for the catalog stages (a later stage re-binds the
# same value before the PSE section; keeping one name here lets the R1
# id-encoding stage use it too).
AUTH_H = basic(ADMIN_NAME, ADMIN_PASS)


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
root_starts = links.get("start", [])
check(
    len(root_starts) == 1
    and str(root_starts[0].get("href") or "").rstrip("/").endswith("/opds")
    and str(root_starts[0].get("type") or "") == ATOM_NAV_TYPE,
    "the /opds root's start points at /opds with navigation kind (R2)",
    str([(l.get("href"), l.get("type")) for l in root_starts]),
)

r12 = client.get("/opds/v1.2", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(r12.status_code == 200, "GET /opds/v1.2 is the same catalog", f"status={r12.status_code}")
check(
    entry_titles(parse(r12.content)) == titles,
    "/opds/v1.2 mirrors the root feed",
)
v12_starts = link_map(parse(r12.content)).get("start", [])
check(
    len(v12_starts) == 1
    and str(v12_starts[0].get("href") or "").rstrip("/").endswith("/opds")
    and str(v12_starts[0].get("type") or "") == ATOM_NAV_TYPE,
    "the /opds/v1.2 root's start also points at /opds with navigation kind (R2)",
    str([(l.get("href"), l.get("type")) for l in v12_starts]),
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
check(len(tags_p2.findall(f"{ATOM}entry")) == 2, "the tags feed page 2 holds a full batch")
check({"previous", "next"} <= tags_rels2, "the middle page carries previous AND next", str(sorted(tags_rels2)))
# The index now holds 7 distinct tags -> page 4 is last with one entry.
r = client.get("/opds/tags?page=4&size=2", headers=basic(ADMIN_NAME, ADMIN_PASS))
tags_p4 = parse(r.content)
tags_rels4 = set(link_map(tags_p4))
check(len(tags_p4.findall(f"{ATOM}entry")) == 1, "the tags feed's last page holds the remainder")
check("next" not in tags_rels4 and "previous" in tags_rels4, "the tags feed's last page has previous but no next")

r = client.get("/opds/categories?page=1&size=1", headers=basic(ADMIN_NAME, ADMIN_PASS))
cats_p1 = parse(r.content)
check(len(cats_p1.findall(f"{ATOM}entry")) == 1, "the categories feed paginates")
check("next" in set(link_map(cats_p1)), "the two-category feed's page 1 has next")
r = client.get("/opds/categories?page=2&size=1", headers=basic(ADMIN_NAME, ADMIN_PASS))
cats_p2 = parse(r.content)
check(len(cats_p2.findall(f"{ATOM}entry")) == 1, "the categories feed's page 2 holds the second category")
check("next" not in set(link_map(cats_p2)), "the categories feed's last page has no next")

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
alpha_categories = [
    str(c.get("term") or "") for c in alpha_entry.findall(f"{ATOM}category")
]
check(SPECIAL_TAG in alpha_categories, "a special-character tag survives as an escaped category term", str(alpha_categories))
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
    r.status_code == 200 and entry_titles(parse(r.content)) == [ALPHA_TITLE],
    "a tag carrying `/` stays browsable (path-converter route)",
    f"status={r.status_code} titles={entry_titles(parse(r.content)) if r.status_code == 200 else ''}",
)
# Tags with spaces and with XML-special characters: the index hrefs stay
# encoded, the ids stay legal IRIs (no bare spaces), and the feeds resolve.
r = client.get("/opds/tags/spaced%20tag", headers=basic(ADMIN_NAME, ADMIN_PASS))
spaced_feed = parse(r.content)
check(
    r.status_code == 200 and entry_titles(spaced_feed) == ["Gamma Child Gallery"],
    "a tag with a space stays browsable through its %20 href",
    f"status={r.status_code}",
)
spaced_self = link_map(spaced_feed).get("self", [])
check(
    bool(spaced_self) and "spaced%20tag" in str(spaced_self[0].get("href") or "")
    and " " not in str(spaced_self[0].get("href") or ""),
    "the self link revisits the encoded path unchanged (no re-decoding)",
    str(spaced_self[0].get("href") if spaced_self else ""),
)
r = client.get("/opds/tags", headers=basic(ADMIN_NAME, ADMIN_PASS))
tags_index = parse(r.content)
tag_index_titles = entry_titles(tags_index)
check(SPECIAL_TAG in tag_index_titles, "the tags index lists the special-character tag", str(tag_index_titles))
tag_index_ids = [str(e.findtext(f"{ATOM}id") or "") for e in tags_index.findall(f"{ATOM}entry")]
check(
    all(" " not in i for i in tag_index_ids) and any(i.endswith("spaced%20tag") for i in tag_index_ids),
    "tag entry ids are encoded IRIs without bare spaces",
    str(tag_index_ids),
)
r = client.get("/opds/tags/sp%3Ce%3E%26%22q%27r", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(
    r.status_code == 200 and entry_titles(parse(r.content)) == [ALPHA_TITLE],
    "a tag carrying <>&\"' stays browsable through its encoded href",
    f"status={r.status_code}",
)

# ---------------------------------------------------------------------------
# Stage: R1 -- feed-level dynamic ids are legal IRIs (raw values never leak).
# ---------------------------------------------------------------------------

print("\n--- feed-level dynamic ids (R1) ---")


def _href_path(href: str) -> str:
    """Turn an absolute self/next link back into a TestClient path+query."""
    parsed = urllib.parse.urlparse(str(href or ""))
    return parsed.path + ("?" + parsed.query if parsed.query else "")


def _feed_id(root: ET.Element) -> str:
    return str(root.findtext(f"{ATOM}id") or "")


# (index url, entry title, expected index entry id, expected feed id, target url)
# The index entry and its target feed use distinct id namespaces; both must
# be legal IRIs (RFC 4287 section 4.2.6) and encode the SAME raw value once.
R1_CASES = (
    (
        "/opds/tags", SPACED_TAG,
        "urn:zinglib:tag:spaced%20tag", "urn:zinglib:feed:tag:spaced%20tag",
        "/opds/tags/spaced%20tag",
    ),
    (
        "/opds/tags", SPECIAL_TAG,
        "urn:zinglib:tag:sp%3Ce%3E%26%22q%27r", "urn:zinglib:feed:tag:sp%3Ce%3E%26%22q%27r",
        "/opds/tags/sp%3Ce%3E%26%22q%27r",
    ),
    (
        "/opds/tags",
        # The index query lowercases tags (SQL `lower()`), so the id encodes
        # the lowercased value: literal%2fslash -> literal%252fslash.
        "literal%2fslash",
        # The index encodes the value once; the {tag:path} route double-decodes
        # `%252F` into a slash, so the target feed's id encodes that decoded
        # value. Both are legal IRIs and stable across revisits/pages.
        "urn:zinglib:tag:literal%252fslash", "urn:zinglib:feed:tag:literal%2Fslash",
        "/opds/tags/literal%252fslash",
    ),
    (
        "/opds/tags", "zing10tag/slash",
        "urn:zinglib:tag:zing10tag%2Fslash", "urn:zinglib:feed:tag:zing10tag%2Fslash",
        "/opds/tags/zing10tag%2Fslash",
    ),
    (
        "/opds/categories", "two words",
        "urn:zinglib:cat:two%20words", "urn:zinglib:feed:category:two%20words",
        "/opds/categories/two%20words",
    ),
    (
        "/opds/folders", "one two",
        "urn:zinglib:folder:one%20two", "urn:zinglib:feed:folder:one%20two",
        "/opds/folders/one%20two",
    ),
)
for index_url, entry_title, expected_index_id, expected_feed_id, target_url in R1_CASES:
    index_entries = parse(client.get(index_url, headers=AUTH_H).content).findall(f"{ATOM}entry")
    indexed = next(
        (e for e in index_entries if str(e.findtext(f"{ATOM}title") or "") == entry_title),
        None,
    )
    check(indexed is not None, f"{index_url}: index lists {entry_title!r}")
    if indexed is not None:
        index_id = str(indexed.findtext(f"{ATOM}id") or "")
        check(index_id == expected_index_id, f"{index_url}: index entry id is an encoded IRI", index_id)
    target = client.get(target_url, headers=AUTH_H)
    check(target.status_code == 200, f"the target feed opens: {target_url}", f"status={target.status_code}")
    if target.status_code != 200:
        continue
    target_root = parse(target.content)
    target_id = _feed_id(target_root)
    check(target_id == expected_feed_id, f"{target_url}: feed id is an encoded IRI", target_id)
    check(
        not any(ch.isspace() for ch in target_id)
        and "<" not in target_id and ">" not in target_id and '"' not in target_id,
        f"{target_url}: the feed id has no bare spaces / illegal IRI chars",
        target_id,
    )
    # Follow the self link and a later page: the feed's identity must stay put.
    self_links = link_map(target_root).get("self", [])
    check(bool(self_links), f"{target_url}: self link exists")
    if self_links:
        revisited = parse(client.get(_href_path(str(self_links[0].get("href") or "")), headers=AUTH_H).content)
        check(
            _feed_id(revisited) == target_id,
            f"{target_url}: revisiting self keeps the feed id",
            _feed_id(revisited),
        )
    paged = client.get(target_url + ("&" if "?" in target_url else "?") + "page=2&size=1", headers=AUTH_H)
    if paged.status_code == 200:
        check(
            _feed_id(parse(paged.content)) == target_id,
            f"{target_url}: paginating keeps the feed id",
            _feed_id(parse(paged.content)),
        )

# ---------------------------------------------------------------------------
# Stage: folders.
# ---------------------------------------------------------------------------

print("\n--- folder navigation ---")
# OPDS 1.2 §2 split: the root owns sub-folders, so /opds/folders is a
# NAVIGATION feed -- sub-folder entries plus one "works at this level"
# entry; a folder WITHOUT sub-folders serves its works as acquisition.
r = client.get("/opds/folders", headers=basic(ADMIN_NAME, ADMIN_PASS))
folders_feed = parse(r.content)
check(
    r.headers.get("content-type") == ATOM_NAV_TYPE,
    "the root folders feed is a navigation feed (the root owns sub-folders)",
    str(r.headers.get("content-type")),
)
folder_titles = entry_titles(folders_feed)
check(
    "zing10-parent" in folder_titles and "zing10-deep" in folder_titles,
    "the folder index lists the sub-folders as navigation entries",
    str(folder_titles),
)
folder_entries = {
    str(e.findtext(f"{ATOM}title") or ""): e for e in folders_feed.findall(f"{ATOM}entry")
}
root_works_entry = folder_entries.get("Works at library root")
check(root_works_entry is not None, "the folders feed offers a 'works at this level' entry", str(sorted(folder_entries)))
if root_works_entry is not None:
    rw_sub = root_works_entry.find(f"{ATOM}link[@rel='subsection']")
    check(
        rw_sub is not None and str(rw_sub.get("href") or "").endswith("/opds/works")
        and str(rw_sub.get("type") or "") == ATOM_ACQ_TYPE,
        "the works entry links the root works feed with a matching type",
        str(rw_sub.get("href") if rw_sub is not None else ""),
    )
parent_entry = folder_entries.get("zing10-parent")
deep_entry = folder_entries.get("zing10-deep")
if parent_entry is not None and deep_entry is not None:
    p_sub = parent_entry.find(f"{ATOM}link[@rel='subsection']")
    d_sub = deep_entry.find(f"{ATOM}link[@rel='subsection']")
    # Entry link types match the TARGET feed's kind: zing10-parent has no
    # sub-folders (acquisition feed), zing10-deep owns level2 (navigation).
    check(
        p_sub is not None and str(p_sub.get("type") or "") == ATOM_ACQ_TYPE,
        "the zing10-parent entry's subsection type is acquisition (its feed has works only)",
        str(p_sub.get("type") if p_sub is not None else ""),
    )
    check(
        d_sub is not None and str(d_sub.get("type") or "") == ATOM_NAV_TYPE,
        "the zing10-deep entry's subsection type is navigation (it owns sub-folders)",
        str(d_sub.get("type") if d_sub is not None else ""),
    )
folders_start = [l for l in folders_feed.findall(f"{ATOM}link") if l.get("rel") == "start"]
check(
    bool(folders_start) and str(folders_start[0].get("href") or "").endswith("/opds"),
    "the folders feed carries a start link back to /opds",
    str(folders_start[0].get("href") if folders_start else ""),
)

# The navigation stream paginates on its own: follow `next` page by page and
# verify every entry appears exactly once (no repeated nav batch, no gap).
nav_seen: list[str] = []
nav_page_url = "/opds/folders?size=1"
nav_pages = 0
while nav_page_url is not None and nav_pages < 8:
    r = client.get(nav_page_url, headers=basic(ADMIN_NAME, ADMIN_PASS))
    check(r.status_code == 200, f"folders nav page follows ({nav_page_url})", f"status={r.status_code}")
    page_feed = parse(r.content)
    nav_seen.extend(entry_titles(page_feed))
    nav_pages += 1
    next_links = [l for l in page_feed.findall(f"{ATOM}link") if l.get("rel") == "next"]
    nav_page_url = str(next_links[0].get("href") or "") if next_links else None
check(nav_pages == 4, "the root folders feed has exactly 4 entries (3 sub-folders + works)", f"{nav_pages} pages")
check(len(nav_seen) == len(set(nav_seen)), "no nav entry repeats across pages", str(nav_seen))
check(
    set(nav_seen) == {"zing10-parent", "zing10-deep", "one two", "Works at library root"},
    "the paginated nav stream holds exactly the folder structure",
    str(nav_seen),
)

# The works stream is a SEPARATE acquisition feed: follow it page by page and
# check paths, ids, types and the entry constraints on every page.
works_seen_ids: list[str] = []
works_seen_titles: list[str] = []
works_page_url = "/opds/works?size=1"
works_pages = 0
while works_page_url is not None and works_pages < 8:
    r = client.get(works_page_url, headers=basic(ADMIN_NAME, ADMIN_PASS))
    check(r.status_code == 200, f"works feed page follows ({works_page_url})", f"status={r.status_code}")
    check(
        r.headers.get("content-type") == ATOM_ACQ_TYPE,
        "the works feed is an acquisition feed",
        str(r.headers.get("content-type")),
    )
    page_feed = parse(r.content)
    page_entries = page_feed.findall(f"{ATOM}entry")
    check(len(page_entries) == 1, "one work per page (size=1)")
    for e in page_entries:
        works_seen_ids.append(str(e.findtext(f"{ATOM}id") or ""))
        works_seen_titles.append(str(e.findtext(f"{ATOM}title") or ""))
        check(e.find(f"{ATOM}author") is not None, "every work entry carries an author")
        check((e.findtext(f"{ATOM}content") or "").strip() != "", "every work entry carries content")
        elinks = link_map(e)
        check(
            bool(elinks.get("http://opds-spec.org/acquisition")) and bool(elinks.get("http://vaemendis.net/opds-pse/stream")),
            "every root work entry carries acquisition + PSE links",
        )
        check(e.find(f"{ATOM}link[@rel='subsection']") is None, "works entries are not navigation entries")
    next_links = [l for l in page_feed.findall(f"{ATOM}link") if l.get("rel") == "next"]
    works_page_url = str(next_links[0].get("href") or "") if next_links else None
    works_pages += 1
check(works_pages == 4, "the root works feed paginates 4 direct works one by one", f"{works_pages} pages")
check(len(set(works_seen_ids)) == 4, "work ids are unique across the whole stream", str(works_seen_ids))
dup_titles = [t for t in works_seen_titles if t == "Dup Title Gallery"]
check(len(dup_titles) == 2, "two same-title works both appear", str(works_seen_titles))
dup_ids = [i for i, t in zip(works_seen_ids, works_seen_titles) if t == "Dup Title Gallery"]
check(len(set(dup_ids)) == 2, "the same-title works carry DISTINCT ids", str(dup_ids))
check(ALPHA_TITLE in works_seen_titles and "Beta CBZ Gallery" in works_seen_titles, "root-level galleries and archives are both in the works feed")

# AB's literal re-verification: the parent folder (a gallery folder, no
# sub-folders) serves acquisition directly -- one work entry, with download
# and PSE, no subsection entry, no next.
r = client.get("/opds/folders/zing10-parent?size=1", headers=basic(ADMIN_NAME, ADMIN_PASS))
parent_feed = parse(r.content)
check(
    r.status_code == 200 and r.headers.get("content-type") == ATOM_ACQ_TYPE,
    "a folder without sub-folders serves acquisition directly",
    str(r.headers.get("content-type")),
)
parent_entries = parent_feed.findall(f"{ATOM}entry")
check(len(parent_entries) == 1, "the parent folder's page holds exactly its one work", str(entry_titles(parent_feed)))
if parent_entries:
    pe_links = link_map(parent_entries[0])
    check(
        str(parent_entries[0].findtext(f"{ATOM}title") or "") == "Gamma Child Gallery"
        and bool(pe_links.get("http://opds-spec.org/acquisition"))
        and bool(pe_links.get("http://vaemendis.net/opds-pse/stream"))
        and parent_entries[0].find(f"{ATOM}link[@rel='subsection']") is None,
        "the parent's only entry is the gallery work with download + PSE links",
        str(entry_titles(parent_feed)),
    )
check("next" not in set(link_map(parent_feed)), "the parent folder's single-work feed has no next link")

# The deep folder: navigation feed (level2 + works entry); both streams
# reachable and correctly typed.
r = client.get("/opds/folders/zing10-deep", headers=basic(ADMIN_NAME, ADMIN_PASS))
deep_feed = parse(r.content)
check(
    r.status_code == 200 and r.headers.get("content-type") == ATOM_NAV_TYPE,
    "the deep folder feed is a navigation feed (it owns level2)",
    str(r.headers.get("content-type")),
)
deep_titles = entry_titles(deep_feed)
check(
    "level2" in deep_titles and "Works in zing10-deep" in deep_titles,
    "the deep folders feed lists the sub-folder and the works entry",
    str(deep_titles),
)
deep_works_entry = next(
    (e for e in deep_feed.findall(f"{ATOM}entry") if str(e.findtext(f"{ATOM}title") or "") == "Works in zing10-deep"),
    None,
)
if deep_works_entry is not None:
    dw_sub = deep_works_entry.find(f"{ATOM}link[@rel='subsection']")
    check(
        dw_sub is not None and "/opds/works/zing10-deep" in str(dw_sub.get("href") or ""),
        "the deep works entry links /opds/works/zing10-deep",
        str(dw_sub.get("href") if dw_sub is not None else ""),
    )
r = client.get("/opds/folders/zing10-deep/level2", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(
    r.status_code == 200 and r.headers.get("content-type") == ATOM_ACQ_TYPE
    and entry_titles(parse(r.content)) == ["Level3 Deep Gallery"],
    "the nested level2 folder serves acquisition with exactly its gallery",
    f"status={r.status_code} ct={r.headers.get('content-type')}",
)
r = client.get("/opds/works/zing10-deep", headers=basic(ADMIN_NAME, ADMIN_PASS))
check(
    r.status_code == 200 and entry_titles(parse(r.content)) == ["Deep Archive Gallery"],
    "the deep folder's direct archive is reachable as a work",
    str(entry_titles(parse(r.content))),
)
r = client.get("/opds/books/zing10-dup-two/download", headers=basic(ADMIN_NAME, ADMIN_PASS))
with zipfile.ZipFile(BytesIO(r.content)) as zf:
    check(r.status_code == 200 and len(zf.namelist()) == 1, "the second same-title work downloads on its own", str(zf.namelist()))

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
check(len(page2.findall(f"{ATOM}entry")) == 2, "a middle page holds a full `size` batch")
check({"self", "first", "previous", "next"} <= rels2, "a middle page carries self / first / previous / next", str(sorted(rels2)))

# Eight works / size 2 -> page 4 is the last one and holds a full final batch.
r = client.get("/opds/all?page=4&size=2", headers=basic(ADMIN_NAME, ADMIN_PASS))
page4 = parse(r.content)
rels4 = set(link_map(page4))
check(len(page4.findall(f"{ATOM}entry")) == 2, "the last page holds the final batch")
check({"self", "first", "previous"} <= rels4, "the last page carries self / first / previous", str(sorted(rels4)))
check("next" not in rels4, "the last page carries no next link")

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
    "/opds/works",
    "/opds/search?q=zing10tag",
):
    feed_root = parse(client.get(feed_url, headers=AUTH_H).content)
    feed_author = feed_root.find(f"{ATOM}author")
    check(
        feed_author is not None and bool(feed_author.findtext(f"{ATOM}name")),
        f"{feed_url} carries a feed-level author",
    )
    feed_entries = feed_root.findall(f"{ATOM}entry")
    entries_without_author = [
        str(e.findtext(f"{ATOM}title") or "?")
        for e in feed_entries
        if not (e.find(f"{ATOM}author") is not None and (e.find(f"{ATOM}author").findtext(f"{ATOM}name") or ""))
    ]
    check(not entries_without_author, f"{feed_url}: every entry carries an author", str(entries_without_author))
    entries_without_content = [
        str(e.findtext(f"{ATOM}title") or "?")
        for e in feed_entries
        if not ((e.findtext(f"{ATOM}content") or "").strip())
    ]
    check(not entries_without_content, f"{feed_url}: every entry carries meaningful atom:content", str(entries_without_content))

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
# Snapshot `app_config` before mutating it and restore it in `finally`: this
# suite uses an ephemeral DATA_UI_RUNTIME_DIR whose Fernet key is deleted on
# exit, so leaving encrypted `app_config` rows in a shared CI database would
# poison subsequent test modules.
from webapi.core.constants import APP_CONFIG_FILE, CONFIG_SCOPE  # noqa: E402

with psycopg.connect(DSN) as conn:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT scope, key, value, value_type, is_secret, description, created_at, updated_at "
            "FROM app_config WHERE scope = %s",
            (CONFIG_SCOPE,),
        )
        _prev_app_config_rows = cur.fetchall()

try:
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
finally:
    with psycopg.connect(DSN) as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM app_config WHERE scope = %s", (CONFIG_SCOPE,))
            for row in _prev_app_config_rows:
                cur.execute(
                    "INSERT INTO app_config(scope, key, value, value_type, is_secret, description, created_at, updated_at) "
                    "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                    row,
                )
        conn.commit()
    APP_CONFIG_FILE.unlink(missing_ok=True)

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
    "/opds/works",
    "/opds/works/zing10-deep",
    "/opds/folders/zing10-deep",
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
