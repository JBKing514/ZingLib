/**
 * ZING-22: the draft + payload layer of the PreviewCard edit-mode variant.
 *
 * The edit variant replaces the quick-add dialog with an in-place form inside
 * the preview pane. This module owns the pure half of that form: turning a feed
 * row into an editable draft, diffing the draft back against the row it came
 * from, and composing the `POST /api/local-lib/meta/batch-update` payload. The
 * editor component (PreviewCardMetaEditor.vue) owns the UI; everything here is
 * plain data so it can be unit-tested without a DOM.
 *
 * Which tags the editor owns:
 * - `favorited` / `system:*` are system bookkeeping, never hand-editable here;
 * - `category:*` belongs to the category select (set_category / clear_category),
 *   so it is NOT listed as an ordinary tag -- deleting it as a tag while the
 *   select still shows a category would leave "tag gone, category still there".
 *
 * The payload carries ONLY the fields that differ from the draft's initial
 * snapshot: tags go out as `add_user_tags` / `remove_user_tags` (already in
 * namespaced form), the title as `set_user_title` / `clear_user_title`, the
 * category as `set_category` / `clear_category`. An empty diff sends nothing.
 */

import { sameTag } from "./metaEditMerge.js";

/** The tags the edit form owns: everything except system and category tags. */
export function editableTagsOf(item) {
  const tags = Array.isArray(item?.tags) ? item.tags : [];
  return tags
    .map((x) => String(x || "").trim())
    .filter(Boolean)
    .filter((t) => {
      const s = t.toLowerCase();
      if (s === "favorited") return false;
      if (s.startsWith("system:")) return false;
      if (s.startsWith("category:")) return false;
      return true;
    });
}

/**
 * The editable draft of one feed row. The row's own `user_title` / `category`
 * fields are the server's resolved view (user_title falls back to the official
 * title, category falls back to `raw.eh_raw.category`), so the draft seeds
 * from them and the save diffs against exactly what is on screen.
 */
export function buildMetaEditDraft(item) {
  return {
    userTitle: String(item?.user_title || "").trim(),
    category: String(item?.category || "").trim().toLowerCase(),
    tags: editableTagsOf(item),
  };
}

/**
 * Diff a draft against its initial snapshot and compose the batch-update
 * payload. Returns `{ changed, payload }`; `payload.namespace` always carries
 * the composer's default namespace so a late bare add still merges canonically.
 */
export function composeMetaEditPayload(initial, draft, options = {}) {
  const defaultNs = String(options.defaultNamespace || "other").trim().toLowerCase() || "other";
  const initialTags = Array.isArray(initial?.tags) ? initial.tags : [];
  const draftTags = Array.isArray(draft?.tags) ? draft.tags : [];

  // Identity-aware diffing (`sameTag`): the namespace is part of a tag's
  // identity, so `female:眼镜` -> `male:眼镜` is a remove + add pair, while
  // re-spelling `female:眼镜` as the legacy bare `眼镜` (or the other way
  // round) still diffs to nothing instead of a churn pair.
  const removeTags = initialTags.filter((t) => !draftTags.some((d) => sameTag(t, d)));
  const addTags = draftTags.filter((t) => !initialTags.some((i) => sameTag(t, i)));

  const payload = { namespace: defaultNs };
  if (addTags.length) payload.add_user_tags = addTags;
  if (removeTags.length) payload.remove_user_tags = removeTags;

  const initialTitle = String(initial?.userTitle || "").trim();
  const draftTitle = String(draft?.userTitle || "").trim();
  if (draftTitle !== initialTitle) {
    if (draftTitle) payload.set_user_title = draftTitle;
    else payload.clear_user_title = true;
  }

  const initialCategory = String(initial?.category || "").trim().toLowerCase();
  const draftCategory = String(draft?.category || "").trim().toLowerCase();
  if (draftCategory !== initialCategory) {
    if (draftCategory) payload.set_category = draftCategory;
    else payload.clear_category = true;
  }

  const changed = Boolean(
    payload.add_user_tags
    || payload.remove_user_tags
    || Object.prototype.hasOwnProperty.call(payload, "set_user_title")
    || payload.clear_user_title
    || payload.set_category
    || payload.clear_category,
  );
  return { changed, payload };
}
