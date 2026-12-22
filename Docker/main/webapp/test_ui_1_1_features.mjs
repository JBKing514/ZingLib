import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

test("dashboard keeps automatic refresh but removes the manual refresh control", () => {
  const page = read("./src/views/DashboardScopePage.vue");
  assert.doesNotMatch(page, /@click="onRefreshClick"/);
  assert.doesNotMatch(page, /function onRefreshClick|onRefreshClick\(\)/);
  // The 5-minute staleness check still drives the refresh -- the TTL just moved
  // into the named constant the gating helpers share.
  assert.match(page, /const AUTO_REFRESH_TTL_MS = 5 \* 60 \* 1000;/);
  assert.match(page, /isFeedStale\(this\.homeTab, AUTO_REFRESH_TTL_MS\)/);
});

test("mobile shares the compact icon-only sort and filter controls", () => {
  const page = read("./src/views/DashboardScopePage.vue");
  assert.match(page, /flex-wrap ga-2 home-search-row/);
  assert.match(page, /v-if="isMobile" class="mobile-action-row"/);
  assert.match(page, /icon="mdi-sort"/);
  assert.match(page, /icon="mdi-filter-variant"/);
  // ZING-32: the phone buttons also join the shared tool-button geometry.
  // ZING-48: the phone branch keeps the shared contract AND joins the duo
  // grid placement (home-sort-btn / home-filter-btn), so the buttons land in
  // the gallery panel's tracks instead of the seam.
  assert.equal((page.match(/class="home-tool-btn mobile-action-btn home-sort-btn"/g) || []).length, 1);
  assert.equal((page.match(/class="home-tool-btn mobile-action-btn home-filter-btn"/g) || []).length, 1);
  assert.doesNotMatch(page, /prepend-icon="mdi-filter-variant"/);
  assert.match(page, /\.mobile-action-row \{[\s\S]*?margin-left: auto;/);
});

test("list rating leaves breathing room above progress metadata", () => {
  const page = read("./src/views/DashboardScopePage.vue");
  assert.match(page, /class="d-flex align-center ga-1 list-rating-row"/);
  assert.match(page, /\.list-rating-row \{[\s\S]*?margin-bottom: 4px;[\s\S]*?translateY\(-2px\)/);
});

test("compact progress sits above the title overlay", () => {
  const css = read("./src/styles/app.css");
  assert.match(css, /\.home-card\.compact \.progress-badge-anchor \{[\s\S]*?bottom: 38px;/);
});
