// Round 59b: editing a gallery's metadata from the preview card must refresh
// *that card*, not the dashboard. ZING-22 moved the edit into the card's
// in-place edit variant -- the merge contract below is unchanged, only the
// page-level entry point is (`applyQuickTagDialog` -> `onPreviewMetaUpdated`).
//
// The old quick-add dialog used to call `resetHomeFeed()`, which does refresh
// the card -- by throwing away and re-fetching every other row, dropping the
// scroll position and flickering the grid, for a change that touched one
// gallery. The replacement folds the batch-update *deltas* into the row
// already on screen, so this file pins the merge.
//
// The row's derived fields matter here: the backend builds `tags` as
// `base_tags + extras + user_tags` and `title` as `user_title || official_title`
// (see `search_service._item_from_work`), so a merge that only stored a
// `user_tags` array would leave the card unchanged.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { mergeMetaEditIntoItem } from "./src/utils/metaEditMerge.js";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

const row = (extra = {}) => ({
  arcid: "local-abc123",
  source: "works",
  title: "官方标题",
  official_title: "官方标题",
  user_title: "",
  tags: ["female:眼镜", "language:chinese", "category:doujinshi"],
  category: "doujinshi",
  ...extra,
});

test("an added tag lands on the row in its namespaced form", () => {
  const out = mergeMetaEditIntoItem(row(), {
    arcid: "local-abc123",
    ok: true,
    added_user_tags: ["female:丝袜"],
    removed_user_tags: [],
    namespace: "female",
  });
  assert.deepEqual(out.tags, ["female:眼镜", "language:chinese", "category:doujinshi", "female:丝袜"]);
  // The card is the one on screen, and the merge must not mutate it in place:
  // `patchHomeItem` needs a new object to see the change.
  assert.notEqual(out, row(), "a new row, not a mutation");
});

test("a bare value is canonicalised with the dialog's namespace", () => {
  const out = mergeMetaEditIntoItem(row(), {
    arcid: "local-abc123",
    ok: true,
    added_user_tags: ["丝袜"],
    removed_user_tags: [],
    namespace: "female",
  });
  assert.ok(out.tags.includes("female:丝袜"), `expected female:丝袜 in ${JSON.stringify(out.tags)}`);
  assert.ok(!out.tags.includes("丝袜"), "not stored bare");
});

test("re-adding a tag does not duplicate it, in either spelling", () => {
  const exact = mergeMetaEditIntoItem(row(), {
    arcid: "local-abc123", ok: true, added_user_tags: ["female:眼镜"], removed_user_tags: [], namespace: "female",
  });
  assert.equal(exact.tags.filter(t => t === "female:眼镜").length, 1, "no duplicate");
  assert.equal(exact.tags.length, 3, "and nothing was appended");

  // A pre-namespace row may hold the bare value; the canonical form replaces it
  // rather than sitting next to it.
  const bare = mergeMetaEditIntoItem(row({ tags: ["眼镜", "language:chinese"] }), {
    arcid: "local-abc123", ok: true, added_user_tags: ["female:眼镜"], removed_user_tags: [], namespace: "female",
  });
  assert.deepEqual(bare.tags, ["language:chinese", "female:眼镜"], "the bare spelling is replaced");
});

test("a removal drops both the namespaced and the bare spelling", () => {
  const out = mergeMetaEditIntoItem(row({ tags: ["female:眼镜", "眼镜", "language:chinese"] }), {
    arcid: "local-abc123", ok: true, added_user_tags: [], removed_user_tags: ["female:眼镜"], namespace: "female",
  });
  assert.deepEqual(out.tags, ["language:chinese"], "no spelling survives");
});

test("a tag that is both added and removed ends up present", () => {
  // The server applies the add after the remove, so the merge has to agree --
  // otherwise the card and a later refresh would disagree about the same edit.
  const out = mergeMetaEditIntoItem(row(), {
    arcid: "local-abc123", ok: true,
    added_user_tags: ["female:眼镜"], removed_user_tags: ["female:眼镜"], namespace: "female",
  });
  assert.ok(out.tags.includes("female:眼镜"), "present");
  assert.equal(out.tags.filter(t => t === "female:眼镜").length, 1, "and exactly once");
});

test("the display title follows user_title and falls back when it is cleared", () => {
  const set = mergeMetaEditIntoItem(row(), {
    arcid: "local-abc123", ok: true, added_user_tags: [], removed_user_tags: [],
    namespace: "other", user_title: "我的标题",
  });
  assert.equal(set.user_title, "我的标题");
  assert.equal(set.title, "我的标题", "the user's title wins");

  const cleared = mergeMetaEditIntoItem(set, {
    arcid: "local-abc123", ok: true, added_user_tags: [], removed_user_tags: [],
    namespace: "other", user_title: "",
  });
  assert.equal(cleared.title, "官方标题", "clearing falls back to the official title");
  // The official title is the server's view of the file and is never touched.
  assert.equal(cleared.official_title, "官方标题");
});

test("the category pill is re-derived from the rewritten tag set", () => {
  // Replacing the category tag moves the pill.
  const swapped = mergeMetaEditIntoItem(row({ tags: ["language:chinese", "category:manga"], category: "manga" }), {
    arcid: "local-abc123", ok: true, added_user_tags: ["category:doujinshi"], removed_user_tags: ["category:manga"], namespace: "category",
  });
  assert.equal(swapped.category, "doujinshi", "the pill follows the tag");

  // Dropping it leaves whatever the row already resolved to. The backend falls
  // back to `raw.eh_raw.category` when no `category:` tag is present
  // (`_category_from_tags(tags, _raw_category(row))`), so an empty string would
  // be a *pessimistic* guess: the pill may legitimately stay. The merge must not
  // invent an empty category the server would not return.
  const dropped = mergeMetaEditIntoItem(row(), {
    arcid: "local-abc123", ok: true, added_user_tags: [], removed_user_tags: ["category:doujinshi"], namespace: "other",
  });
  assert.ok(!dropped.tags.some(t => t.startsWith("category:")), "the tag is gone");
  assert.equal(dropped.category, "doujinshi", "but the row keeps the category it had resolved to");
});

test("an edit that names another row, or failed, changes nothing", () => {
  const original = row();
  assert.equal(mergeMetaEditIntoItem(original, {
    arcid: "local-other", ok: true, added_user_tags: ["female:x"], removed_user_tags: [], namespace: "female",
  }), original, "a different arcid is left alone");
  assert.equal(mergeMetaEditIntoItem(original, {
    arcid: "local-abc123", ok: false, added_user_tags: ["female:x"], removed_user_tags: [], namespace: "female",
  }), original, "a failed row is not partially applied");
  assert.equal(mergeMetaEditIntoItem(null, { arcid: "local-abc123", ok: true }), null, "and a missing row is safe");
  assert.equal(mergeMetaEditIntoItem(original, null), original, "as is a missing edit");
});

// ZING-22 review B1: a category-only change travels as set/clear flags with
// EMPTY add/remove tag lists -- the answer's own `category` field is the only
// carrier of the rewrite. These pin the REAL response shape.
test("set_category rewrites the card's category tag from the answer alone (B1)", () => {
  const out = mergeMetaEditIntoItem(row(), {
    arcid: "local-abc123", ok: true,
    added_user_tags: [], removed_user_tags: [],
    namespace: "category", user_title: "", category: "manga",
  });
  assert.equal(out.category, "manga", "the pill follows the answer");
  assert.ok(out.tags.includes("category:manga"), "the new tag re-enters");
  assert.ok(!out.tags.includes("category:doujinshi"), "the old spelling is gone");
  assert.deepEqual(
    out.tags.filter((t) => t.toLowerCase().startsWith("category:")),
    ["category:manga"],
    "exactly one canonical category tag",
  );
});

test("clear_category empties the pill AND drops the tag (B1)", () => {
  const cleared = mergeMetaEditIntoItem(row(), {
    arcid: "local-abc123", ok: true,
    added_user_tags: [], removed_user_tags: [],
    namespace: "category", user_title: "", category: "",
  });
  assert.equal(cleared.category, "", "the pill is cleared, not kept");
  assert.ok(!cleared.tags.some((t) => t.toLowerCase().startsWith("category:")), "and no category tag survives");

  // An edit that says NOTHING about the category keeps the row's resolved
  // value (the backend falls back to `raw.eh_raw.category`).
  const untouched = mergeMetaEditIntoItem(row(), {
    arcid: "local-abc123", ok: true, added_user_tags: [], removed_user_tags: ["category:doujinshi"],
    namespace: "other",
  });
  assert.equal(untouched.category, "doujinshi", "an edit silent about the category keeps the row's value");
});

// ZING-22 review B2: the namespace is part of a tag's identity.
test("cross-namespace same-value tags stay distinct (B2)", () => {
  const base = row();
  const add = mergeMetaEditIntoItem(base, {
    arcid: "local-abc123", ok: true,
    added_user_tags: ["male:眼镜"], removed_user_tags: [], namespace: "male",
  });
  assert.ok(add.tags.includes("female:眼镜"), "the other namespace survives the add");
  assert.ok(add.tags.includes("male:眼镜"), "and the new tag lands");
  const swap = mergeMetaEditIntoItem(base, {
    arcid: "local-abc123", ok: true,
    added_user_tags: ["male:眼镜"], removed_user_tags: ["female:眼镜"], namespace: "male",
  });
  assert.ok(!swap.tags.includes("female:眼镜"), "the removed spelling is gone");
  assert.ok(swap.tags.includes("male:眼镜"), "and the new one is present");
});

// --- the wiring: the dashboard must not rebuild the feed -------------------

test("the edit-mode save handler patches the card instead of rebuilding the feed", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  const start = dash.indexOf("async onPreviewMetaUpdated(payload) {");
  assert.ok(start > 0, "the method is still there");
  const body = dash.slice(start, dash.indexOf("findMetaTargetItem(arcid) {", start));

  assert.match(body, /mergeMetaEditIntoItem\(/, "the deltas are folded in");
  assert.match(body, /this\.patchHomeItem\(merged\);/, "and pushed into the feed states through the store");
  assert.match(body, /payload\?\.edit/, "using the deltas the endpoint returned");
  assert.match(body, /this\.refreshOpenPreviewFromArcids\(arcid\);/, "and the open panes are re-pointed at the patched row");
  // The regression: a whole-feed rebuild must no longer be the normal path --
  // it sits behind the guards, never on the happy path.
  const guardAt = body.indexOf("if (!arcid || !edit) {");
  const resetAt = body.indexOf("await this.resetHomeFeed();");
  const mergeAt = body.indexOf("this.patchHomeItem(merged);");
  assert.ok(guardAt >= 0, "the guard branch exists");
  assert.ok(resetAt > guardAt, "the rebuild sits inside the guard branch");
  assert.ok(mergeAt > resetAt, "the happy path merges after the guard, without rebuilding");
  // Review round 1: an edited row nobody on screen holds (an overlay's
  // out-of-feed search result, already merged locally) skips the rebuild.
  assert.match(body, /if \(!target\) \{/, "an out-of-feed row skips the whole-feed rebuild");
});

test("the touched card is re-pointed, and the fallback still exists", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  assert.match(dash, /refreshOpenPreviewFromArcids\(arcid\) \{/, "a single-card refresh helper");
  assert.match(dash, /findMetaTargetItem\(arcid\) \{/, "and a lookup that finds the on-screen row");
  // The fallback matters: if the row cannot be found or the server refused the
  // edit, showing a stale card is worse than paying for a rebuild.
  assert.match(dash, /await this\.resetHomeFeed\(\);/, "the rebuild is still reachable as a fallback");
});
