// ZING-15: the FeedCard extraction and its render-isolation contract.
//
// The grid card left DashboardScopePage's monolithic `v-for` template. The
// contract these tests pin:
//   * the card receives ONLY its raw row, the loop index, the view mode, the
//     row key and the deferred-keys Set -- no precomputed display strings or
//     style objects, no layout state (showMobilePreview / hover / dialog), no
//     inline closures;
//   * every display read (titles, subtitle, rating, category, progress, `t`)
//     happens inside FeedCard's own template, so per-key progress / lang /
//     config updates still re-render exactly the card that reads them -- the
//     ZING-14 per-key contract survives the extraction;
//   * gestures leave through emits carrying the original arguments, and the
//     page listens with direct method references;
//   * the scoped `.home-card` guards moved with the markup, while the list
//     rows (not extracted) keep their own markup and styling.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const dash = read("./src/views/DashboardScopePage.vue");
const card = read("./src/components/dashboard/FeedCard.vue");

test("FeedCard receives only the minimal stable props", () => {
  const props = /props: \{([\s\S]*?)\n  \},/.exec(card);
  assert.ok(props, "the card declares a props block");
  const names = [...props[1].matchAll(/(\w+): \{ type: (?:Object|Number|String|Set)/g)].map((m) => m[1]);
  assert.deepEqual(names.sort(), ["deferredKeys", "item", "itemIndex", "previewKey", "viewMode"]);
  assert.doesNotMatch(props[1], /showMobilePreview|desktopHoverPreview|quickTag|longPress|Function/,
    "no layout state, dialog state or callback prop reaches the card");
});

test("FeedCard's emits are exactly the gesture contract", () => {
  const emits = /emits: \[([\s\S]*?)\]/.exec(card);
  assert.ok(emits, "the card declares its emits");
  const names = emits[1].match(/"[\w-]+"/g).map((s) => s.slice(1, -1));
  assert.deepEqual(names, [
    "register-card",
    "card-click",
    "card-touch-start", "card-touch-move", "card-touch-end", "card-touch-cancel",
    "card-mouse-enter", "card-mouse-move", "card-mouse-leave",
    "cover-loaded", "cover-error",
  ]);
});

test("the page passes no display values, closures or layout state to the card", () => {
  const usage = /<FeedCard[\s\S]*?\/>/.exec(dash);
  assert.ok(usage, "the grid renders FeedCard");
  const bindings = [...usage[0].matchAll(/:([\w-]+)="([^"]+)"/g)];
  assert.deepEqual(
    bindings.map(([, name, value]) => `${name}=${value}`).sort(),
    [
      "deferred-keys=feedDeferredKeys",
      "item=item",
      "item-index=itemIndex",
      "preview-key=previewItemKey(item)",
      "view-mode=homeViewMode",
    ].sort(),
    "exactly the five raw props -- previewItemKey stays a plain string call",
  );
  const listeners = [...usage[0].matchAll(/@([\w.-]+)="([^"]+)"/g)];
  assert.equal(listeners.length, 11, "every gesture leaves through an emit listener");
  for (const [, name, handler] of listeners) {
    assert.doesNotMatch(handler, /=>|\(/, `@${name} is a direct method reference, not a closure`);
  }
  assert.doesNotMatch(usage[0], /showMobilePreview|desktopHoverPreview|quickTagDialog|longPressPicker/,
    "no layout state is passed in or watched by the card");
});

test("the card's display reads live in its own template, not precomputed by the parent", () => {
  for (const expr of [
    "getGalleryTitle(item)",
    "itemSubtitle(item, { omitCategory: true, omitSource: true })",
    "itemRatingValue(item)",
    "categoryLabel(item)",
    "categoryBadgeStyle(item)",
    "itemProgressPercent(item)",
    "t('home.progress.title', { percent: itemProgressPercent(item) })",
  ]) {
    assert.ok(card.includes(expr), `the card renders ${expr} itself`);
  }
  assert.match(card, /setup\(\) \{\s*return useDashboardStore\(\);\s*\},/,
    "the store is wired through the card's own setup, like the page");
  assert.match(card, /:ref="attachCard"/, "the root ref is a stable method, not an inline closure");
});

test("no memo carries a container, map or counter dep", () => {
  // ZING-16: both presentation branches (paged + virtual) carry the column
  // and the card memo -- four in total, none relaxed by the duplication.
  const memos = [...dash.matchAll(/v-memo="\[([^\]]+)\]"/g)].map((m) => m[1]);
  assert.equal(memos.length, 4, "each branch's column and card each carry exactly one memo");
  for (const memo of memos) {
    assert.doesNotMatch(memo, /\bconfig\b|\bcategoryMap\b|ProgressVersion|publishVersion/,
      "no identity-stable container and no global counter as a dep");
  }
});

test("the scoped card guards moved to FeedCard; the list styling stayed", () => {
  assert.match(card, /\.home-card,\s*\.home-card \* \{[\s\S]*?user-select: none;/,
    "the selection guard covers the card subtree");
  assert.match(card, /\.home-card \{\s*touch-action: pan-y pinch-zoom;/, "the gesture surface rule moved");
  assert.match(card, /content-visibility: auto;/, "the off-screen skip moved with it");
  assert.match(card, /\.home-card\.card-pressing,[\s\S]{0,160}-webkit-touch-callout: none !important;/,
    "the pressed-state guards moved");
  const dashStyle = dash.slice(dash.indexOf("<style scoped>"));
  assert.doesNotMatch(dashStyle, /\.home-card \{/, "the page keeps no card-scoped rule of its own");
  assert.match(dashStyle, /\.list-rating-row \{/, "the list rating row styling stays on the page");
  assert.match(dashStyle, /\.duo-feed-grid \{/, "the duo grid geometry stays on the page");
});

test("the grid row keeps its geometry; the list rows are not extracted", () => {
  // ZING-24: the 12-span `v-col` ladder became an explicit CSS Grid container
  // (`feedGridStyle()` carries the tracks + gap; the duo keeps its own
  // five-track geometry through the same method). Both branches carry it.
  assert.match(dash, /class="feed-grid"[^>]*:style="feedGridStyle\(\)"/, "the container owns the grid style");
  assert.match(dash, /:style="feedCellStyle\(itemIndex\)"/, "the cell owns the duo geometry");
  assert.match(dash, /gridTemplateColumns: `repeat\(\$\{cols\}, minmax\(0, 1fr\)\)`/, "the columns divide exactly");
  assert.doesNotMatch(dash, /:sm="homeViewMode === 'wide' \? 6 : 4"/, "the 12-span bindings are gone");
  assert.match(dash, /<v-list-item v-for="item in filteredHomeItems"/, "list rows keep their own markup");
  assert.match(dash, /<CardProgressBadge/, "the list row still carries the capsule");
  assert.match(dash, /<CardRatingBadge/, "the list row still carries the rating badge");
  assert.match(dash, /<FeedCoverImage/, "the list row still carries the cover");
  assert.match(card, /<FeedCoverImage/, "the grid cover moved into the card");
  assert.match(card, /<CardProgressBadge/, "the grid capsule moved into the card");
  assert.match(card, /<CardRatingBadge/, "the grid rating badge moved into the card");
});
