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
import { THEME_MODE_PREVIEWS } from "./src/utils/themePalette.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the art vocabulary covers every value each card surface offers", () => {
  // ZING-47: the fifth template (dual pane) joins the vocabulary.
  assert.deepEqual(Object.keys(UI_TEMPLATE_ART).sort(), ["auto", "desktop", "duo", "phone", "tablet"]);
  assert.equal(UI_TEMPLATE_ART.duo, "ui-dual", "the dual-pane value maps to its schematic");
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
  assert.equal(VISUAL_OPTION_ART_NAMES.length, 24, "twenty-four schematics, no strays");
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

test("the dual-pane book projects the entire gallery and preview onto opposite pages", () => {
  const art = read("./src/components/VisualOptionArt.vue");
  const book = art.split("name === 'ui-dual'")[1].split("</template>")[0];
  const pages = [...book.matchAll(/<g transform="matrix\(1 ([-.\d]+) 0 1 (\d+) (\d+)\)">([\s\S]*?)<\/g>/g)];
  assert.equal(pages.length, 2);
  const [, leftSlope, x, y, gallery] = pages[0];
  const [, rightSlope, spineX, spineY, preview] = pages[1];
  assert.ok(Number(leftSlope) > 0);
  assert.equal(Number(leftSlope), -Number(rightSlope));
  assert.equal(Number(y) + (spineX - x) * leftSlope, Number(spineY), "page tops meet at the fold");
  assert.equal((gallery.match(/<rect /g) || []).length, 6, "all six tiles share the left page shear");
  assert.match(preview, /<rect [^>]+>[\s\S]*<path /, "cover and caption follow the right page");
  assert.match(book, /stroke-dasharray=/, "dashed fold");
});

test("ZING-48/ZING-51: the five-card rows stay continuous with no band and one-side wrapped under one", () => {
  const page = read("./src/views/settings/GeneralSettingsPage.vue");
  const css = read("./src/styles/app.css");
  // Both five-card rows (UI template AND grid density) carry the shared
  // modifier: without an occluding band the base continuous responsive grid
  // owns the layout (five exact tracks capped at 132px, shrunk at 700px);
  // with a non-zero effective hinge the row is NOT split across the seam and
  // every option sits on the settings side, wrapping / shrinking by the
  // available width instead.
  assert.match(page, /class="vo-card-row vo-card-row--five vo-card-row--template" role="radiogroup"/);
  assert.match(page, /class="vo-card-row vo-card-row--five" role="radiogroup" :aria-label="t\('settings\.feed_grid\.preset'\)"/);
  // Five exact tracks capped at the 132px card: five on ONE line at 700px
  // zero-gap (shrunk), full-size cards left-packed at 1101px with no hole.
  // auto-fill is forbidden here -- Chrome mis-resolves a percentage inside
  // min()/max() while counting repetitions and wraps the fifth card.
  assert.match(
    css,
    /\.vo-card-row--five \{\s*\n\s*display: grid;\s*\n\s*grid-template-columns: repeat\(5, minmax\(0, 132px\)\);/,
  );
  // Below the phone breakpoint the row keeps the plain wrapping flex language.
  assert.match(
    css,
    /@media \(max-width: 599px\) \{\s*\n\s*\.vo-card-row--five \{\s*\n\s*display: flex;/,
  );
  assert.match(
    css,
    /\.vo-card-row--five \.vo-card--full \{\s*\n\s*width: auto;\s*\n\s*max-width: 132px;\s*\n\s*justify-self: stretch;/,
  );
  // ZING-51: under a non-zero band all five options stay on the settings side
  // as a compact wrapping flex row -- no hinge grid track and no explicit
  // right-segment columns. Narrow panes shrink a card below 132px (max-width
  // 100%) instead of overflowing or crossing the seam; a pocket row is exempt.
  assert.match(
    css,
    /html\.duo-occluded \.vo-card-row--five:not\(\.vo-card-row--pocket\) \{\s*\n\s*display: flex;\s*\n\s*flex-wrap: wrap;\s*\n\s*justify-content: flex-start;\s*\n\s*align-items: stretch;\s*\n\s*max-width: none;\s*\n\s*gap: 10px;\s*\n\}/,
  );
  assert.match(
    css,
    /html\.duo-occluded \.vo-card-row--five:not\(\.vo-card-row--pocket\) \.vo-card--full \{\s*\n\s*flex: 0 1 auto;\s*\n\s*width: 132px;\s*\n\s*max-width: 100%;/,
  );
  assert.doesNotMatch(
    css,
    /html\.duo-occluded \.vo-card-row--five:not\(\.vo-card-row--pocket\) \{[^}]*grid-template-columns/,
    "no hinge grid track on the occluded five-card row",
  );
  assert.doesNotMatch(css, /html\.duo-occluded \.vo-card-row--five:not\(\.vo-card-row--pocket\) > :nth-child\([45]\)/, "no explicit right-segment columns");
  assert.doesNotMatch(css, /html\.duo-occluded \.vo-card-row--five:not\(\.vo-card-row--pocket\) \{[^}]*var\(--hinge-gap, 27px\)/, "no hinge track in the five-card row");
  // Review round: the per-page safe area is a CONTAINER cap; ZING-51 removed
  // the five-card card escape (the negative inline margin) and the child
  // re-caps, so every option stays inside the same capped side as the rest of
  // the settings content. No horizontal overflow on narrow sides or with the
  // permanent sidebar.
  assert.match(
    css,
    /html\.duo-occluded \.settings-safe \{\s*\n(?:\s*\/\*[\s\S]*?\*\/\s*\n)?\s*max-width: calc\(var\(--hinge-left-width, 50%\) - var\(--v-layout-left, 0px\) - 48px\);\s*\n\}/,
  );
  assert.match(
    css,
    /html\.duo-occluded \.settings-tabs \{\s*\n(?:\s*\/\*[\s\S]*?\*\/\s*\n)?\s*max-width: calc\(var\(--hinge-left-width, 50%\) - var\(--v-layout-left, 0px\) - 48px\);/,
  );
  assert.match(
    css,
    /html\.duo-occluded \.v-main \{\s*\n(?:\s*\/\*[\s\S]*?\*\/\s*\n)?\s*transition: none !important;\s*\n\}/,
  );
  assert.doesNotMatch(css, /html\.duo-occluded \.settings-safe \.v-card:has\(\.vo-card-row--five\)/, "the card no longer escapes the settings-safe cap");
  assert.doesNotMatch(css, /html\.duo-occluded \.settings-safe \.v-card:has\(\.vo-card-row--five\) > :not\(/, "no child re-cap needed without an escaped card");
  // The internal overflow fixes: nowrap slider labels wrap, floating labels
  // and chips ellipsize / wrap inside their column.
  // AB round: the horizontal input's GRID AREAS allocate the label column at
  // max-content (that is what starves the track); under a band they collapse
  // to one column and the label takes its own line above the track.
  assert.match(
    css,
    /html\.duo-occluded \.settings-body \.v-slider\.v-input--horizontal \{[\s\S]{0,300}?grid-template-areas: "prepend" "control" "messages";[\s\S]*?grid-template-columns: 1fr;/,
  );
  assert.match(
    css,
    /html\.duo-occluded \.settings-body \.v-slider \.v-slider__label \{\s*\n\s*flex: 1 0 100%;[\s\S]{0,120}?white-space: normal;/,
  );
  // The phone presentation of TagExplore keeps its content on the hand's screen.
  assert.match(
    css,
    /html\.duo-occluded \.tag-explore-shell-phone--left > \* \{\s*\n\s*max-width: calc\(var\(--hinge-left-width, 50%\) - 32px\);/,
  );
  // ZING-50 review: fields stack their Vuetify columns full width in the
  // single-screen card, labels are parked above the control and wrap without
  // ellipsis, and option-card titles/subtitles wrap instead of truncating.
  assert.match(css, /html\.duo-occluded \.settings-safe \.v-row \{\s*\n\s*margin-left: 0 !important;\s*\n\s*margin-right: 0 !important;\s*\n\s*row-gap: 14px;\s*\n\}/);
  assert.match(css, /html\.duo-occluded \.settings-safe \.v-row > \.v-col \{\s*\n\s*flex: 0 0 100% !important;\s*\n\s*width: 100% !important;\s*\n\s*max-width: 100% !important;\s*\n\s*padding: 0 !important;\s*\n\}/);
  assert.match(css, /html\.duo-occluded \.settings-safe \.v-field--variant-outlined \{\s*\n\s*margin-top: 26px !important;\s*\n\}/);
  assert.match(css, /html\.duo-occluded \.settings-safe \.v-field--variant-outlined \.v-field__outline__notch \{\s*\n\s*position: static !important;\s*\n\}/);
  assert.match(css, /html\.duo-occluded \.settings-safe \.v-field--variant-outlined \.v-field-label \{[\s\S]{0,500}?position: absolute !important;[\s\S]{0,500}?bottom: calc\(100% \+ 2px\) !important;[\s\S]{0,400}?white-space: normal !important;/);
  assert.match(css, /html\.duo-occluded \.settings-body \.v-field-label \{\s*\n\s*max-width: 100% !important;[\s\S]{0,200}?white-space: normal !important;/);
  assert.match(css, /html\.duo-occluded \.settings-safe \.vo-card:not\(\.vo-card--pocket\) \.vo-card-title,[\s\S]{0,200}?\.vo-card-sub \{[\s\S]{0,200}?white-space: normal;/);
  // ZING-51: zero effective hinge must not trigger any split/dock: the
  // continuous base layout owns it (the avoidance rules are gated on the
  // occlusion class, not the dual-pane interaction class).
  assert.doesNotMatch(css, /html\.duo-active \.settings-safe \{\s*\n(?:\s*\/\*[\s\S]*?\*\/\s*\n)?\s*max-width:/, "no settings cap under duo-active without a band");
  assert.doesNotMatch(css, /html\.duo-active \.occ-safe/, "no tools/XP dock split under duo-active without a band");
  assert.doesNotMatch(css, /html\.duo-active \.vo-card-row:not\(\.vo-card-row--pocket\) \{/, "no half-width wrap left on the dual-pane class");
  // The base row language is untouched for every other row.
  assert.match(css, /\.vo-card-row \{\s*\n\s*display: flex;/, "the base row language is untouched");
});

test("the handedness schematic is a COMPLETE hand, mirrored for the left card", () => {
  const art = read("./src/components/VisualOptionArt.vue");
  const hand = art.slice(art.indexOf("name === 'hand-right'"), art.indexOf("name === 'grid-auto'"));
  assert.ok(hand.length > 0, "the hand branch exists");
  // Review round 2 (AB spec, verbatim paths): ONE unified palm + wrist +
  // thumb silhouette (filled AND stroked) grips the bezel -- no detached
  // ellipse or stick wrist -- plus four bezel-hugging fingertips.
  assert.equal((hand.match(/fill-opacity="0\.3"/g) || []).length, 1, "one unified palm path");
  assert.match(hand, /<path\s+d="M65 23 C74 28 79 39 79 54/, "palm path starts at the bezel");
  const tipsAt = hand.indexOf('fill-opacity="0.45"');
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
    /<rect x="10" y="10" width="76" height="44" rx="5" fill="none" stroke="currentColor" stroke-width="2" \/>/,
    "desktop outer frame",
  );
  assert.match(desk, /<rect x="31" y="14" width="34" height="36" rx="3"/, "centred hover window");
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
  // ZING-36 visual finish: rows are COMPACT LEFT-ALIGNED FLEX WRAPS -- the
  // old full-width `repeat(N, minmax(0, 1fr))` stretch (and the phone fold /
  // nth-child centering hack) is gone.
  assert.match(
    css,
    /\.vo-card-row \{\s*\n\s*display: flex;\s*\n\s*flex-wrap: wrap;\s*\n\s*justify-content: flex-start;\s*\n\s*gap: 10px;\s*\n\}/,
  );
  const rowBlock = css.slice(css.indexOf(".vo-card-row {"), css.indexOf(".vo-card-row--pocket"));
  assert.doesNotMatch(rowBlock, /grid-template-columns/, "no full-row stretch");
  // AB round 3 / ZING-48 review: the screen cap lives on the per-page
  // `.settings-safe` container (pinned in the five-card test), NOT on the
  // shared base class -- the Dashboard popover's pocket row must stay
  // uncapped either way.
  assert.doesNotMatch(css, /html\.duo-occluded \.vo-card-row \{/, "no unguarded occluded max-width on the shared base class");
  assert.doesNotMatch(css, /html\.duo-occluded \.vo-card-row:not\(\.vo-card-row--pocket\):not\(\.vo-card-row--five\),/, "the row-level cap is gone with the wrapper");
  // One uniform compact card per group: 132px wide (116-132px band; the
  // theme-mode group runs 148px), 12px
  // padding around illustration AND labels, >=44x44 touch area.
  assert.match(
    block,
    /\.vo-card--full \{\s*\n\s*flex: 0 0 auto;\s*\n\s*width: 132px;\s*\n\s*min-height: 104px;\s*\n\s*padding: 12px;\s*\n\s*gap: 8px;\s*\n\}/,
  );
  assert.match(block, /\.vo-card \{[\s\S]*?padding: 12px/, "10-15px padding band");
  assert.match(block, /\.vo-card-art > svg \{[\s\S]*?height: 48px/);
  assert.match(block, /\.vo-card--pocket \.vo-card-art > svg \{[\s\S]*?height: 26px/);
  // Five explicit interaction states, all theme tokens:
  // default soft border+tint / hover brighten (never disabled) / selected
  // primary identity incl. under hover + primary icon / disabled dimmed /
  // focus ring.
  assert.match(block, /\.vo-card \{[\s\S]*?border: 1px solid rgba\(var\(--v-theme-on-surface\), 0\.16\);[\s\S]*?background: rgba\(var\(--v-theme-on-surface\), 0\.04\);/);
  assert.match(block, /\.vo-card:hover:not\(:disabled\) \{\s*\n\s*border-color: rgba\(var\(--v-theme-on-surface\), 0\.26\);/);
  assert.match(block, /\.vo-card\.is-selected:hover:not\(:disabled\) \{[\s\S]*?--v-theme-primary/, "selected hover keeps primary");
  assert.match(block, /\.vo-card\.is-selected \.vo-card-art \{\s*\n\s*color: rgb\(var\(--v-theme-primary\)\);/);
  assert.match(css, /\.vo-card\.is-disabled,\s*\n\.vo-card:disabled \{\s*\n\s*opacity: 0\.45;\s*\n\s*cursor: not-allowed;\s*\n\}/);
  // The popover row stays five-across at every width (its cards are pocket).
  assert.match(css, /\.vo-card-row--pocket \{\s*\n\s*display: grid;\s*\n\s*grid-template-columns: repeat\(5, minmax\(0, 1fr\)\);/);
  assert.match(
    css,
    /@media \(max-width: 599px\) \{[\s\S]*?\.vo-card-row--pocket \{\s*grid-template-columns: repeat\(5, minmax\(0, 1fr\)\);[\s\S]*?\n\}/,
  );
});

test("the settings Interaction card binds the five UI templates and the two hands", () => {
  // ZING-47: five templates -- the row renders one card per shared-table entry.
  const page = read("./src/views/settings/GeneralSettingsPage.vue");
  assert.match(page, /import VisualOptionCard from "\.\.\/\.\.\/components\/VisualOptionCard\.vue"/);
  // UI template row: radiogroup + one card per config value + the explainer.
  // ZING-47 user round 3: the row carries its own modifier (one line under a
  // dual pane) -- the other rows keep the bare class.
  assert.match(page, /class="vo-card-row vo-card-row--five vo-card-row--template" role="radiogroup" :aria-label="t\('settings\.interaction\.preview_ui_mode'\)"/);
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
  // ZING-47: under Auto the row shows what the resolution actually is, off
  // the SAME reactive probe state the dashboard consumes.
  assert.match(page, /v-if="uiTemplateValue === 'auto' && autoEffectiveLabel"/);
  assert.match(page, /preview_ui_mode\.auto_effective/, "the live Auto caption is interpolated");
  assert.match(page, /import \{ useDualScreen \} from "\.\.\/\.\.\/composables\/useDualScreen";/);
  // ZING-47 review #4: an explicit pick also releases the legacy
  // `zinglib.duoMode` key -- the old switch is gone, so without this a
  // stored `off` veto (or `on` force) would outlive it.
  assert.match(
    page,
    /function onUiTemplateSelect\(value\) \{\s*\n\s*settingsStore\.config\.REC_PREVIEW_UI_MODE = value;\s*\n[\s\S]{0,320}?dualScreen\.clearLegacyMode\(\);/,
  );
  // ZING-37: the redundant explainer under the UI template cards is GONE --
  // the card sub-labels already say what each template does; the handedness
  // row keeps its scope caption (the ZING-36 addition).
  assert.doesNotMatch(page, /t\('settings\.interaction\.preview_ui_mode\.hint'\)/, "the UI-template hint line is removed");
  assert.match(page, /t\('settings\.interaction\.preview_drawer_side\.hint'\)/, "the handedness scope caption stays");
  // Handedness row: two mirrored-hand cards, value mapping left -> 'left'.
  // ZING-36: plain compact flex row -- the per-group grid modifiers are gone.
  assert.match(page, /class="vo-card-row" role="radiogroup" :aria-label="t\('settings\.interaction\.preview_drawer_side'\)"/);
  assert.doesNotMatch(page, /vo-card-row--hand/);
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
  // ZING-48: the density row joins the five-card shrink-to-fit modifier.
  assert.match(page, /class="vo-card-row vo-card-row--five" role="radiogroup" :aria-label="t\('settings\.feed_grid\.preset'\)"/);
  assert.doesNotMatch(page, /vo-card-row--density/);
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
      "settings.interaction.preview_ui_mode.duo",
      "settings.interaction.preview_ui_mode.duo.sub",
      "settings.interaction.preview_ui_mode.auto_effective",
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
  const en = JSON.parse(read("./src/i18n/en.json"));
  assert.equal(zh["settings.interaction.preview_ui_mode.phone.sub"], "全屏预览");
  // ZING-37: the dead UI-template hint key is cleaned from BOTH locales...
  assert.equal(zh["settings.interaction.preview_ui_mode.hint"], undefined, "zh drops the dead hint key");
  assert.equal(en["settings.interaction.preview_ui_mode.hint"], undefined, "en drops the dead hint key");
  // ...while the handedness scope caption survives in both.
  // ZING-47: the caption covers the dual-pane layout too.
  assert.equal(zh["settings.interaction.preview_drawer_side.hint"], "影响手机、平板及双面板布局的贴靠方向；桌面模式使用标准布局。");
  assert.ok(String(en["settings.interaction.preview_drawer_side.hint"] || "").trim(), "en carries the handedness caption");
  assert.equal(zh["settings.interaction.preview_ui_mode.duo"], "双面板");
  assert.equal(zh["settings.interaction.preview_ui_mode.duo.sub"], "分区预览");
  assert.equal(en["settings.interaction.preview_ui_mode.duo"], "Dual-pane");
  assert.equal(en["settings.interaction.preview_ui_mode.duo.sub"], "Split preview");
  // Review round 2 (user): the density hint is ONE short line per locale.
  assert.equal(zh["settings.feed_grid.hint"], "仅保存在当前浏览器，与本地库「显示设置」实时同步。");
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

test("the ZING-36 visual finish unifies the schematic canvas, strokes and radii", () => {
  const art = read("./src/components/VisualOptionArt.vue");
  const slice = (from, to) => art.slice(art.indexOf(from), to ? art.indexOf(to) : art.length);
  // One stroke ladder everywhere: main outline 2, detail 1.5 -- the old
  // 2.2 / 2.4 / 2.5 / 2.6 / 2.8 / 0.75 mix is gone.
  assert.doesNotMatch(art, /stroke-width="(?:2\.2|2\.4|2\.5|2\.6|2\.8|0\.75)"/);
  // ui-phone: a ~9:16 portrait handset, not a narrow remote.
  assert.match(slice("name === 'ui-phone'", "name === 'ui-tablet'"), /<rect x="34\.5" y="8" width="27" height="48" rx="4\.5"/, "9:16 phone body");
  // Paged + spread-single pages read as COMIC pages (~3:4), not phones.
  assert.match(slice("name === 'reader-mode-paged'", "name === 'reader-mode-continuous'"), /<rect x="31" y="9" width="34" height="46" rx="3"/);
  const spreadSingle = slice("name === 'reader-spread-single'", "name === 'reader-spread-double'");
  const spreadDouble = slice("name === 'reader-spread-double'", "</svg>");
  assert.match(spreadSingle, /<rect x="33" y="14" width="30" height="36" rx="3"/);
  // Both spread cards share ONE outer frame size.
  const frame = /<rect x="10" y="12" width="76" height="40" rx="5"/;
  assert.ok(frame.test(spreadSingle) && frame.test(spreadDouble), "shared spread outer frame");
  // The three fit schematics share ONE viewport frame (48x52, rx 5) and only
  // differ in image-vs-frame relation.
  for (const [name, next] of [
    ["reader-fit-contain", "reader-fit-width"],
    ["reader-fit-width", "reader-fit-height"],
    ["reader-fit-height", "reader-spread-single"],
  ]) {
    assert.match(slice(`name === '${name}'`, `name === '${next}'`), /<rect x="24" y="6" width="48" height="52" rx="5"/, `${name} viewport frame`);
  }
  // Grid density: ONE shared canvas (80x52, rx 5) across all five presets;
  // density reads as quantity / size / spacing: 2x2 / 3x3 / 4x4.
  const canvas = /<rect x="8" y="6" width="80" height="52" rx="5"/;
  const countCells = (part) => (part.match(/<rect /g) || []).length - 1; // minus the canvas frame
  for (const [name, next] of [
    ["grid-roomy", "grid-standard"],
    ["grid-standard", "grid-compact"],
    ["grid-compact", "grid-custom"],
    ["grid-custom", "name === 'theme-light'"],
  ]) {
    assert.ok(canvas.test(slice(`name === '${name}'`, next)), `${name} shares the canvas`);
  }
  assert.ok(canvas.test(slice("name === 'grid-auto'", "grid-roomy")), "grid-auto shares the canvas");
  const roomy = slice("name === 'grid-roomy'", "grid-standard");
  assert.equal(countCells(roomy), 4, "roomy = 2x2");
  assert.match(roomy, /<rect x="16" y="12" width="26" height="16" rx="2"/);
  assert.equal(countCells(slice("name === 'grid-standard'", "grid-compact")), 9, "standard = 3x3");
  assert.equal(countCells(slice("name === 'grid-compact'", "grid-custom")), 16, "compact = 4x4");
  // Theme previews: light reads light and dark reads dark at a glance.
  assert.notEqual(THEME_MODE_PREVIEWS.light.sidebar, THEME_MODE_PREVIEWS.light.bg, "light sidebar is visibly grey");
  assert.notEqual(THEME_MODE_PREVIEWS.light.cell, THEME_MODE_PREVIEWS.light.bg, "light cells are visible");
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  assert.ok(lum(THEME_MODE_PREVIEWS.light.bg) - lum(THEME_MODE_PREVIEWS.dark.bg) > 150, "light/dark previews separate strongly");
  assert.ok(lum(THEME_MODE_PREVIEWS.dark.sidebar) < lum(THEME_MODE_PREVIEWS.dark.bg) + 40, "dark sidebar stays low-luminance");
});
