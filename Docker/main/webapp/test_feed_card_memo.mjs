// ZING-14 (review blocker 1): constrained render isolation for the feed grid.
//
// An append re-runs DashboardScopePage's render function for the whole list;
// without a memo every existing card's subtree is patched again -- the O(N^2)
// tail of the ZING-12 scroll storm that ZING-15's FeedCard extraction
// finishes. These tests pin the v-memo dependency set to exactly what one
// card's subtree reads, and the preview store's publish counter that lets a
// memoized card still react to its progress denominator (a reactive Map's
// identity never changes, so the Map alone can never be a working dep).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { createPinia, setActivePinia } from "pinia";

import { usePreviewProgressStore } from "./src/stores/previewProgressStore.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const dash = read("./src/views/DashboardScopePage.vue");
const store = read("./src/stores/dashboardStore.js");

test("the grid cards carry a constrained v-memo", () => {
  const m = /v-for="\(item, itemIndex\) in filteredHomeItems"[\s\S]{0,900}?v-memo="\[([^\]]+)\]"/.exec(dash);
  assert.ok(m, "the v-for grid cell declares a v-memo");
  const deps = m[1].split(",").map((x) => x.trim());
  // Every dependency is one real read of the card's subtree: the row object
  // (favourited/rated/hydrated patches replace it), its index and the
  // layout state feeding feedCellStyle, the category map and config behind
  // the title/subtitle text, and the progress publish counter behind the
  // capsule. Nothing else belongs in the list -- that is what keeps an
  // append from invalidating existing cards.
  for (const dep of [
    "item",
    "itemIndex",
    "homeViewMode",
    "dualScreenActive",
    "showMobilePreview",
    "categoryMap",
    "config",
    "feedProgressVersion",
  ]) {
    assert.ok(deps.includes(dep), `the memo depends on ${dep}`);
  }
  assert.equal(deps.length, 8, "the memo stays constrained to the card's read surface");
});

test("the progress store publishes a version counter", () => {
  setActivePinia(createPinia());
  const s = usePreviewProgressStore();
  assert.equal(s.publishVersion, 0);
  s.publish({ arcid: "a", total: 10 });
  assert.ok(s.publishVersion > 0, "a denominator publish bumps the counter");
  const v1 = s.publishVersion;
  s.publish({ arcid: "", total: 10 });
  assert.equal(s.publishVersion, v1, "an empty key writes nothing and bumps nothing");
  s.publish({ arcid: "b", page: 3 });
  assert.ok(s.publishVersion > v1, "a page publish bumps the counter too");
  assert.equal(s.progressPercent({ arcid: "a", raw: { bookmark: 3 } }), 30);
});

test("the dashboard store surfaces the counter for the memo", () => {
  assert.match(store, /const feedProgressVersion = computed\(\(\) => usePreviewProgressStore\(\)\.publishVersion\)/);
  assert.match(store, /feedProgressVersion,/, "the store returns it for the template");
});