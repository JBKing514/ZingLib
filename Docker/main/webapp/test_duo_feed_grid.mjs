// ZING-11 / ZING-51: the dual-screen feed grid contract. Vuetify 4 gave `.v-row`
// a CSS gap and dropped the negative-margin gutter, so the old per-cell flex
// arithmetic ("4 x (100% - hinge) / 4" + one hinge margin) overflowed every
// row and the fourth card wrapped. The fix is an explicit CSS Grid whose
// geometry lives in `src/utils/duoFeedGrid.js` and whose panel widths come
// from `dualPanelWidths` in `useDualScreen.js`. ZING-51 removed the uniform
// column-gap + hinge-track model: explicit gutter tracks make the two centre
// cards' edge gap exactly the ordinary card gap plus the effective hinge
// (zero hinge is visually continuous, never a double gap). These tests lock
// that geometry -- tracks, hinge clearance, row/column mapping, preview
// two-across and the layout-viewport basis -- so the next Vuetify upgrade
// cannot silently regress it. No Vue runtime needed beyond the module's own
// imports.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  DUO_FEED_GAP,
  DUO_FEED_INSET,
  DUO_FEED_DEFAULT_PER_PANEL,
  duoFeedCellStyle,
  duoFeedColumn,
  duoFeedGridStyle,
  duoFeedRow,
} from "./src/utils/duoFeedGrid.js";
import { dualPanelWidths, DEFAULT_HINGE_CSS } from "./src/composables/useDualScreen.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

/** Parse a `gridTemplateColumns` value back into track widths. */
const tracksOf = (style) => style.gridTemplateColumns.split(" ").map((v) => parseFloat(v));

/** Lay the explicit tracks out left to right from the container inset; the
    style uses zero column-gap and explicit gutter tracks, so no implicit gap
    is added between tracks. */
function layTracks(tracks, inset = DUO_FEED_INSET) {
  let x = inset;
  return tracks.map((w) => {
    const rect = { left: x, right: x + w, width: w };
    x += w;
    return rect;
  });
}

/** The card tracks are the odd columns: indices 0, 2, (4, 6) in the track list. */
function cardRects(style, perPanel = DUO_FEED_DEFAULT_PER_PANEL) {
  const pp = Number(perPanel) === 1 ? 1 : 2;
  const rects = layTracks(tracksOf(style));
  const idx = pp === 2 ? [0, 2, 4, 6] : [0, 2];
  return idx.map((i) => rects[i]);
}

/** The ordinary card edge gap -- measured inside a panel when there is a
    same-panel pair, otherwise the resolved gap (the rowGap value). */
function normalGapOf(style, cards, perPanel = DUO_FEED_DEFAULT_PER_PANEL) {
  if (Number(perPanel) === 2) {
    return cards[1].left - cards[0].right;
  }
  return parseFloat(style.rowGap);
}

// ---------------------------------------------------------------------------
// 1. Four-column geometry, preview closed (wide and compact share one row)
// ---------------------------------------------------------------------------

test("ZING-51: one row's centre edge gap is the ordinary gap plus the effective hinge", () => {
  const style = duoFeedGridStyle({ leftWidth: 537, rightWidth: 537, hinge: 27 });
  // Explicit gutter tracks, zero CSS column-gap, explicit row gap.
  assert.equal(style.columnGap, "0px");
  assert.equal(style.rowGap, "12px");
  assert.equal(DUO_FEED_GAP, 12);
  // leftTrack = (537 - 24 - 12 - 12/2) / 2 = 247.5; central gutter = 27 + 12.
  assert.deepEqual(tracksOf(style), [247.5, 12, 247.5, 39, 247.5, 12, 247.5]);
  const cards = cardRects(style, 2);
  // Card 0..1 fully on the left panel; card 2..3 fully on the right.
  assert.ok(cards[1].right <= 537 + 0.5, `card1.right=${cards[1].right} must stay left of the hinge`);
  assert.ok(cards[2].left >= 537 + 27 - 0.5, `card2.left=${cards[2].left} must start right of the hinge`);
  // No card touches the hinge band at all (h / 2 clearance each side).
  for (const r of cards) {
    assert.ok(!(r.left < 537 + 27 && r.right > 537), `track ${r.left}..${r.right} crosses the hinge band`);
  }
  const normal = normalGapOf(style, cards, 2);
  const centre = cards[2].left - cards[1].right;
  assert.equal(Math.round(normal * 1000) / 1000, 12, "ordinary same-panel card gap");
  assert.equal(Math.round(centre * 1000) / 1000, 39, "centre two-card edge gap");
  assert.equal(Math.round((centre - normal) * 1000) / 1000, 27, "centre minus ordinary == effective hinge");
  // The row fills the container exactly: content starts at x=24 and ends at
  // clientWidth - 24 = 1077, so the grid never wraps and never leaves slack.
  const last = cards[3];
  assert.ok(Math.abs(last.right - (1101 - DUO_FEED_INSET)) < 0.5, `row ends at ${last.right}, expected 1077`);
});

test("ZING-51: zero effective hinge leaves a single continuous ordinary gap", () => {
  // Explicit hinge 0 must stay 0 (never fall back to the 27px default); the
  // centre cards part by exactly the ordinary gap -- no second gap around a
  // zero-width hinge track.
  const style = duoFeedGridStyle({ leftWidth: 550, rightWidth: 551, hinge: 0 });
  assert.equal(style.columnGap, "0px");
  // leftTrack = (550 - 24 - 12 - 6)/2 = 254; right = (551 - 24 - 12 - 6)/2 = 254.5.
  assert.deepEqual(tracksOf(style), [254, 12, 254, 12, 254.5, 12, 254.5]);
  const cards = cardRects(style, 2);
  assert.equal(Math.round(cards[1].left - cards[0].right), 12, "ordinary gap stays 12");
  assert.equal(Math.round(cards[2].left - cards[1].right), 12, "zero hinge centre gap stays exactly ordinary");
  assert.equal(Math.round((cards[2].left - cards[1].right) - (cards[1].left - cards[0].right)), 0);
  // Continuous across the zero-width seam: the centre gap equals the ordinary
  // gap and the row still fills the container (1101 - 48 = 1053).
  const last = cards[3];
  assert.ok(Math.abs(last.right - (1101 - DUO_FEED_INSET)) < 0.5, `row ends at ${last.right}, expected 1077`);
});

test("ZING-51: 0 / 27 / 54 / 0 track widths, ordinary gap and centre gap stay exact in one viewport", () => {
  const vw = 1101;
  for (const hinge of [0, 27, 54, 0]) {
    const widths = dualPanelWidths({ viewport: vw, gap: hinge });
    assert.equal(widths.gap, hinge, `explicit hinge ${hinge} survives the split`);
    const style = duoFeedGridStyle({ leftWidth: widths.leftWidth, rightWidth: widths.rightWidth, hinge: widths.gap });
    const cards = cardRects(style, 2);
    const normal = normalGapOf(style, cards, 2);
    const centre = cards[2].left - cards[1].right;
    assert.equal(Math.round(normal), DUO_FEED_GAP, `hinge ${hinge}: ordinary gap`);
    assert.equal(Math.round(centre * 1000) / 1000, DUO_FEED_GAP + hinge, `hinge ${hinge}: centre gap = gap + hinge`);
    assert.equal(Math.round((centre - normal) * 1000) / 1000, hinge, `hinge ${hinge}: delta is the effective hinge`);
    // No card crosses the physical band and the row never overflows.
    if (hinge > 0) {
      assert.ok(cards[1].right <= widths.leftWidth + 0.5);
      assert.ok(cards[2].left >= widths.leftWidth + hinge - 0.5);
      for (const r of cards) assert.ok(!(r.left < widths.leftWidth + hinge && r.right > widths.leftWidth));
    }
    const last = cards[cards.length - 1];
    assert.ok(Math.abs(last.right - (vw - DUO_FEED_INSET)) < 0.75, `hinge ${hinge}: row ends at viewport - inset`);
    assert.ok(last.right <= vw - DUO_FEED_INSET + 0.75, `hinge ${hinge}: no horizontal overflow`);
  }
});

test("ZING-51: the same geometry holds under a classic scrollbar (clientWidth 1009)", () => {
  // innerWidth 1024 with a ~15px classic scrollbar: the split must come from
  // clientWidth (1009), not innerWidth -- otherwise the old code handed out
  // 498/498 and the content midline drifted ~7.5px off the hinge.
  const widths = dualPanelWidths({ viewport: 1009, gap: 27 });
  const style = duoFeedGridStyle({ leftWidth: widths.leftWidth, rightWidth: widths.rightWidth, hinge: widths.gap });
  // (491 - 24 - 12 - 6) / 2 = 224.5 per card track; central gutter 39.
  assert.deepEqual(tracksOf(style), [224.5, 12, 224.5, 39, 224.5, 12, 224.5]);
  const cards = cardRects(style, 2);
  assert.ok(cards[1].right <= 491 + 0.5);
  assert.ok(cards[2].left >= 491 + 27 - 0.5);
  const last = cards[3];
  assert.ok(Math.abs(last.right - (1009 - DUO_FEED_INSET)) < 0.5, `row ends at ${last.right}, expected 985`);
});

test("asymmetric measured panels still keep every card off the hinge", () => {
  const style = duoFeedGridStyle({ leftWidth: 490, rightWidth: 610, hinge: 30 });
  // Left: (490 - 24 - 12 - 6)/2 = 224. Right: (610 - 24 - 12 - 6)/2 = 284.
  assert.deepEqual(tracksOf(style), [224, 12, 224, 42, 284, 12, 284]);
  const cards = cardRects(style, 2);
  assert.ok(cards[1].right <= 490 + 0.5);
  assert.ok(cards[2].left >= 490 + 30 - 0.5);
  for (const r of cards) {
    assert.ok(!(r.left < 490 + 30 && r.right > 490), `track ${r.left}..${r.right} crosses the hinge band`);
  }
  assert.ok(Math.abs((cards[2].left - cards[1].right) - (cards[1].left - cards[0].right) - 30) < 0.5, "asym centre - ordinary == hinge");
  // Row ends at clientWidth - inset: 490 + 610 + 30 - 24 = 1106.
  const last = cards[3];
  assert.ok(Math.abs(last.right - (490 + 610 + 30 - DUO_FEED_INSET)) < 0.5);
});

test("every card pins to an explicit odd column and row, four per row, period 4", () => {
  // Explicit gutter tracks: card columns 1, 3, 5, 7 (tracks 2, 4, 6 are gaps;
  // track 4 is the hinge + ordinary gap gutter).
  const expected = [1, 3, 5, 7];
  for (let i = 0; i < 12; i += 1) {
    const cell = duoFeedCellStyle(i, { dualScreen: true });
    assert.equal(cell.gridColumn, String(expected[i % 4]), `index ${i} column`);
    assert.equal(cell.gridRow, String(Math.floor(i / 4) + 1), `index ${i} row`);
    // `min-width: 0` is what keeps a long history subtitle inside its track.
    assert.equal(cell.minWidth, "0px");
    assert.equal(cell.maxWidth, "none");
    assert.equal(cell.flex, undefined, "no flex basis may survive");
    assert.equal(cell.marginLeft, undefined, "no hinge margin-left may survive");
  }
  assert.equal(duoFeedColumn(0), 1);
  assert.equal(duoFeedColumn(2), 5);
  assert.equal(duoFeedColumn(3), 7);
  assert.equal(duoFeedColumn(4), 1, "the cycle repeats with period 4");
  assert.equal(duoFeedColumn(-3), 1, "negative indices clamp to the first card");
});

test("non-dual rows keep Vuetify's responsive columns untouched", () => {
  assert.equal(duoFeedCellStyle(0, { dualScreen: false }), null);
  assert.equal(duoFeedCellStyle(5), null);
});

// ---------------------------------------------------------------------------
// 1b. ZING-24: the per-panel parameter -- one card per panel, and the
//     preview-open column count. The defaults reproduce the geometry above.
// ---------------------------------------------------------------------------

test("one card per panel: explicit card/gutter/card tracks, period 2", () => {
  const style = duoFeedGridStyle({ leftWidth: 537, rightWidth: 537, hinge: 27, perPanel: 1 });
  // (537 - 24 - 6) = 507 per card track; central gutter 27 + 12 = 39.
  assert.deepEqual(tracksOf(style), [507, 39, 507]);
  assert.equal(style.columnGap, "0px");
  const cards = cardRects(style, 1);
  // The card stays fully on its own panel; the hinge slot lands on the band.
  assert.ok(cards[0].right <= 537 + 0.5);
  assert.ok(cards[1].left >= 537 + 27 - 0.5);
  // Card edge gap is exactly the ordinary 12px gap plus the 27px hinge.
  assert.equal(Math.round(cards[1].left - cards[0].right), 39);
  assert.equal(Math.round(normalGapOf(style, cards, 1)), 12);
  // The row still fills the container exactly: 507 + 39 + 507 = 1053.
  const last = cards[1];
  assert.ok(Math.abs(last.right - (537 + 537 + 27 - DUO_FEED_INSET)) < 0.5, `row ends at ${last.right}`);
  // Cell mapping: left card track 1, right card track 3, two per row.
  for (let i = 0; i < 6; i += 1) {
    const cell = duoFeedCellStyle(i, { dualScreen: true, perPanel: 1 });
    assert.equal(cell.gridColumn, String(i % 2 === 0 ? 1 : 3), `index ${i} column`);
    assert.equal(cell.gridRow, String(Math.floor(i / 2) + 1), `index ${i} row`);
  }
  assert.equal(duoFeedColumn(0, 1), 1);
  assert.equal(duoFeedColumn(1, 1), 3);
  assert.equal(duoFeedColumn(2, 1), 1, "the cycle repeats with period 2");
  assert.equal(duoFeedRow(3, 1), 2, "two cards per row: indices 2-3 share row 2");
});

test("the per-panel default and out-of-range values keep the historic geometry", () => {
  // No perPanel argument == the default two per panel: the explicit tracks above.
  const dflt = duoFeedGridStyle({ leftWidth: 537, rightWidth: 537, hinge: 27 });
  assert.deepEqual(tracksOf(dflt), [247.5, 12, 247.5, 39, 247.5, 12, 247.5]);
  assert.deepEqual(tracksOf(duoFeedGridStyle({ leftWidth: 537, rightWidth: 537, hinge: 27, perPanel: DUO_FEED_DEFAULT_PER_PANEL })),
    tracksOf(dflt));
  // Out-of-range values clamp into 1-2 instead of breaking the tracks.
  assert.deepEqual(tracksOf(duoFeedGridStyle({ leftWidth: 537, rightWidth: 537, hinge: 27, perPanel: 9 })),
    tracksOf(duoFeedGridStyle({ leftWidth: 537, rightWidth: 537, hinge: 27, perPanel: 2 })));
  assert.deepEqual(tracksOf(duoFeedGridStyle({ leftWidth: 537, rightWidth: 537, hinge: 27, perPanel: 0 })),
    tracksOf(duoFeedGridStyle({ leftWidth: 537, rightWidth: 537, hinge: 27, perPanel: 1 })));
  // Explicit zero hinge on one card per panel keeps the single ordinary gap too.
  const zeroOne = duoFeedGridStyle({ leftWidth: 550, rightWidth: 551, hinge: 0, perPanel: 1 });
  // (550 - 24 - 6) = 520, (551 - 24 - 6) = 521; centre gutter = 0 + 12.
  assert.deepEqual(tracksOf(zeroOne), [520, 12, 521]);
  const zeroCards = cardRects(zeroOne, 1);
  assert.equal(Math.round(zeroCards[1].left - zeroCards[0].right), 12, "one-per-panel zero hinge centre gap is 12");
});

test("the preview-open row takes the resolved column count (1 or 2)", () => {
  assert.equal(duoFeedGridStyle({ preview: true, previewColumns: 2 }).gridTemplateColumns, "repeat(2, minmax(0, 1fr))");
  assert.equal(duoFeedGridStyle({ preview: true, previewColumns: 1 }).gridTemplateColumns, "repeat(1, minmax(0, 1fr))");
  // The default and out-of-range values stay sane.
  assert.equal(duoFeedGridStyle({ preview: true }).gridTemplateColumns, "repeat(2, minmax(0, 1fr))");
  assert.equal(duoFeedGridStyle({ preview: true, previewColumns: 5 }).gridTemplateColumns, "repeat(2, minmax(0, 1fr))");
  assert.equal(duoFeedGridStyle({ preview: true, previewColumns: 0 }).gridTemplateColumns, "repeat(2, minmax(0, 1fr))",
    "0 falls back to the default two");
});

// ---------------------------------------------------------------------------
// 2. Preview open: two columns side by side inside the left panel
// ---------------------------------------------------------------------------

test("preview-open row is two explicit columns, ordinary gap, never implicit tracks", () => {
  // Preview narrows to ONE screen: plain equal columns and the ordinary
  // resolved gap, no hinge gutter (a zero or non-zero hinge is irrelevant).
  for (const hinge of [0, 27, 54]) {
    const style = duoFeedGridStyle({ leftWidth: 537, rightWidth: 537, hinge, preview: true });
    assert.equal(style.gridTemplateColumns, "repeat(2, minmax(0, 1fr))");
    assert.equal(style.columnGap, "12px");
    assert.equal(style.rowGap, "12px");
  }
  // The per-cell style must NOT name a column: emitting 4/5 would grow
  // implicit tracks and stack the cards again.
  const cell = duoFeedCellStyle(0, { dualScreen: true, preview: true });
  assert.equal(cell.gridColumn, undefined);
  assert.equal(cell.gridRow, undefined);
  assert.equal(cell.minWidth, "0px");

  // `.duo-feed-left` caps the row at leftWidth - 48 = 489; two cards plus the
  // explicit gap fit exactly, so card 1 sits BESIDE card 0, never below it.
  const rowWidth = 537 - DUO_FEED_INSET * 2;
  const cardWidth = (rowWidth - DUO_FEED_GAP) / 2;
  assert.equal(cardWidth, 238.5);
  assert.ok(DUO_FEED_INSET + 2 * cardWidth + DUO_FEED_GAP <= 537 + 0.5, "card 1 must stay left of the hinge");
});

// ---------------------------------------------------------------------------
// 3. Panel widths come from the layout viewport (classic-scrollbar fix)
// ---------------------------------------------------------------------------

test("dualPanelWidths splits the layout viewport, measured segments win", () => {
  // Classic desktop scrollbar: innerWidth 1024, clientWidth 1009 -> 491/491.
  const wide = dualPanelWidths({ viewport: 1009, gap: 27 });
  assert.deepEqual(wide, { gap: 27, leftWidth: 491, rightWidth: 491, measured: false });
  // Surface Duo 2: overlay scrollbar, innerWidth == clientWidth == 1101.
  const duo = dualPanelWidths({ viewport: 1101, gap: 27 });
  assert.deepEqual(duo, { gap: 27, leftWidth: 537, rightWidth: 537, measured: false });
  // An explicit zero hinge splits the viewport into two full halves / seams.
  const zero = dualPanelWidths({ viewport: 1101, gap: 0 });
  assert.deepEqual(zero, { gap: 0, leftWidth: 550, rightWidth: 551, measured: false });
  // A measured segment pair wins outright, hinge included, asymmetric.
  const seg = dualPanelWidths({
    viewport: 1101,
    gap: 27,
    segments: [{ left: 0, right: 490, width: 490 }, { left: 520, right: 1130, width: 610 }],
  });
  assert.deepEqual(seg, { gap: 30, leftWidth: 490, rightWidth: 610, measured: true });
  // Degenerate inputs stay sane.
  assert.deepEqual(dualPanelWidths({ viewport: 0 }), { gap: 27, leftWidth: 0, rightWidth: 0, measured: false });
  assert.equal(DEFAULT_HINGE_CSS, 27);
});

test("useDualScreen measures the layout viewport, not the window viewport", () => {
  const src = read("./src/composables/useDualScreen.js");
  const layout = read("./src/utils/dualPaneLayout.js");
  assert.match(src, /documentElement\?\.clientWidth \|\| innerWidth/, "the split basis is clientWidth");
  // ZING-47: the split arithmetic moved to the pure dual-pane module so the
  // settings page, the dashboard and the tests share ONE source.
  assert.match(layout, /dualPanelWidths\(\{ viewport, gap, segments \}\)/, "the resolver delegates to the pure function");
  assert.match(src, /resolveDualPaneLayout\(\{/, "apply() delegates the decision to the pure resolver");
  // A classic scrollbar appearing or disappearing fires no window resize, so
  // the element the split is measured against must be observed directly --
  // polling or a fatter timeout would mask the stale-width bug instead.
  assert.match(src, /typeof ResizeObserver === "function" && document\.documentElement/, "guarded for Node/SSR");
  assert.match(src, /new ResizeObserver\(/, "the element is observed");
  assert.match(src, /if \(next !== state\.viewport\) apply\(\);/, "re-split only when the layout width moved");
  assert.match(src, /ro\.observe\(document\.documentElement\);/, "documentElement is the observed target");
  assert.doesNotMatch(src, /setInterval\(/, "no polling band-aid over the observer");
});

// ---------------------------------------------------------------------------
// 4. The dashboard wires the helpers in and drops the old flex arithmetic
// ---------------------------------------------------------------------------

test("the dashboard feeds the grid helpers and the old formulas are gone", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  assert.match(dash, /from "\.\.\/utils\/duoFeedGrid"/, "the row imports the grid helpers");
  assert.match(dash, /from "\.\.\/utils\/feedGridDensity"/, "ZING-24: the density resolver is imported");
  assert.match(dash, /'duo-feed-grid': dualScreenActive/, "the row carries the grid class on a dual screen");
  // ZING-24: the container carries `feedGridStyle()`, which delegates to the
  // duo geometry on a dual screen -- the inline grid style is still there.
  assert.match(dash, /:style="feedGridStyle\(\)"/, "the container carries the inline grid style");
  assert.match(dash, /buildDuoFeedGridStyle\(\{[\s\S]*?perPanel: d\?\.duoPerPanel,[\s\S]*?previewColumns: d\?\.columns,/,
    "the duo geometry takes the resolved per-panel count and preview columns");
  // Old per-cell arithmetic: no flex basis, no 12px preview basis, no hinge
  // margin-left. The 0.02px fudge and the `index % 4 === 2` margin are gone.
  assert.doesNotMatch(dash, /calc\(\(100% - \$\{gap\}px\) \/ 4/, "old 4-column flex basis");
  assert.doesNotMatch(dash, /calc\(\(100% - 12px\) \/ 2/, "old 2-column preview flex basis");
  assert.doesNotMatch(dash, /marginLeft: index % 4 === 2/, "old hinge margin-left");
});

test("the grid class keeps its structural fallback and the preview cap", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  assert.match(dash, /\.duo-feed-grid\s*\{[^}]*display:\s*grid/, "scoped CSS fallback: display grid");
  assert.match(dash, /\.duo-feed-grid\s*\{[^}]*column-gap:\s*12px/, "scoped CSS fallback: explicit column gap");
  assert.match(dash, /\.duo-feed-grid\s*\{[^}]*row-gap:\s*12px/, "scoped CSS fallback: explicit row gap");
  assert.match(
    dash,
    /\.duo-feed-left\s*\{[^}]*max-width:\s*calc\(var\(--duo-left-width, 100%\) - 48px\)/,
    "the preview-open row still narrows to the left panel",
  );
});

test("the bottom affordances stay on the left panel on a dual screen", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  // `[^>]*` tolerates the attribute order; `v-else` must stay the first
  // attribute so the paging test's `/<FeedPager\s+v-else/` still matches.
  assert.match(dash, /<FeedPager\s+v-else[^>]*duo-left-band/, "the page bar is banded to the left panel");
  assert.match(
    dash,
    /<FeedPullToPage\s+v-if="feedPaged && feedPullToPage && feedCanNext"[^>]*duo-left-band/,
    "the pull gesture is banded to the left panel too",
  );
});

// ---------------------------------------------------------------------------
// 5. The rest of the duo chain keeps its explicit geometry (audit anchors)
// ---------------------------------------------------------------------------

test("the duo drawer stays an overlay so the content keeps spanning the viewport", () => {
  const sidebar = read("./src/layouts/AppSidebar.vue");
  // A space-taking drawer (desktop >= Vuetify's 1145px mobile breakpoint) would
  // shift the content off the hinge; duo mode keeps it temporary like the
  // device does, and the width-taking rail off.
  assert.match(sidebar, /from "\.\.\/composables\/useDualScreen"/, "the sidebar knows the duo state");
  assert.match(sidebar, /:temporary="mobile \|\| duoActive"/, "duo forces the overlay drawer");
  assert.match(sidebar, /:rail="effectiveRail"/, "and the width-taking rail is off under duo");
  // Cold start: the shared drawer store defaults open (right for a permanent
  // desktop sidebar), so a forced overlay drawer would paint a full-screen
  // scrim over the first paint. duoActive must put it away immediately; the
  // store default itself stays untouched for plain desktops.
  assert.match(sidebar, /watch\(\s*duoActive,\s*\(active\) => \{\s*if \(active && props\.modelValue\) emit\("update:modelValue", false\);\s*\},\s*\{ immediate: true \},\s*\);/, "duo cold start closes the overlay drawer");
  const layout = read("./src/stores/layoutStore.js");
  assert.match(layout, /const drawer = ref\(true\);/, "the shared default stays open for permanent desktops");
});

test("the duo header, reader spread and filter dialogs keep explicit geometry", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  assert.match(
    dash,
    /\.duo-header\s*\{[^}]*grid-template-columns:\s*1fr 1fr var\(--duo-hinge, 27px\) 1fr 1fr/,
    "the header is still an explicit 5-track grid",
  );
  assert.match(dash, /\.duo-detail-right\s*\{[^}]*--tablet-preview-pane-width:\s*var\(--duo-right-width, 50%\)/, "the drawer still fills the right panel");

  const css = read("./src/styles/app.css");
  assert.match(
    css,
    /html\.duo-active \.paged-spread\.double\s*\{[^}]*gap:\s*var\(--duo-hinge, 27px\)/,
    "the reader double spread keeps the hinge as its gap",
  );
  assert.match(
    css,
    /html\.duo-active \.paged-spread\.double > \.reader-image\s*\{[^}]*min-width:\s*0/,
    "the reader pages may shrink into their halves",
  );
  // ZING-48: the filter / sort sheets follow the HAND, not a fixed panel:
  // under a band every dialog parks in the left screen by default and the
  // `--right` modifier moves it to the right screen; the fixed left-screen
  // pin is gone.
  assert.match(
    css,
    /html\.duo-occluded \.v-dialog > \.v-overlay__content \{[^}]*width:\s*calc\(var\(--hinge-left-width, 50%\) - 32px\)/,
    "dialogs park inside one screen under a band",
  );
  assert.match(
    css,
    /html\.duo-occluded \.v-dialog > \.home-filter-content--right,[\s\S]{0,400}?width:\s*calc\(var\(--hinge-right-width, 50%\) - 32px\)/,
    "the hand picks the sheet's screen",
  );
  assert.doesNotMatch(
    css,
    /html\.duo-active \.home-filter-overlay > \.home-filter-content/,
    "no fixed left-screen pin left",
  );
});

test("ZING-47: the quick-fab dock is store-driven, the fixed left override is gone", () => {
  const css = read("./src/styles/app.css");
  assert.doesNotMatch(css, /html\.duo-active \.quick-fab-wrap \{\s*\n\s*left: 24px !important;/, "no fixed left override");
  assert.match(css, /html\.duo-active:has\(\.v-overlay--active:not\(\.v-snackbar\)\) \.quick-fab-wrap \{/, "the overlay hide stays but excludes snackbar toasts");
  assert.match(css, /html\.duo-occluded:has\(\.v-overlay--active:not\(\.v-snackbar\)\) \.quick-fab-wrap \{/, "the occluded overlay hide also excludes snackbar toasts");
  const store = read("./src/stores/dashboardStore.js");
  assert.match(store, /const quickFabDock = ref\(null\);/);
  assert.match(store, /dock\.side === "right"[\s\S]{0,200}right: `\$\{Number\(dock\.offsetPx\) \|\| 24\}px`/, "the mirrored dock wins");
  const dash = read("./src/views/DashboardScopePage.vue");
  assert.match(dash, /_syncQuickFabDock\(\) \{[\s\S]{0,1400}side: this\.effectiveHandedness === "left" \? "right" : "left"/);
  assert.match(dash, /dualScreenActive\(\) \{\s*\n\s*this\._syncQuickFabDock\(\);\s*\n\s*\}/, "the dual-pane state re-docks the stack");
  const layout = read("./src/layouts/MainLayout.vue");
  assert.match(layout, /setPreviewUiModeProvider\(\(\) => settingsStore\.config\?\.REC_PREVIEW_UI_MODE\)/, "the shell feeds the live preference");
  assert.match(layout, /watch\(\(\) => settingsStore\.config\?\.REC_PREVIEW_UI_MODE, \(\) => dualScreen\.refresh\(\), \{ immediate: true \}\);/, "config changes re-run the probe");
  // ZING-47 review #4: the one-time legacy migration -- a stored `on` becomes
  // ZING-47 AB #1: the legacy key stays BROWSER-LOCAL -- the shell must not
  // rewrite the shared config for it; an explicit template pick wins over the
  // key, and the settings pick releases it (clearLegacyMode).
  assert.doesNotMatch(layout, /LEGACY_DUO_MIGRATED_KEY/, "no one-time config migration in the shell");
  assert.doesNotMatch(layout, /settingsStore\.config\.REC_PREVIEW_UI_MODE = "duo";/, "legacy on never writes the shared template");
  const composable = read("./src/composables/useDualScreen.js");
  assert.match(composable, /export function clearLegacyDuoMode\(\) \{/, "the release path exists");
  assert.match(composable, /localStorage\.removeItem\(STORAGE_KEY\);/, "the legacy key is removed");
});

test("ZING-47 user round 3: the quick-action dock is measured from the gallery zone", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  // The observer re-binds on the node swap and re-docks on every zone
  // geometry move (sidebar overlay / rail / permanent drawer).
  assert.match(
    dash,
    /_observeFeedZone\(\) \{[\s\S]{0,700}?_feedZoneRo\.observe\(zoneEl\);\s*\n\s*\}\s*\n\s*this\._syncQuickFabDock\(\);/,
  );
  assert.match(dash, /"\$refs\.homeItemsZone"\(\) \{\s*\n\s*this\._observeFeedZone\(\);\s*\n\s*\},/);
  // The single-panel branch measures the REAL edge; the mirror applies only
  // where a left-docked side pane can cover the stack.
  assert.match(dash, /const mirrored = this\.isTabletDrawerPreview && this\.effectiveHandedness === "left" && this\.showMobilePreview;/);
  assert.match(dash, /viewportW - rect\.right - 2 : rect\.left - 2/);
  assert.match(dash, /showMobilePreview\(next\) \{[\s\S]{0,220}?this\._syncQuickFabDock\(\);/);
  // The store's 960px-breakpoint / rail-preference guess is gone.
  const store = read("./src/stores/dashboardStore.js");
  assert.doesNotMatch(store, /_getRail\(\) \? 92 : 292/, "no breakpoint guess left");
  assert.match(store, /return \{\};/, "the pre-measure fallback is the CSS home");
});
