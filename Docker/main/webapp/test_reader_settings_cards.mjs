// ZING-36: the reader-settings visual cards + the empty-reader wheel-tuning
// entry. House style, same as the other card contracts: pure modules under
// test directly, SFCs pinned as source-text contracts the CDP run measures
// in a browser.
//
// The three surfaces under test:
//   1. `views/settings/ReaderSettingsPage.vue` -- the four core layout
//      pickers as schematic card rows (direction locked while continuous),
//      the five duplicated wheel controls REMOVED (preload count kept) and
//      the one full-row "缩略图轮盘设置" entry button;
//   2. the `/reader-wheel-setup` route + MainLayout chrome + the ReaderPage
//      demo branch -- zero backend reads, local sample pages, wheel and
//      quick settings open by default, every write path stood down;
//   3. `utils/readerWheelDemo.js` -- the locally generated sample pages.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

import {
  READER_DIRECTION_ART,
  READER_FIT_ART,
  READER_MODE_ART,
  READER_SPREAD_ART,
} from "./src/utils/visualOptionArt.js";
import {
  WHEEL_DEMO_PAGE_COUNT,
  demoPageSrc,
  demoThumbSrc,
} from "./src/utils/readerWheelDemo.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

// ---------------------------------------------------------------------------
// 1. The settings page: four card rows, five controls out, one entry button.
// ---------------------------------------------------------------------------

test("the four core pickers render as bound visual card rows", () => {
  const page = read("./src/views/settings/ReaderSettingsPage.vue");
  assert.match(page, /import VisualOptionCard from "\.\.\/\.\.\/components\/VisualOptionCard\.vue"/);
  assert.match(page, /import \{\s*\n\s*READER_DIRECTION_ART,\s*\n\s*READER_FIT_ART,\s*\n\s*READER_MODE_ART,\s*\n\s*READER_SPREAD_ART,\s*\n\} from "\.\.\/\.\.\/utils\/visualOptionArt"/);

  // One radiogroup per picker: three two-card rows (mode / direction / spread)
  // and ONE three-card row (fit -- strictly the three real enum values).
  assert.equal((page.match(/vo-card-row--reader-duo/g) || []).length, 3, "three two-card rows");
  assert.equal((page.match(/vo-card-row--reader-trio/g) || []).length, 1, "one three-card row");

  for (const [cards, value, handler] of [
    ["modeCards", "modeValue", "onModeSelect"],
    ["directionCards", "directionValue", "onDirectionSelect"],
    ["fitCards", "fitValue", "onFitSelect"],
    ["spreadCards", "spreadValue", "onSpreadSelect"],
  ]) {
    assert.match(page, new RegExp(`v-for="opt in ${cards}"`), `${cards} renders`);
    assert.match(page, new RegExp(`:selected="${value} === opt\\.value"`), `${value} highlights the bound card`);
    assert.match(page, new RegExp(`@select="${handler}\\(opt\\.value\\)"`), `${handler} writes the pick`);
    assert.match(page, new RegExp(`function ${handler}\\(value\\) \\{\\s*\\n\\s*settingsStore\\.config\\.`), `${handler} keeps the config write path`);
  }

  // The selects for these four keys are gone: the cards are the only pickers.
  assert.doesNotMatch(page, /v-model="config\.READER_MODE"/);
  assert.doesNotMatch(page, /v-model="config\.READER_DIRECTION"/);
  assert.doesNotMatch(page, /v-model="config\.READER_FIT_MODE"/);
  assert.doesNotMatch(page, /v-model="config\.READER_SPREAD_MODE"/);
  // Stored values are normalized before comparing, so a legacy / hand-edited
  // config still highlights its card.
  assert.match(page, /const modeValue = computed\(\(\) => norm\(settingsStore\.config\?\.READER_MODE, "paged"\)\);/);
  assert.match(page, /const fitValue = computed\(\(\) => \{[\s\S]*?\["contain", "width", "height"\]\.includes\(v\) \? v : "contain"/);
});

test("the direction row locks while the reader mode is continuous", () => {
  const page = read("./src/views/settings/ReaderSettingsPage.vue");
  assert.match(page, /:disabled="modeValue === 'continuous'"/, "the direction cards go unclickable");
  assert.match(page, /v-if="modeValue === 'continuous'"[\s\S]*?direction_locked_hint/, "the lock hint stays");
  // The lock is a VISUAL state too: dimmed + not-allowed on the shared card.
  const css = read("./src/styles/app.css");
  assert.match(css, /\.vo-card\.is-disabled \{\s*\n\s*opacity: 0\.5;\s*\n\s*cursor: not-allowed;\s*\n\}/);
});

test("the five duplicated wheel controls are gone and the preload count stays", () => {
  const page = read("./src/views/settings/ReaderSettingsPage.vue");
  for (const key of [
    "READER_WHEEL_CURVE",
    "READER_WHEEL_RANGE",
    "READER_WHEEL_EXTENT_PCT",
    "READER_WHEEL_THUMB_SCALE_PCT",
    "READER_WHEEL_POSITION",
  ]) {
    assert.doesNotMatch(page, new RegExp(`config\\.${key}\\b`), `${key} left the settings page`);
  }
  assert.doesNotMatch(page, /v-slider/, "no sliders remain on the page");
  assert.doesNotMatch(page, /wheelPosItems/, "the position select items are gone");
  // The shortcut-channel switches keep their wheel-prefixed keys (they are NOT
  // the five collapsed shape controls).
  assert.match(page, /config\.READER_WHEEL_PAGING_ENABLED/);
  assert.match(page, /config\.READER_WHEEL_NATURAL/);
  // The adjacent preload count is NOT a wheel control: it stays.
  assert.match(page, /v-model="config\.READER_PRELOAD_COUNT"/);
  // The filter / quality selects keep their slots.
  assert.match(page, /v-model="config\.READER_FILTER_PRESET"/);
  assert.match(page, /v-model="config\.READER_IMAGE_QUALITY_MODE"/);
  // ...and the five controls all still live in the reader's quick panel.
  const qs = read("./src/components/reader/ReaderQuickSettings.vue");
  for (const emit of [
    "update:wheel-position",
    "update:wheel-curve",
    "update:wheel-range",
    "update:wheel-extent-pct",
    "update:wheel-thumb-scale-pct",
  ]) {
    assert.ok(qs.includes(emit), `${emit} still lives in the quick panel`);
  }
});

test("the wheel entry button carries the arc schematic, title, subtitle and chevron", () => {
  const page = read("./src/views/settings/ReaderSettingsPage.vue");
  assert.match(page, /<button type="button" class="vo-entry-card" @click="goWheelSetup">/);
  // Arc-wheel schematic: five rotated thumbnails, the middle one larger and
  // highlighted (fill-opacity 0.9), painting currentColor only.
  const icon = page.slice(page.indexOf('class="vo-entry-art"'), page.indexOf('class="vo-entry-body"'));
  assert.equal((icon.match(/<rect /g) || []).length, 5, "five wheel thumbnails");
  assert.match(icon, /fill-opacity="0\.9"[^>]*transform="translate\(48 16\)"/, "the middle selected page is highlighted");
  assert.match(icon, /currentColor/);
  assert.doesNotMatch(icon, /fill="#|stroke="#/);
  // Title + subtitle + chevron, all localized / themed.
  assert.match(page, /t\("settings\.reader\.wheel_setup_title"\)/);
  assert.match(page, /t\("settings\.reader\.wheel_setup_subtitle"\)/);
  assert.match(page, /class="vo-entry-chevron"[^>]*>mdi-chevron-right</);
  // The button navigates to the tuning route.
  assert.match(page, /function goWheelSetup\(\) \{\s*\n\s*router\.push\(\{ name: "reader-wheel-setup" \}\)/);
  // The CSS contract: 8px rectangle, theme variables, hover + focus feedback.
  const css = read("./src/styles/app.css");
  const block = css.slice(css.indexOf(".vo-entry-card {"), css.indexOf(".vo-entry-card:hover .vo-entry-chevron"));
  assert.match(block, /\.vo-entry-card \{[\s\S]*?border-radius: 8px/);
  assert.match(block, /\.vo-entry-card:focus-visible \{[\s\S]*?outline: 2px solid rgb\(var\(--v-theme-primary\)\)/);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/, "no hardcoded hue");
  // The two-card / three-card row modifiers stay equal-width at every size --
  // and they sit AFTER the narrow-screen fold block so the <=599px
  // `.vo-card-row` fold cannot collapse them (same specificity, later source).
  assert.match(css, /\.vo-card-row--reader-duo \{\s*\n\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);\s*\n\}/);
  assert.match(css, /\.vo-card-row--reader-trio \{\s*\n\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);\s*\n\}/);
  assert.ok(
    css.indexOf(".vo-card-row--reader-trio") > css.indexOf("@media (max-width: 599px)"),
    "the reader row modifiers outrank the phone fold",
  );
});

// ---------------------------------------------------------------------------
// 2. The route, the shell and the ReaderPage demo branch.
// ---------------------------------------------------------------------------

test("the tuning route reuses ReaderPage and the shell treats it as reader chrome", () => {
  const router = read("./src/router/index.js");
  assert.match(
    router,
    /\{\s*path: "reader-wheel-setup", name: "reader-wheel-setup", component: \(\) => import\("\.\.\/views\/ReaderPage\.vue"\)\s*\},/,
  );
  const layout = read("./src/layouts/MainLayout.vue");
  assert.match(
    layout,
    /if \(route\.name === "reader-wheel-setup"\) return true;/,
    "the demo always hides the sidebar / top bar",
  );
});

test("the ReaderPage demo branch swaps the manifest for local sample pages", () => {
  const page = read("./src/views/ReaderPage.vue");
  assert.match(page, /import \{ WHEEL_DEMO_PAGE_COUNT, demoPageSrc, demoThumbSrc \} from "\.\.\/utils\/readerWheelDemo";/);
  // Review round 1: the demo flag is PER-INSTANCE state. vue-router flips
  // route.name to the target before the old component unmounts, so a live
  // computed read false inside onBeforeUnmount and the real-reader cleanup
  // fired a bookmark POST with the empty demo arcid (400).
  assert.match(page, /const wheelSetupMode = ref\(route\.name === "reader-wheel-setup"\);/);
  // The arcid watcher re-evaluates the flag when THIS instance switches mode
  // (the reader -> tuning path reuses the component).
  assert.match(
    page,
    /watch\(\(\) => route\.params\.arcid, \(\) => \{[\s\S]{0,400}?wheelSetupMode\.value = route\.name === "reader-wheel-setup";/,
  );

  // loadManifest short-circuits into the demo init BEFORE any backend read.
  const loadManifest = page.match(/async function loadManifest\(\) \{[\s\S]*?\n\}/)?.[0] || "";
  assert.ok(loadManifest, "loadManifest must exist");
  assert.match(loadManifest, /if \(wheelSetupMode\.value\) \{\s*\n\s*initWheelSetupDemo\(\);\s*\n\s*return;\s*\n\s*\}/);

  const demo = page.match(/function initWheelSetupDemo\(\) \{[\s\S]*?\n\}/)?.[0] || "";
  assert.ok(demo, "initWheelSetupDemo must exist");
  assert.match(demo, /totalPages\.value = Math\.max\(1, WHEEL_DEMO_PAGE_COUNT\);/);
  assert.match(demo, /title\.value = settingsStore\.t\("settings\.reader\.wheel_setup_title"\);/);
  assert.match(demo, /manifestReady\.value = true;/);
  assert.match(demo, /showUi\.value = true;/, "the wheel opens visible");
  assert.match(demo, /showQuickSettings\.value = true;/, "the quick panel opens with it");
  // Review round 1: the outgoing gallery is stood down BEFORE the samples
  // load -- session close, end recs, continuous refs, prefetch set, arcid.
  assert.match(demo, /closeLocalReaderSession\(\)\.catch\(\(\) => null\);/);
  assert.match(demo, /resetEndRecs\(\);/);
  assert.match(demo, /resetContinuousPageRefs\(\);/);
  assert.match(demo, /arcid\.value = "";/);
  assert.doesNotMatch(demo, /getReaderManifest|openReaderSession|postReaderBookmarkSet|postReaderReadEvent/, "zero backend reads in the demo init");

  // Page AND thumb URLs resolve to the local samples in demo mode.
  assert.match(page, /function pageImageUrl\(page\) \{[\s\S]{0,240}?if \(wheelSetupMode\.value\) return demoPageSrc\(page\);/);
  assert.match(page, /function wheelThumbUrl\(page\) \{[\s\S]{0,240}?if \(wheelSetupMode\.value\) return demoThumbSrc\(page\);/);
  // A reader -> tuning transition reuses the component (same route record),
  // so the arcid watcher re-initializes the demo instead of riding the
  // outgoing gallery's state.
  assert.match(page, /watch\(\(\) => route\.params\.arcid, \(\) => \{[\s\S]{0,900}?if \(route\.name === "reader-wheel-setup"\) \{\s*\n\s*initWheelSetupDemo\(\);\s*\n\s*return;\s*\n\s*\}/);
});

test("every demo write path stands down and the tuning mode leaves cleanly", () => {
  const page = read("./src/views/ReaderPage.vue");
  // No route-page sync, no bookmark, no read event, no dwell timer.
  assert.match(page, /function updateRoutePage\(\) \{[\s\S]{0,240}?if \(wheelSetupMode\.value\) return;/);
  assert.match(page, /function syncBookmarkDebounced\(page = currentPage\.value, immediate = false\) \{[\s\S]{0,400}?if \(wheelSetupMode\.value\) return;/);
  assert.match(page, /async function recordReadEvent\(source = "reader-ui"\) \{[\s\S]{0,240}?if \(wheelSetupMode\.value\) return;/);
  assert.match(page, /function scheduleReadDwellQualify\(\) \{\s*\n\s*clearReadQualifyTimer\(\);\s*\n\s*if \(wheelSetupMode\.value\) return;/);
  // No long-press similar-gallery search.
  assert.match(page, /clearLongPressTimer\(\);\s*\n\s*\/\/ ZING-36[\s\S]*?if \(wheelSetupMode\.value\) return;/);
  // The unmount publish block is demo-gated.
  assert.match(page, /if \(manifestReady\.value && !wheelSetupMode\.value && String\(arcid\.value \|\| ""\)\.trim\(\)\) \{/);
  // A canvas tap folds ONLY the quick settings panel -- the wheel stays.
  assert.match(page, /function toggleUi\(\) \{[\s\S]*?if \(wheelSetupMode\.value\) \{\s*\n\s*showQuickSettings\.value = !showQuickSettings\.value;\s*\n\s*return;\s*\n\s*\}/);
  // Back replaces straight to the reader settings -- no history entry.
  assert.match(page, /function closeReader\(\) \{\s*\n[\s\S]*?if \(wheelSetupMode\.value\) \{\s*\n\s*router\.replace\(\{ name: "settings-reader" \}\)/);
  // The continuous end panel never shows in the demo.
  assert.match(page, /<ReaderEndPanel\s*\n\s*v-if="!wheelSetupMode"\s*\n\s*inline/);
  // Review round 1: empty-arcid defense on both write paths, so even a
  // mis-flagged unmount can never POST a bookmark / publish progress.
  assert.match(page, /function syncBookmarkDebounced\(page = currentPage\.value, immediate = false\) \{[\s\S]{0,240}?if \(!String\(arcid\.value \|\| ""\)\.trim\(\)\) return;/);
  assert.match(page, /if \(manifestReady\.value && !wheelSetupMode\.value && String\(arcid\.value \|\| ""\)\.trim\(\)\) \{/);
  // Wheel parameters keep their two-way binding to the shared config (the
  // auto-save chain is the persistence path -- untouched by the demo).
  assert.match(page, /settingsStore\.config\.READER_WHEEL_POSITION = String\(v \|\| "bottom"\);/);
  assert.match(page, /settingsStore\.config\.READER_WHEEL_CURVE = Number\.isFinite\(n\)/);
  assert.match(page, /settingsStore\.config\.READER_WHEEL_RANGE = Number\.isFinite\(n\)/);
  assert.match(page, /settingsStore\.config\.READER_WHEEL_EXTENT_PCT = Number\.isFinite\(n\)/);
  assert.match(page, /settingsStore\.config\.READER_WHEEL_THUMB_SCALE_PCT = Number\.isFinite\(n\)/);
});

// ---------------------------------------------------------------------------
// 3. The local sample pages (pure module).
// ---------------------------------------------------------------------------

test("the demo carries twenty distinct, clamped, data-URI sample pages", () => {
  assert.equal(WHEEL_DEMO_PAGE_COUNT, 20);
  const uris = new Set();
  for (let p = 1; p <= WHEEL_DEMO_PAGE_COUNT; p += 1) {
    const uri = demoPageSrc(p);
    assert.ok(uri.startsWith("data:image/svg+xml;charset=utf-8,"), "a data URI, not a network URL");
    const svg = decodeURIComponent(uri.slice("data:image/svg+xml;charset=utf-8,".length));
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="300" height="400"/, "fixed 3:4 intrinsic size");
    assert.ok(svg.includes(`>${p}</text>`), `page ${p} carries its page number`);
    assert.match(svg, /#f6f1e6/, "pale paper tone");
    uris.add(uri);
  }
  assert.equal(uris.size, WHEEL_DEMO_PAGE_COUNT, "every sample page is distinct");
  // Out-of-range requests clamp into the sample range.
  assert.equal(demoPageSrc(0), demoPageSrc(1));
  assert.equal(demoPageSrc(999), demoPageSrc(WHEEL_DEMO_PAGE_COUNT));
  // Review round 1 (non-blocking): a non-numeric argument falls back to page
  // one instead of leaking a NaN page number into the artwork.
  assert.equal(demoPageSrc("nope"), demoPageSrc(1));
  assert.equal(demoPageSrc(undefined), demoPageSrc(1));
  assert.equal(demoPageSrc(null), demoPageSrc(1));
  // The wheel thumbnails ARE the samples -- one generator, one cache identity.
  for (const p of [1, 7, WHEEL_DEMO_PAGE_COUNT]) {
    assert.equal(demoThumbSrc(p), demoPageSrc(p));
  }
});

// ---------------------------------------------------------------------------
// 4. i18n: both locales carry every new key.
// ---------------------------------------------------------------------------

test("both locales carry the entry-button keys, the card labels and the fit re-wording", () => {
  const zh = JSON.parse(read("./src/i18n/zh.json"));
  const en = JSON.parse(read("./src/i18n/en.json"));
  const sharedKeys = [
    "settings.reader.wheel_setup_title",
    "settings.reader.wheel_setup_subtitle",
    // Review round 1 (non-blocking): the settings cards carry their own mode
    // copy ("连续滚动"); the quick panel keeps the compact shared labels.
    "settings.reader.card_mode_paged",
    "settings.reader.card_mode_continuous",
    // The four card rows reuse the EXISTING label keys.
    "settings.reader.mode",
    "settings.reader.direction",
    "reader.mode.paged",
    "reader.mode.continuous",
    "settings.reader.direction_ltr",
    "settings.reader.direction_rtl",
    "settings.reader.direction_locked_hint",
    "settings.reader.fit_mode",
    "settings.reader.fit_contain",
    "settings.reader.fit_width",
    "settings.reader.fit_height",
    "settings.reader.spread_mode",
    "settings.reader.spread_single",
    "settings.reader.spread_double",
  ];
  for (const [locale, dict] of [["zh", zh], ["en", en]]) {
    for (const key of sharedKeys) {
      assert.ok(String(dict[key] || "").trim(), `${locale} carries ${key}`);
    }
  }
  // The issue's exact wording for the entry button and the fit labels.
  assert.equal(zh["settings.reader.wheel_setup_title"], "缩略图轮盘设置");
  assert.equal(zh["settings.reader.wheel_setup_subtitle"], "在阅读器中实时调整轮盘的位置、弯曲度、范围和大小。");
  assert.equal(zh["settings.reader.fit_contain"], "完整显示");
  assert.equal(zh["settings.reader.fit_width"], "适应宽度");
  assert.equal(zh["settings.reader.fit_height"], "适应高度");
  assert.equal(en["settings.reader.wheel_setup_title"], "Thumbnail Wheel Settings");
  assert.equal(zh["settings.reader.card_mode_continuous"], "连续滚动");
  assert.equal(en["settings.reader.card_mode_continuous"], "Continuous scroll");
  const readerPage = read("./src/views/settings/ReaderSettingsPage.vue");
  assert.match(readerPage, /title: tt\(`settings\.reader\.card_mode_\$\{value\}`\)/, "the mode cards use the card-specific keys");
});
