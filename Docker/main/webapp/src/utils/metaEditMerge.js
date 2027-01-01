/**
 * Fold a metadata edit back into a single feed row.
 *
 * Why this exists: editing a gallery's metadata from the preview pane's quick-add
 * dialog must refresh *that card*, not the dashboard. The obvious shortcut --
 * re-running the home feed (`resetHomeFeed()`) -- does refresh the card, but it
 * also re-fetches and re-renders every row the user is looking at, drops the
 * scroll position, and makes the whole grid flicker for a change that touched
 * one gallery.
 *
 * The batch-update endpoint answers with the deltas it applied rather than the
 * row (`{arcid, ok, added_user_tags, removed_user_tags, user_title, category}`),
 * so the merge is done here against the row already on screen.
 *
 * The row's own fields are derived server-side in `_item_from_work`:
 *
 *   tags        = base_tags + extras + user_tags
 *   title       = user_title || official_title
 *   category    = the `category:<x>` tag
 *
 * so a merge has to touch the same derived fields, not just store a `user_tags`
 * array the row does not carry.
 */

/** A tag's identity for comparison: trimmed and case-folded. */
function tagKey(value) {
  return String(value ?? "").trim().toLowerCase();
}

/**
 * Drop the retired `user:` marker so a legacy spelling and its current one
 * compare as one identity (`user:female:x` -> `female:x`).
 */
function stripMarker(value) {
  const s = String(value ?? "").trim();
  if (!s.toLowerCase().startsWith("user:")) return s;
  const parts = s.split(":", 3);
  return parts.length >= 3 ? parts.slice(1).join(":") : s;
}

/** The value part of a tag with its namespace prefix stripped. */
function tagBareValue(value) {
  const s = stripMarker(value);
  const i = s.indexOf(":");
  return tagKey(i > 0 ? s.slice(i + 1) : s);
}

/**
 * Whether two tag spellings denote the SAME tag.
 *
 * The namespace is part of a tag's identity: `female:眼镜` and `male:眼镜`
 * are DIFFERENT tags (ZING-22 review B2). What stays compatible is the legacy
 * bare spelling: a bare value matches a namespaced tag whose value part equals
 * it (`眼镜` matches `female:眼镜`), while two namespaced tags match only when
 * their full keys are equal.
 */
export function sameTag(a, b) {
  const ka = tagKey(stripMarker(a));
  const kb = tagKey(stripMarker(b));
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const aBare = !ka.includes(":");
  const bBare = !kb.includes(":");
  if (aBare === bBare) return false;
  return tagBareValue(aBare ? b : a) === (aBare ? ka : kb);
}

/** Canonicalise an incoming add to the stored `namespace:value` shape. */
function canonicalTag(value, namespace) {
  const s = String(value ?? "").trim();
  if (!s || s.includes(":")) return s;
  const ns = String(namespace ?? "").trim();
  return ns ? `${ns}:${s}` : s;
}

/**
 * Apply a batch-update result to one feed row.
 *
 * Returns a **new** row, or the original untouched when the edit did not name
 * this row / failed, so callers can hand the result straight to
 * `patchHomeItem`. `official_title` is never touched: it is the server's view of
 * the file's own title, which this edit cannot change.
 */
export function mergeMetaEditIntoItem(item, edit) {
  if (!item || typeof item !== "object") return item;
  if (!edit || typeof edit !== "object" || edit.ok === false) return item;

  const arcid = String(item?.arcid || "").trim();
  const editArcid = String(edit?.arcid || "").trim();
  if (!arcid || !editArcid || arcid !== editArcid) return item;

  const rawAdds = Array.isArray(edit.added_user_tags) ? edit.added_user_tags : [];
  const rawRemoves = Array.isArray(edit.removed_user_tags) ? edit.removed_user_tags : [];
  const namespace = String(edit.namespace || "").trim();

  const current = Array.isArray(item.tags) ? item.tags : [];
  // One pass: drop what was removed, and drop any surviving spelling of a tag
  // that is being added, so the canonical form replaces it instead of sitting
  // next to it. Matching is identity-based (`sameTag`), not spelling-based:
  // a namespaced add must not evict a same-valued tag from ANOTHER namespace.
  // A tag that is both added and removed resolves to "present", which matches
  // the server, where the add is applied after the remove.
  const body = current.filter((t) => {
    const k = tagKey(t);
    if (!k) return false;
    if (rawRemoves.some((r) => sameTag(t, r))) return false;
    if (rawAdds.some((a) => sameTag(t, a))) return false;
    return true;
  });

  const addedCanonical = rawAdds.map((t) => canonicalTag(t, namespace)).filter(Boolean);
  const nextTags = [...body];
  for (const t of addedCanonical) {
    const k = tagKey(t);
    if (!k || nextTags.some((x) => sameTag(x, t))) continue;
    nextTags.push(t);
  }

  const next = { ...item, tags: nextTags };

  // `user_title` is the only title the edit can move; the display title follows
  // it and falls back to the official title when it is cleared.
  if (Object.prototype.hasOwnProperty.call(edit, "user_title")) {
    const nextUserTitle = String(edit.user_title ?? "").trim();
    next.user_title = nextUserTitle;
    next.title = nextUserTitle || String(item.official_title || "").trim();
  }

  // Category: the batch-update answer ALWAYS carries the server's resolved
  // `next_category`, while a category-only change travels as set/clear flags
  // with EMPTY add/remove tag lists -- so the tag rewrite is derived from the
  // answer, not from the (empty) tag deltas: every `category:*` spelling goes
  // and the answer's category re-enters as the single canonical tag; an empty
  // category clears both the pill and the tag (ZING-22 review B1). Reading the
  // pill off a surviving `category:` tag first used to keep the OLD category
  // whenever the rewrite left one behind. Only an edit that says NOTHING about
  // the category keeps the row's resolved value -- the backend falls back to
  // `raw.eh_raw.category` (`_category_from_tags(tags, _raw_category(row))`),
  // and an invented empty category would be a pessimistic guess.
  if (Object.prototype.hasOwnProperty.call(edit, "category")) {
    const nextCat = String(edit.category || "").trim().toLowerCase();
    const withoutCat = nextTags.filter((t) => !tagKey(t).startsWith("category:"));
    next.tags = nextCat ? [...withoutCat, `category:${nextCat}`] : withoutCat;
    next.category = nextCat;
  } else {
    const catTag = next.tags.find((t) => tagKey(t).startsWith("category:"));
    if (catTag) {
      next.category = tagKey(catTag).slice("category:".length);
    }
  }

  return next;
}
