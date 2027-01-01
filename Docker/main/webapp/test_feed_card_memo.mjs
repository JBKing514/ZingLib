// ZING-14 (review regressions 2+3, AB arbitration): the feed grid's v-memo
// stays a MINIMAL isolation.
//
// An append re-runs DashboardScopePage's render function for the whole list;
// without a memo every existing card's subtree is patched again -- the O(N^2)
// tail of the ZING-12 scroll storm that ZING-15's FeedCard extraction
// finishes. The memo carries exactly the `<v-col>`'s own props and loop
// locals; everything a card DISPLAYS beyond that (lang, config.*, category
// map, per-key progress entries) lives in the VCol/VCard default slot, which
// runs inside the child components' OWN render effects and tracks those reads
// per key/field. Two regressions are pinned shut here:
//   * the identity-stable `config` proxy container (or any container object)
//     as a dep -- it never invalidates and misleads readers;
//   * a global progress counter (`publishVersion` / `feedProgressVersion`)
//     as a shared dep -- one gallery's publish would re-render all N cards,
//     breaking "a single backfill must not re-render the whole list".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { createPinia, setActivePinia } from "pinia";

import { usePreviewProgressStore } from "./src/stores/previewProgressStore.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const dash = read("./src/views/DashboardScopePage.vue");
const store = read("./src/stores/dashboardStore.js");
const preview = read("./src/stores/previewProgressStore.js");

test("the grid cards carry a strictly constrained v-memo", () => {
  // ZING-16: the page now has TWO presentation branches -- paged (the
  // original full-list render) and the virtual window. Each branch's column
  // memo stays minimal; the virtual one additionally carries `localIndex`,
  // because the duo cell style's relative row derives from it and a window
  // shift must refresh the geometry.
  const paged = /v-for="\(item, itemIndex\) in filteredHomeItems"[\s\S]{0,1600}?v-memo="\[([^\]]+)\]"/.exec(dash);
  assert.ok(paged, "the paged v-for grid cell declares a v-memo");
  assert.deepEqual(
    paged[1].split(",").map((x) => x.trim()),
    ["item", "itemIndex", "homeViewMode", "dualScreenActive", "dualScreenActive && showMobilePreview", "feedGridDensity.duoPerPanel"],
    "exactly the cell's own props and loop locals plus the duo per-panel mapping -- ZING-15 narrowed the preview dep to the duo-only path that feeds `feedCellStyle`, so toggling the pane off-duo no longer invalidates every column; ZING-24 review #1 adds `feedGridDensity.duoPerPanel` because the DUO cell style pins gridColumn/gridRow to that mapping and a live density switch must refresh it (off-duo the value is the constant 2, so the dep never invalidates there); the card's own display reads track lang/config.*/categoryMap/progress keys inside FeedCard's render effect",
  );
  const virtual = /v-for="\(\{ item, itemIndex \}, localIndex\) in feedVirtualCards"[\s\S]{0,1600}?v-memo="\[([^\]]+)\]"/.exec(dash);
  assert.ok(virtual, "the virtual v-for grid cell declares a v-memo");
  assert.deepEqual(
    virtual[1].split(",").map((x) => x.trim()),
    ["item", "itemIndex", "localIndex", "homeViewMode", "dualScreenActive", "dualScreenActive && showMobilePreview", "feedGridDensity.duoPerPanel"],
    "the window-relative local index joins the deps: `feedCellStyle(itemIndex, localIndex)` derives the duo relative row from it, so a window shift must refresh the geometry; ZING-24 review #1 adds the per-panel mapping dep for the same live-switch reason",
  );
});

test("the extracted FeedCard carries its own minimal memo", () => {
  // Both branches render the same card with the same minimal memo: the card's
  // display does not depend on the window position, so no virtual-specific
  // dep may creep in.
  const cardMemos = [...dash.matchAll(/<FeedCard\s+v-memo="\[([^\]]+)\]"/g)].map((m) => m[1]);
  assert.ok(cardMemos.length >= 2, "the paged and virtual branches each declare a card memo");
  for (const raw of cardMemos) {
    const deps = raw.split(",").map((x) => x.trim());
    assert.deepEqual(
      deps,
      ["item", "itemIndex", "homeViewMode", "previewItemKey(item)"],
      "only the card's own props and loop locals -- geometry toggles that re-render a column must not patch an unchanged card",
    );
    assert.ok(!/\bconfig\b|\bcategoryMap\b|ProgressVersion/.test(raw),
      "no stable container or global counter in the card memo either");
  }
});

test("no global counter and no stable container dep survives", () => {
  assert.doesNotMatch(preview, /publishVersion/,
    "previewProgressStore publishes through its reactive Maps alone");
  assert.doesNotMatch(store, /feedProgressVersion/,
    "the dashboard store surfaces no global progress counter");
  assert.doesNotMatch(dash, /feedProgressVersion|publishVersion/,
    "the template references neither counter");
  const memos = [...dash.matchAll(/v-memo="\[([^\]]+)\]"/g)].map((m) => m[1]);
  assert.ok(memos.length >= 4, "every branch's column and card memo is present");
  for (const memo of memos) {
    assert.ok(!/\bconfig\b/.test(memo), "the identity-stable config proxy container is not a memo dep");
    assert.ok(!/\bcategoryMap\b/.test(memo), "the category map is tracked by the slot's own effect, not a memo dep");
  }
});

test("progress publishing stays on the per-key reactive Maps", () => {
  setActivePinia(createPinia());
  const s = usePreviewProgressStore();
  s.publish({ arcid: "a", page: 5, total: 10 });
  assert.equal(s.totals.get("a"), 10);
  assert.equal(s.pages.get("a"), 5);
  assert.equal(s.progressPercent({ arcid: "a", raw: { bookmark: 5 } }), 50);
  // One gallery's publish touches exactly its own keys -- the other card's
  // capsule stays unknown, which is the O(1) per-key contract.
  assert.equal(s.progressPercent({ arcid: "b" }), null);
});
