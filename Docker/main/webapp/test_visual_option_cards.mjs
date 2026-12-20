// ZING-34: the visual option card contract -- the shared primitive
// (VisualOptionCard / VisualOptionArt), its app.css geometry, the settings
// Interaction + grid density card rows and the Dashboard popover's pocket row.
// House style: pure-logic modules under test directly, SFCs pinned as
// source-text contracts the CDP run measures in a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  DRAWER_SIDE_ART,
  FEED_GRID_DENSITY_ART,
  READER_DIRECTION_ART,
  READER_FIT_ART,
  READER_MODE_ART,
  READER_SPREAD_ART,
  THEME_MODE_ART,
  UI_TEMPLATE_ART,
  VISUAL_OPTION_ART_NAMES,
} from "./src/utils/visualOptionArt.js";
import { FEED_GRID_PRESETS } from "./src/utils/feedGridDensity.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the art vocabulary covers every value each card surface offers", () => {
  assert.deepEqual(Object.keys(UI_TEMPLATE_ART).sort(), ["auto", "desktop", "phone", "tablet"]);
  assert.deepEqual(Object.keys(DRAWER_SIDE_ART).sort(), ["left", "right"]);
  // ZING-35: the three theme-mode values map to the mini-window schematics.
  assert.deepEqual(Object.keys(THEME_MODE_ART).sort(), ["dark", "light", "system"]);
  assert.deepEqual(
    Object.values(THEME_MODE_ART),
    ["theme-light", "theme-dark", "theme-system"],
  );
  assert.deepEqual(
    Object.keys(FEED_GRID_DENSITY_ART).sort(),
    [...FEED_GRID_PRESETS].sort(),
    "one illustration per density preset",
  );
  // ZING-36: the four reader pickers map onto their schematics one-to-one.
  assert.deepEqual(Object.keys(READER_MODE_ART).sort(), ["continuous", "paged"]);
  assert.deepEqual(Object.values(READER_MODE_ART), ["reader-mode-paged", "reader-mode-continuous"]);
  assert.deepEqual(Object.keys(READER_DIRECTION_ART).sort(), ["ltr", "rtl"]);
  assert.deepEqual(Object.values(READER_DIRECTION_ART), ["reader-dir-ltr", "reader-dir-rtl"]);
  // The fit enum is EXACTLY the three real values -- no fourth mode.
  assert.deepEqual(Object.keys(READER_FIT_ART).sort(), ["contain", "height", "width"]);
  assert.deepEqual(Object.values(READER_FIT_ART), ["reader-fit-contain", "reader-fit-width", "reader-fit-height"]);
  assert.deepEqual(Object.keys(READER_SPREAD_ART).sort(), ["double", "single"]);
  assert.deepEqual(Object.values(READER_SPREAD_ART), ["reader-spread-single", "reader-spread-double"]);
  for (const name of [
    ...Object.values(UI_TEMPLATE_ART),
    ...Object.values(DRAWER_SIDE_ART),
    ...Object.values(FEED_GRID_DENSITY_ART),
    ...Object.values(THEME_MODE_ART),
    ...Object.values(READER_MODE_ART),
    ...Object.values(READER_DIRECTION_ART),
    ...Object.values(READER_FIT_ART),
    ...Object.values(READER_SPREAD_ART),
  ]) {
    assert.ok(VISUAL_OPTION_ART_NAMES.includes(name), `${name} is a rendered schematic`);
  }
  assert.equal(VISUAL_OPTION_ART_NAMES.length, 23, "twenty-three schematics, no strays");
});

test("VisualOptionCard is a real button with a pressed state and a select emit", () => {
  const card = read("./src/components/VisualOptionCard.vue");
  assert.match(card, /<button\s*\n?\s*type="button"/, "keyboard focus and Enter/Space come from the button");
  assert.match(card, /class="vo-card"/);
  // ZING-36: the locked-option state (the direction row while continuous)
  // rides the SAME class contract: `is-disabled` dims it, the native disabled
  // attribute stops clicks AND focus.
  assert.match(card, /:class="\[variant === 'pocket' \? 'vo-card--pocket' : 'vo-card--full', \{ 'is-selected': selected, 'is-disabled': disabled \}\]"/);
  assert.match(card, /:disabled="disabled"/);
  assert.match(card, /disabled: \{ type: Boolean, default: false \}/);
  assert.match(card, /:aria-pressed="selected \? 'true' : 'false'"/);
  assert.match(card, /@click="\$emit\('select'\)"/);
  assert.match(card, /<VisualOptionArt :name="art" :palette="palette" \/>/, "the illustration rides the card");
  assert.match(card, /v-if="sublabel"/, "the sub-label line is optional");
});

test("VisualOptionArt renders every named schematic in currentColor only", () => {
  const art = read("./src/components/VisualOptionArt.vue");
  for (const name of VISUAL_OPTION_ART_NAMES) {
    assert.match(art, new RegExp(`name === '${name}'`), `${name} has a branch`);
  }
  // Theme-driven painting: currentColor (with opacity steps) and nothing else,
  // so light / dark / OLED / private modes and every palette adapt for free.
  assert.doesNotMatch(art, /fill="#|stroke="#/);
  assert.doesNotMatch(art, /fill="rgb|stroke="rgb/);
  assert.match(art, /preserveAspectRatio="xMidYMid meet"/, "a narrow column letter-boxes, never overflows");
  assert.match(art, /aria-hidden="true"/);
  // Review round 1 (P0): SVG only knows the camelCase `viewBox` -- a
  // kebab-case `:view-box` binding compiles to an attribute the SVG ignores,
  // and every schematic then painted 1:1 and got clipped by the CSS-sized
  // viewport. Pin the binding AND the absence of the kebab variant.
  assert.match(art, /:viewBox="viewBoxFor\(name\)"/, "camelCase viewBox binding");
  assert.doesNotMatch(art, /:view-box=/, "no kebab-case viewBox binding");
});

test("the handedness schematic is a COMPLETE hand, mirrored for the left card", () => {
  const art = read("./src/components/VisualOptionArt.vue");
  const hand = art.slice(art.indexOf("name === 'hand-right'"), art.indexOf("name === 'grid-auto'"));
  assert.ok(hand.length > 0, "the hand branch exists");
  // Review round 2 (AB spec, verbatim paths): ONE unified palm + wrist +
  // thumb silhouette (filled AND stroked) grips the bezel -- no detached
  // ellipse or stick wrist -- plus four bezel-hugging fingertips.
  assert.equal((hand.match(/fill-opacity="0\.24"/g) || []).length, 1, "one unified palm path");
  assert.match(hand, /<path\s+d="M65 23 C74 28 79 39 79 54/, "palm path starts at the bezel");
  const tipsAt = hand.indexOf('fill-opacity="0.40"');
  const fingertipGroup = hand.slice(tipsAt, hand.indexOf("</g>", tipsAt));
  assert.equal((fingertipGroup.match(/<path /g) || []).length, 4, "four fingertips");
  // Review round 1 (requirement #3): the dashed thumb-swipe arc lives inside
  // the mirrored group, so the left-hand card gets the mirror for free.
  assert.equal((hand.match(/stroke-dasharray="4\.5 4"/g) || []).length, 1, "one dashed swipe arc");
  assert.match(hand, /<path\s+d="M34 42 C35\.5 30 44 24\.5 54 26"/, "arc on the thumb side");
  // Review round 2: the desktop schematic carries the SAME outer frame as the
  // tablet one (the user screenshot showed a frameless desktop card).
  const desk = art.slice(art.indexOf("name === 'ui-desktop'"), art.indexOf("name === 'hand-right'"));
  assert.match(
    desk,
    /<rect x="10" y="10" width="76" height="44" rx="5" fill="none" stroke="currentColor" stroke-width="2\.5" \/>/,
    "desktop outer frame",
  );
  assert.match(desk, /<rect x="31" y="14" width="34" height="36" rx="3\.5"/, "centred hover window");
  // Mirror symmetry: the left card wraps the SAME group in a horizontal flip,
  // so the thumb always rests on the side the bound value names.
  assert.match(hand, /scale\(-1, 1\) translate\(-96, 0\)/, "left hand is the mirrored group");
});

test("the shared card geometry is an 8px rectangle with theme-tinted selection", () => {
  const css = read("./src/styles/app.css");
  const block = css.slice(css.indexOf(".vo-card {"), css.indexOf(".vo-card--pocket .vo-card-title"));
  assert.match(block, /\.vo-card \{[\s\S]*?border-radius: 8px/, "ZING-31 rectangle contract");
  assert.doesNotMatch(block, /border-radius: 999px/, "never a pill");
  assert.match(block, /\.vo-card\.is-selected \{[\s\S]*?--v-theme-primary/, "primary border + tinted surface");
  assert.match(block, /\.vo-card\.is-selected \.vo-card-title \{[\s\S]*?--v-theme-primary/, "highlighted title");
  assert.match(block, /\.vo-card:focus-visible \{[\s\S]*?outline: 2px solid rgb\(var\(--v-theme-primary\)\)/);
  // No hardcoded hue inside the primitive: every colour is a theme variable.
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(block, /rgba?\(\s*\d+\s*,/);
  // Compact sizes: ~96px full card with a ~48px illustration band; the pocket
  // variant shrinks the SAME language for the popover.
  assert.match(block, /\.vo-card--full \{\s*min-height: 88px;/);
  assert.match(block, /\.vo-card-art > svg \{[\s\S]*?height: 48px/);
  assert.match(block, /\.vo-card--pocket \.vo-card-art > svg \{[\s\S]*?height: 26px/);
  // Narrow screens fold the wide rows: 2x2 for the four UI-template cards,
  // three-across for the five density cards, both without horizontal scroll.
  assert.match(
    css,
    /@media \(max-width: 599px\) \{[\s\S]*?\.vo-card-row \{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);[\s\S]*?\.vo-card-row--density \{\s*grid-template-columns: repeat\(6, minmax\(0, 1fr\)\);[\s\S]*?\.vo-card-row--density > \.vo-card \{\s*grid-column: span 2;[\s\S]*?\.vo-card-row--density > \.vo-card:nth-child\(4\) \{\s*grid-column: 2 \/ span 2;/,
    "phone density row folds 3+2 centered on six equal tracks",
  );
  // The popover row stays five-across at every width (its cards are pocket),
  // including inside the phone media query that folds the other rows.
  assert.match(css, /\.vo-card-row--pocket \{\s*grid-template-columns: repeat\(5, minmax\(0, 1fr\)\)/);
  assert.match(
    css,
    /@media \(max-width: 599px\) \{[\s\S]*?\.vo-card-row--pocket \{\s*grid-template-columns: repeat\(5, minmax\(0, 1fr\)\);[\s\S]*?\n\}/,
  );
});

test("the settings Interaction card binds the four UI templates and the two hands", () => {
  const page = read("./src/views/settings/GeneralSettingsPage.vue");
  assert.match(page, /import VisualOptionCard from "\.\.\/\.\.\/components\/VisualOptionCard\.vue"/);
  // UI template row: radiogroup + one card per config value + the explainer.
  assert.match(page, /class="vo-card-row" role="radiogroup" :aria-label="t\('settings\.interaction\.preview_ui_mode'\)"/);
  // Review round 1: the comparison values are normalized (trim + lowercase),
  // so a legacy config carrying case or whitespace still highlights a card.
  assert.match(
    page,
    /const uiTemplateValue = computed\(\(\) =>\s*\n\s*String\(settingsStore\.config\?\.REC_PREVIEW_UI_MODE \|\| ""\)\.trim\(\)\.toLowerCase\(\)/,
  );
  assert.match(
    page,
    /const drawerSideValue = computed\(\(\) =>\s*\n\s*String\(settingsStore\.config\?\.REC_PREVIEW_DRAWER_SIDE \|\| ""\)\.trim\(\)\.toLowerCase\(\)/,
  );
  assert.match(page, /:selected="uiTemplateValue === opt\.value"/);
  assert.match(page, /@select="onUiTemplateSelect\(opt\.value\)"/);
  assert.match(page, /t\('settings\.interaction\.preview_ui_mode\.hint'\)/);
  // Handedness row: two mirrored-hand cards, value mapping left -> 'left'.
  assert.match(page, /class="vo-card-row vo-card-row--hand" role="radiogroup"/);
  assert.match(page, /:selected="drawerSideValue === opt\.value"/);
  assert.match(page, /@select="onDrawerSideSelect\(opt\.value\)"/);
  assert.match(page, /\["left", "right"\]\.map\(\(value\) => \(\{\s*\n\s*value,\s*\n\s*art: DRAWER_SIDE_ART\[value\]/);
  // The selects are gone: the cards are the only pickers for these keys.
  assert.doesNotMatch(page, /v-model="config\.REC_PREVIEW_UI_MODE"/);
  assert.doesNotMatch(page, /v-model="config\.REC_PREVIEW_DRAWER_SIDE"/);
});

test("the settings density card renders five cards off the shared art table", () => {
  const page = read("./src/views/settings/GeneralSettingsPage.vue");
  assert.match(page, /import \{ DRAWER_SIDE_ART, FEED_GRID_DENSITY_ART, THEME_MODE_ART, UI_TEMPLATE_ART \} from "\.\.\/\.\.\/utils\/visualOptionArt"/);
  assert.match(page, /class="vo-card-row vo-card-row--density" role="radiogroup"/);
  assert.match(page, /Object\.entries\(FEED_GRID_DENSITY_ART\)\.map/, "one card per preset, in preset order");
  // The card titles are the short labels; the descriptive preset keys survive
  // as the card tooltips so the column counts stay discoverable.
  assert.match(page, /title: tt\(`settings\.feed_grid\.card\.\$\{value\}`\)/);
  assert.match(page, /hint: tt\(`settings\.feed_grid\.preset\.\$\{value\}`\)/);
});

test("both locales carry the subtitles, the hint and the density card titles", () => {
  for (const locale of ["zh", "en"]) {
    const dict = JSON.parse(read(`./src/i18n/${locale}.json`));
    for (const key of [
      "settings.interaction.preview_ui_mode",
      "settings.interaction.preview_ui_mode.auto",
      "settings.interaction.preview_ui_mode.auto.sub",
      "settings.interaction.preview_ui_mode.phone",
      "settings.interaction.preview_ui_mode.phone.sub",
      "settings.interaction.preview_ui_mode.tablet",
      "settings.interaction.preview_ui_mode.tablet.sub",
      "settings.interaction.preview_ui_mode.desktop",
      "settings.interaction.preview_ui_mode.desktop.sub",
      "settings.interaction.preview_ui_mode.hint",
      "settings.interaction.preview_drawer_side",
      "settings.interaction.preview_drawer_side.left",
      "settings.interaction.preview_drawer_side.right",
      "settings.feed_grid.card.auto",
      "settings.feed_grid.card.roomy",
      "settings.feed_grid.card.standard",
      "settings.feed_grid.card.compact",
      "settings.feed_grid.card.custom",
      "settings.feed_grid.hint",
    ]) {
      assert.ok(String(dict[key] || "").trim(), `${locale} carries ${key}`);
    }
  }
  const zh = JSON.parse(read("./src/i18n/zh.json"));
  assert.equal(zh["settings.interaction.preview_ui_mode.phone.sub"], "全屏预览");
  assert.equal(zh["settings.interaction.preview_ui_mode.hint"], "根据设备及窗口尺寸自动选择布局。");
  // Review round 2 (user): the density hint is ONE short line per locale.
  assert.equal(zh["settings.feed_grid.hint"], "仅保存在当前浏览器，与本地库「显示设置」实时同步。");
  const en = JSON.parse(read("./src/i18n/en.json"));
  assert.equal(en["settings.feed_grid.card.compact"], "Compact");
  assert.equal(en["settings.interaction.preview_ui_mode.desktop.sub"], "Hover preview");
  assert.equal(en["settings.feed_grid.hint"], "Saved locally in this browser and synced with Library Display Settings.");
});

test("the popover row renders the pocket cards of the same art table", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  assert.match(dash, /import \{ FEED_GRID_DENSITY_ART \} from "\.\.\/utils\/visualOptionArt"/);
  assert.match(dash, /art: FEED_GRID_DENSITY_ART\[value\]/, "every preset item carries its schematic");
  assert.match(dash, /class="vo-card-row vo-card-row--pocket" role="radiogroup"/);
  assert.match(dash, /variant="pocket"/);
});
