// ZING-16: the row-based virtual grid engine and its wiring contract.
//
// The infinite feed must decouple the MOUNTED window from the list length:
// `src/utils/feedVirtualGrid.js` answers, for one scroll position, which
// rows and which GLOBAL item indices are visible plus the top/bottom
// spacers that stand in for the unmounted rows -- all in O(1) arithmetic,
// so a column change (resize, wide/compact/list switch, duo 4<->2 preview)
// re-derives everything instantly. These tests pin the boundaries, the
// column-switch math, the spacer identity, the rowTopForIndex inverse, the
// long-press global-index mapping, the measured-cache priority and the duo
// five-track contract. The review regressions pin the measured-cache chain:
// a cache write must invalidate the snapshot on its own (reactive cache),
// and the measurement must read a PAINTED viewport row, never the
// content-visibility intrinsic placeholder of an overscan row.
// No Vue runtime needed beyond the reactivity contract test.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { test } from "node:test";

import { computed, reactive } from "vue";

import {
  FEED_VIRTUAL_DEFAULT_OVERSCAN_ROWS,
  FEED_VIRTUAL_MAX_RENDERED_ITEMS,
  feedVirtualAnchorTarget,
  feedVirtualBrowseAnchor,
  feedVirtualGrid,
  feedVirtualViewportRowRange,
  sliceFeedVirtualItems,
} from "./src/utils/feedVirtualGrid.js";
import { duoFeedCellStyle } from "./src/utils/duoFeedGrid.js";
import { galleryPickerLayout } from "./src/utils/galleryPickerLayout.js";
import { resolveFeedGridDensity } from "./src/utils/feedGridDensity.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const dash = read("./src/views/DashboardScopePage.vue");
const engineSrc = read("./src/utils/feedVirtualGrid.js");

/** Slice a brace-balanced method body out of the page source. */
function sliceMethod(source, name) {
  const at = new RegExp(`^\\s*${name}\\(`, "m").exec(source);
  if (!at) throw new Error(`method not found: ${name}`);
  let depth = 0;
  for (let i = at.index; i < source.length; i += 1) {
    const c = source[i];
    if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(at.index, i + 1);
    }
  }
  throw new Error(`unbalanced: ${name}`);
}

/** A sane 1,000-item wide-grid configuration; tests override what they need. */
const base = (over = {}) => ({
  totalItems: 1000,
  columns: 4,
  scrollY: 0,
  listOffsetTop: 200,
  viewportHeight: 800,
  overscanRows: FEED_VIRTUAL_DEFAULT_OVERSCAN_ROWS,
  estimatedRowHeight: 280,
  rowGap: 24,
  // The component always passes the hard cap; tests that want the uncapped
  // window override it with Infinity.
  maxRenderedItems: FEED_VIRTUAL_MAX_RENDERED_ITEMS,
  ...over,
});

// ---------------------------------------------------------------------------
// 1. Boundaries: empty, sub-viewport and hostile inputs
// ---------------------------------------------------------------------------

test("an empty list collapses to zeros and a safe rowTopForIndex", () => {
  const g = feedVirtualGrid(base({ totalItems: 0, scrollY: 5000 }));
  assert.equal(g.rowCount, 0);
  assert.equal(g.visibleStartRow, 0);
  assert.equal(g.visibleEndRow, 0);
  assert.equal(g.visibleStartIndex, 0);
  assert.equal(g.visibleEndIndex, 0);
  assert.equal(g.visibleRowCount, 0);
  assert.equal(g.visibleItemCount, 0);
  assert.equal(g.topSpacerPx, 0);
  assert.equal(g.bottomSpacerPx, 0);
  assert.equal(g.totalHeightPx, 0);
  assert.equal(g.rowTopForIndex(0), 200, "an empty list answers with the content origin");
  assert.equal(g.rowTopForIndex(99), 200, "and never invents a row");
  assert.deepEqual(sliceFeedVirtualItems([], g), []);
  assert.deepEqual(sliceFeedVirtualItems(null, g), []);
});

test("a list shorter than one screen mounts whole, with no spacers", () => {
  const g = feedVirtualGrid(base({ totalItems: 3, columns: 4, viewportHeight: 5000, scrollY: 0 }));
  assert.equal(g.rowCount, 1);
  assert.equal(g.visibleStartRow, 0);
  assert.equal(g.visibleEndRow, 1);
  assert.equal(g.visibleStartIndex, 0);
  assert.equal(g.visibleEndIndex, 3, "the partial last row ends at the list end");
  assert.equal(g.topSpacerPx, 0);
  assert.equal(g.bottomSpacerPx, 0);
  assert.equal(g.totalHeightPx, 280, "one row, no gap after the last");
  const items = Array.from({ length: 3 }, (_, i) => ({ id: i }));
  const slice = sliceFeedVirtualItems(items, g);
  assert.deepEqual(slice.map((x) => x.itemIndex), [0, 1, 2]);
});

test("hostile inputs normalize without NaN, negative spacers or crashes", () => {
  // Negative / NaN totals, columns, overscan, scroll and viewport.
  for (const over of [
    { totalItems: -5 },
    { totalItems: Number.NaN },
    { columns: 0 },
    { columns: -2 },
    { columns: Number.NaN },
    { overscanRows: -1 },
    { overscanRows: Number.NaN },
    { scrollY: -500 },
    { scrollY: 1e9 },
    { scrollY: Number.NaN },
    { viewportHeight: -300 },
    { viewportHeight: Number.NaN },
    { estimatedRowHeight: 0 },
    { estimatedRowHeight: -10 },
    { rowGap: -5 },
    { listOffsetTop: -100 },
    { listOffsetTop: Number.NaN },
  ]) {
    const g = feedVirtualGrid(base(over));
    assert.ok(Number.isFinite(g.totalHeightPx), `totalHeight finite for ${JSON.stringify(over)}`);
    assert.ok(g.topSpacerPx >= 0 && g.bottomSpacerPx >= 0, `spacers non-negative for ${JSON.stringify(over)}`);
    assert.ok(g.visibleStartRow >= 0 && g.visibleEndRow >= g.visibleStartRow, "row window ordered");
    assert.ok(g.visibleStartIndex >= 0 && g.visibleEndIndex <= Math.max(0, g.totalItems ?? 1000), "indices in range");
    assert.ok(Number.isFinite(g.rowTopForIndex(7)), `rowTop finite for ${JSON.stringify(over)}`);
  }
  // A negative total is an empty list.
  const neg = feedVirtualGrid(base({ totalItems: -5 }));
  assert.equal(neg.rowCount, 0);
  assert.equal(neg.totalHeightPx, 0);
  // Columns <= 0 is one column.
  assert.equal(feedVirtualGrid(base({ columns: 0 })).columns, 1);
  // A negative scroll clamps to the content top.
  const above = feedVirtualGrid(base({ scrollY: -500, listOffsetTop: 200 }));
  assert.equal(above.visibleStartRow, 0, "a scroll above the list starts at row 0");
  // A huge scroll clamps to the content bottom -- the last row, never past.
  const past = feedVirtualGrid(base({ scrollY: 1e9 }));
  assert.equal(past.visibleEndRow, past.rowCount);
  assert.equal(past.visibleEndIndex, 1000);
  assert.ok(past.topSpacerPx > 0 && past.bottomSpacerPx === 0);
});

test("the first frame (viewport 0) mounts a floor window, not nothing", () => {
  const g = feedVirtualGrid(base({ viewportHeight: 0 }));
  assert.ok(g.visibleEndRow >= 1, "the document must not collapse before measurement");
  assert.equal(g.visibleStartRow, 0);
  assert.ok(g.visibleEndRow <= Math.min(g.rowCount, FEED_VIRTUAL_DEFAULT_OVERSCAN_ROWS + 1),
    "the floor window stays minimal");
});

// ---------------------------------------------------------------------------
// 2. Column switches are O(1) math, not a re-scan
// ---------------------------------------------------------------------------

test("a column change re-derives rows, height and window instantly", () => {
  for (const total of [1000, 100000]) {
    const four = feedVirtualGrid(base({ totalItems: total, columns: 4, scrollY: 3000 }));
    const two = feedVirtualGrid(base({ totalItems: total, columns: 2, scrollY: 3000 }));
    const one = feedVirtualGrid(base({ totalItems: total, columns: 1, scrollY: 3000 }));
    assert.equal(four.rowCount, Math.ceil(total / 4));
    assert.equal(two.rowCount, Math.ceil(total / 2));
    assert.equal(one.rowCount, total);
    // The same document content: total height differs only by the row count.
    assert.equal(four.totalHeightPx, four.rowCount * 280 + (four.rowCount - 1) * 24);
    assert.equal(two.totalHeightPx, two.rowCount * 280 + (two.rowCount - 1) * 24);
    // The row holding a given index moves with the column count.
    assert.equal(four.rowTopForIndex(8), 200 + 2 * 304, "4 cols: index 8 is row 2");
    assert.equal(two.rowTopForIndex(8), 200 + 4 * 304, "2 cols: index 8 is row 4");
    assert.equal(one.rowTopForIndex(8), 200 + 8 * 304, "1 col: index 8 is row 8");
    // The window tracks the new geometry.
    assert.equal(four.visibleStartIndex % 4, 0, "windows start on row boundaries");
    assert.equal(two.visibleStartIndex % 2, 0);
    assert.equal(one.visibleStartIndex % 1, 0);
  }
});

test("the engine never loops over the list or the row count", () => {
  // O(1) contract: the only loops may iterate the render window (the cap
  // trim, bounded by the overscan) or the visible slice itself -- never
  // `rowCount`, `totalItems` or `totalHeight`.
  const loops = [...engineSrc.matchAll(/\b(for|while)\s*\(/g)];
  assert.ok(loops.length > 0, "the engine does have loops (cap trim + slice)");
  for (const loop of loops) {
    const close = engineSrc.indexOf(")", loop.index);
    const header = engineSrc.slice(loop.index, close + 1);
    assert.doesNotMatch(header, /\b(rowCount|totalItems|totalHeight)\b/,
      `no loop over the full list geometry: ${header}`);
  }
  // And the slice only walks the window.
  const items = Array.from({ length: 100000 }, (_, i) => i);
  const g = feedVirtualGrid(base({ totalItems: 100000, columns: 4, scrollY: 150000 }));
  const slice = sliceFeedVirtualItems(items, g);
  assert.ok(slice.length <= FEED_VIRTUAL_MAX_RENDERED_ITEMS);
});

// ---------------------------------------------------------------------------
// 3. Mid-list and bottom scrolling: overscan, spacer identity, the hard cap
// ---------------------------------------------------------------------------

test("mid-list and deep-bottom windows carry overscan and exact spacers", () => {
  const stride = 280 + 24;
  for (const scrollY of [0, 1500, 12000, 60000, 68824]) {
    const g = feedVirtualGrid(base({ scrollY }));
    // The viewport rows are covered, plus the buffer on both sides.
    const contentTop = Math.min(Math.max(scrollY - 200, 0), g.totalHeightPx);
    const firstViewportRow = Math.min(Math.floor(contentTop / stride), g.rowCount - 1);
    assert.ok(g.visibleStartRow <= firstViewportRow, "the window starts at or above the viewport");
    assert.ok(g.visibleEndRow > firstViewportRow, "the window covers the viewport's first row");
    if (g.visibleStartRow > 0) {
      assert.equal(g.visibleStartRow, Math.max(0, firstViewportRow - FEED_VIRTUAL_DEFAULT_OVERSCAN_ROWS),
        "the window starts exactly one overscan above the viewport");
    }
    // Spacer identity: spacers + the window's natural height === total height.
    const natural = g.visibleRowCount * g.rowHeight + Math.max(0, g.visibleRowCount - 1) * g.rowGap;
    assert.equal(g.topSpacerPx + natural + g.bottomSpacerPx, g.totalHeightPx,
      `spacer identity at scrollY=${scrollY}`);
    assert.ok(g.topSpacerPx >= 0 && g.bottomSpacerPx >= 0);
  }
  // The deep bottom lands on the last row, partial tail included.
  const bottom = feedVirtualGrid(base({ scrollY: 1e9 }));
  assert.equal(bottom.visibleEndRow, bottom.rowCount);
  assert.equal(bottom.visibleEndIndex, 1000, "the partial last row still ends at the list end");
  assert.equal(bottom.bottomSpacerPx, 0);
});

test("the hard cap keeps every window at <= 64 mounted items", () => {
  const viewports = [400, 800, 1440, 3000];
  for (const columns of [1, 2, 3, 4, 6]) {
    for (const viewportHeight of viewports) {
      for (const scrollY of [0, 5000, 40000]) {
        const g = feedVirtualGrid(base({ columns, viewportHeight, scrollY }));
        assert.ok(g.visibleItemCount <= FEED_VIRTUAL_MAX_RENDERED_ITEMS,
          `cap at cols=${columns} vp=${viewportHeight} y=${scrollY}: ${g.visibleItemCount}`);
        // The cap trims the BUFFER first: a normally-sized viewport keeps its
        // own rows mounted.
        const stride = g.rowHeight + g.rowGap;
        const contentTop = Math.min(Math.max(scrollY - 200, 0), g.totalHeightPx);
        const firstRow = Math.floor(contentTop / stride);
        if (viewportHeight / stride <= FEED_VIRTUAL_MAX_RENDERED_ITEMS / columns) {
          assert.ok(g.visibleEndRow > firstRow, "the viewport's first row survives the trim");
        }
      }
    }
  }
  // A pathological viewport (taller than the cap allows) clips viewport rows
  // too -- leading rows win, the window stays ordered and non-empty.
  const huge = feedVirtualGrid(base({ columns: 1, viewportHeight: 40000, scrollY: 0 }));
  assert.ok(huge.visibleItemCount <= FEED_VIRTUAL_MAX_RENDERED_ITEMS);
  assert.ok(huge.visibleEndRow > huge.visibleStartRow);
});

// ---------------------------------------------------------------------------
// 4. rowTopForIndex: the inverse the anchor restore depends on
// ---------------------------------------------------------------------------

test("rowTopForIndex maps indices to document offsets, clamped and offset-aware", () => {
  const stride = 280 + 24;
  // First / middle / last rows, with and without a content offset.
  for (const listOffsetTop of [0, 100, 640]) {
    const g = feedVirtualGrid(base({ listOffsetTop }));
    assert.equal(g.rowTopForIndex(0), listOffsetTop, "index 0 is the content origin");
    assert.equal(g.rowTopForIndex(3), listOffsetTop, "same row, same offset");
    assert.equal(g.rowTopForIndex(4), listOffsetTop + stride, "row 1 starts one stride down");
    assert.equal(g.rowTopForIndex(999), listOffsetTop + Math.floor(999 / 4) * stride, "the last row");
    // Out-of-range clamps into the list.
    assert.equal(g.rowTopForIndex(-5), listOffsetTop, "below the list clamps to row 0");
    assert.equal(g.rowTopForIndex(5000), g.rowTopForIndex(999), "past the list clamps to the last row");
    // One-column geometry: every index is its own row.
    const single = feedVirtualGrid(base({ columns: 1, listOffsetTop }));
    assert.equal(single.rowTopForIndex(7), listOffsetTop + 7 * stride);
    // A measured gap changes the stride.
    const gapped = feedVirtualGrid(base({ rowGap: 0, estimatedRowHeight: 250 }));
    assert.equal(gapped.rowTopForIndex(4), 200 + 250, "zero gap: the stride is the row height");
  }
});

test("a grid built at rowTopForIndex(i) mounts the window holding i", () => {
  for (const index of [0, 1, 449, 452, 999]) {
    const target = feedVirtualGrid(base());
    const rowTop = target.rowTopForIndex(index);
    // Land the viewport top exactly on the row's document offset.
    const atRow = feedVirtualGrid(base({ scrollY: rowTop }));
    assert.ok(atRow.visibleStartIndex <= index && index < atRow.visibleEndIndex,
      `index ${index} (rowTop ${rowTop}) is inside its own row's window`);
    const slice = sliceFeedVirtualItems(
      Array.from({ length: 1000 }, (_, i) => i), atRow);
    assert.ok(slice.some((x) => x.itemIndex === index), "the slice carries the index");
  }
});

// ---------------------------------------------------------------------------
// 5. The long-press picker sees GLOBAL indices, not slice-local ones
// ---------------------------------------------------------------------------

test("sliceFeedVirtualItems pairs every entry with its global index", () => {
  const items = Array.from({ length: 1000 }, (_, i) => ({ id: i }));
  const g = feedVirtualGrid(base({ scrollY: 15000 }));
  const slice = sliceFeedVirtualItems(items, g);
  assert.ok(slice.length > 0);
  slice.forEach((entry, at) => {
    assert.equal(entry.itemIndex, g.visibleStartIndex + at, "the index is the global list position");
    assert.equal(entry.item, items[entry.itemIndex], "the item matches the global index");
  });
  // A scrolled-to-middle window never restarts the indices at zero.
  assert.ok(g.visibleStartIndex > 0, "a mid-list window is deep into the list");

  // The long-press layout derives from the global index: the picker's row
  // is the real row of that index, whatever window is mounted.
  const middle = slice[Math.floor(slice.length / 2)];
  const layout = galleryPickerLayout({ index: middle.itemIndex, columns: 4 });
  assert.equal(layout.start, Math.floor(middle.itemIndex / 4) * 4);
  assert.equal(layout.end, layout.start + 4);
  // Across a column switch the same global index maps to its new row.
  const twoCols = galleryPickerLayout({ index: middle.itemIndex, columns: 2 });
  assert.equal(twoCols.start, Math.floor(middle.itemIndex / 2) * 2);
  // The template contract: the virtual branch destructures the slice entry
  // and hands the GLOBAL index to FeedCard -- never the loop-local one.
  assert.match(dash, /v-for="\(\{ item, itemIndex \}, localIndex\) in feedVirtualCards"/);
  assert.match(dash, /v-for="\(\{ item, itemIndex \}\) in feedVirtualCards"/);
  // ZING-24: the cell is a plain grid div now (the `v-col` is gone).
  const virtualCell = /<div\s+v-for="\(\{ item, itemIndex \}, localIndex\) in feedVirtualCards"[\s\S]*?<FeedCard[\s\S]*?:item-index="itemIndex"/.exec(dash);
  assert.ok(virtualCell, "the virtual FeedCard receives :item-index=itemIndex (the global index)");
});

// ---------------------------------------------------------------------------
// 6. The measured row-height cache wins over the estimate
// ---------------------------------------------------------------------------

test("a cached measurement overrides the estimate; other keys do not", () => {
  const cache = new Map();
  const estimate = base({ rowHeightCache: cache, cacheKey: "wide-4col" });
  const estimated = feedVirtualGrid(estimate);
  assert.equal(estimated.rowHeight, 280);
  assert.equal(estimated.rowStride, 304);

  // A measured geometry replaces both numbers for that key.
  cache.set("wide-4col", { rowHeight: 320, rowGap: 12 });
  const measured = feedVirtualGrid(estimate);
  assert.equal(measured.rowHeight, 320);
  assert.equal(measured.rowGap, 12);
  assert.equal(measured.rowStride, 332);
  assert.equal(measured.totalHeightPx, 250 * 320 + 249 * 12);
  assert.equal(measured.rowTopForIndex(4), 200 + 332, "rowTop follows the measured stride");

  // A different layout key never reads another key's measurement.
  const other = feedVirtualGrid({ ...estimate, cacheKey: "compact-6col" });
  assert.equal(other.rowHeight, 280, "an unmeasured key falls back to the estimate");

  // A plain object cache behaves the same; a missing entry falls back.
  const objCache = { "k1": { rowHeight: 100, rowGap: 0 } };
  const viaObj = feedVirtualGrid(base({ rowHeightCache: objCache, cacheKey: "k1" }));
  assert.equal(viaObj.rowHeight, 100);
  const miss = feedVirtualGrid(base({ rowHeightCache: objCache, cacheKey: "k2" }));
  assert.equal(miss.rowHeight, 280);

  // A cached gap of 0 is a measurement, not a miss (list views have no gap).
  const zeroGap = feedVirtualGrid(base({ rowHeightCache: new Map([["list", { rowHeight: 64, rowGap: 0 }]]), cacheKey: "list" }));
  assert.equal(zeroGap.rowGap, 0);
  assert.equal(zeroGap.rowHeight, 64);
});

// ---------------------------------------------------------------------------
// 7. The duo five-track contract survives the virtual window
// ---------------------------------------------------------------------------

test("duo cells keep their column mapping and relative rows inside the window", () => {
  const items = Array.from({ length: 1000 }, (_, i) => i);
  // Scroll deep enough that the window starts far into the list.
  const g = feedVirtualGrid(base({ columns: 4, scrollY: 20000 }));
  assert.equal(g.visibleStartIndex % 4, 0, "the window starts on a row boundary");
  const slice = sliceFeedVirtualItems(items, g);
  for (const entry of slice) {
    const local = entry.itemIndex - g.visibleStartIndex;
    const cell = duoFeedCellStyle(local, { dualScreen: true });
    const globalCell = duoFeedCellStyle(entry.itemIndex, { dualScreen: true });
    // The column mapping is identical: the window offset is a multiple of 4.
    assert.equal(cell.gridColumn, globalCell.gridColumn, `index ${entry.itemIndex} column`);
    // The row is RELATIVE -- 1..n inside the window, never a huge implicit
    // row that would grow empty grid tracks.
    assert.equal(cell.gridRow, String(Math.floor(local / 4) + 1));
    assert.ok(Number(cell.gridRow) <= g.visibleRowCount, "the relative row stays inside the window");
  }
  // Preview-open (2 cols): no explicit column or row at all.
  const previewCell = duoFeedCellStyle(3, { dualScreen: true, preview: true });
  assert.equal(previewCell.gridColumn, undefined);
  assert.equal(previewCell.gridRow, undefined);

  // The template contract: the virtual row keeps the duo style binding and
  // the cell style takes the window-relative local index.
  // ZING-24: the container is the CSS Grid div now; `feedGridStyle()` carries
  // the duo geometry on a dual screen (and the single-screen split otherwise).
  assert.match(dash, /class="feed-grid"[^>]*:style="feedGridStyle\(\)"/);
  assert.match(dash, /:style="feedCellStyle\(itemIndex, localIndex\)"/);
  assert.match(dash, /feedCellStyle\(index, localIndex = index\)/,
    "the paged branch's single-argument call keeps the old global behaviour");
});

// ---------------------------------------------------------------------------
// 8. The review regressions: the measured-cache chain and the painted row
// ---------------------------------------------------------------------------

test("a measured-cache write invalidates the snapshot on its own (component pattern)", () => {
  // `feedVirtualGridSnapshot` runs the engine against the REACTIVE cache, so
  // a measurement write must re-evaluate it immediately -- a plain Map left
  // the padding/total-height stale until an unrelated dependency changed
  // (the review regression: 300 compact rows held a 24,501px total height
  // against the real 18,426px until a stray scroll recomputed it).
  const cache = reactive(new Map());
  let runs = 0;
  const snapshot = computed(() => {
    runs += 1;
    return feedVirtualGrid(base({ totalItems: 300, rowHeightCache: cache, cacheKey: "compact-4" }));
  });
  const first = snapshot.value;
  assert.equal(first.rowHeight, 280, "the estimate seeds the first frame");
  assert.equal(first.totalHeightPx, 75 * 280 + 74 * 24);
  const runsBefore = runs;
  cache.set("compact-4", { rowHeight: 222, rowGap: 24 });
  const next = snapshot.value;
  assert.ok(runs > runsBefore, "the write re-ran the computed on its own");
  assert.equal(next.rowHeight, 222);
  assert.equal(next.rowStride, 246);
  assert.equal(next.totalHeightPx, 75 * 222 + 74 * 24, "the compact identity: no 33% inflation");

  // The control: the same write against a PLAIN Map stays invisible.
  const plain = new Map([["k", { rowHeight: 222, rowGap: 24 }]]);
  const plainSnapshot = computed(() =>
    feedVirtualGrid(base({ totalItems: 300, rowHeightCache: plain, cacheKey: "k" })));
  assert.equal(plainSnapshot.value.rowHeight, 222);
  plain.set("k", { rowHeight: 100, rowGap: 0 });
  assert.equal(plainSnapshot.value.rowHeight, 222, "a plain Map write does not invalidate");
});

test("the page wires the cache reactively and measures painted rows only", () => {
  assert.match(dash, /FEED_VIRTUAL_ROW_HEIGHT_CACHE = reactive\(new Map\(\)\)/,
    "the cache is reactive: a write invalidates the snapshot");
  assert.doesNotMatch(dash, /feedVirtualRowHeightVersion|feedVirtualLayoutEpoch/,
    "no dead counters replace the reactive dependency");
  const measure = dash.slice(
    dash.indexOf("_measureFeedVirtualRowHeight() {"),
    dash.indexOf("_maybeMeasureFeedVirtualRows() {"),
  );
  assert.match(measure, /r\.top >= 0 && r\.bottom <= vh/, "a fully-visible painted row is preferred");
  assert.match(measure, /r\.bottom > 0 && r\.top < vh/, "a straddling row is the fallback");
  assert.match(measure, /if \(!rowEl/, "no row on screen: the cache is kept, not polluted");
  // The virtual window lays every mounted card out for real: content-
  // visibility's skip made never-painted rows answer contain-intrinsic-size,
  // and the placeholder fed straight back into the measured cache.
  assert.match(
    dash,
    /\.feed-virtual-window :deep\(\.home-card\) \{\s*content-visibility: visible;\s*\}/,
    "the virtual window disables the intrinsic skip",
  );
  assert.doesNotMatch(dash, /--feed-virtual-row-intrinsic/, "no intrinsic variable feedback path");
});

test("the measurement takes the painted viewport row, not the intrinsic overscan row", () => {
  const body = sliceMethod(dash, "_measureFeedVirtualRowHeight");
  const env = {
    FEED_VIRTUAL_ROW_HEIGHT_CACHE: new Map(),
    window: { innerHeight: 900, getComputedStyle: () => ({ rowGap: "24px" }) },
  };
  const globals = { Number, Math, JSON, String, Object, Array };
  for (const key of Object.keys(env)) {
    Object.defineProperty(globals, key, { get: () => env[key], configurable: true });
  }
  const methods = runInNewContext(`(() => ({ ${body} }))()`, globals);
  const row = (height, top) => ({
    getBoundingClientRect() { return { height, top, bottom: top + height }; },
  });
  const makeCtx = (rows, rowHost, over = {}) => ({
    feedPaged: false,
    feedVirtualLayoutKey: "compact|4|single",
    $refs: {
      feedVirtualWindow: {
        querySelector: (sel) => (sel === ".feed-grid" ? rowHost : null),
        querySelectorAll: () => rows,
      },
    },
    ...over,
  });

  // The window's first rows are overscan rows ABOVE the viewport: a
  // never-painted card answers contain-intrinsic-size (303px), the viewport
  // row answers its real painted height (222px). The cache must take the
  // painted one.
  const overscan = row(303, -400);
  const viewportRow = row(222, 120);
  methods._measureFeedVirtualRowHeight.call(makeCtx([overscan, viewportRow, row(222, 400)], {}));
  const cached = env.FEED_VIRTUAL_ROW_HEIGHT_CACHE.get("compact|4|single");
  assert.equal(cached.rowHeight, 222, "the painted viewport row wins over the 303px overscan row");
  assert.equal(cached.rowGap, 24);

  // Nothing intersects the viewport: keep the cache, write nothing.
  env.FEED_VIRTUAL_ROW_HEIGHT_CACHE = new Map();
  methods._measureFeedVirtualRowHeight.call(makeCtx([row(303, -900), row(303, -500)], {}));
  assert.equal(env.FEED_VIRTUAL_ROW_HEIGHT_CACHE.size, 0, "no viewport row: no intrinsic write");

  // Only a straddling row (no fully-visible one): the fallback takes it --
  // it is on screen, so by the deferred measurement it has painted.
  env.FEED_VIRTUAL_ROW_HEIGHT_CACHE = new Map();
  methods._measureFeedVirtualRowHeight.call(makeCtx([row(303, -400), row(222, -50)], {}));
  assert.equal(env.FEED_VIRTUAL_ROW_HEIGHT_CACHE.get("compact|4|single").rowHeight, 222,
    "the straddling fallback measures the on-screen row");

  // List view: no `.feed-grid` host -- `.v-list-item` rows, gap 0.
  env.FEED_VIRTUAL_ROW_HEIGHT_CACHE = new Map();
  const listCtx = makeCtx([row(56, 100)], null, { feedVirtualLayoutKey: "list|1|single" });
  methods._measureFeedVirtualRowHeight.call(listCtx);
  const listCached = env.FEED_VIRTUAL_ROW_HEIGHT_CACHE.get("list|1|single");
  assert.equal(listCached.rowHeight, 56);
  assert.equal(listCached.rowGap, 0, "list rows have no gap");

  // Paged mode never measures.
  env.FEED_VIRTUAL_ROW_HEIGHT_CACHE = new Map();
  methods._measureFeedVirtualRowHeight.call(makeCtx([row(222, 100)], {}, { feedPaged: true }));
  assert.equal(env.FEED_VIRTUAL_ROW_HEIGHT_CACHE.size, 0, "paged mode never measures");
});
// ---------------------------------------------------------------------------
// 9. ZING-17: the preview-landing pure functions (O(1) anchor math)
// ---------------------------------------------------------------------------

test("feedVirtualAnchorTarget puts the captured card back at its viewport place", () => {
  // 4-col grid, origin 100: index 5 is row 1 -> rowTop 404.
  const g4 = feedVirtualGrid(base({ columns: 4, listOffsetTop: 100 }));
  assert.equal(feedVirtualAnchorTarget(g4, { itemIndex: 5, inRowOffset: 20, viewportTop: 104 }), 404 + 20 - 104);
  // 2-col grid: index 5 is row 2 -> rowTop 708. Same captured place.
  const g2 = feedVirtualGrid(base({ columns: 2, listOffsetTop: 100 }));
  assert.equal(feedVirtualAnchorTarget(g2, { itemIndex: 5, inRowOffset: 20, viewportTop: 104 }), 708 + 20 - 104);
  // A negative viewportTop (the row captured above the viewport) is kept:
  // the target grows by exactly that amount -- the browse-anchor continuity.
  assert.equal(feedVirtualAnchorTarget(g2, { itemIndex: 0, inRowOffset: 0, viewportTop: -36 }), 100 + 36);
  // Missing in-row offset / viewport top default to 0; the target clamps at 0.
  assert.equal(feedVirtualAnchorTarget(g2, { itemIndex: 0, inRowOffset: null, viewportTop: null }), 100);
  assert.equal(feedVirtualAnchorTarget(g2, { itemIndex: 0, inRowOffset: 0, viewportTop: 500 }), 0, "clamped at the top");
  // Out-of-range indices clamp like rowTopForIndex.
  assert.equal(feedVirtualAnchorTarget(g4, { itemIndex: 999, viewportTop: 0 }), g4.rowTopForIndex(999));
  assert.equal(feedVirtualAnchorTarget(g4, { itemIndex: -3, viewportTop: 0 }), g4.rowTopForIndex(0));
});

test("feedVirtualBrowseAnchor locates the viewport-top card in O(1)", () => {
  const g2 = feedVirtualGrid(base({ columns: 2, listOffsetTop: 100, viewportHeight: 756, totalItems: 48 }));
  // scrollY 0: the viewport top sits at the content origin -> row 0.
  const top = feedVirtualBrowseAnchor(g2, { scrollY: 0, listOffsetTop: 100 });
  assert.equal(top.itemIndex, 0);
  assert.equal(top.rowIndex, 0);
  assert.equal(top.inRowOffset, 0);
  assert.equal(top.viewportTop, 100, "the row's viewport offset");
  // scrollY 5000: contentTop 4900 -> row 16 -> itemIndex 32; the row's top is
  // 4964, i.e. 36px ABOVE the viewport -- a negative viewportTop is the
  // continuity the close landing needs.
  const deep = feedVirtualBrowseAnchor(g2, { scrollY: 5000, listOffsetTop: 100 });
  assert.equal(deep.rowIndex, 16);
  assert.equal(deep.itemIndex, 32);
  assert.equal(deep.viewportTop, 4964 - 5000);
  // The last row clamps, never past: 48 items / 2 cols = 24 rows.
  const bottom = feedVirtualBrowseAnchor(g2, { scrollY: 1e9, listOffsetTop: 100 });
  assert.equal(bottom.rowIndex, 23);
  assert.equal(bottom.itemIndex, 46);
  // An empty grid answers a safe zero anchor.
  const empty = feedVirtualGrid(base({ totalItems: 0 }));
  const zero = feedVirtualBrowseAnchor(empty, { scrollY: 300, listOffsetTop: 100 });
  assert.equal(zero.itemIndex, 0);
  assert.equal(zero.rowIndex, 0);
  // Without an explicit origin the snapshot's own rowTopForIndex(0) stands in.
  const derived = feedVirtualBrowseAnchor(g2, { scrollY: 5000 });
  assert.equal(derived.itemIndex, deep.itemIndex, "the derived origin matches the explicit one");
  assert.equal(derived.viewportTop, deep.viewportTop, "the derived viewportTop matches the explicit one");
  // `Number(null)` is 0 and finite: an explicit null origin must fall back to
  // the snapshot origin, not adopt 0 (ZING-17 review #3).
  const nullOrigin = feedVirtualBrowseAnchor(g2, { scrollY: 5000, listOffsetTop: null });
  assert.equal(nullOrigin.viewportTop, deep.viewportTop, "a null origin derives the snapshot origin");
  const rangeExplicit = feedVirtualViewportRowRange(g2, 5000, 100);
  const rangeDerived = feedVirtualViewportRowRange(g2, 5000);
  const rangeNull = feedVirtualViewportRowRange(g2, 5000, null);
  assert.deepEqual(rangeDerived, rangeExplicit, "the row range derives the same origin");
  assert.deepEqual(rangeNull, rangeExplicit, "and a null origin too");
});

test("feedVirtualViewportRowRange covers the viewport rows without overscan", () => {
  // The engine's window carries the 2-row buffer on both sides ...
  const win = feedVirtualGrid(base({ columns: 2, listOffsetTop: 100, viewportHeight: 756, scrollY: 5000 }));
  const range = feedVirtualViewportRowRange(win, 5000, 100);
  assert.ok(range.startRow >= win.visibleStartRow, "the range starts inside the mounted window");
  assert.ok(range.endRow <= win.visibleEndRow, "and ends inside it");
  // ... while the range itself excludes the buffer: at scrollY 5000 the
  // viewport top is row 16 (contentTop 4900 / 304), the bottom row 18.
  assert.equal(range.startRow, 16);
  assert.equal(range.endRow, 19, "ceil(5656/304) = 19 rows cover the bottom");
  // The indices are row-aligned.
  assert.equal(range.startIndex, range.startRow * 2);
  assert.equal(range.endIndex, range.endRow * 2);
  // An empty grid answers an empty range; a scroll above the list starts at 0.
  const empty = feedVirtualGrid(base({ totalItems: 0 }));
  assert.deepEqual(feedVirtualViewportRowRange(empty, 0, 100), { startRow: 0, endRow: 0, startIndex: 0, endIndex: 0 });
  const above = feedVirtualViewportRowRange(win, -500, 100);
  assert.equal(above.startRow, 0);
  // A measured cache entry moves the range with the real geometry.
  const measured = feedVirtualGrid(base({
    columns: 2, listOffsetTop: 100, viewportHeight: 756, scrollY: 5000,
    rowHeightCache: new Map([["k", { rowHeight: 300, rowGap: 12 }]]),
    cacheKey: "k",
  }));
  const mRange = feedVirtualViewportRowRange(measured, 5000, 100);
  assert.equal(mRange.startRow, Math.floor(4900 / 312), "the measured stride drives the range");
});

test("ZING-17: the layout signature separates every reflowing preview", () => {
  const body = sliceMethod(dash, "feedVirtualLayoutKey");
  const globals = { Number, Math, String, Object };
  const methods = runInNewContext(`(() => ({ ${body} }))()`, globals);
  const key = (over = {}) => methods.feedVirtualLayoutKey.call({
    homeViewMode: "wide",
    feedVirtualColumns: 4,
    // ZING-24: the signature carries the resolved gap too -- the default is
    // the auto gap (24px off-duo); tests override it to prove the isolation.
    // Review AB #4: the cover mode / dense flag / rail state are synchronous
    // row-height dimensions as well; the defaults here are the pure-auto,
    // non-dense, rail-expanded base.
    feedGridDensity: { gapPx: 24, auto: true },
    feedGridDense: false,
    _feedSidebarRailOn: () => false,
    dualScreenActive: false,
    isTabletDrawerPreview: false,
    // ZING-47 review #2: the signature's side dimension reads the side-pane
    // predicate (tablet drawer AND dual pane), not the tablet-only one.
    isSidePanePreview: false,
    showMobilePreview: false,
    previewDrawerSide: "right",
    // ZING-36: the layout signature consumes the RESOLVED handedness.
    effectiveHandedness: "right",
    viewportWidth: 1101,
    // The content-width basis: 1101 base, 489 duo-preview (left panel minus
    // the grid insets), 661 tablet drawer (viewport minus the 440px pane).
    _feedVirtualContentWidth: () => 1101,
    ...over,
  });
  const baseKey = key();
  assert.ok(baseKey.includes("|4|"), "the base signature carries the column count");
  assert.ok(baseKey.includes("|g24|"), "the base signature carries the gap");
  // Duo preview: 2 columns, the -pv marker, and a NARROWER content bucket.
  const duoPv = key({
    feedVirtualColumns: 2, dualScreenActive: true, showMobilePreview: true,
    _feedVirtualContentWidth: () => 489,
  });
  assert.match(duoPv, /\|2\|g\d+\|duo-pv/, "duo preview is its own signature");
  assert.match(duoPv, /\|w8\|/, "the duo-preview bucket follows the narrowed content width");
  assert.notEqual(duoPv, baseKey);
  // The tablet drawer: -pv + the side marker + the pane-width bucket, and
  // left != right -- the two sides must not share a height cache.
  const drawerR = key({
    isSidePanePreview: true, showMobilePreview: true,
    _feedVirtualContentWidth: () => 661,
  });
  const drawerL = key({
    isSidePanePreview: true, showMobilePreview: true, previewDrawerSide: "left",
    effectiveHandedness: "left",
    _feedVirtualContentWidth: () => 661,
  });
  assert.match(drawerR, /-pvR\|w10\|/, `drawer right key: ${drawerR}`);
  assert.match(drawerL, /-pvL\|w10\|/, `drawer left key: ${drawerL}`);
  assert.notEqual(drawerR, drawerL, "the sides do not share a height cache");
  assert.notEqual(drawerR, baseKey);
  // The phone overlay does NOT reflow: the signature is unchanged.
  assert.equal(key({ showMobilePreview: true }), baseKey, "the phone overlay keeps the base signature");
  // ZING-24: a density switch must not reuse another density's row cache --
  // the same columns under another gap, and the same gap under another column
  // count, are different signatures.
  assert.notEqual(key({ feedGridDensity: { gapPx: 8, auto: true } }), baseKey, "the gap is part of the signature");
  assert.notEqual(key({ feedVirtualColumns: 5, feedGridDensity: { gapPx: 8, auto: false } }), key({ feedGridDensity: { gapPx: 8, auto: true } }),
    "the column count is part of the signature");
  // ZING-24 review AB #4: pure auto vs explicit at the SAME columns + gap
  // paint rows 125px apart (fixed cover box vs width-adaptive cover) -- the
  // cover mode, the dense flag and the rail state must separate them, or the
  // row-height cache cross-contaminates.
  assert.match(baseKey, /\|c0\|d0\|r0$/, "the base signature: fixed cover, no dense, rail expanded");
  assert.notEqual(key({ feedGridDensity: { gapPx: 24, auto: false } }), baseKey,
    "the cover mode separates pure auto from explicit at identical cols/gap");
  assert.notEqual(key({ feedGridDense: true }), baseKey, "the dense flip separates signatures");
  assert.notEqual(key({ _feedSidebarRailOn: () => true }), baseKey, "the rail collapse separates signatures");
});

test("ZING-19 + ZING-24: homeGridColumns is the density resolution over the 600/840/1145 breakpoints", () => {
  // The feed's old `:sm/:md/:lg` col bindings switched at Vuetify 4's OWN
  // breakpoints (600 / 840 / 1145 / 1545 / 2138 -- not the old
  // 600/960/1280/1904): wide rendered 2 / 3 / 4 per row, compact 3 / 4 / 6.
  // The virtual window's row math reads this count -- a disagreement with the
  // painted grid drifts a whole row (the ZING-19 tablet probe measured the
  // preview close landing 308px off at a 1180px viewport). ZING-24 kept the
  // ladder as the AUTO source (`homeGridBreakpointColumns`) and made
  // `homeGridColumns` the density RESOLUTION over it: everything left on
  // "auto" still paints exactly these counts, explicit picks and the duo
  // folding go through `resolveFeedGridDensity`.
  const bpBody = sliceMethod(dash, "homeGridBreakpointColumns");
  const colBody = sliceMethod(dash, "homeGridColumns");
  const run = (ctx) => {
    const bpMethods = runInNewContext(`(() => ({ ${bpBody} }))()`, { window: { innerWidth: ctx.viewportWidth }, Number, String });
    const colMethods = runInNewContext(`(() => ({ ${colBody} }))()`, { Number, Math, String, Object });
    const self = { ...ctx, homeGridBreakpointColumns: bpMethods.homeGridBreakpointColumns };
    self.feedGridDensity = resolveFeedGridDensity({
      preset: ctx.FEED_GRID_DENSITY,
      columns: ctx.FEED_GRID_COLUMNS,
      gap: ctx.FEED_GRID_GAP,
      viewMode: ctx.homeViewMode,
      breakpointColumns: self.homeGridBreakpointColumns.call(self),
      duoActive: ctx.dualScreenActive,
      duoPreview: ctx.showMobilePreview,
    });
    return colMethods.homeGridColumns.call(self);
  };
  // Wide mode: the DOM tiers.
  assert.equal(run({ dualScreenActive: false, homeViewMode: "wide", viewportWidth: 599 }), 1);
  assert.equal(run({ dualScreenActive: false, homeViewMode: "wide", viewportWidth: 600 }), 2);
  assert.equal(run({ dualScreenActive: false, homeViewMode: "wide", viewportWidth: 839 }), 2);
  assert.equal(run({ dualScreenActive: false, homeViewMode: "wide", viewportWidth: 840 }), 3);
  assert.equal(run({ dualScreenActive: false, homeViewMode: "wide", viewportWidth: 1144 }), 3);
  assert.equal(run({ dualScreenActive: false, homeViewMode: "wide", viewportWidth: 1145 }), 4, "the lg tier starts at 1145 (Vuetify 4), not 1280");
  assert.equal(run({ dualScreenActive: false, homeViewMode: "wide", viewportWidth: 1180 }), 4, "the tablet probe's viewport: the painted grid is 4-wide");
  // Compact mode: the same tiers with the compact bindings.
  assert.equal(run({ dualScreenActive: false, homeViewMode: "compact", viewportWidth: 600 }), 3);
  assert.equal(run({ dualScreenActive: false, homeViewMode: "compact", viewportWidth: 840 }), 4);
  assert.equal(run({ dualScreenActive: false, homeViewMode: "compact", viewportWidth: 1145 }), 6);
  // The duo grid keeps its own explicit geometry.
  assert.equal(run({ dualScreenActive: true, showMobilePreview: false, homeViewMode: "wide", viewportWidth: 1180 }), 4);
  assert.equal(run({ dualScreenActive: true, showMobilePreview: true, homeViewMode: "wide", viewportWidth: 1180 }), 2);
  // ZING-24: the density settings override the ladder -- and the auto path
  // reproduces it byte for byte (same viewports, same counts as above).
  assert.equal(run({ dualScreenActive: false, homeViewMode: "wide", viewportWidth: 1180, FEED_GRID_COLUMNS: "5" }), 5,
    "an explicit column count paints exactly that count");
  assert.equal(run({ dualScreenActive: false, homeViewMode: "wide", viewportWidth: 1180, FEED_GRID_COLUMNS: "1" }), 1);
  assert.equal(run({ dualScreenActive: false, homeViewMode: "wide", viewportWidth: 1180, FEED_GRID_DENSITY: "compact" }), 5,
    "the compact preset paints its 5 columns");
  assert.equal(run({ dualScreenActive: false, homeViewMode: "wide", viewportWidth: 1180, FEED_GRID_DENSITY: "roomy", FEED_GRID_COLUMNS: "2" }), 2,
    "an explicit count wins over the preset");
  assert.equal(run({ dualScreenActive: false, homeViewMode: "list", viewportWidth: 1180, FEED_GRID_COLUMNS: "5" }), 1,
    "the list view stays one column whatever the density says");
  assert.equal(run({ dualScreenActive: true, showMobilePreview: false, homeViewMode: "wide", viewportWidth: 1180, FEED_GRID_COLUMNS: "5" }), 4,
    "the duo folds an explicit 5 to its 4-column safety cap");
});
