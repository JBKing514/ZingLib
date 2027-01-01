// ZING-35: the visual appearance cards -- theme-mode mini-window cards,
// Tachiyomi-style palette cards (custom first, opening the colour dialog) and
// the pure resolution / preview logic the page and the theme manager share.
// House style: pure-logic modules tested directly, SFCs and CSS pinned as
// source-text contracts the CDP run measures in a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import {
  buildInitialThemes,
  buildCustomThemes,
  CUSTOM_THEME_DEFAULT_COLORS,
  getPresetPreviewColors,
  normalizeThemePreset,
  resolveThemeAppearance,
  THEME_MODES,
  THEME_MODE_PREVIEWS,
  THEME_PRESETS,
} from "./src/utils/themePalette.js";
import { THEME_MODE_ART, VISUAL_OPTION_ART_NAMES } from "./src/utils/visualOptionArt.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const HEX6 = /^#[0-9a-f]{6}$/;

// --- 1. pure resolution -------------------------------------------------------

test("resolveThemeAppearance mirrors the manager rules (private / system / OLED)", () => {
  assert.deepEqual(THEME_MODES, ["light", "dark", "system"]);
  // light never shows OLED, even with the switch on.
  let a = resolveThemeAppearance({ DATA_UI_THEME_MODE: "light", DATA_UI_THEME_PRESET: "modern", DATA_UI_THEME_OLED: "true" });
  assert.deepEqual(a, { mode: "light", preset: "modern", dark: false, oled: false, variant: "light" });
  // dark + OLED -> oled.
  a = resolveThemeAppearance({ DATA_UI_THEME_MODE: "dark", DATA_UI_THEME_PRESET: "rose", DATA_UI_THEME_OLED: "1" });
  assert.deepEqual(a, { mode: "dark", preset: "rose", dark: true, oled: true, variant: "oled" });
  // system follows the resolved system dark flag; OLED only under dark.
  a = resolveThemeAppearance({ DATA_UI_THEME_MODE: "system", DATA_UI_THEME_PRESET: "modern", DATA_UI_THEME_OLED: "true" }, { systemDark: true });
  assert.equal(a.variant, "oled");
  a = resolveThemeAppearance({ DATA_UI_THEME_MODE: "system", DATA_UI_THEME_PRESET: "modern", DATA_UI_THEME_OLED: "true" }, { systemDark: false });
  assert.equal(a.variant, "light");
  // private mode forces dark WITHOUT touching the saved setting (the resolver
  // is pure: it reads, never writes).
  const config = { DATA_UI_THEME_MODE: "light", DATA_UI_THEME_PRESET: "slate", DATA_UI_THEME_OLED: "false" };
  a = resolveThemeAppearance(config, { privateMode: true });
  assert.deepEqual(a, { mode: "light", preset: "slate", dark: true, oled: false, variant: "dark" });
  assert.equal(config.DATA_UI_THEME_MODE, "light");
  // unknown mode reads as system; unknown preset reads as modern.
  a = resolveThemeAppearance({ DATA_UI_THEME_MODE: "sideways", DATA_UI_THEME_PRESET: "bogus" }, { systemDark: true });
  assert.equal(a.mode, "system");
  assert.equal(a.variant, "dark");
  assert.equal(a.preset, "modern");
  // Legacy values carrying case / whitespace resolve through the SAME trim +
  // lowercase normalisation the settings page's selected-mode card uses
  // (AB round 1: " DARK " is dark, not a silent fallback to system).
  a = resolveThemeAppearance({ DATA_UI_THEME_MODE: " DARK ", DATA_UI_THEME_PRESET: "modern" });
  assert.equal(a.mode, "dark");
  assert.equal(a.dark, true);
  a = resolveThemeAppearance({ DATA_UI_THEME_MODE: "Light", DATA_UI_THEME_PRESET: "modern" });
  assert.equal(a.mode, "light");
});

test("normalizeThemePreset trims, lowercases and falls back to modern", () => {
  assert.equal(normalizeThemePreset("LAVENDER "), "lavender");
  assert.equal(normalizeThemePreset("custom"), "custom");
  assert.equal(normalizeThemePreset(""), "modern");
  assert.equal(normalizeThemePreset(null), "modern");
  assert.equal(normalizeThemePreset("rose"), "rose");
});

test("getPresetPreviewColors paints each preset at the resolved variant", () => {
  const themes = buildInitialThemes();
  for (const preset of THEME_PRESETS) {
    for (const variant of ["light", "dark", "oled"]) {
      const p = getPresetPreviewColors(preset, variant);
      for (const key of ["background", "surface", "primary", "secondary"]) {
        assert.match(p[key], HEX6, `${preset}/${variant} ${key}`);
      }
      const dark = themes[`${preset}Dark`];
      const light = themes[`${preset}Light`];
      if (variant === "light") {
        assert.equal(p.primary, light.colors.primary);
        assert.equal(p.secondary, light.colors.secondary);
        assert.equal(p.background, light.colors.background);
        assert.equal(p.surface, light.colors.surface);
      } else if (variant === "dark") {
        assert.equal(p.primary, dark.colors.primary);
        assert.equal(p.surface, dark.colors.surface);
      } else {
        // OLED = dark identity colours over true black.
        assert.equal(p.background, "#000000");
        assert.equal(p.surface, "#000000");
        assert.equal(p.primary, dark.colors.primary);
        assert.equal(p.secondary, dark.colors.secondary);
      }
    }
  }
  // Unknown presets read as modern; custom carries its accent.
  assert.deepEqual(getPresetPreviewColors("bogus", "light"), getPresetPreviewColors("modern", "light"));
  const custom = getPresetPreviewColors("custom", "light", { primary: "#123456", secondary: "#abcdef", accent: "#654321" });
  assert.equal(custom.primary, "#123456");
  assert.equal(custom.secondary, "#abcdef");
  assert.equal(custom.accent, "#654321");
  const customOled = getPresetPreviewColors("custom", "oled", { primary: "#123456", secondary: "#abcdef", accent: "#654321" });
  assert.equal(customOled.background, "#000000");
  assert.equal(customOled.surface, "#000000");
  // The OLED accent is the ADAPTED dark accent, not a self-comparison.
  assert.equal(customOled.accent, buildCustomThemes({ primary: "#123456", secondary: "#abcdef", accent: "#654321" }).customDark.colors.accent);
  // Illegal colours normalize to the shipped defaults instead of leaking.
  const bad = getPresetPreviewColors("custom", "dark", { primary: "nonsense" });
  // The dark variant is the ADAPTED default primary (4.5:1 on its surface).
  assert.equal(bad.primary, buildCustomThemes({}).customDark.colors.primary);
  assert.equal(bad.accent, buildCustomThemes({}).customDark.colors.accent);
});

test("the mode previews are fixed palettes that the component consumes", () => {
  for (const mode of ["light", "dark"]) {
    const p = THEME_MODE_PREVIEWS[mode];
    for (const key of ["frame", "bg", "sidebar", "topbar", "cell"]) {
      assert.match(p[key], HEX6, `theme ${mode} preview ${key}`);
    }
  }
  assert.match(THEME_MODE_PREVIEWS.system.frame, HEX6);
  assert.equal(THEME_MODE_PREVIEWS.system.light, undefined);
  for (const name of Object.values(THEME_MODE_ART)) {
    assert.ok(VISUAL_OPTION_ART_NAMES.includes(name), `${name} rendered`);
  }
});

// --- 2. source contracts -------------------------------------------------------

test("the appearance card renders three mode cards and the OLED auxiliary switch", () => {
  const page = read("./src/views/settings/GeneralSettingsPage.vue");
  assert.match(page, /class="vo-card-row vo-card-row--theme" role="radiogroup" :aria-label="t\('settings\.ui\.theme_mode'\)"/);
  assert.match(
    page,
    /<VisualOptionCard\s*\n\s*v-for="opt in themeModeCards"[\s\S]*?:palette="opt\.palette"[\s\S]*?:selected="themeModeValue === opt\.value"[\s\S]*?@select="onThemeModeSelect\(opt\.value\)"/,
  );
  // OLED stays the SAME key / label, compact, under the row, with a hint.
  assert.match(page, /class="theme-oled-row"/);
  assert.match(page, /v-model="config\.DATA_UI_THEME_OLED" :label="t\('settings\.ui\.theme_oled'\)"/);
  assert.match(page, /t\('settings\.ui\.theme_oled_hint'\)/);
  // The mode cards come from the shared art table + fixed previews.
  assert.match(page, /import \{ DRAWER_SIDE_ART, FEED_GRID_DENSITY_ART, THEME_MODE_ART, UI_TEMPLATE_ART \} from "\.\.\/\.\.\/utils\/visualOptionArt"/);
  assert.match(page, /art: THEME_MODE_ART\[value\]/);
  assert.match(page, /palette: THEME_MODE_PREVIEWS\[value\]/);
  // The old mode select is gone.
  assert.doesNotMatch(page, /v-model="config\.DATA_UI_THEME_MODE"/);
});

test("the palette row leads with the custom card and eight preset cards", () => {
  const page = read("./src/views/settings/GeneralSettingsPage.vue");
  assert.match(page, /class="palette-card-row" role="radiogroup" :aria-label="t\('settings\.ui\.theme_preset'\)"/);
  const customAt = page.indexOf("palette-card palette-card--custom");
  const presetAt = page.indexOf('v-for="opt in themePresetCards"');
  assert.ok(customAt > 0 && presetAt > 0, "both cards exist");
  assert.ok(customAt < presetAt, "custom is the FIRST card of the row");
  assert.match(page, /@click="openCustomPaletteDialog"/, "clicking custom opens the dialog");
  assert.match(page, /v-if="themePresetValue === 'custom'" class="palette-card-swatches"/, "selected custom shows its swatches");
  assert.match(page, /class="palette-card-check"/, "round check badge on selection");
  assert.match(page, /:style="\{ background: opt\.preview\.background \}"/, "the mini UI paints resolved colours");
  assert.match(page, /:style="\{ background: opt\.preview\.primary \}"/);
  assert.match(page, /:style="\{ background: opt\.preview\.secondary \}"/);
  assert.match(page, /const themePresetCards = computed\(\(\) =>\s*\n\s*THEME_PRESETS\.map/, "one card per built-in preset");
  assert.match(page, /preview: getPresetPreviewColors\(value, resolvedThemeAppearance\.value\.variant\)/);
  // The previews resolve through the shared pure rules (private + system).
  assert.match(page, /resolveThemeAppearance\(settingsStore\.config \|\| \{\}, \{/);
  assert.match(page, /privateMode: dashboardStore\.privateMode === true/);
  assert.match(page, /systemDark: systemDark\.value/);
  assert.match(page, /window\.matchMedia\("\(prefers-color-scheme: dark\)"\)/, "the page listens to the system preference");
  assert.match(page, /onBeforeUnmount\(\(\) => \{/, "and removes the listener on unmount");
  assert.match(page, /import \{ computed, onBeforeUnmount, onMounted, ref, watch \} from "vue"/);
  // The old preset select and the permanent colour fields are gone.
  assert.doesNotMatch(page, /v-model="config\.DATA_UI_THEME_PRESET"/);
  assert.equal((page.match(/^\s*type="color"\s*$/gm) || []).length, 3, "only the dialog's three fields remain");
  assert.doesNotMatch(page, /custom_colors_current/);
  assert.doesNotMatch(page, /custom_colors_hint/);
});

test("the custom colour dialog edits a DRAFT with an explicit Apply commit", () => {
  const page = read("./src/views/settings/GeneralSettingsPage.vue");
  assert.match(page, /<v-dialog v-model="customPaletteDialog" max-width="440">/);
  assert.match(page, /t\('settings\.ui\.custom_palette_title'\)/);
  // ZING-36 review: the three fields bind the DRAFT, never the config.
  for (const slot of ["primary", "secondary", "accent"]) {
    assert.match(page, new RegExp(`v-model="customColorDraft\\.${slot}"`), `dialog binds the draft ${slot}`);
  }
  assert.doesNotMatch(page, /v-model="config\.DATA_UI_THEME_CUSTOM_/);
  assert.match(page, /@click="resetCustomPaletteColors"/);
  assert.match(page, /t\('settings\.ui\.custom_palette_reset'\)/);
  assert.match(page, /@click="customPaletteDialog = false"/);
  assert.match(page, /t\('settings\.ui\.custom_palette_cancel'\)/);
  assert.match(page, /@click="applyCustomPaletteColors"/);
  assert.match(page, /t\('settings\.ui\.custom_palette_apply'\)/);
  assert.match(page, /t\('settings\.ui\.custom_palette_draft_hint'\)/, "the draft semantics are stated in the dialog");
  // Reset touches ONLY the draft.
  const resetAt = page.indexOf("function resetCustomPaletteColors()");
  const resetBody = page.slice(resetAt, page.indexOf("\n    }", resetAt));
  assert.match(resetBody, /customColorDraft\.value = \{/);
  assert.doesNotMatch(resetBody, /settingsStore\.config/);
  // Apply is the single commit: normalize + three keys + preset + close.
  const applyAt = page.indexOf("function applyCustomPaletteColors()");
  const applyBody = page.slice(applyAt, page.indexOf("\n    }", applyAt));
  assert.match(applyBody, /normalizeHexColor\(customColorDraft\.value\.primary/);
  assert.match(applyBody, /DATA_UI_THEME_CUSTOM_SECONDARY = normalizeHexColor/);
  assert.match(applyBody, /DATA_UI_THEME_CUSTOM_ACCENT = normalizeHexColor/);
  assert.match(applyBody, /DATA_UI_THEME_PRESET = "custom"/);
  assert.match(applyBody, /customPaletteDialog\.value = false/);
  // Open seeds the draft from the SAVED trio.
  const openAt = page.indexOf("function openCustomPaletteDialog()");
  const openBody = page.slice(openAt, page.indexOf("\n    }", openAt));
  assert.match(openBody, /customColorDraft\.value = customDraftSeed\(\);/);
});

test("the draft dialog logic: open seeds, picking holds, reset holds, apply commits", async () => {
  const page = read("./src/views/settings/GeneralSettingsPage.vue");
  const start = page.indexOf("const CUSTOM_COLOR_FALLBACKS = {");
  const applyAt = page.indexOf("function applyCustomPaletteColors()");
  const src = page.slice(start, page.indexOf("\n    }", applyAt) + 6);
  const { normalizeHexColor, CUSTOM_THEME_DEFAULT_COLORS } = await import("./src/utils/themePalette.js");
  const config = {
    DATA_UI_THEME_CUSTOM_PRIMARY: "#112233",
    DATA_UI_THEME_CUSTOM_SECONDARY: "#445566",
    DATA_UI_THEME_CUSTOM_ACCENT: "#778899",
    DATA_UI_THEME_PRESET: "modern",
  };
  const dialog = { value: true };
  const ctx = {
    settingsStore: { config },
    normalizeHexColor,
    CUSTOM_THEME_DEFAULT_COLORS,
    ref: (v) => ({ value: v }),
    computed: (fn) => ({ get value() { return fn(); } }),
    customPaletteDialog: dialog,
    __exports: null,
  };
  runInNewContext(
    src + "\n;__exports = { openCustomPaletteDialog, resetCustomPaletteColors, applyCustomPaletteColors, customColorDraft };",
    ctx,
  );
  const { openCustomPaletteDialog, resetCustomPaletteColors, applyCustomPaletteColors, customColorDraft } = ctx.__exports;
  // Open seeds the draft from the saved trio; nothing else moves.
  openCustomPaletteDialog();
  assert.equal(customColorDraft.value.primary, "#112233");
  assert.equal(customColorDraft.value.secondary, "#445566");
  assert.equal(customColorDraft.value.accent, "#778899");
  assert.equal(config.DATA_UI_THEME_PRESET, "modern");
  // Picking / adjusting touches ONLY the draft.
  customColorDraft.value.primary = "#ff0000";
  assert.equal(config.DATA_UI_THEME_CUSTOM_PRIMARY, "#112233");
  assert.equal(config.DATA_UI_THEME_PRESET, "modern");
  // Reset restores the DRAFT defaults, still without touching the config.
  resetCustomPaletteColors();
  assert.equal(customColorDraft.value.primary, CUSTOM_THEME_DEFAULT_COLORS.primary);
  assert.equal(config.DATA_UI_THEME_CUSTOM_PRIMARY, "#112233");
  // Apply is the single commit: normalized trio + preset=custom + close.
  customColorDraft.value.primary = "#FF0000";
  customColorDraft.value.secondary = "#00ff00";
  customColorDraft.value.accent = "#0000FF";
  applyCustomPaletteColors();
  assert.equal(config.DATA_UI_THEME_CUSTOM_PRIMARY, "#ff0000");
  assert.equal(config.DATA_UI_THEME_CUSTOM_SECONDARY, "#00ff00");
  assert.equal(config.DATA_UI_THEME_CUSTOM_ACCENT, "#0000ff");
  assert.equal(config.DATA_UI_THEME_PRESET, "custom");
  assert.equal(dialog.value, false);
  // A second edit WHILE already on custom commits too.
  openCustomPaletteDialog();
  assert.equal(customColorDraft.value.primary, "#ff0000", "reopen seeds from the SAVED trio");
  customColorDraft.value.secondary = "#123456";
  applyCustomPaletteColors();
  assert.equal(config.DATA_UI_THEME_CUSTOM_SECONDARY, "#123456");
  assert.equal(config.DATA_UI_THEME_PRESET, "custom");
});

test("the shared primitives carry the mode schematics and the palette passthrough", () => {
  const card = read("./src/components/VisualOptionCard.vue");
  assert.match(card, /<VisualOptionArt :name="art" :palette="palette" \/>/);
  assert.match(card, /palette: \{ type: Object, default: null \}/);
  const art = read("./src/components/VisualOptionArt.vue");
  assert.match(art, /name === 'theme-light' \|\| name === 'theme-dark'/);
  assert.match(art, /name === 'theme-system'/);
  assert.match(art, /import \{ THEME_MODE_PREVIEWS \} from "\.\.\/utils\/themePalette"/);
  assert.match(art, /palette: \{ type: Object, default: null \}/);
  assert.match(art, /modeLight: THEME_MODE_PREVIEWS\.light/);
  assert.match(art, /modeDark: THEME_MODE_PREVIEWS\.dark/);
  for (const name of ["theme-light", "theme-dark", "theme-system"]) {
    assert.match(art, new RegExp(`"${name}": "0 0 96 64"`), `${name} has a viewBox`);
  }
  // Still camelCase viewBox bindings only (ZING-34 lesson 28).
  assert.doesNotMatch(art, /:view-box=/);
});

test("the shared CSS gives the new rows 8px geometry without hardcoded hues", () => {
  const css = read("./src/styles/app.css");
  // ZING-36: the theme row rides the compact flex primitive like every other
  // row; only its cards run wider (the mini-window preview needs the room).
  assert.match(css, /\.vo-card-row--theme \.vo-card--full \{\s*width: 148px;/);
  assert.doesNotMatch(css, /\.vo-card-row--theme \{\s*grid-template-columns/);
  assert.match(css, /\.vo-card-row--theme \.vo-card \{\s*min-height: 104px;/, "the 100-116px envelope");
  const block = css.slice(css.indexOf(".palette-card-row {"));
  assert.match(block, /\.palette-card \{[\s\S]*?border-radius: 8px/, "8px rectangle, never a pill");
  assert.doesNotMatch(block, /border-radius: 999px/);
  assert.match(block, /\.palette-card\.is-selected \{[\s\S]*?--v-theme-primary/);
  assert.match(block, /\.palette-card-check \{[\s\S]*?border-radius: 50%;[\s\S]*?--v-theme-primary/);
  // No hardcoded hue inside the primitive: preview colours arrive inline.
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(block, /rgba?\(\s*\d+\s*,/);
});

test("both locales carry the elegant preset names and the dialog keys", () => {
  for (const locale of ["zh", "en"]) {
    const dict = JSON.parse(read(`./src/i18n/${locale}.json`));
    for (const preset of THEME_PRESETS) {
      assert.ok(String(dict[`settings.ui.preset.${preset}`] || "").trim(), `${locale} carries ${preset}`);
    }
    for (const key of [
      "settings.ui.preset.custom",
      "settings.ui.custom_palette_title",
      "settings.ui.custom_palette_reset",
      "settings.ui.custom_palette_cancel",
      "settings.ui.custom_palette_apply",
      "settings.ui.custom_palette_draft_hint",
      "settings.ui.theme_oled_hint",
    ]) {
      assert.ok(String(dict[key] || "").trim(), `${locale} carries ${key}`);
    }
    const exact = locale === "zh"
      ? { "settings.ui.custom_palette_apply": "应用", "settings.ui.custom_palette_cancel": "取消" }
      : { "settings.ui.custom_palette_apply": "Apply", "settings.ui.custom_palette_cancel": "Cancel" };
    for (const [k, v] of Object.entries(exact)) {
      assert.equal(dict[k], v, `${locale} carries the exact ${k}`);
    }
    assert.ok(!dict["settings.ui.custom_colors_current"], `${locale} drops the dead swatch-row key`);
    assert.ok(!dict["settings.ui.custom_colors_hint"], `${locale} drops the dead hint key`);
  }
  const zh = JSON.parse(read("./src/i18n/zh.json"));
  assert.equal(zh["settings.ui.preset.lavender"], "紫气薰衣");
  assert.equal(zh["settings.ui.preset.rose"], "玫瑰流金");
  assert.equal(zh["settings.ui.preset.crimson"], "丹霞绯红");
  const en = JSON.parse(read("./src/i18n/en.json"));
  assert.equal(en["settings.ui.preset.modern"], "Default Blue");
});

test("the setup wizard keeps binding the localized themeOptions without regression", () => {
  const wizard = read("./src/components/SetupWizard.vue");
  assert.match(wizard, /:items="settings\.themeOptions"/);
  assert.match(wizard, /v-if="setupForm\.DATA_UI_THEME_PRESET === 'custom'"/);
  const store = read("./src/stores/settingsStore.js");
  assert.match(store, /const themeOptions = computed\(\(\) => \[/);
  assert.match(store, /THEME_PRESETS\.map\(\(value\) => \(\{ title: _t\(`settings\.ui\.preset\.\$\{value\}`\), value \}\)\)/);
  assert.match(store, /\{ title: _t\("settings\.ui\.preset\.custom"\), value: "custom" \}/);
  const manager = read("./src/composables/useThemeManager.js");
  assert.match(manager, /resolveThemeAppearance\(config, \{/, "the manager shares the page's resolver");
});

// --- 3. AB arbitration round (ZING-35 review) --------------------------------

test("the AB round fixes land: pv fallback, nested swatches, unified system frame, 96px grid", () => {
  const art = read("./src/components/VisualOptionArt.vue");
  // pv() strips the `theme-` prefix before the THEME_MODE_PREVIEWS lookup, so
  // the documented null-palette fallback paints instead of blanking.
  assert.match(art, /THEME_MODE_PREVIEWS\[String\(name \|\| ""\)\.replace\(\/\^theme-\/, ""\)\]/);
  // The system schematic is ONE unified window: an outer frame, a straight
  // centre seam and a SINGLE light sidebar -- not two patched rounded halves.
  const sysAt = art.indexOf("name === 'theme-system'");
  const sys = art.slice(sysAt, art.indexOf("</template>", sysAt));
  assert.ok(sysAt > 0, "the theme-system branch exists");
  assert.match(sys, /<rect x="4" y="6" width="88" height="52" rx="5" fill="none"/, "unified outer frame");
  assert.match(sys, /<line x1="48" y1="6" x2="48" y2="58"/, "straight centre seam");
  assert.equal((sys.match(/modeLight\.sidebar/g) || []).length, 1, "one sidebar, not two");
  assert.doesNotMatch(sys, /rx="6" :fill="modeLight\.bg"/, "no second rounded half-window");
  assert.doesNotMatch(sys, /<clipPath/, "no id-carrying clipPath");

  const page = read("./src/views/settings/GeneralSettingsPage.vue");
  // The swatches nest INSIDE the fixed-height custom preview (selecting custom
  // must not reflow the row) and key by index (two identical colours are
  // distinct slots, not duplicate Vue keys).
  const previewAt = page.indexOf("palette-card-preview palette-card-preview--custom");
  const swatchesAt = page.indexOf("palette-card-swatches");
  const titleAt = page.indexOf("palette-card-title", previewAt);
  assert.ok(previewAt > 0 && swatchesAt > previewAt && titleAt > swatchesAt, "preview > swatches > title order");
  assert.ok(page.indexOf("</span>", previewAt) > swatchesAt, "the swatches open before any closing tag -> nested");
  assert.match(page, /v-for="\(sw, idx\) in customSwatches" :key="idx"/);

  const css = read("./src/styles/app.css");
  assert.match(css, /\.palette-card-row \{[\s\S]*?minmax\(96px, 1fr\)/, "96px tracks: 9x1 desktop, 3x3 phone");
  assert.match(css, /\.palette-card-preview \{[\s\S]*?max-width: 92px/);
  assert.match(css, /\.palette-card--custom \.palette-card-preview--custom \{[\s\S]*?flex-direction: column/, "swatches stack under the icon");
});
