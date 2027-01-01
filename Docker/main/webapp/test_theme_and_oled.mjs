// Theme palette, OLED pure-black and custom-colour contracts (ZING-5).
//
// Three layers, mirroring how the bug shipped:
//   1. `utils/themePalette.js` is pure math -- its colour derivations are
//      tested directly (contrast floors, hue preservation, no truncation to
//      white, dark surface-variants that stay dark, true-black OLED themes).
//   2. `composables/useThemeManager.js` is driven through a fake Vuetify
//      theme + fake DOM so the whole preset x mode x OLED x private-mode
//      matrix runs without an app -- including the "edit a custom colour
//      while sitting on customDark/customDarkOled" live-update path.
//   3. Source contracts pin the CSS/selector fixes (dead `.v-theme--light`,
//      reader OLED rules, the double theme cycle, the settings-page ref
//      unwrap) so a later refactor cannot quietly reintroduce them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { nextTick, ref } from "vue";
import {
  adaptColorForDark,
  buildCustomThemes,
  buildInitialThemes,
  buildOledTheme,
  contrastRatio,
  hexToRgb,
  mixHex,
  normalizeHexColor,
  pickOnColor,
  relativeLuminance,
  rgbToHsl,
  THEME_PRESETS,
} from "./src/utils/themePalette.js";
import { useThemeManager } from "./src/composables/useThemeManager.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

// ZING-35: the eight built-in presets (five carried over + lavender / rose /
// crimson) plus custom -- nine registered theme families.
const PRESETS = [...THEME_PRESETS, "custom"];
const SEMANTIC_KEYS = ["primary", "secondary", "error", "info", "success", "warning"];
const REQUIRED_THEME_KEYS = [
  ...SEMANTIC_KEYS,
  "surface",
  "background",
  "surface-light",
  "surface-bright",
  "surface-variant",
  "on-primary",
  "on-secondary",
  "on-surface",
  "on-background",
  "on-surface-variant",
];

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

// --- 1. palette math ---------------------------------------------------------

test("normalizeHexColor cleans 3/6-digit hex of any case and falls back", () => {
  assert.equal(normalizeHexColor("#ABC", "#000000"), "#aabbcc");
  assert.equal(normalizeHexColor("2563EB", "#000000"), "#2563eb");
  assert.equal(normalizeHexColor("#2563eb", "#000000"), "#2563eb");
  assert.equal(normalizeHexColor("", "#2563eb"), "#2563eb");
  assert.equal(normalizeHexColor(null, "#2563eb"), "#2563eb");
  assert.equal(normalizeHexColor("nonsense", "#0ea5e9"), "#0ea5e9");
  assert.equal(normalizeHexColor("nonsense"), "#2563eb");
});

test("contrastRatio matches the WCAG reference values", () => {
  assert.ok(Math.abs(contrastRatio("#000000", "#ffffff") - 21) < 0.01);
  assert.ok(Math.abs(contrastRatio("#ffffff", "#ffffff") - 1) < 0.001);
  assert.ok(contrastRatio("#777777", "#ffffff") > 4.4);
  assert.ok(contrastRatio("#777777", "#ffffff") < 4.7);
});

test("pickOnColor takes the readable side of the pair", () => {
  assert.equal(pickOnColor("#000000"), "#ffffff");
  assert.equal(pickOnColor("#ffffff"), "#0f172a");
  for (const bg of ["#2563eb", "#f59e0b", "#166534", "#cbd5e1", "#6750a4"]) {
    const on = pickOnColor(bg);
    assert.equal(on, contrastRatio("#ffffff", bg) >= contrastRatio("#0f172a", bg) ? "#ffffff" : "#0f172a");
  }
});

test("mixHex blends toward b without truncating", () => {
  assert.equal(mixHex("#000000", "#ffffff", 0), "#000000");
  assert.equal(mixHex("#000000", "#ffffff", 1), "#ffffff");
  const tint = mixHex("#2563eb", "#ffffff", 0.5);
  assert.notEqual(tint, "#ffffff");
  assert.notEqual(tint, "#2563eb");
});

test("adaptColorForDark reaches 4.5:1 on dark surfaces and keeps the hue", () => {
  const surface = "#141218";
  for (const hex of ["#2563eb", "#6750a4", "#f59e0b", "#0ea5e9", "#166534", "#ea580c", "#e11d48", "#334155", "#0f766e"]) {
    const adapted = adaptColorForDark(hex, surface);
    assert.match(adapted, /^#[0-9a-f]{6}$/);
    assert.ok(
      contrastRatio(adapted, surface) >= 4.5,
      `${hex} -> ${adapted} only reaches ${contrastRatio(adapted, surface).toFixed(2)}:1`,
    );
    const hueBefore = rgbToHsl(hexToRgb(hex)).h;
    const hueAfter = rgbToHsl(hexToRgb(adapted)).h;
    let delta = Math.abs(hueBefore - hueAfter);
    if (delta > 180) delta = 360 - delta;
    assert.ok(delta < 12, `${hex} hue drifted ${hueBefore} -> ${hueAfter}`);
  }
});

test("adaptColorForDark does not over-brighten colours that already read", () => {
  // #fbbf24 already clears 4.5:1 on #141218; the old linear +72 lift would
  // have pushed it toward white. It must come back essentially untouched
  // (saturation cap aside) and well below near-white lightness.
  const adapted = adaptColorForDark("#fbbf24", "#141218");
  const before = rgbToHsl(hexToRgb("#fbbf24"));
  const after = rgbToHsl(hexToRgb(adapted));
  assert.ok(after.l < 80, `over-brightened to lightness ${after.l}`);
  assert.ok(Math.abs(before.l - after.l) < 6, `lightness moved ${before.l} -> ${after.l}`);
});

// --- 2. custom themes ----------------------------------------------------------

test("custom light keeps a tinted background instead of truncating to white", () => {
  for (const colors of [
    { primary: "#2563eb", secondary: "#0ea5e9", accent: "#f59e0b" },
    { primary: "#6750a4", secondary: "#006e9c", accent: "#7d5260" },
    { primary: "#166534", secondary: "#0f766e", accent: "#ea580c" },
  ]) {
    const { customLight } = buildCustomThemes(colors);
    const bg = customLight.colors.background;
    assert.notEqual(bg, "#ffffff", "shiftHex(primary, 235) used to truncate to pure white");
    assert.ok(relativeLuminance(bg) > 0.8, "the tint stays a light background");
    assert.equal(customLight.colors.surface, "#ffffff");
    assert.equal(customLight.dark, false);
  }
});

test("custom dark identity colours clear 4.5:1 on their own surface", () => {
  for (const colors of [
    { primary: "#2563eb", secondary: "#0ea5e9", accent: "#f59e0b" },
    { primary: "#6750a4", secondary: "#006e9c", accent: "#7d5260" },
    { primary: "#166534", secondary: "#0f766e", accent: "#ea580c" },
    { primary: "#e11d48", secondary: "#7c3aed", accent: "#0891b2" },
  ]) {
    const { customDark } = buildCustomThemes(colors);
    const surface = customDark.colors.surface;
    for (const key of ["primary", "secondary", "accent"]) {
      const ratio = contrastRatio(customDark.colors[key], surface);
      assert.ok(ratio >= 4.5, `${key} ${customDark.colors[key]} on ${surface} = ${ratio.toFixed(2)}:1`);
    }
    // Hue survives the dark adaptation.
    for (const key of ["primary", "secondary", "accent"]) {
      const before = rgbToHsl(hexToRgb(colors[key])).h;
      const after = rgbToHsl(hexToRgb(customDark.colors[key])).h;
      let delta = Math.abs(before - after);
      if (delta > 180) delta = 360 - delta;
      assert.ok(delta < 12, `${key} hue drifted ${before} -> ${after}`);
    }
  }
});

test("custom dark surfaces stay dark and customDark does not pre-bake OLED", () => {
  const { customDark } = buildCustomThemes({});
  assert.notEqual(customDark.colors.background, "#000000", "OLED black is buildOledTheme's job");
  assert.notEqual(customDark.colors.surface, "#000000");
  for (const key of ["surface-light", "surface-bright", "surface-variant"]) {
    assert.notEqual(customDark.colors[key].toLowerCase(), "#c8c8c8", `${key} fell back to the light grey`);
    assert.ok(relativeLuminance(customDark.colors[key]) < 0.25, `${key} is too bright for a dark theme`);
  }
});

test("custom on-* colours are the readable choice and info keeps its own hue", () => {
  const { customLight, customDark } = buildCustomThemes({});
  assert.equal(customLight.colors["on-primary"], pickOnColor(customLight.colors.primary));
  assert.equal(customLight.colors["on-secondary"], pickOnColor(customLight.colors.secondary));
  assert.equal(customLight.colors["on-accent"], pickOnColor(customLight.colors.accent));
  assert.equal(customDark.colors["on-primary"], pickOnColor(customDark.colors.primary));
  assert.equal(customLight.colors["on-surface"], "#0f172a");
  assert.equal(customDark.colors["on-surface"], "#f8fafc");
  // The old code did `info: accent`; info must stay an independent semantic.
  assert.notEqual(customLight.colors.info, customLight.colors.accent);
  assert.notEqual(customDark.colors.info, customDark.colors.accent);
});

// --- 3. the full registered theme set ------------------------------------------

test("every preset ships light/dark/OLED themes with complete colours and variables", () => {
  const themes = buildInitialThemes();
  assert.equal(Object.keys(themes).length, 27, "9 presets x light/dark/darkOled");
  for (const preset of PRESETS) {
    for (const suffix of ["Light", "Dark", "DarkOled"]) {
      const theme = themes[`${preset}${suffix}`];
      assert.ok(theme, `${preset}${suffix} is missing`);
      for (const key of REQUIRED_THEME_KEYS) {
        assert.ok(theme.colors[key], `${preset}${suffix} is missing color ${key}`);
      }
      assert.ok(theme.variables, `${preset}${suffix} is missing variables`);
      assert.ok(theme.variables["elevation-overlay-color"], `${preset}${suffix} missing elevation overlay`);
      assert.ok(theme.variables["border-color"], `${preset}${suffix} missing border color`);
    }
  }
});

test("dark themes never inherit the light-grey #c8c8c8 surface-variant", () => {
  const themes = buildInitialThemes();
  for (const [name, theme] of Object.entries(themes)) {
    if (!theme.dark) continue;
    assert.notEqual(theme.colors["surface-variant"].toLowerCase(), "#c8c8c8", name);
    assert.ok(
      relativeLuminance(theme.colors["surface-variant"]) < 0.25,
      `${name} surface-variant ${theme.colors["surface-variant"]} is too bright`,
    );
  }
});

test("OLED themes are true black with the elevation fog switched off", () => {
  const themes = buildInitialThemes();
  for (const [name, theme] of Object.entries(themes)) {
    if (!name.endsWith("Oled")) continue;
    assert.equal(theme.dark, true, name);
    assert.equal(theme.colors.background, "#000000", name);
    assert.equal(theme.colors.surface, "#000000", name);
    assert.equal(theme.variables["elevation-overlay-color"], "#000000", name);
    assert.equal(theme.variables["elevation-overlay-opacity-step"], "0%", name);
    assert.equal(theme.variables["border-color"], "#ffffff", name);
    assert.equal(theme.variables["border-opacity"], 0.14, name);
  }
});

test("every dark theme's identity colours clear 4.5:1 on their own surface", () => {
  const themes = buildInitialThemes();
  for (const preset of PRESETS) {
    const dark = themes[`${preset}Dark`];
    assert.ok(dark, `${preset}Dark exists`);
    for (const key of ["primary", "secondary"]) {
      const ratio = contrastRatio(dark.colors[key], dark.colors.surface);
      assert.ok(
        ratio >= 4.5,
        `${preset}Dark ${key} ${dark.colors[key]} on ${dark.colors.surface} = ${ratio.toFixed(2)}:1`,
      );
    }
    // The readable foregrounds follow from the identity colours.
    for (const key of ["primary", "secondary"]) {
      assert.equal(dark.colors[`on-${key}`], pickOnColor(dark.colors[key]), `${preset}Dark on-${key}`);
    }
  }
  // The five ORIGINAL palettes keep their shipped values (backward compat).
  const carried = {
    modern: ["#2563eb", "#0ea5e9"],
    ocean: ["#0f766e", "#0891b2"],
    sunset: ["#ea580c", "#e11d48"],
    forest: ["#166534", "#0f766e"],
    slate: ["#334155", "#475569"],
  };
  for (const [preset, [primary, secondary]] of Object.entries(carried)) {
    assert.equal(themes[`${preset}Light`].colors.primary, primary, `${preset} light primary`);
    assert.equal(themes[`${preset}Light`].colors.secondary, secondary, `${preset} light secondary`);
  }
});

test("buildOledTheme keeps the base dark theme's identity colours", () => {
  const themes = buildInitialThemes();
  for (const preset of PRESETS) {
    const dark = themes[`${preset}Dark`];
    const oled = themes[`${preset}DarkOled`];
    for (const key of [...SEMANTIC_KEYS, "on-primary", "on-secondary", "on-surface-variant"]) {
      if (key === "on-surface-variant") continue; // OLED pins its own readable set
      assert.equal(oled.colors[key], dark.colors[key], `${preset} ${key}`);
    }
  }
  const adHoc = buildOledTheme(buildCustomThemes({ primary: "#dc2626" }).customDark);
  assert.equal(adHoc.colors.background, "#000000");
  assert.equal(adHoc.colors.surface, "#000000");
});

// --- 4. useThemeManager ---------------------------------------------------------

function createFakeTheme() {
  return {
    themes: { value: buildInitialThemes() },
    global: { name: { value: "" } },
    change(name) {
      this.global.name.value = name;
      return Promise.resolve();
    },
  };
}

function createFakeDom() {
  const classes = new Set();
  const root = {
    classList: {
      toggle(name, on) {
        if (on) classes.add(name);
        else classes.delete(name);
        return !!on;
      },
      contains(name) {
        return classes.has(name);
      },
    },
    dataset: {},
  };
  return { documentElement: root, _classes: classes };
}

function createManager(configValue, privateModeValue = false, opts = {}) {
  const dom = createFakeDom();
  globalThis.document = dom;
  const media = {
    matches: !!opts.systemDark,
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.window = { matchMedia: () => media };
  const theme = createFakeTheme();
  const configRef = ref(configValue);
  const privateModeRef = ref(privateModeValue);
  const manager = useThemeManager(configRef, privateModeRef, theme);
  return { manager, theme, dom, configRef, privateModeRef };
}

test("the manager resolves every preset x mode x OLED x private-mode combination", () => {
  for (const preset of PRESETS) {
    for (const mode of ["light", "dark", "system"]) {
      for (const oled of [false, true]) {
        for (const systemDark of [false, true]) {
          for (const privateMode of [false, true]) {
            const label = `${preset}/${mode}/oled=${oled}/sysDark=${systemDark}/private=${privateMode}`;
            const { manager, theme, dom } = createManager(
              {
                DATA_UI_THEME_MODE: mode,
                DATA_UI_THEME_PRESET: preset,
                DATA_UI_THEME_OLED: String(oled),
                DATA_UI_THEME_CUSTOM_PRIMARY: "#2563eb",
                DATA_UI_THEME_CUSTOM_SECONDARY: "#0ea5e9",
                DATA_UI_THEME_CUSTOM_ACCENT: "#f59e0b",
              },
              privateMode,
              { systemDark },
            );
            manager.applyTheme();

            const dark = privateMode || mode === "dark" || (mode === "system" && systemDark);
            const useOled = dark && oled;
            const base = `${preset}${dark ? "Dark" : "Light"}`;
            const expected = useOled ? `${base}Oled` : base;
            assert.equal(theme.global.name.value, expected, label);
            assert.equal(dom._classes.has("zgl-theme-dark"), dark, label);
            assert.equal(dom._classes.has("zgl-theme-light"), !dark, label);
            assert.equal(dom._classes.has("zgl-theme-oled"), useOled, label);
            assert.equal(dom.documentElement.dataset.themeMode, dark ? "dark" : "light", label);
            assert.equal(dom.documentElement.dataset.themePreset, preset, label);
            assert.equal(dom.documentElement.dataset.themeOled, useOled ? "1" : "0", label);
            assert.equal(dom.documentElement.dataset.themeName, expected, label);
          }
        }
      }
    }
  }
});

test("an unknown preset falls back to the modern theme", () => {
  const { manager, theme } = createManager({
    DATA_UI_THEME_MODE: "dark",
    DATA_UI_THEME_PRESET: "nonexistent",
    DATA_UI_THEME_OLED: "false",
  });
  manager.applyTheme();
  assert.equal(theme.global.name.value, "modernDark");
});

test("private mode forces the dark runtime theme without touching the saved setting", () => {
  const config = { DATA_UI_THEME_MODE: "light", DATA_UI_THEME_PRESET: "modern", DATA_UI_THEME_OLED: "false" };
  const { manager, theme, privateModeRef } = createManager(config, false);
  manager.applyTheme();
  assert.equal(theme.global.name.value, "modernLight");

  privateModeRef.value = true;
  manager.applyTheme();
  assert.equal(theme.global.name.value, "modernDark");
  assert.equal(config.DATA_UI_THEME_MODE, "light", "the saved preference survives private mode");

  privateModeRef.value = false;
  manager.applyTheme();
  assert.equal(theme.global.name.value, "modernLight");
});

test("editing custom colours updates the active custom theme in place", () => {
  const { manager, theme, dom, configRef } = createManager({
    DATA_UI_THEME_MODE: "dark",
    DATA_UI_THEME_PRESET: "custom",
    DATA_UI_THEME_OLED: "false",
    DATA_UI_THEME_CUSTOM_PRIMARY: "#2563eb",
    DATA_UI_THEME_CUSTOM_SECONDARY: "#0ea5e9",
    DATA_UI_THEME_CUSTOM_ACCENT: "#f59e0b",
  });
  manager.applyTheme();
  assert.equal(theme.global.name.value, "customDark");
  const before = theme.themes.value.customDark;

  // While sitting on customDark, a colour edit must produce a *fresh* theme
  // object -- Vuetify 4's stylesheet pipeline is reactive on identity, so an
  // in-place mutation would leave the rendered style stale.
  configRef.value.DATA_UI_THEME_CUSTOM_PRIMARY = "#dc2626";
  manager.applyTheme();
  const after = theme.themes.value.customDark;
  assert.notEqual(after, before, "a fresh object must be assigned");
  assert.equal(theme.global.name.value, "customDark", "still the custom dark theme");
  assert.notEqual(after.colors.primary, before.colors.primary);
  assert.ok(contrastRatio(after.colors.primary, after.colors.surface) >= 4.5);

  // The OLED variant stays in step and is true black.
  configRef.value.DATA_UI_THEME_OLED = "true";
  manager.applyTheme();
  assert.equal(theme.global.name.value, "customDarkOled");
  assert.equal(theme.themes.value.customDarkOled.colors.background, "#000000");
  assert.equal(theme.themes.value.customDarkOled.colors.primary, after.colors.primary);
  assert.equal(dom._classes.has("zgl-theme-oled"), true);

  // Light mode picks up the same edited colours.
  configRef.value.DATA_UI_THEME_MODE = "light";
  configRef.value.DATA_UI_THEME_OLED = "false";
  manager.applyTheme();
  assert.equal(theme.global.name.value, "customLight");
  assert.equal(theme.themes.value.customLight.colors.primary, "#dc2626");
  assert.equal(dom._classes.has("zgl-theme-light"), true);
  assert.equal(dom._classes.has("zgl-theme-oled"), false);
});

test("initTheme re-applies through the watcher on every config change", async () => {
  const { manager, theme, configRef } = createManager({
    DATA_UI_THEME_MODE: "light",
    DATA_UI_THEME_PRESET: "slate",
    DATA_UI_THEME_OLED: "false",
  });
  manager.initTheme();
  assert.equal(theme.global.name.value, "slateLight", "immediate application on init");

  configRef.value.DATA_UI_THEME_PRESET = "forest";
  await nextTick();
  assert.equal(theme.global.name.value, "forestLight");

  configRef.value.DATA_UI_THEME_MODE = "dark";
  await nextTick();
  assert.equal(theme.global.name.value, "forestDark");

  configRef.value.DATA_UI_THEME_OLED = "true";
  await nextTick();
  assert.equal(theme.global.name.value, "forestDarkOled");

  manager.stopTheme();
  configRef.value.DATA_UI_THEME_PRESET = "ocean";
  await nextTick();
  assert.equal(theme.global.name.value, "forestDarkOled", "stopped watcher no longer reacts");
});

// --- 5. source contracts ---------------------------------------------------------

test("no dead .v-theme--light selectors remain anywhere in src", () => {
  const srcDir = fileURLToPath(new URL("./src", import.meta.url));
  const offenders = [];
  for (const file of walkFiles(srcDir)) {
    if (!/\.(vue|css|js)$/.test(file)) continue;
    if (readFileSync(file, "utf8").includes("v-theme--light")) offenders.push(file);
  }
  assert.deepEqual(offenders, [], "registered theme names never produce .v-theme--light");
});

test("the reader goes pure black under html.zgl-theme-oled", () => {
  // Vue's scoped-CSS compiler replaces `:global(A) B` with just `A`, so the
  // whole descendant selector must live inside the parens -- the regexes pin
  // that shape, not just the rule's presence.
  const reader = read("./src/views/ReaderPage.vue");
  assert.match(reader, /:global\(html\.zgl-theme-oled \.reader-root\)\s*\{[^}]*background:\s*#000000/);
  assert.match(reader, /:global\(html\.zgl-theme-oled \.reader-load-card\)\s*\{[^}]*background:\s*rgba\(0, 0, 0, 0\.92\)/);

  const wheel = read("./src/components/reader/ReaderNavWheel.vue");
  assert.match(wheel, /:global\(html\.zgl-theme-oled \.wheel-bottom\)\s*\{[^}]*rgba\(0, 0, 0/);
  assert.match(wheel, /:global\(html\.zgl-theme-oled \.mask-left\)\s*\{[^}]*rgba\(0, 0, 0/);
  assert.match(wheel, /:global\(html\.zgl-theme-oled \.mask-right\)\s*\{[^}]*rgba\(0, 0, 0/);
  assert.match(wheel, /:global\(html\.zgl-theme-oled \.wheel-thumb-placeholder\)\s*\{[^}]*background:\s*#000000/);
  assert.match(wheel, /:global\(html\.zgl-theme-oled \.wheel-item\)\s*\{[^}]*background:\s*#000000/);
  assert.match(wheel, /:global\(html\.zgl-theme-oled \.wheel-label\)\s*\{[^}]*background:\s*rgba\(0, 0, 0/);

  const topBar = read("./src/components/reader/ReaderTopBar.vue");
  assert.match(topBar, /:global\(html\.zgl-theme-oled \.reader-topbar\)\s*\{[^}]*rgba\(0, 0, 0/);

  const endPanel = read("./src/components/reader/ReaderEndPanel.vue");
  assert.match(endPanel, /:global\(html\.zgl-theme-oled \.reader-end-hint\)\s*\{[^}]*background:\s*rgba\(0, 0, 0/);
  assert.match(endPanel, /:global\(html\.zgl-theme-oled \.reader-end-rec-cover-wrap\)\s*\{[^}]*background:\s*#000000/);

  const longPress = read("./src/components/reader/ReaderLongPressSearch.vue");
  assert.match(longPress, /:global\(html\.zgl-theme-oled \.longpress-overlay\)\s*\{[^}]*background:\s*rgba\(0, 0, 0, 0\.84\)/);

  const css = read("./src/styles/app.css");
  assert.match(css, /html\.zgl-theme-oled #app:not\(\.zgl-private-mode\) \.v-main\s*\{\s*background:\s*#000000/);
  assert.match(css, /html\.zgl-theme-oled \.reader-quick-settings-menu\s*\{\s*background-color:\s*#000000/);
});

test("light-mode selectors key off html.zgl-theme-light", () => {
  const css = read("./src/styles/app.css");
  assert.match(css, /html\.zgl-theme-light \.auth-gate-wrap\s*\{/);
  assert.match(css, /html\.zgl-theme-light \.auth-gate-card\s*\{/);
  const preview = read("./src/components/dashboard/PreviewCard.vue");
  assert.match(preview, /:global\(html\.zgl-theme-light \.preview-thumb-item/);
  const wizard = read("./src/components/SetupWizard.vue");
  assert.match(wizard, /:global\(html\.zgl-theme-light \.setup-wizard-wrap/);
  assert.match(wizard, /:global\(html\.zgl-theme-light \.setup-welcome-foreground/);
  assert.match(wizard, /:global\(html\.zgl-theme-light \.first-run-guide-card/);
});

test("the top bar cycles the theme mode exactly once per click", () => {
  const topBar = read("./src/layouts/AppTopBar.vue");
  const handlerAt = topBar.indexOf("const handleCycleTheme");
  assert.ok(handlerAt > 0);
  const body = topBar.slice(handlerAt, topBar.indexOf("\n};", handlerAt));
  assert.match(body, /emit\("cycle-theme"\)/, "the emit is the single advance");
  assert.doesNotMatch(body, /DATA_UI_THEME_MODE\s*=/, "the button must not advance the setting itself");
  const layout = read("./src/stores/layoutStore.js");
  assert.match(layout, /function cycleThemeMode\(\)/);
});

test("the general settings page keeps live store references and auto-switches to custom", () => {
  const page = read("./src/views/settings/GeneralSettingsPage.vue");
  assert.match(page, /import \{ storeToRefs \} from "pinia"/);
  assert.match(page, /\.\.\.storeToRefs\(settingsStore\)/, "live refs must win over the unwrapped spread");
  assert.match(page, /applyCustomPaletteColors/, "Apply is the single commit path");
  assert.match(page, /v-model="customColorDraft\.primary"/, "the dialog edits a draft");
  assert.match(page, /DATA_UI_THEME_PRESET\s*=\s*"custom"/, "applying commits the custom preset");
  assert.match(page, /normalizeHexColor/, "swatch values are normalised before they reach the theme");
});

test("the setup wizard carries the custom colours end to end", () => {
  const wizard = read("./src/components/SetupWizard.vue");
  for (const key of ["DATA_UI_THEME_CUSTOM_PRIMARY", "DATA_UI_THEME_CUSTOM_SECONDARY", "DATA_UI_THEME_CUSTOM_ACCENT"]) {
    assert.ok(wizard.includes(key), `setupForm must include ${key}`);
  }
  const syncAt = wizard.indexOf("function syncUiPreview()");
  const syncBody = wizard.slice(syncAt, wizard.indexOf("\n}", syncAt));
  for (const key of ["DATA_UI_THEME_CUSTOM_PRIMARY", "DATA_UI_THEME_CUSTOM_SECONDARY", "DATA_UI_THEME_CUSTOM_ACCENT"]) {
    assert.ok(syncBody.includes(key), `syncUiPreview must write ${key} back`);
  }
  assert.match(wizard, /v-if="setupForm\.DATA_UI_THEME_PRESET === 'custom'"/, "pickers appear only for the Custom preset");
});

test("the settings store normalises custom colours on load", () => {
  const store = read("./src/stores/settingsStore.js");
  assert.match(store, /normalizeHexColor\(config\.value\.DATA_UI_THEME_CUSTOM_PRIMARY/);
  assert.match(store, /normalizeHexColor\(config\.value\.DATA_UI_THEME_CUSTOM_SECONDARY/);
  assert.match(store, /normalizeHexColor\(config\.value\.DATA_UI_THEME_CUSTOM_ACCENT/);
});

test("main.js registers the full palette and the theme manager rebuilds custom themes", () => {
  const main = read("./src/main.js");
  assert.match(main, /buildInitialThemes\(\)/);
  const manager = read("./src/composables/useThemeManager.js");
  assert.match(manager, /buildCustomThemes/);
  assert.match(manager, /themes\.customDarkOled = buildOledTheme/);
  assert.match(manager, /theme\.change\(targetName\)/, "Vuetify 4's non-deprecated switch API");
  assert.match(manager, /classList\.toggle\("zgl-theme-oled"/);
});
test("the preview pane stays pure black under html.zgl-theme-oled", () => {
  // ZING-17: the pane's surfaces are truly opaque #000000, so the first
  // frame shows no 2% seam of the layer underneath. The whole descendant
  // selector lives inside :global(...) (the scoped compiler drops everything
  // outside the parens).
  const dash = read("./src/views/DashboardScopePage.vue");
  assert.match(dash, /:global\(html\.zgl-theme-oled \.mobile-preview-fullscreen\)\s*\{[^}]*background:\s*#000000/);
  assert.match(dash, /:global\(html\.zgl-theme-oled \.mobile-preview-fullscreen\.tablet-preview-drawer\)\s*\{[^}]*background:\s*#000000/);
  assert.match(dash, /:global\(html\.zgl-theme-oled \.mobile-preview-fullscreen \.mobile-preview-toolbar\)\s*\{[^}]*background:\s*#000000/);
  assert.match(dash, /:global\(html\.zgl-theme-oled \.mobile-preview-fullscreen \.mobile-preview-body\)\s*\{[^}]*background:\s*#000000/);
});
