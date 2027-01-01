// ZING-23: the list view grows the coloured category badge the grid cards
// already wear (feat 6/7 of the 1.3.0-beta line).
//
// Pins:
//   * BOTH `<v-list>` branches (paged + virtual window) carry the badge --
//     same non-empty visibility rule (`v-if="categoryLabel(item)"`), same
//     shared colour functions (`categoryBadgeStyle`), one lightweight inline
//     `<span>` per row, no absolute positioning, no new memo or wrapper;
//   * the two branches' subtitle templates stay byte-identical once comments
//     and indentation are normalised -- neither branch may drift alone;
//   * the badge rides the metadata line between the progress capsule and
//     the metadata text, so capsule / badge / time / page count never
//     squeeze each other off narrow screens;
//   * the list subtitle dedup: `itemSubtitle(item, true)` drops the category
//     segment (the badge spells it out) and keeps source / time / page
//     count; folder text and the grid / overlay single-argument output are
//     unchanged;
//   * ZING-30: the options object (`omitCategory` / `omitSource`) reduces a
//     work's subtitle to `time · page count` for the grid card's FULL view
//     and both list branches, joined from the non-empty parts only (no
//     stray separator, "-" placeholder kept); folder text and every
//     default / boolean call keep the old output;
//   * the cover and inline category capsules ellipsize a long name inside
//     their width caps and carry the full name as a `title` hint;
//   * the dense tier keeps POSITION only on the capsules -- no font size,
//     padding or ring scaling -- and narrow non-compact cards stagger the
//     category capsule above the progress capsule;
//   * `categoryLabel` / `categoryBadgeStyle` resolve built-in AND custom
//     categories and answer empty / the default colour when none is set --
//     the badge's `v-if` then hides folders and uncategorised rows;
//   * the `.cat-badge-inline` modifier overrides positioning only, is
//     declared after `.cat-badge` so the override wins, and caps a long
//     category name with an ellipsis instead of wrapping or stretching.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const dash = read("./src/views/DashboardScopePage.vue");
const feedCard = read("./src/components/dashboard/FeedCard.vue");
const overlay = read("./src/components/dashboard/TagExploreOverlay.vue");
const store = read("./src/stores/dashboardStore.js");
const css = read("./src/styles/app.css");

/** Slice a brace-balanced function declaration out of the store source. */
function extractCallable(source, name) {
  const decl = new RegExp(`function ${name}\\(`).exec(source);
  assert.ok(decl, `the store declares ${name}`);
  let parens = 0;
  let open = -1;
  for (let i = decl.index; i < source.length; i += 1) {
    const c = source[i];
    if (c === "(") parens += 1;
    else if (c === ")") parens -= 1;
    else if (c === "{" && parens === 0) { open = i; break; }
  }
  assert.ok(open >= 0, `no body found for ${name}`);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    const c = source[i];
    if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(decl.index, i + 1);
    }
  }
  throw new Error(`unbalanced body for ${name}`);
}

/** The two `<v-list>` branches, in source order (paged first). */
function listBranches() {
  return [...dash.matchAll(/<v-list\b[\s\S]*?<\/v-list>/g)].map((m) => m[0]);
}

function subtitleOf(branch) {
  const m = /<template #subtitle>[\s\S]*?<\/template>/.exec(branch);
  assert.ok(m, "the branch carries a #subtitle template");
  return m[0];
}

/** Markup comparison: comments and indentation carry no contract. */
const normalizeMarkup = (s) => s.replace(/<!--[\s\S]*?-->/g, "").replace(/\s+/g, " ").trim();

// --- both branches carry the badge ------------------------------------------

test("the paged and the virtual list branches BOTH render the category badge", () => {
  const branches = listBranches();
  assert.equal(branches.length, 2, "the paged and virtual-window branches both exist");
  for (const branch of branches) {
    assert.match(branch, /v-if="categoryLabel\(item\)"/,
      "an empty label renders no badge -- folders and uncategorised rows stay clean");
    assert.match(branch, /:style="categoryBadgeStyle\(item\)"/,
      "the colour comes from the shared built-in/custom mapping helper");
    assert.match(branch, />{{ categoryLabel\(item\) }}<\/span>/,
      "the badge text is the shared category label");
    assert.equal((branch.match(/cat-badge cat-badge-inline/g) || []).length, 1,
      "exactly one inline badge per row -- one lightweight span, never doubled");
  }
});

test("the two branches' subtitle templates are identical after normalisation", () => {
  const [paged, virtual] = listBranches().map(subtitleOf);
  assert.equal(normalizeMarkup(paged), normalizeMarkup(virtual),
    "neither branch may drift alone -- the virtual window mirrors the paged row");
});

test("the badge rides the metadata line: progress capsule, then badge, then text", () => {
  for (const branch of listBranches()) {
    const sub = subtitleOf(branch);
    const prog = sub.indexOf("CardProgressBadge");
    const badge = sub.indexOf("cat-badge cat-badge-inline");
    const meta = sub.indexOf("itemSubtitle(item, { omitCategory: true, omitSource: true })");
    assert.ok(prog >= 0, "the progress capsule stays on the row");
    assert.ok(badge > prog, "the badge sits to the RIGHT of the progress capsule");
    assert.ok(meta > badge, "the metadata text comes after the badge");
    assert.match(sub, /d-flex align-center ga-2/, "the three items share one aligned flex line");
  }
});

test("the badge is one inline span; list rows gain no memo and no wrapper", () => {
  for (const branch of listBranches()) {
    assert.match(branch, /<span[^>]*class="cat-badge cat-badge-inline"/,
      "the badge is a lightweight <span>, not a div or a component");
    assert.doesNotMatch(branch, /v-memo/,
      "list rows stay un-memoised so an in-place category edit repaints the badge live");
  }
  const rows = [...dash.matchAll(/<v-list-item[^>]*>/g)].map((m) => m[0]);
  assert.equal(rows.length, 2, "both branches' rows are checked");
  for (const row of rows) {
    assert.doesNotMatch(row, /v-memo/, "no new memo on the row itself");
  }
});

// --- store behaviour: subtitle dedup -----------------------------------------

function loadSubtitleFns() {
  const context = {
    _t: (key) => ({ "home.local.folder_item": "文件夹", "home.local.folder_galleries": "个画廊" }[key] ?? key),
    categoryMap: { value: { doujin: { label: "同人誌", color: "#ec4899" } } },
    getCategoryLabel: (def) => (def && def.label) || "",
    formatEpoch: (v) => `T${v}`,
    pageCountText: (item) => (Number(item?.page_count) > 0 ? `${item.page_count}P` : ""),
    isLocalGalleryTab: () => true,
    isLocalFolderMode: () => false,
  };
  const bodies = ["categoryLabel", "itemSubtitle"].map((n) => extractCallable(store, n));
  return runInNewContext(
    `(() => {\n${bodies.join("\n")}\nreturn { categoryLabel, itemSubtitle };\n})()`,
    context,
  );
}

test("the subtitle options reduce a work to time + page count; defaults keep the old output", () => {
  const fns = loadSubtitleFns();
  const work = { source: "works", arcid: "a", category: "doujin", meta: { read_time: 111 }, page_count: 24 };
  // Grid cards and the overlay call it without the flag -- unchanged output.
  assert.equal(fns.itemSubtitle(work), "Local · T111 · 同人誌 · 24P");
  // The historic boolean form keeps working: category dropped, source kept.
  assert.equal(fns.itemSubtitle(work, true), "Local · T111 · 24P");
  // ZING-30: the full view and both list branches pass both flags -- the
  // badges carry category and progress, the text keeps time + page count.
  assert.equal(fns.itemSubtitle(work, { omitCategory: true, omitSource: true }), "T111 · 24P");
  // Each flag on its own still behaves: source alone, category alone.
  assert.equal(fns.itemSubtitle(work, { omitSource: true }), "T111 · 同人誌 · 24P");
  assert.equal(fns.itemSubtitle(work, { omitCategory: true }), "Local · T111 · 24P");
  // An uncategorised work: both forms are identical (nothing to dedup).
  const bare = { source: "works", arcid: "b", meta: { posted: 222 } };
  assert.equal(fns.itemSubtitle(bare), fns.itemSubtitle(bare, true));
  assert.equal(fns.itemSubtitle(bare, true), "Local · T222");
  assert.equal(fns.itemSubtitle(bare, { omitCategory: true, omitSource: true }), "T222");
  // Every optional segment empty: the join leaves NO stray or doubled
  // separator -- only the time survives.
  const pageless = { source: "works", arcid: "c", meta: { read_time: 333 } };
  assert.equal(fns.itemSubtitle(pageless, { omitCategory: true, omitSource: true }), "T333");
  // Folders are containers: their text never changes with the flag.
  const folder = { source: "folder", path: "x", meta: { folder_gallery_count: 3 } };
  assert.equal(fns.itemSubtitle(folder), fns.itemSubtitle(folder, true));
  assert.equal(fns.itemSubtitle(folder, { omitCategory: true, omitSource: true }), fns.itemSubtitle(folder));
  assert.match(fns.itemSubtitle(folder), /3/, "the folder count stays");
});

test("categoryLabel resolves built-in and custom categories, empty when none", () => {
  const fns = loadSubtitleFns();
  assert.equal(fns.categoryLabel({ category: "DOUJIN" }), "同人誌",
    "the built-in lookup is case-insensitive, like the grid badge's");
  assert.equal(fns.categoryLabel({ category: "my-custom" }), "my-custom",
    "an unmapped user value falls through as its own label");
  assert.equal(fns.categoryLabel({}), "", "no category -> empty label -> the v-if hides the badge");
  assert.equal(fns.categoryLabel(null), "");
});

test("categoryBadgeStyle feeds the shared gradient helper for built-in and custom alike", () => {
  const context = {
    categoryMap: { value: { doujin: { color: "#ec4899" } } },
    ensureHexColor: (c, fallback) => (typeof c === "string" && c ? c : fallback),
    shiftHex: (c, n) => `${c}${n > 0 ? "+" : ""}${n}`,
  };
  const body = extractCallable(store, "categoryBadgeStyle");
  const fns = runInNewContext(`(() => {\n${body}\nreturn { categoryBadgeStyle };\n})()`, context);
  const styled = fns.categoryBadgeStyle({ category: "doujin" });
  assert.match(styled.background, /linear-gradient\(135deg,/,
    "the badge reuses the grid card's gradient treatment");
  assert.match(styled.background, /#ec4899\+28/, "the mapped colour drives the gradient");
  // Custom / unmapped and missing categories fall back to the default slate.
  assert.match(fns.categoryBadgeStyle({ category: "whatever" }).background, /#475569\+28/);
  assert.match(fns.categoryBadgeStyle({}).background, /#475569/);
});

// --- callers outside the list are untouched ----------------------------------

test("the grid card and both list rows pass the ZING-30 options; the overlay keeps the default", () => {
  assert.match(feedCard, /itemSubtitle\(item, \{ omitCategory: true, omitSource: true \}\)/,
    "the grid card's full view drops source and category");
  assert.match(overlay, /itemSubtitle\(item\)/, "the overlay passes no flag");
  assert.match(dash, /:item-subtitle="itemSubtitle"/, "the overlay prop wiring is untouched");
  // The dedup form belongs to the list rows -- exactly the two branches.
  assert.equal((dash.match(/itemSubtitle\(item, \{ omitCategory: true, omitSource: true \}\)/g) || []).length, 2,
    "only the paged and virtual list rows drop source and category");
  assert.doesNotMatch(dash, /itemSubtitle\(item, true\)/,
    "the boolean form has no caller left in the page");
});

// --- the inline modifier ------------------------------------------------------

test("the .cat-badge-inline modifier overrides positioning only, after .cat-badge", () => {
  const ruleAt = css.indexOf(".cat-badge-inline {");
  assert.ok(ruleAt >= 0, "the modifier exists");
  assert.ok(ruleAt > css.indexOf(".cat-badge {"),
    "declared after the base rule so the override wins at equal specificity");
  const rule = css.slice(ruleAt, css.indexOf("}", ruleAt));
  assert.match(rule, /position: static;/, "no absolute positioning inside a row");
  assert.match(rule, /flex: 0 0 auto;/, "the badge never shrinks -- the text truncates instead");
  assert.match(rule, /white-space: nowrap;/, "no wrapping onto a second line");
  assert.match(rule, /overflow: hidden;/);
  assert.match(rule, /text-overflow: ellipsis;/);
  assert.match(rule, /max-width:/, "a long category name truncates inside its own width cap");
  assert.doesNotMatch(rule, /padding|height/,
    "the cover badge's metrics carry over untouched -- the row height stays put");
});

// --- ZING-30: capsule width caps, tooltips and dense stability -----------------

test("the cover capsule ellipsizes inside the cover and hints the full name", () => {
  const baseAt = css.indexOf("\n.cat-badge {");
  assert.ok(baseAt >= 0, "the base capsule rule exists");
  const rule = css.slice(baseAt, css.indexOf("}", baseAt));
  assert.match(rule, /max-width: calc\(100% - 72px\);/,
    "the capsule stays inside the cover AND leaves the progress capsule its line");
  assert.match(rule, /white-space: nowrap;/, "one line only");
  assert.match(rule, /overflow: hidden;/);
  assert.match(rule, /text-overflow: ellipsis;/, "a long name truncates instead of stretching");
  assert.match(feedCard, /:title="categoryLabel\(item\)"/, "the cover badge carries the full-name hint");
  for (const branch of listBranches()) {
    assert.match(branch, /:title="categoryLabel\(item\)"/, "every inline badge hints too");
  }
  const compactAt = css.indexOf(".home-card.compact .cat-badge {");
  const compact = css.slice(compactAt, css.indexOf("}", compactAt));
  assert.match(compact, /max-width: calc\(100% - 12px\);/,
    "the exclusive compact top lane gets the full cover width");
});

test("the dense tier keeps position only on the capsules and staggers narrow cards", () => {
  const scoped = dash.slice(dash.indexOf("<style scoped>"));
  const catAt = /\.feed-grid-dense :deep\(\.home-card \.cat-badge\) \{([^}]*)\}/.exec(scoped);
  assert.ok(catAt, "the dense position inset stays");
  assert.match(catAt[1], /right: 4px;/);
  assert.doesNotMatch(catAt[1], /font-size|padding/,
    "type size and padding come from the app.css base rules alone");
  assert.doesNotMatch(scoped, /\.feed-grid-dense :deep\(\.home-card \.progress-badge\) \{/,
    "no dense progress-capsule type scaling");
  assert.doesNotMatch(scoped, /\.feed-grid-dense :deep\(\.home-card \.progress-ring\) \{/,
    "no dense progress-ring scaling");
  const stagger = /\.feed-grid-dense :deep\(\.home-card:not\(\.compact\) \.cat-badge\) \{([^}]*)\}/.exec(scoped);
  assert.ok(stagger, "narrow non-compact cards stagger the capsules");
  assert.match(stagger[1], /bottom: 30px;/, "the category capsule clears the progress capsule");
  assert.match(stagger[1], /max-width: calc\(100% - 8px\);/,
    "the staggered capsule keeps symmetric 4px insets (review AB)");
  const compactCap = /\.feed-grid-dense :deep\(\.home-card\.compact \.cat-badge\) \{([^}]*)\}/.exec(scoped);
  assert.ok(compactCap, "the compact dense capsule rule stays");
  assert.match(compactCap[1], /max-width: calc\(100% - 8px\);/,
    "the compact top lane gets the same symmetric caps (review AB)");
  const ultraAnchor = /\.feed-grid-ultra :deep\(\.home-card \.progress-badge-anchor\) \{([^}]*)\}/.exec(scoped);
  assert.ok(ultraAnchor, "the ultra progress anchor inset stays");
  assert.match(ultraAnchor[1], /left: 2px;/,
    "the ultra tier insets the capsule so 100% fits a 56.8px inner box (review AB)");
  assert.doesNotMatch(ultraAnchor[1], /font-size|padding|width|height/,
    "the ultra fix is position only -- no capsule resizing");
  // The pre-existing adaptations must not regress.
  assert.match(scoped, /\.feed-grid-dense :deep\(\.home-card \.card-rating-badge\) \{/,
    "the rating dense adaptation stays");
  assert.match(scoped, /\.feed-grid-ultra :deep\(\.home-card \.rating-star:nth-child\(n \+ 2\)\)/,
    "the ultra rating tier stays");
  assert.match(scoped, /\.feed-grid-dense :deep\(\.home-card\.compact \.progress-badge-anchor\) \{[\s\S]*?bottom: 26px;/,
    "the compact progress capsule safe distance stays");
});

test("the cover box carries a definite width (review AB round 1)", () => {
  // aspect-ratio + min-height with an AUTO width propagates the min-height
  // through the ratio and stretches the cover to 76.8px -- wider than a
  // phone 4-5 column card's inner box -- waist-cutting every right-anchored
  // capsule. A definite width keeps the ratio subordinate to the track.
  const baseAt = css.indexOf("\n.cover-ph {");
  assert.ok(baseAt >= 0, "the base cover rule exists");
  const rule = css.slice(baseAt, css.indexOf("}", baseAt));
  assert.match(rule, /width: 100%;/, "the cover fills its card track, never the ratio's floor");
  assert.match(rule, /max-width: 100%;/, "and never exceeds it");
  assert.match(rule, /height: var\(--feed-cover-h, 190px\);/,
    "the fixed-height modes keep their historic geometry");
  // The overlay item card drops the dead 72px progress-capsule reserve.
  const overlay = read("./src/components/dashboard/TagExploreOverlay.vue");
  assert.match(overlay, /\.tag-explore-item-card \.cat-badge \{\s*max-width: calc\(100% - 12px\);/,
    "the overlay capsule uses the cover width minus symmetric insets");
  assert.match(overlay, /:title="categoryLabel\(item\)"/,
    "the overlay capsule hints the full category name like the grid and list badges");
});
// --- AB arbitration round 1 ---------------------------------------------------

test("the gallery zone resets the subtitle slot's ancestor opacity (B1)", () => {
  const scoped = dash.slice(dash.indexOf("<style scoped>"));
  assert.match(scoped, /\.home-items-zone :deep\(\.v-list-item-subtitle\) \{\s*opacity: 1;/,
    "Vuetify's medium-emphasis ancestor opacity is reset to 1 inside the gallery zone, so the badges keep a 1.0 effective opacity");
  assert.doesNotMatch(css, /\.v-list-item-subtitle \{[^}]*opacity: 1/,
    "the reset stays scoped to the zone -- app.css keeps no global subtitle override");
});

test("both branches' metadata rows lock the capsule height (B2)", () => {
  const branches = listBranches();
  let metaRows = 0;
  for (const branch of branches) {
    metaRows += (branch.match(/class="[^"]*\blist-meta-row\b[^"]*"/g) || []).length;
  }
  assert.equal(metaRows, 2, "exactly one locked metadata row per list branch -- no branch drifts");
  const scoped = dash.slice(dash.indexOf("<style scoped>"));
  const rule = /\.list-meta-row \{([^}]*)\}/.exec(scoped);
  assert.ok(rule, "the locked-row rule exists in the page's scoped styles");
  assert.match(rule[1], /min-height: 20px;/, "the metadata row never renders below the capsule height");
});

test("the virtual window's list row estimate matches the locked row height", () => {
  const m = /FEED_VIRTUAL_ROW_HEIGHT_ESTIMATES = \{[^}]*list: (\d+)/.exec(dash);
  assert.ok(m, "the row-height estimate table exists");
  assert.equal(Number(m[1]), 88, "the cold-start stride equals the measured list row height");
});
