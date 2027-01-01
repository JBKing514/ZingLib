// ZING-24: the gallery grid density settings -- config normalization, the
// effective-geometry resolver, the virtual window's row math at every legal
// column count, and the page wiring that keeps the painted grid and the
// window math on ONE source of truth.
//
// The contract in one paragraph: three persisted text keys
// (FEED_GRID_DENSITY / FEED_GRID_COLUMNS / FEED_GRID_GAP, all "auto" by
// default) resolve through `utils/feedGridDensity.js` into the effective
// column count and gap. Explicit values win over presets, presets win over
// the viewport breakpoints, and everything-on-auto reproduces the pre-ZING-24
// geometry EXACTLY (breakpoint columns, 24px single-screen gap, 12px duo,
// 4-across / 2-with-preview duo). The list view is always one column with no
// gap; the duo layout folds to at most two cards per panel. The virtual
// window's row math reads the same effective count, and the row-height cache
// key now carries the gap, so a density switch can never reuse another
// density's measured stride.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { test } from "node:test";

import {
  FEED_GRID_AUTO_GAP_PX,
  FEED_GRID_DUO_GAP_PX,
  applyFeedGridExplicitSelection,
  applyFeedGridPresetSelection,
  FEED_GRID_GAP_KEYS,
  FEED_GRID_GAP_TIERS,
  FEED_GRID_MAX_COLUMNS,
  FEED_GRID_MIN_COLUMNS,
  FEED_GRID_PRESETS,
  normalizeFeedGridColumns,
  normalizeFeedGridGap,
  normalizeFeedGridPreset,
  resolveFeedGridDensity,
} from "./src/utils/feedGridDensity.js";
import {
  FEED_VIRTUAL_DEFAULT_OVERSCAN_ROWS,
  FEED_VIRTUAL_MAX_RENDERED_ITEMS,
  feedVirtualGrid,
  sliceFeedVirtualItems,
} from "./src/utils/feedVirtualGrid.js";
import { duoFeedCellStyle } from "./src/utils/duoFeedGrid.js";
import {
  applyFeedGridExplicitToPrefs,
  applyFeedGridPresetToPrefs,
  migrateFeedGridPrefsFromServerConfig,
} from "./src/utils/feedGridPrefs.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const dash = read("./src/views/DashboardScopePage.vue");
const generalSettings = read("./src/views/settings/GeneralSettingsPage.vue");
const settingsStoreSrc = read("./src/stores/settingsStore.js");
const dashboardStoreSrc = read("./src/stores/dashboardStore.js");
const constantsSrc = read("../webapi/core/constants.py");

/** A 120-item feed; tests override what they need. */
const base = (over = {}) => ({
  totalItems: 120,
  columns: 4,
  scrollY: 0,
  listOffsetTop: 200,
  viewportHeight: 800,
  overscanRows: FEED_VIRTUAL_DEFAULT_OVERSCAN_ROWS,
  estimatedRowHeight: 280,
  rowGap: 24,
  maxRenderedItems: FEED_VIRTUAL_MAX_RENDERED_ITEMS,
  ...over,
});

// ---------------------------------------------------------------------------
// 1. Config normalization: presets, columns, gap tiers
// ---------------------------------------------------------------------------

test("preset normalization: known values pass, anything else falls back to auto", () => {
  for (const p of FEED_GRID_PRESETS) {
    assert.equal(normalizeFeedGridPreset(p), p);
    assert.equal(normalizeFeedGridPreset(` ${p.toUpperCase()} `), p, "trimmed + case-insensitive");
  }
  assert.equal(normalizeFeedGridPreset(undefined), "auto", "missing key -> auto");
  assert.equal(normalizeFeedGridPreset(""), "auto");
  assert.equal(normalizeFeedGridPreset("  "), "auto");
  assert.equal(normalizeFeedGridPreset("huge"), "auto", "unknown value -> auto");
  assert.equal(normalizeFeedGridPreset(42), "auto");
  assert.equal(normalizeFeedGridPreset(null), "auto");
});

test("column normalization: auto stays auto, numbers clamp into 1-5, garbage falls back", () => {
  assert.equal(normalizeFeedGridColumns(undefined), "auto");
  assert.equal(normalizeFeedGridColumns(""), "auto");
  assert.equal(normalizeFeedGridColumns("auto"), "auto");
  assert.equal(normalizeFeedGridColumns(" AUTO "), "auto");
  for (let n = FEED_GRID_MIN_COLUMNS; n <= FEED_GRID_MAX_COLUMNS; n += 1) {
    assert.equal(normalizeFeedGridColumns(String(n)), n);
    assert.equal(normalizeFeedGridColumns(n), n);
  }
  // Out-of-range hand edits clamp to the nearest legal column ...
  assert.equal(normalizeFeedGridColumns("0"), 1);
  assert.equal(normalizeFeedGridColumns("9"), 5);
  assert.equal(normalizeFeedGridColumns(-3), 1);
  assert.equal(normalizeFeedGridColumns(2.7), 2, "fractional floors into range");
  // ... while non-numeric garbage degrades to auto instead of a crash.
  assert.equal(normalizeFeedGridColumns("abc"), "auto");
  assert.equal(normalizeFeedGridColumns("3列"), "auto");
  assert.equal(normalizeFeedGridColumns(null), "auto");
});

test("gap normalization: tier keys pass, pixel figures snap to the nearest tier", () => {
  assert.equal(normalizeFeedGridGap(undefined), "auto");
  assert.equal(normalizeFeedGridGap("auto"), "auto");
  assert.equal(normalizeFeedGridGap(" AUTO "), "auto");
  for (const key of FEED_GRID_GAP_KEYS) {
    assert.equal(normalizeFeedGridGap(key), key);
    assert.equal(normalizeFeedGridGap(key.toUpperCase()), key);
  }
  // A hand-edited bare pixel value snaps to the nearest fixed tier.
  assert.equal(normalizeFeedGridGap("4"), "tight");
  assert.equal(normalizeFeedGridGap("8px"), "compact");
  assert.equal(normalizeFeedGridGap("12"), "standard");
  assert.equal(normalizeFeedGridGap("16px"), "roomy");
  assert.equal(normalizeFeedGridGap("10"), "compact", "equidistant 8/12 snaps deterministically (first best wins)");
  assert.equal(normalizeFeedGridGap("900"), "roomy", "an absurd figure clamps to the widest tier");
  assert.equal(normalizeFeedGridGap("wide"), "auto", "unknown key -> auto");
  assert.equal(normalizeFeedGridGap(null), "auto");
  // The tiers themselves are the fixed pixel ladder from the requirement.
  assert.deepEqual(FEED_GRID_GAP_TIERS, { tight: 4, compact: 8, standard: 12, roomy: 16 });
});

// ---------------------------------------------------------------------------
// 2. Resolution: explicit > preset > breakpoint, and the duo folding
// ---------------------------------------------------------------------------

test("everything on auto reproduces the pre-ZING-24 geometry exactly", () => {
  const d = resolveFeedGridDensity({
    preset: undefined, columns: undefined, gap: undefined,
    viewMode: "wide", breakpointColumns: 4,
  });
  assert.equal(d.columns, 4, "the breakpoint ladder decides");
  assert.equal(d.gapPx, FEED_GRID_AUTO_GAP_PX);
  assert.equal(d.gapPx, 24, "24px is Vuetify's .v-row default off-duo");
  assert.equal(d.columnsSource, "breakpoint");
  assert.equal(d.gapSource, "auto");
  assert.equal(d.auto, true);
  assert.equal(d.duoPerPanel, 2);
  // A compact breakpoint of 6 (the lg tier) survives UNCLAMPED: the 1-5 clamp
  // belongs to explicit picks only.
  const compact = resolveFeedGridDensity({ viewMode: "compact", breakpointColumns: 6 });
  assert.equal(compact.columns, 6);
  assert.equal(compact.auto, true);
});

test("the list view is always one column with no gap", () => {
  for (const over of [
    {},
    { columns: "5", gap: "roomy" },
    { preset: "compact" },
  ]) {
    const d = resolveFeedGridDensity({ viewMode: "list", breakpointColumns: 4, ...over });
    assert.equal(d.columns, 1);
    assert.equal(d.gapPx, 0);
    assert.equal(d.columnsSource, "list");
    assert.equal(d.gapSource, "list");
  }
});

test("presets contribute their columns and gap while the explicit keys stay auto", () => {
  const roomy = resolveFeedGridDensity({ preset: "roomy", viewMode: "wide", breakpointColumns: 4 });
  assert.equal(roomy.columns, 3);
  assert.equal(roomy.gapPx, 16);
  assert.equal(roomy.columnsSource, "preset");
  assert.equal(roomy.gapSource, "preset");
  assert.equal(roomy.auto, false);

  const standard = resolveFeedGridDensity({ preset: "standard", viewMode: "wide", breakpointColumns: 4 });
  assert.equal(standard.columns, 4);
  assert.equal(standard.gapPx, 12);

  const compact = resolveFeedGridDensity({ preset: "compact", viewMode: "wide", breakpointColumns: 4 });
  assert.equal(compact.columns, 5);
  assert.equal(compact.gapPx, 8);

  // `custom` contributes nothing by itself -- it is the "I control it" state.
  const custom = resolveFeedGridDensity({ preset: "custom", viewMode: "wide", breakpointColumns: 3 });
  assert.equal(custom.columns, 3, "breakpoint columns");
  assert.equal(custom.gapPx, 24);
  assert.equal(custom.auto, true);
});

test("explicit columns and gap win over a preset, and clamp into 1-5", () => {
  const d = resolveFeedGridDensity({
    preset: "roomy", columns: "2", gap: "tight", viewMode: "wide", breakpointColumns: 4,
  });
  assert.equal(d.columns, 2, "the explicit column count overrides the preset");
  assert.equal(d.gapPx, 4);
  assert.equal(d.columnsSource, "explicit");
  assert.equal(d.gapSource, "explicit");

  const clamped = resolveFeedGridDensity({ columns: "9", gap: "999px", viewMode: "wide", breakpointColumns: 4 });
  assert.equal(clamped.columns, 5, "out-of-range explicit columns clamp");
  assert.equal(clamped.gapPx, 16, "an absurd gap snaps to the widest tier");
});

test("the duo folds to at most two cards per panel, preview halves the count", () => {
  // Pure auto keeps the historic duo geometry: 4 across, 2 with the preview.
  const autoBase = resolveFeedGridDensity({ viewMode: "wide", breakpointColumns: 4, duoActive: true });
  assert.equal(autoBase.columns, 4);
  assert.equal(autoBase.duoPerPanel, 2);
  assert.equal(autoBase.gapPx, FEED_GRID_DUO_GAP_PX, "the duo's explicit 12px gap");
  const autoPv = resolveFeedGridDensity({ viewMode: "wide", breakpointColumns: 4, duoActive: true, duoPreview: true });
  assert.equal(autoPv.columns, 2);

  // An explicit 5 clamps to 4 on the duo (two per panel -- the hinge geometry
  // and the performance envelope are the safety cap), never a crushed row.
  const five = resolveFeedGridDensity({ columns: "5", viewMode: "wide", breakpointColumns: 4, duoActive: true });
  assert.equal(five.columns, 4);
  assert.equal(five.duoPerPanel, 2);
  // An explicit 2 (or 1) renders one card per panel: two across the hinge.
  const two = resolveFeedGridDensity({ columns: "2", viewMode: "wide", breakpointColumns: 4, duoActive: true });
  assert.equal(two.columns, 2);
  assert.equal(two.duoPerPanel, 1);
  const one = resolveFeedGridDensity({ columns: "1", viewMode: "wide", breakpointColumns: 4, duoActive: true });
  assert.equal(one.columns, 2, "one column per panel is still two cards across the hinge");
  assert.equal(one.duoPerPanel, 1);
  // Preview open on an explicit count: halve, clamped to the panel's 1-2.
  assert.equal(resolveFeedGridDensity({ columns: "5", duoActive: true, duoPreview: true, viewMode: "wide", breakpointColumns: 4 }).columns, 2);
  assert.equal(resolveFeedGridDensity({ columns: "4", duoActive: true, duoPreview: true, viewMode: "wide", breakpointColumns: 4 }).columns, 2);
  assert.equal(resolveFeedGridDensity({ columns: "2", duoActive: true, duoPreview: true, viewMode: "wide", breakpointColumns: 4 }).columns, 1);
  assert.equal(resolveFeedGridDensity({ columns: "1", duoActive: true, duoPreview: true, viewMode: "wide", breakpointColumns: 4 }).columns, 1);
  // An explicit / preset gap rides the duo geometry too.
  const tiered = resolveFeedGridDensity({ gap: "tight", duoActive: true, viewMode: "wide", breakpointColumns: 4 });
  assert.equal(tiered.gapPx, 4);
  const presetDuo = resolveFeedGridDensity({ preset: "compact", duoActive: true, viewMode: "wide", breakpointColumns: 4 });
  assert.equal(presetDuo.gapPx, 8);
  assert.equal(presetDuo.columns, 4, "the compact preset still folds to 2 per panel on the duo");
});

test("the duo cell style pins cards to the explicit odd card tracks the resolver chose", () => {
  // ZING-51: the grid uses explicit card/gutter tracks (zero column-gap), so
  // cards land on columns 1, 3, 5, 7 -- period 4, four cards per row.
  for (let i = 0; i < 8; i += 1) {
    const cell = duoFeedCellStyle(i, { dualScreen: true, perPanel: 2 });
    assert.equal(cell.gridColumn, String([1, 3, 5, 7][i % 4]));
    assert.equal(cell.gridRow, String(Math.floor(i / 4) + 1));
  }
  // One per panel: left card, gutter, right card -- tracks 1 and 3, period 2.
  for (let i = 0; i < 6; i += 1) {
    const cell = duoFeedCellStyle(i, { dualScreen: true, perPanel: 1 });
    assert.equal(cell.gridColumn, String(i % 2 === 0 ? 1 : 3), `index ${i} column`);
    assert.equal(cell.gridRow, String(Math.floor(i / 2) + 1), `index ${i} row`);
  }
  // Out-of-range per-panel values clamp instead of breaking the geometry.
  assert.equal(duoFeedCellStyle(0, { dualScreen: true, perPanel: 7 }).gridColumn, "1");
  assert.equal(duoFeedCellStyle(0, { dualScreen: true, perPanel: 0 }).gridColumn, "1");
});

// ---------------------------------------------------------------------------
// 3. The virtual window's row math at every legal column count
// ---------------------------------------------------------------------------

test("1-5 columns: row counts, total height and the spacer identity stay exact", () => {
  for (let cols = 1; cols <= 5; cols += 1) {
    const g = feedVirtualGrid(base({ columns: cols, rowGap: 8 }));
    const rowCount = Math.ceil(120 / cols);
    assert.equal(g.rowCount, rowCount, `cols=${cols} rowCount`);
    assert.equal(g.columns, cols);
    // The exact identity: spacers + the mounted rows' natural height === the
    // full document height, for EVERY window.
    assert.equal(
      g.topSpacerPx + g.bottomSpacerPx + g.visibleRowCount * g.rowHeight + (g.visibleRowCount - 1) * 8,
      g.totalHeightPx,
      `spacer identity (strict) at cols=${cols}`,
    );
    // Index ranges are row-aligned, and slicing pairs them with global indices.
    assert.equal(g.visibleStartIndex, g.visibleStartRow * cols);
    assert.equal(g.visibleEndIndex, Math.min(120, g.visibleEndRow * cols));
    const sliced = sliceFeedVirtualItems(Array.from({ length: 120 }, (_, i) => ({ id: i })), g);
    assert.equal(sliced.length, g.visibleEndIndex - g.visibleStartIndex);
    assert.equal(sliced[0].itemIndex, g.visibleStartIndex);
  }
});

test("1-5 columns: deep-scroll windows and rowTopForIndex stay row-exact", () => {
  for (let cols = 1; cols <= 5; cols += 1) {
    const gap = 12;
    const rowHeight = 280;
    const stride = rowHeight + gap;
    // Scroll to the middle of row 20: the window must contain row 20 and its
    // anchors must point back at it exactly.
    const y = 200 + 20 * stride + 5;
    const g = feedVirtualGrid(base({ columns: cols, rowGap: gap, scrollY: y }));
    assert.ok(g.visibleStartRow <= 20 && g.visibleEndRow > 20, `cols=${cols}: row 20 stays inside the window`);
    assert.equal(g.rowTopForIndex(20 * cols), 200 + 20 * stride, `cols=${cols}: rowTopForIndex`);
    // The bottom of a 5-column list is still one clean partial row.
    if (cols === 5) {
      assert.equal(g.rowCount, 24);
      const bottom = feedVirtualGrid(base({ columns: cols, rowGap: gap, scrollY: 1e6 }));
      assert.ok(bottom.visibleEndRow <= bottom.rowCount);
      assert.equal(bottom.bottomSpacerPx, (bottom.rowCount - bottom.visibleEndRow) * stride);
    }
  }
});

test("the row-height cache isolates by layout signature -- a gap change misses", () => {
  const cache = new Map();
  cache.set("wide|4|g24|single||w17", { rowHeight: 300, rowGap: 24 });
  const hit = feedVirtualGrid(base({ columns: 4, rowGap: 24, estimatedRowHeight: 280, rowHeightCache: cache, cacheKey: "wide|4|g24|single||w17" }));
  assert.equal(hit.rowHeight, 300, "the measured height wins for its own signature");
  // The SAME columns under another gap must NOT adopt the old measurement.
  const miss = feedVirtualGrid(base({ columns: 4, rowGap: 8, estimatedRowHeight: 280, rowHeightCache: cache, cacheKey: "wide|4|g8|single||w17" }));
  assert.equal(miss.rowHeight, 280, "another gap's cache entry does not leak");
  assert.equal(miss.rowGap, 8);
});

// ---------------------------------------------------------------------------
// 4. Page wiring: one resolver, every consumer reading it
// ---------------------------------------------------------------------------

/** Slice a brace-balanced method/computed body out of the page source. */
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

/**
 * Slice a top-level `function name(...) { ... }` DECLARATION out of a store
 * source. The page's methods are object-literal properties (what
 * `sliceMethod` handles); a setup store's actions carry the `function`
 * keyword, and a bare `^\s*name\(` would match their CALL SITES first.
 */
function sliceStoreFunction(source, name) {
  const at = new RegExp(`^\\s*function ${name}\\(`, "m").exec(source);
  if (!at) throw new Error(`function not found: ${name}`);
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

test("the page resolves density through the shared module and exposes it", () => {
  assert.match(dash, /from "\.\.\/utils\/feedGridDensity"/, "the page imports the resolver");
  assert.match(dash, /feedGridDensity\(\) \{[\s\S]*?resolveFeedGridDensity\(/, "the computed delegates to the module");
  // ZING-29: the choices come from the browser-local preference record
  // (`dashboardStore.feedGridPrefs`, shared with the settings card) instead
  // of the server config -- only the user's choices are stored; the painted
  // geometry still resolves against the live viewport / duo / preview state.
  assert.match(dash, /feedGridDensity\(\) \{[\s\S]{0,420}this\.feedGridPrefs\?\.preset/, "the resolver reads the record's preset");
  assert.match(dash, /feedGridDensity\(\) \{[\s\S]{0,420}this\.feedGridPrefs\?\.columns/, "the resolver reads the record's columns");
  assert.match(dash, /feedGridDensity\(\) \{[\s\S]{0,420}this\.feedGridPrefs\?\.gap/, "the resolver reads the record's gap");
  assert.doesNotMatch(dash, /this\.config\?\.FEED_GRID_/, "the page never reads the server config for density");
  // The breakpoint ladder survives as the auto-mode SOURCE (duo branch moved
  // into the resolver), and `homeGridColumns` delegates to the resolution.
  assert.match(dash, /homeGridBreakpointColumns\(\) \{/, "the breakpoint source exists");
  const colBody = sliceMethod(dash, "homeGridColumns");
  assert.match(colBody, /feedGridDensity/, "homeGridColumns reads the resolved density");
  assert.doesNotMatch(colBody, /w >= 1145/, "the ladder itself is gone from the delegate");
  const bpBody = sliceMethod(dash, "homeGridBreakpointColumns");
  assert.match(bpBody, /w >= 1145/, "the breakpoint tiers stay");
  // The virtual window's column count and the picker's row slicing read the
  // same effective count (feedVirtualColumns -> homeGridColumns -> density).
  const fvcBody = sliceMethod(dash, "feedVirtualColumns");
  assert.match(fvcBody, /homeGridColumns\(\)/, "feedVirtualColumns reads the effective count");
});

test("the row-gap estimate and the layout key follow the resolved gap", () => {
  const estBody = sliceMethod(dash, "_feedVirtualRowEstimate");
  assert.match(estBody, /feedGridDensity/, "the estimate reads the resolved gap");
  assert.doesNotMatch(estBody, /FEED_VIRTUAL_GRID_ROW_GAP|FEED_VIRTUAL_DUO_ROW_GAP/, "the hardcoded gaps are gone");
  // The sliced method runs in a bare VM context; the `this` it is called with
  // lives in the TEST realm (its function members survive -- JSON round trips
  // would drop them).
  const runEstimate = (ctx) => {
    const methods = runInNewContext(`(() => ({ ${estBody} }))()`, {
      Number, Math, String,
      FEED_GRID_AUTO_GAP_PX: 24,
      FEED_VIRTUAL_ROW_HEIGHT_ESTIMATES: { wide: 280, compact: 244, list: 88 },
    });
    return methods._feedVirtualRowEstimate.call(ctx);
  };
  // Field-by-field: the estimate is built inside the VM realm, and strict
  // deep-equality compares prototypes across realms.
  const seeded = runEstimate({ homeViewMode: "wide", feedGridDensity: { gapPx: 8 } });
  assert.equal(seeded.rowHeight, 280);
  assert.equal(seeded.rowGap, 8, "the configured gap seeds the first frame");
  assert.equal(runEstimate({ homeViewMode: "list", feedGridDensity: { gapPx: 8 } }).rowGap, 0, "list rows stay gapless");
  assert.equal(runEstimate({ homeViewMode: "wide" }).rowGap, 24, "a missing resolution falls back to the auto gap");

  // The layout key carries the gap: same columns, another gap -> another key.
  const keyBody = sliceMethod(dash, "feedVirtualLayoutKey");
  const runKey = (over) => {
    const ctx = {
      homeViewMode: "wide",
      feedVirtualColumns: 4,
      feedGridDensity: { gapPx: 24, auto: true },
      feedGridDense: false,
      _feedSidebarRailOn: () => false,
      dualScreenActive: false,
      isTabletDrawerPreview: false,
      showMobilePreview: false,
      previewDrawerSide: "right",
      effectiveHandedness: "right",
      _feedVirtualContentWidth: () => 1101,
      ...over,
    };
    const methods = runInNewContext(`(() => ({ ${keyBody} }))()`, { Number, Math, String, Object });
    return methods.feedVirtualLayoutKey.call(ctx);
  };
  const keyA = runKey();
  const keyB = runKey({ feedGridDensity: { gapPx: 8, auto: true } });
  const keyC = runKey({ feedVirtualColumns: 5, feedGridDensity: { gapPx: 8, auto: false } });
  assert.match(keyA, /\|4\|g24\|/, "the key carries columns AND gap");
  assert.notEqual(keyA, keyB, "a gap switch changes the signature");
  assert.notEqual(keyB, keyC, "a column switch changes the signature");
  assert.equal(runKey(), keyA, "the same geometry keeps one signature");
  // ZING-24 review AB #4: the three synchronous row-height dimensions --
  // cover mode, dense flag and rail state -- each separate the signatures
  // even when columns and gap are identical.
  const keyAutoCover = runKey();
  const keyAdaptiveCover = runKey({ feedGridDensity: { gapPx: 24, auto: false } });
  assert.match(keyAutoCover, /\|c0\|d0\|r0$/, "pure auto: fixed cover box, no dense, rail expanded");
  assert.match(keyAdaptiveCover, /\|c1\|d0\|r0$/, "explicit density: adaptive cover mode");
  assert.notEqual(keyAutoCover, keyAdaptiveCover, "the cover mode separates same cols/gap signatures");
  assert.notEqual(runKey({ feedGridDense: true }), keyAutoCover, "the dense flip separates signatures");
  assert.notEqual(runKey({ _feedSidebarRailOn: () => true }), keyAutoCover, "the rail collapse separates signatures");
  // ZING-51: the effective hinge width is a synchronous duo row-height
  // dimension -- a same-window 0 -> 27 -> 54 -> 0 switch must change the key
  // so the measured row-height cache never reuses another hinge's stride.
  const keyH0 = runKey({ dualScreenActive: true, duoEffectiveHingePx: 0 });
  const keyH27 = runKey({ dualScreenActive: true, duoEffectiveHingePx: 27 });
  const keyH54 = runKey({ dualScreenActive: true, duoEffectiveHingePx: 54 });
  assert.match(keyH0, /\|h0$/, "zero hinge key carries h0");
  assert.match(keyH27, /\|h27$/, "27 hinge key carries h27");
  assert.match(keyH54, /\|h54$/, "54 hinge key carries h54");
  assert.notEqual(keyH0, keyH27);
  assert.notEqual(keyH27, keyH54);
  assert.equal(runKey({ dualScreenActive: true, duoEffectiveHingePx: 0 }), keyH0, "back to zero restores the same signature");
  assert.ok(!keyA.includes("|h"), "a non-duo signature carries no hinge token");
});

test("both grid branches render the CSS Grid container with the resolved style", () => {
  // Paged and virtual branches: same container class, same inline geometry,
  // same cell class -- the window's row math and the painted grid agree.
  const containers = [...dash.matchAll(/class="feed-grid"/g)];
  assert.equal(containers.length, 2, "both branches carry the feed-grid container");
  assert.match(dash, /class="feed-grid"[^>]*:class="\{ 'feed-grid-dense': feedGridDense/, "the dense class is bound");
  assert.equal([...dash.matchAll(/:style="feedGridStyle\(\)"/g)].length, 2, "both containers carry the inline geometry");
  const styleBody = sliceMethod(dash, "feedGridStyle");
  assert.match(styleBody, /repeat\(\$\{cols\}, minmax\(0, 1fr\)\)/, "exact N-way split tracks");
  assert.match(styleBody, /columnGap[\s\S]*rowGap/, "both gap axes follow the resolved gap");
  assert.match(styleBody, /duoFeedGridStyle\(\)/, "the duo keeps its own geometry");
  const cells = [...dash.matchAll(/class="feed-grid-cell"/g)];
  assert.equal(cells.length, 2, "both branches carry the grid cells");
  assert.match(dash, /:style="feedCellStyle\(itemIndex\)"/, "the paged cell keeps its duo pin");
  assert.match(dash, /:style="feedCellStyle\(itemIndex, localIndex\)"/, "the virtual cell keeps its window-relative pin");
  // The measurement selectors moved with the markup.
  assert.match(dash, /querySelector\("\.feed-grid"\)/, "row measurement reads the grid container");
  assert.match(dash, /querySelectorAll\(rowHost \? "\.feed-grid-cell" : "\.v-list-item"\)/, "rows are the grid cells");
  assert.match(dash, /querySelector\("\.v-list-item"\) \|\| win\.querySelector\("\.feed-grid-cell"\)/, "origin refinement reads the cells");
});

test("both entries write the SAME shared record through the store's actions", () => {
  // The panel's chips keep calling the same action names -- via setup() they
  // now resolve to `dashboardStore`'s shared actions, not page methods.
  assert.match(dash, /setFeedGridPreset\(opt\.value\)/, "preset chips write the preset choice");
  assert.match(dash, /setFeedGridColumns\(opt\.value\)/, "column chips write the column choice");
  assert.match(dash, /setFeedGridGap\(opt\.value\)/, "gap chips write the gap choice");
  assert.match(dash, /setFeedViewMode\(card\.value\)/, "the view cards write the view mode");
  // ZING-29: the page holds NO density state of its own anymore -- the
  // setters, the custom memory and the custom-area open state live in the
  // store, so the settings card can edit the same record.
  assert.doesNotMatch(dash, /setFeedGridPreset\(value\)/, "no page-local preset setter");
  assert.doesNotMatch(dash, /setFeedGridColumns\(value\)/, "no page-local column setter");
  assert.doesNotMatch(dash, /setFeedGridGap\(value\)/, "no page-local gap setter");
  assert.doesNotMatch(dash, /feedGridCustomMemory/, "no page-local custom memory");
  assert.doesNotMatch(dash, /this\.config\.FEED_GRID_/, "no server-config writes from the page");
  // ZING-24 review AB #2's linkage now lives in the pure record helpers the
  // store actions commit through (they carry ZING-28's custom memory and
  // open-state rules too).
  assert.match(dashboardStoreSrc, /function setFeedGridPreset\(value\) \{[\s\S]{0,300}applyFeedGridPresetToPrefs\(/,
    "the store preset action applies the linkage");
  assert.match(dashboardStoreSrc, /function setFeedGridColumns\(value\) \{[\s\S]{0,300}applyFeedGridExplicitToPrefs\(/,
    "the store column action applies the linkage");
  assert.match(dashboardStoreSrc, /function setFeedGridGap\(value\) \{[\s\S]{0,300}applyFeedGridExplicitToPrefs\(/,
    "the store gap action applies the linkage");
  assert.match(dashboardStoreSrc, /_feedGridCommitPrefs\(/, "the actions commit the record");
  assert.match(dashboardStoreSrc, /writeFeedGridPrefs\(feedGridPrefs\)/, "every commit persists the record");
  // The store exports the shared state and actions (setup() returns it, so
  // both surfaces bind ONE state and ONE rule).
  assert.match(dashboardStoreSrc, /\n    feedGridPrefs,\n    feedGridCustomOpen,\n    setFeedViewMode,\n    setFeedGridPreset,\n    setFeedGridColumns,\n    setFeedGridGap,/,
    "the store exports the record, the open state and the four actions");
  // The settings card edits the same record through the same actions.
  // ZING-34: the preset select became a schematic CARD ROW -- the cards emit
  // `select` into the SAME shared action and render the record's live value
  // through `:selected`, so the switch changed the presentation only; the
  // columns / gap fine-tune selects keep their controlled v-select binding.
  assert.match(generalSettings, /@select="onFeedGridPresetChange\(opt\.value\)"/, "the settings preset cards link");
  assert.match(generalSettings, /@update:model-value="onFeedGridColumnsChange"/, "the settings column select links");
  assert.match(generalSettings, /@update:model-value="onFeedGridGapChange"/, "the settings gap select links");
  assert.match(generalSettings, /dashboardStore\.setFeedGridPreset\(value\)/, "the settings page binds the shared preset action");
  assert.match(generalSettings, /dashboardStore\.setFeedGridColumns\(value\)/, "the settings page binds the shared column action");
  assert.match(generalSettings, /dashboardStore\.setFeedGridGap\(value\)/, "the settings page binds the shared gap action");
  // The controls are CONTROLLED views onto the record -- no double write: the
  // action owns the linkage, and every control renders the record's value.
  assert.match(generalSettings, /:selected="feedGridPresetValue === opt\.value"/, "the preset cards render the record's preset");
  assert.match(generalSettings, /:model-value="feedGridColumnValue"/, "the settings page controls feedGridColumnValue");
  assert.match(generalSettings, /:model-value="feedGridGapValue"/, "the settings page controls feedGridGapValue");
  for (const [binding, field] of [
    ["feedGridPresetValue", "preset"],
    ["feedGridColumnValue", "columns"],
    ["feedGridGapValue", "gap"],
  ]) {
    assert.match(generalSettings,
      new RegExp(`${binding} = computed\\(\\(\\) => dashboardStore\\.feedGridPrefs\\.${field}\\)`),
      `${binding} reads the record's ${field}`);
  }
  // ZING-34: the fine-tune zone opens off the LINKED record state (custom
  // preset, or either explicit key off auto) -- deliberately NOT the popover's
  // session `feedGridCustomOpen`, which a panel close resets: a restored or
  // settings-page custom config must show its zone expanded.
  assert.match(generalSettings, /const feedGridCustomExpanded = computed\(/, "the settings page derives its own expand state");
  assert.match(generalSettings, /feedGridPresetValue\.value === "custom"/, "the derived state follows the custom preset");
  assert.match(generalSettings, /feedGridColumnValue\.value !== "auto"/, "and the explicit columns");
  assert.match(generalSettings, /feedGridGapValue\.value !== "auto"/, "and the explicit gap");
  assert.doesNotMatch(generalSettings, /v-if="feedGridCustomOpen"/, "the zone is not gated by the popover session flag");
  assert.doesNotMatch(generalSettings, /feedGridCustomOpen\.value/, "nor is it read in script");
  assert.doesNotMatch(generalSettings, /v-model="config\.FEED_GRID_/, "the settings page no longer binds the server config");
  // ZING-28: the merged entry stays visible in EVERY view mode (the panel
  // opens in list view too), and only the density SECTION hides there.
  assert.match(dash, /v-if="homeViewMode !== 'list'"/, "list view hides the density section");
  const entryAt = dash.indexOf('ref="displaySettingsEntry"');
  assert.ok(entryAt > 0, "the merged display-settings entry exists");
  assert.doesNotMatch(dash.slice(entryAt, entryAt + 420), /v-if=/, "the entry itself is not gated by view mode");
  assert.match(generalSettings, /settings\.section\.grid_density/, "the settings card exists");
  // The store backfills missing server keys so the one-time migration always
  // reads well-defined strings.
  for (const key of ["FEED_GRID_DENSITY", "FEED_GRID_COLUMNS", "FEED_GRID_GAP"]) {
    assert.match(settingsStoreSrc, new RegExp(`if \\(!config\\.value\\.${key}\\) config\\.value\\.${key} = "auto"`), `store default for ${key}`);
  }
  // The backend keeps the three keys (same -beta line, no schema change):
  // they are the migration source now, not the live truth.
  for (const key of ["FEED_GRID_DENSITY", "FEED_GRID_COLUMNS", "FEED_GRID_GAP"]) {
    assert.match(constantsSrc, new RegExp(`"${key}": \\{"type": "text", "default": "auto"\\}`), `CONFIG_SPECS carries ${key}`);
  }
});

test("ZING-29: the display prefs leave the auto-save chain and the view mode rides the record", () => {
  // The exclusion lives in the DIFF -- the one funnel every implicit save
  // passes through -- beside the danger-zone rule (same file, same shape):
  // a display change fires no /api/config write, and saving OTHER settings
  // never carries the trio.
  assert.match(settingsStoreSrc, /const BROWSER_OWNED_KEYS = Object\.freeze\(\[\s*"FEED_GRID_DENSITY",\s*"FEED_GRID_COLUMNS",\s*"FEED_GRID_GAP",\s*\]\);/);
  assert.match(settingsStoreSrc, /const _browserOwned = new Set\(BROWSER_OWNED_KEYS\);/);
  const dirty = sliceStoreFunction(settingsStoreSrc, "_dirtyConfigKeys");
  assert.match(dirty, /if \(_browserOwned\.has\(key\)\) return;/);
  assert.ok(
    dirty.indexOf("_browserOwned.has(key)") < dirty.indexOf("_configValueChanged(key"),
    "the exclusion must run before the key can be added to `dirty`",
  );
  assert.match(settingsStoreSrc, /\n    BROWSER_OWNED_KEYS,/, "the store exports the list for the contract");
  // The view mode is a view onto the record: the direct write funnels
  // through the persisting setter, so there is one path in.
  assert.match(dashboardStoreSrc, /const homeViewMode = computed\(\{\s*get: \(\) => feedGridPrefs\.viewMode,\s*set: \(value\) => \{ setFeedViewMode\(value\); \},\s*\}\);/);
  assert.match(dashboardStoreSrc, /function setFeedViewMode\(value\) \{[\s\S]{0,300}normalizeFeedGridViewMode\(value\)[\s\S]{0,200}_feedGridPersistPrefs\(\);/);
  // The one-shot migration trigger: the config ref's arrival (a REPLACEMENT
  // -- loadConfigData swaps the object), armed once, and the current value
  // is checked too for a config that already arrived.
  assert.match(dashboardStoreSrc, /watch\(_configRef, \(cfg\) => \{ _migrateFeedGridPrefsFromConfig\(cfg\); \}\);/);
  assert.match(dashboardStoreSrc, /_migrateFeedGridPrefsFromConfig\(_configRef\.value\);/);
  assert.match(dashboardStoreSrc, /if \(_feedGridPrefsAdopted\) return;/, "an existing record or an earlier pick wins");
  assert.match(dashboardStoreSrc, /FEED_GRID_DENSITY === undefined && c\.FEED_GRID_COLUMNS === undefined && c\.FEED_GRID_GAP === undefined/,
    "the empty pre-wizard config never persists defaults over the old values");
});

test("ZING-28: the merged display panel replaces the toggle and the density menu", () => {
  // ONE entry button (grid glyph + chevron) with a local title; the panel
  // carries the three view-mode cards on top and the density segments below.
  assert.match(dash, /class="home-tool-btn home-display-btn flex-shrink-0"/, "the single merged entry button");
  assert.match(dash, /:title="t\('home\.display_settings'\)"/, "the entry is labelled display settings");
  assert.match(dash, /mdi-menu-down/, "the entry carries the down chevron");
  assert.match(dash, /v-for="card in feedViewModeCards"/, "three view-mode selection cards");
  assert.match(dash, /:aria-pressed="homeViewMode === card\.value"/, "card selection is exposed to AT");
  assert.match(dash, /@click="setFeedViewMode\(card\.value\)"/);
  assert.match(dash, /v-for="opt in feedDensityPresetItems"/, "five preset options");
  // ZING-34: the segments became pocket VisualOptionCards -- the pressed state
  // lives in the shared primitive (`aria-pressed` inside VisualOptionCard),
  // the page binds the selected view onto the record.
  assert.match(dash, /:selected="feedGridPresetValue === opt\.value"/);
  assert.match(dash, /v-if="feedGridCustomOpen"/, "columns / gap expand only under custom");
  assert.match(dash, /v-for="opt in feedDensityColumnItems"/);
  assert.match(dash, /v-for="opt in feedDensityGapItems"/);
  assert.match(dash, /feedDensityEffectiveLabel/, "the bottom readout shows the painted geometry");
  // The panel stays open across clicks and closes on outside click / Esc.
  assert.match(dash, /:close-on-content-click="false"/);
  assert.match(dash, /@keydown\.esc="closeDisplaySettings"/);
  // Both locales carry the new panel keys and the renamed view cards.
  for (const locale of ["zh", "en"]) {
    const dict = JSON.parse(read(`./src/i18n/${locale}.json`));
    for (const key of [
      "home.display_settings",
      "home.view_mode",
      "home.view.wide",
      "home.view.compact",
      "home.view.list",
      "home.grid_density.columns.auto",
      "home.grid_density.columns.n",
      "home.grid_density.gap_option.auto",
      "home.grid_density.gap_option.tight",
      "home.grid_density.gap_option.compact",
      "home.grid_density.gap_option.standard",
      "home.grid_density.gap_option.roomy",
    ]) {
      assert.ok(String(dict[key] || "").trim(), `${locale} carries ${key}`);
    }
  }
  assert.equal(JSON.parse(read("./src/i18n/zh.json"))["home.view.wide"], "完整");
  assert.equal(JSON.parse(read("./src/i18n/en.json"))["home.view.wide"], "Full");
});

/**
 * Records built INSIDE a VM realm carry that realm's Object.prototype, and
 * strict deep-equality compares prototypes across realms -- compare them by
 * value (a JSON round trip in the test realm) instead.
 */
const vmPlain = (value) => JSON.parse(JSON.stringify(value));

/**
 * Slice the store's REAL commit helper + the three density actions into a VM:
 * the pure record helpers are injected, the record and the custom-area open
 * state are plain stand-ins, and `_feedGridPersistPrefs` records every write
 * instead of touching a storage. This is the store-level contract test -- the
 * ZING-28 behavior (custom-area open state follows the linked preset; the
 * custom memory survives named-preset round trips) now runs on the PERSISTED
 * record. `initial` seeds the record (the migrated / user-picked states).
 */
function runStoreDensityActions(initial = {}) {
  const state = {
    viewMode: "wide",
    preset: "auto",
    columns: "auto",
    gap: "auto",
    customMemory: null,
    ...initial,
  };
  const vm = runInNewContext(`(() => {
    const writes = [];
    const feedGridPrefs = ${JSON.stringify(state)};
    const feedGridCustomOpen = { value: false };
    let _feedGridPrefsAdopted = false;
    function _feedGridPersistPrefs() { writes.push(JSON.parse(JSON.stringify(feedGridPrefs))); }
    ${sliceStoreFunction(dashboardStoreSrc, "_feedGridCommitPrefs")}
    ${sliceStoreFunction(dashboardStoreSrc, "setFeedGridPreset")}
    ${sliceStoreFunction(dashboardStoreSrc, "setFeedGridColumns")}
    ${sliceStoreFunction(dashboardStoreSrc, "setFeedGridGap")}
    return {
      feedGridPrefs,
      feedGridCustomOpen,
      writes,
      getAdopted: () => _feedGridPrefsAdopted,
      markAdopted: () => { _feedGridPrefsAdopted = true; },
      setFeedGridPreset,
      setFeedGridColumns,
      setFeedGridGap,
    };
  })()`, {
    applyFeedGridPresetToPrefs,
    applyFeedGridExplicitToPrefs,
  });
  return vm;
}

test("ZING-29: the store actions commit the record, the custom area and the memory together", () => {
  const vm = runStoreDensityActions();
  // custom expands the area; with no memory yet it stays auto/auto.
  vm.setFeedGridPreset("custom");
  assert.equal(vm.feedGridCustomOpen.value, true, "custom expands the fine-tune area");
  assert.equal(vm.feedGridPrefs.columns, "auto");
  assert.equal(vm.feedGridPrefs.gap, "auto");
  // explicit picks are remembered and keep the area open.
  vm.setFeedGridColumns("3");
  vm.setFeedGridGap("compact");
  assert.equal(vm.feedGridCustomOpen.value, true);
  assert.equal(vm.feedGridPrefs.preset, "custom");
  assert.equal(vm.feedGridPrefs.columns, "3");
  assert.equal(vm.feedGridPrefs.gap, "compact");
  assert.deepEqual(vm.feedGridPrefs.customMemory, { columns: "3", gap: "compact" });
  // a named preset paints its own geometry and collapses the area.
  vm.setFeedGridPreset("roomy");
  assert.equal(vm.feedGridCustomOpen.value, false, "a preset collapses the custom area");
  assert.equal(vm.feedGridPrefs.preset, "roomy");
  assert.equal(vm.feedGridPrefs.columns, "auto");
  assert.equal(vm.feedGridPrefs.gap, "auto");
  assert.deepEqual(vm.feedGridPrefs.customMemory, { columns: "3", gap: "compact" }, "the effective pair is remembered");
  // switching back to custom restores the remembered pick.
  vm.setFeedGridPreset("custom");
  assert.equal(vm.feedGridCustomOpen.value, true);
  assert.equal(vm.feedGridPrefs.columns, "3", "custom restores the last columns");
  assert.equal(vm.feedGridPrefs.gap, "compact", "custom restores the last gap");
  assert.equal(vm.feedGridPrefs.preset, "custom");
  // Review blocker 2: one value back to auto keeps custom (and the area
  // open) while the other stays explicit; BOTH back to auto puts the preset
  // back to auto AND collapses the area -- the open state follows the
  // linked preset, highlight and area never disagree.
  vm.setFeedGridColumns("auto");
  assert.equal(vm.feedGridPrefs.preset, "custom", "one explicit value left = still custom");
  assert.equal(vm.feedGridCustomOpen.value, true, "the area stays open while an explicit value remains");
  vm.setFeedGridGap("auto");
  assert.equal(vm.feedGridPrefs.preset, "auto");
  assert.equal(vm.feedGridCustomOpen.value, false, "both back to auto collapses the custom area");
  // EVERY pick auto-saved the record: the writes are the persisted states,
  // and the last one carries the final record (view mode included).
  assert.ok(vm.writes.length >= 6, "each pick persists the record");
  assert.deepEqual(vmPlain(vm.writes[vm.writes.length - 1]), {
    viewMode: "wide",
    preset: "auto",
    columns: "auto",
    gap: "auto",
    customMemory: { columns: "auto", gap: "auto" },
  });
  assert.equal(vm.getAdopted(), true, "a user pick adopts the record (the migration stays disarmed)");
});

test("ZING-29: a pre-existing custom record survives a named-preset round trip", () => {
  // Review blocker 1 on the persisted record: a custom pair with NO memory
  // yet (e.g. written before the memory existed, or hand-edited) is
  // remembered when leaving it through a named preset, and a later click on
  // custom restores it.
  const vm = runStoreDensityActions({ preset: "custom", columns: "2", gap: "tight" });
  vm.setFeedGridPreset("roomy");
  assert.equal(vm.feedGridCustomOpen.value, false, "a preset collapses the custom area");
  assert.equal(vm.feedGridPrefs.preset, "roomy");
  assert.equal(vm.feedGridPrefs.columns, "auto");
  assert.equal(vm.feedGridPrefs.gap, "auto");
  assert.deepEqual(vm.feedGridPrefs.customMemory, { columns: "2", gap: "tight" }, "the pre-existing pair is remembered");
  vm.setFeedGridPreset("custom");
  assert.equal(vm.feedGridCustomOpen.value, true);
  assert.equal(vm.feedGridPrefs.columns, "2", "pre-existing custom columns restored");
  assert.equal(vm.feedGridPrefs.gap, "tight", "pre-existing custom gap restored");
  // An auto/auto state is not a custom pick: it never clobbers the memory.
  const vm2 = runStoreDensityActions({ preset: "roomy", customMemory: { columns: "3", gap: "compact" } });
  vm2.setFeedGridPreset("compact");
  assert.deepEqual(vm2.feedGridPrefs.customMemory, { columns: "3", gap: "compact" }, "auto/auto leaves keep the memory");
  vm2.setFeedGridPreset("custom");
  assert.equal(vm2.feedGridPrefs.columns, "3", "the untouched memory still restores");
});

test("ZING-29: the one-time migration seeds the record once, on the config's first arrival", () => {
  const make = (initial = {}, adopted = false) => {
    const vm = runInNewContext(`(() => {
      const writes = [];
      const feedGridPrefs = ${JSON.stringify({ viewMode: "wide", preset: "auto", columns: "auto", gap: "auto", customMemory: null, ...initial })};
      const feedGridCustomOpen = { value: false };
      let _feedGridPrefsAdopted = ${adopted ? "true" : "false"};
      function _feedGridPersistPrefs() { writes.push(JSON.parse(JSON.stringify(feedGridPrefs))); }
      ${sliceStoreFunction(dashboardStoreSrc, "_feedGridCommitPrefs")}
      ${sliceStoreFunction(dashboardStoreSrc, "_migrateFeedGridPrefsFromConfig")}
      return { feedGridPrefs, feedGridCustomOpen, writes, migrate: _migrateFeedGridPrefsFromConfig, getAdopted: () => _feedGridPrefsAdopted };
    })()`, { migrateFeedGridPrefsFromServerConfig });
    return vm;
  };
  // The empty pre-wizard config carries none of the keys: nothing is
  // persisted -- the defaults must not swallow the old values' heads.
  const empty = make();
  empty.migrate({});
  assert.equal(empty.writes.length, 0, "an empty config writes nothing");
  assert.equal(empty.getAdopted(), false);
  // The FIRST arrival with the keys migrates the old density -- including
  // seeding the custom memory from a pre-existing custom pair -- and adopts.
  const upgraded = make();
  upgraded.migrate({ FEED_GRID_DENSITY: "custom", FEED_GRID_COLUMNS: "2", FEED_GRID_GAP: "tight" });
  assert.deepEqual(vmPlain(upgraded.feedGridPrefs), {
    viewMode: "wide",
    preset: "custom",
    columns: "2",
    gap: "tight",
    customMemory: { columns: "2", gap: "tight" },
  });
  assert.equal(upgraded.writes.length, 1, "the migration persists exactly once");
  assert.equal(upgraded.getAdopted(), true);
  // A LATER config load (backup restore, re-login, server edit) never
  // overwrites the local choice.
  upgraded.migrate({ FEED_GRID_DENSITY: "standard", FEED_GRID_COLUMNS: "auto", FEED_GRID_GAP: "auto" });
  assert.equal(upgraded.feedGridPrefs.preset, "custom", "the local choice survives later config loads");
  assert.equal(upgraded.feedGridPrefs.columns, "2");
  assert.equal(upgraded.writes.length, 1, "no second write");
  // A user pick made BEFORE the config arrives wins over the migration.
  const picked = make({ preset: "compact" }, true);
  picked.migrate({ FEED_GRID_DENSITY: "custom", FEED_GRID_COLUMNS: "5", FEED_GRID_GAP: "roomy" });
  assert.equal(picked.feedGridPrefs.preset, "compact", "the pre-arrival pick is never overwritten");
  assert.equal(picked.feedGridPrefs.columns, "auto");
  assert.equal(picked.writes.length, 0);
});

test("the dense rules tighten cards without touching the auto-mode look", () => {
  const denseBlock = dash.slice(dash.indexOf("<style scoped>"));
  assert.match(denseBlock, /\.feed-grid\s*\{[^}]*display:\s*grid/, "the container is a grid");
  assert.match(denseBlock, /\.feed-grid > \.feed-grid-cell\s*\{[^}]*min-width: 0/, "cells never overflow their track");
  assert.match(denseBlock, /\.feed-grid-dense :deep\(\.home-card \.cover-ph\)[\s\S]*?aspect-ratio/, "dense covers adapt");
  assert.match(denseBlock, /\.feed-grid-dense :deep\(\.home-card \.cover-link-title\)[\s\S]*?font-size/, "dense titles shrink");
  // ZING-30: dense keeps POSITION on the capsules only -- the type size and
  // padding come from the app.css base rules, so a density switch never
  // resizes the progress ring, the percentage or the category badge.
  assert.match(denseBlock, /\.feed-grid-dense :deep\(\.home-card \.cat-badge\)[\s\S]*?right: 4px/,
    "dense keeps the capsule position inset");
  assert.doesNotMatch(denseBlock, /\.feed-grid-dense :deep\(\.home-card \.cat-badge\) \{[^}]*font-size/,
    "dense badges keep their type size");
  assert.doesNotMatch(denseBlock, /\.feed-grid-dense :deep\(\.home-card \.progress-badge\) \{/,
    "no dense progress-capsule scaling");
  assert.doesNotMatch(denseBlock, /\.feed-grid-dense :deep\(\.home-card \.progress-ring\) \{/,
    "no dense progress-ring scaling");
  assert.match(denseBlock, /\.duo-feed-grid > :deep\(\.feed-grid-cell\)/, "the duo cell backup moved to the cells");
});

// ---------------------------------------------------------------------------
// 5. Review round 1: the duo live-switch memo dep + the adaptive cover
// ---------------------------------------------------------------------------

test("both cell memos carry the duo per-panel dep -- and nothing else that churns off-duo", () => {
  // ZING-24 review #1: `feedCellStyle` pins duo cards to per-panel tracks, so
  // the cell memo MUST invalidate when `duoPerPanel` flips (a live density
  // switch on ?duo=1 changes the mapping while every other dep stays equal --
  // a memo hit would freeze the stale gridColumn/gridRow). Off the duo the
  // value is the constant 2, so the scalar dep never invalidates there: the
  // whole-table render budget is untouched.
  const memos = [...dash.matchAll(/v-memo="\[([^\]]+)\]"/g)].map((m) => m[1]);
  const cellMemos = memos.filter((m) => m.includes("dualScreenActive"));
  assert.equal(cellMemos.length, 2, "both branches' cells carry one memo");
  for (const memo of cellMemos) {
    assert.match(memo, /feedGridDensity\.duoPerPanel$/,
      "the per-panel dep is the LAST element and a SCALAR (not the density object)");
    assert.doesNotMatch(memo, /feedGridDensity\b(?!\.duoPerPanel)/, "no whole-object dep");
  }
});

test("the cover height scales with the card width only under explicit density", () => {
  // The cover rule and the shared card-width estimator travel together: the
  // estimator owns the pad rule (review AB #3 -- the measured zone width is
  // already inside the container padding, so it carries NO 48px inset).
  const estBody = sliceMethod(dash, "_feedCardWidthEstimate");
  const coverBody = sliceMethod(dash, "feedCoverHeightPx");
  const run = (ctx) => {
    const methods = runInNewContext(`(() => ({ ${estBody}, ${coverBody} }))()`, { Number, Math, String });
    // `this` inside the sliced bodies is the COMPONENT: give the test context
    // the sibling methods through the prototype chain, exactly as Vue does.
    return methods.feedCoverHeightPx.call(Object.assign(Object.create(methods), ctx));
  };
  const density = (over = {}) => ({
    columns: 4, gapPx: 12, gapTier: "standard", gapSource: "explicit",
    columnsSource: "explicit", duoPerPanel: 2, auto: false, preset: "custom",
    ...over,
  });
  // Pure auto keeps the historic fixed boxes: null = the CSS fallback owns it.
  assert.equal(run({
    homeViewMode: "wide", feedGridDensity: density({ columnsSource: "breakpoint", gapSource: "auto", auto: true }),
    feedGridDense: false, dualScreenActive: false, feedContentWidthPx: 1132,
  }), null, "auto mode keeps 190/220px");
  // Explicit 1 / 2 columns: the cover scales with the (very wide) card at the
  // 4:3 landscape ratio. The measured zone width carries no inset, so a 1132px
  // zone at 1 column is a 1132px card -> 849px cover (the old double-48 gave
  // 813 -- review AB #3).
  const oneCol = run({
    homeViewMode: "wide", feedGridDensity: density({ columns: 1, gapPx: 0 }),
    feedGridDense: false, dualScreenActive: false, feedContentWidthPx: 1132,
  });
  assert.equal(oneCol, 849, "1 column: proportional cover (1132px card * 0.75, no double inset)");
  const twoCol = run({
    homeViewMode: "wide", feedGridDensity: density({ columns: 2, gapPx: 24 }),
    feedGridDense: false, dualScreenActive: false, feedContentWidthPx: 1132,
  });
  assert.equal(twoCol, 416, "2 columns: proportional cover ((1132-24)/2 * 0.75)");
  // Mid densities stay inside the bounds and follow the width ladder.
  const threeCol = run({
    homeViewMode: "wide", feedGridDensity: density({ columns: 3, gapPx: 12 }),
    feedGridDense: false, dualScreenActive: false, feedContentWidthPx: 1132,
  });
  assert.equal(threeCol, Math.round(Math.min(1400, Math.max(150, ((1132 - 24) / 3) * 0.75))),
    "3 columns: cardW * 0.75 inside the bounds");
  const fiveCol = run({
    homeViewMode: "wide", feedGridDensity: density({ columns: 5, gapPx: 4 }),
    feedGridDense: false, dualScreenActive: false, feedContentWidthPx: 1132,
  });
  assert.ok(fiveCol >= 150 && fiveCol <= 1400 && fiveCol < 190, `5 columns shrink the cover with the card: ${fiveCol}`);
  // The dense rule, the list view and the duo keep their own geometry.
  assert.equal(run({
    homeViewMode: "wide", feedGridDensity: density(), feedGridDense: true,
    dualScreenActive: false, feedContentWidthPx: 700,
  }), null, "dense owns the cover (aspect-ratio)");
  assert.equal(run({
    homeViewMode: "wide", feedGridDensity: density(), feedGridDense: false,
    dualScreenActive: true, feedContentWidthPx: 1132,
  }), null, "the duo keeps the fixed baseline");
  assert.equal(run({
    homeViewMode: "list", feedGridDensity: density(), feedGridDense: false,
    dualScreenActive: false, feedContentWidthPx: 1132,
  }), null, "list rows have no cover box");
  // No measured width yet: the content-width fallback leads instead of NaN --
  // and ONLY that path pays the 48px container inset.
  assert.ok(run({
    homeViewMode: "wide", feedGridDensity: density({ columns: 3, gapPx: 12 }),
    feedGridDense: false, dualScreenActive: false, feedContentWidthPx: 0,
    _feedVirtualContentWidth: () => 900,
  }) > 0, "the fallback width still produces a cover");
});

test("the dense threshold reads the MEASURED zone width and never densifies pure auto", () => {
  const estBody = sliceMethod(dash, "_feedCardWidthEstimate");
  const denseBody = sliceMethod(dash, "feedGridDense");
  const run = (ctx) => {
    const methods = runInNewContext(`(() => ({ ${estBody}, ${denseBody} }))()`, { Number, Math, String });
    return methods.feedGridDense.call(Object.assign(Object.create(methods), ctx));
  };
  const d = { columns: 5, gapPx: 4, duoPerPanel: 2, auto: false };
  // 1000px zone, 5 columns -> cardW (1000-16)/5 = 196.8 -> dense; 1400px ->
  // 276.8 -> not. NO 48px inset on the measured width (review AB #3).
  assert.equal(run({ feedGridDensity: d, feedContentWidthPx: 1000, _feedVirtualContentWidth: () => 1400 }), true);
  assert.equal(run({ feedGridDensity: d, feedContentWidthPx: 1400, _feedVirtualContentWidth: () => 1400 }), false);
  // Observer-less first frame: the content-width fallback still decides, and
  // only that path pays the 48px container inset.
  assert.equal(run({ feedGridDensity: d, feedContentWidthPx: 0, _feedVirtualContentWidth: () => 900 }), true);
  // Pure auto NEVER densifies at any width (review AB #3): the compact lg
  // tier at 1440 with the rail expanded (~158px cards) keeps the pre-upgrade
  // look instead of flipping into dense and overpainting the 220px cover.
  assert.equal(run({ feedGridDensity: { ...d, auto: true }, feedContentWidthPx: 700, _feedVirtualContentWidth: () => 700 }), false);
  assert.equal(run({ feedGridDensity: { ...d, auto: true }, feedContentWidthPx: 0, _feedVirtualContentWidth: () => 400 }), false);
});

test("the ultra-narrow tier flips under 100px cards and never under pure auto", () => {
  const estBody = sliceMethod(dash, "_feedCardWidthEstimate");
  const ultraBody = sliceMethod(dash, "feedGridUltraNarrow");
  const run = (ctx) => {
    const methods = runInNewContext(`(() => ({ ${estBody}, ${ultraBody} }))()`, { Number, Math, String });
    return methods.feedGridUltraNarrow.call(Object.assign(Object.create(methods), ctx));
  };
  // Phone 390: zone ~342 -> 5 columns -> (342-16)/5 = 65.2px cards -> ultra.
  assert.equal(run({ feedGridDensity: { columns: 5, gapPx: 4, auto: false }, feedContentWidthPx: 342, _feedVirtualContentWidth: () => 342 }), true);
  // 4 columns on the same phone: (342-12)/4 = 82.5 -> still ultra.
  assert.equal(run({ feedGridDensity: { columns: 4, gapPx: 4, auto: false }, feedContentWidthPx: 342, _feedVirtualContentWidth: () => 342 }), true);
  // Tablet 5 columns: (720-16)/5 = 140.8 -> dense but NOT ultra.
  assert.equal(run({ feedGridDensity: { columns: 5, gapPx: 4, auto: false }, feedContentWidthPx: 720, _feedVirtualContentWidth: () => 720 }), false);
  // Pure auto never ultra (its cards are never that narrow in practice).
  assert.equal(run({ feedGridDensity: { columns: 5, gapPx: 4, auto: true }, feedContentWidthPx: 100, _feedVirtualContentWidth: () => 100 }), false);
});

test("the preset linkage helpers are pure and bidirectional", () => {
  // A named preset resets the explicit keys -- the preset really paints.
  assert.deepEqual(
    applyFeedGridPresetSelection("roomy", { columns: "2", gap: "tight" }),
    { preset: "roomy", columns: "auto", gap: "auto" });
  assert.deepEqual(applyFeedGridPresetSelection("auto"), { preset: "auto", columns: "auto", gap: "auto" });
  assert.deepEqual(applyFeedGridPresetSelection(" AUTO "), { preset: "auto", columns: "auto", gap: "auto" });
  // `custom` keeps whatever is set for fine-tuning (normalised).
  assert.deepEqual(
    applyFeedGridPresetSelection("custom", { columns: "7", gap: "900" }),
    { preset: "custom", columns: "5", gap: "roomy" });
  assert.deepEqual(applyFeedGridPresetSelection("custom"), { preset: "custom", columns: "auto", gap: "auto" });
  // An explicit pick flips the preset to custom...
  assert.deepEqual(
    applyFeedGridExplicitSelection({ preset: "auto", columns: "1", gap: "auto" }),
    { preset: "custom", columns: "1", gap: "auto" });
  assert.deepEqual(
    applyFeedGridExplicitSelection({ preset: "roomy", columns: "auto", gap: "standard" }),
    { preset: "custom", columns: "auto", gap: "standard" });
  // ...and returning both to auto from custom puts the preset back to auto;
  // from a NAMED preset it stays there (the named preset still drives).
  assert.deepEqual(
    applyFeedGridExplicitSelection({ preset: "custom", columns: "auto", gap: "auto" }),
    { preset: "auto", columns: "auto", gap: "auto" });
  assert.deepEqual(
    applyFeedGridExplicitSelection({ preset: "compact", columns: "auto", gap: "auto" }),
    { preset: "compact", columns: "auto", gap: "auto" });
});

test("the container publishes the cover variable and the CSS reads it with the historic fallbacks", () => {
  const styleBody = sliceMethod(dash, "feedGridStyle");
  assert.match(styleBody, /--feed-cover-h/, "the container publishes the cover height");
  assert.match(styleBody, /feedCoverHeightPx/, "from the resolved cover height");
  const css = read("./src/styles/app.css");
  assert.match(css, /\.cover-ph \{[\s\S]{0,400}height: var\(--feed-cover-h, 190px\)/, "wide fallback = 190px");
  assert.match(css, /\.home-card\.compact \.cover-ph \{\s*height: var\(--feed-cover-h, 220px\)/, "compact fallback = 220px");
  // The row-measurement stamp follows the cover height (a cover switch must
  // remeasure the real stride), and the zone observer is torn down cleanly.
  const measure = dash.slice(dash.indexOf("_maybeMeasureFeedVirtualRows() {"), dash.indexOf("_maybeMeasureFeedVirtualRows() {") + 700);
  assert.match(measure, /feedCoverHeightPx \?\? 0/, "the measurement stamp carries the cover height");
  assert.match(dash, /_feedZoneRo\.observe\(zoneEl\)/, "the zone is observed");
  assert.match(dash, /_feedZoneRo\.disconnect\(\)/, "and the observer is disconnected");
});
