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
    const meta = sub.indexOf("itemSubtitle(item, true)");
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

test("the list subtitle drops the category segment; the grid subtitle keeps it", () => {
  const fns = loadSubtitleFns();
  const work = { source: "works", arcid: "a", category: "doujin", meta: { read_time: 111 }, page_count: 24 };
  // Grid cards and the overlay call it without the flag -- unchanged output.
  assert.equal(fns.itemSubtitle(work), "Local · T111 · 同人誌 · 24P");
  // List rows pass the flag: the badge carries the category, the text keeps
  // source, time and page count -- nothing else loses information.
  assert.equal(fns.itemSubtitle(work, true), "Local · T111 · 24P");
  // An uncategorised work: both forms are identical (nothing to dedup).
  const bare = { source: "works", arcid: "b", meta: { posted: 222 } };
  assert.equal(fns.itemSubtitle(bare), fns.itemSubtitle(bare, true));
  assert.equal(fns.itemSubtitle(bare, true), "Local · T222");
  // Folders are containers: their text never changes with the flag.
  const folder = { source: "folder", path: "x", meta: { folder_gallery_count: 3 } };
  assert.equal(fns.itemSubtitle(folder), fns.itemSubtitle(folder, true));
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

test("grid cards and the tag-explore overlay keep the single-argument subtitle", () => {
  assert.match(feedCard, /itemSubtitle\(item\)/, "the grid card passes no flag");
  assert.match(overlay, /itemSubtitle\(item\)/, "the overlay passes no flag");
  assert.match(dash, /:item-subtitle="itemSubtitle"/, "the overlay prop wiring is untouched");
  // The dedup form belongs to the list rows -- exactly the two branches.
  assert.equal((dash.match(/itemSubtitle\(item, true\)/g) || []).length, 2,
    "only the paged and virtual list rows drop the category segment");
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
