// Theme palette math: pure functions, no Vue/DOM dependency, so the contract
// tests can exercise every colour derivation without mounting an app.
//
// Why this module exists (ZING-5): the theme system previously derived dark
// colours with `shiftHex(primary, 72)` -- a linear RGB lift that wrecks hue
// and saturation, cannot guarantee a WCAG contrast floor, and truncated the
// light background to pure white for almost every input. The registered
// themes also omitted Vuetify 4's semantic colours (`surface-variant`,
// `surface-light`, `surface-bright`, `on-*`, `variables`), so Vuetify 4's
// `computedThemes` merged the *default* light/dark themes underneath them and
// dark mode fell back to the light-grey `#c8c8c8` surface-variant with a
// white elevation overlay ("fog" over cards, dialogs and menus).
//
// Everything a theme needs is now defined here explicitly: complete colour
// sets, contrast-derived `on-*` foregrounds, dark variants that keep their
// hue while reaching 4.5:1 on the dark surface, and true-black OLED themes
// with the elevation overlay switched off.

import { asBool } from "./helpers.js";

const HEX3_RE = /^#?([0-9a-fA-F]{3})$/;
const HEX6_RE = /^#?([0-9a-fA-F]{6})$/;
const FALLBACK_HEX = "#2563eb";

function toHex6(input) {
  const s = String(input ?? "").trim();
  let m = HEX6_RE.exec(s);
  if (m) return `#${m[1].toLowerCase()}`;
  m = HEX3_RE.exec(s);
  if (m) {
    const [a, b, c] = m[1];
    return `#${a}${a}${b}${b}${c}${c}`.toLowerCase();
  }
  return null;
}

/** Clean any 3/6-digit hex (with or without `#`, any case) to `#rrggbb`. */
export function normalizeHexColor(value, fallback = FALLBACK_HEX) {
  return toHex6(value) || toHex6(fallback) || FALLBACK_HEX;
}

export function hexToRgb(hex) {
  const clean = toHex6(hex) || FALLBACK_HEX;
  const num = Number.parseInt(clean.slice(1), 16);
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

export function rgbToHex(r, g, b) {
  const clamp = (x) => Math.max(0, Math.min(255, Math.round(x)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

/** HSL with h in degrees (0..360) and s/l in percent (0..100). */
export function rgbToHsl({ r, g, b }) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return { h, s: s * 100, l: l * 100 };
}

export function hslToRgb({ h, s, l }) {
  const sn = s / 100;
  const ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let rgb = [0, 0, 0];
  if (hp < 1) rgb = [c, x, 0];
  else if (hp < 2) rgb = [x, c, 0];
  else if (hp < 3) rgb = [0, c, x];
  else if (hp < 4) rgb = [0, x, c];
  else if (hp < 5) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  const m = ln - c / 2;
  return {
    r: (rgb[0] + m) * 255,
    g: (rgb[1] + m) * 255,
    b: (rgb[2] + m) * 255,
  };
}

/** Mix two hex colours; `weight` is the share of `bHex` (0..1). */
export function mixHex(aHex, bHex, weight) {
  const a = hexToRgb(aHex);
  const b = hexToRgb(bHex);
  const w = Math.max(0, Math.min(1, Number(weight) || 0));
  return rgbToHex(a.r + (b.r - a.r) * w, a.g + (b.g - a.g) * w, a.b + (b.b - a.b) * w);
}

/** WCAG relative luminance (0..1). */
export function relativeLuminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  const channel = (c) => {
    const x = c / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 2.x contrast ratio between two colours (1..21). */
export function contrastRatio(hexA, hexB) {
  const la = relativeLuminance(hexA);
  const lb = relativeLuminance(hexB);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** The readable foreground (`#ffffff` vs `#0f172a`) for a given background. */
export function pickOnColor(bgHex) {
  return contrastRatio("#ffffff", bgHex) >= contrastRatio("#0f172a", bgHex) ? "#ffffff" : "#0f172a";
}

/**
 * Make a colour usable on a dark surface: keep its hue, converge extreme
 * saturation (neon on dark reads as glare), then raise lightness -- only as
 * much as needed -- until the WCAG contrast floor is met. Colours that
 * already read well come back essentially untouched, which is what stops the
 * old "linear lift every colour by +72" from over-brightening them into
 * washed-out pastels.
 */
export function adaptColorForDark(hex, surfaceHex = "#141218", minContrast = 4.5) {
  const surface = normalizeHexColor(surfaceHex, "#141218");
  const base = normalizeHexColor(hex, FALLBACK_HEX);
  const hsl = rgbToHsl(hexToRgb(base));
  let s = hsl.s;
  if (s > 88) s = 88; // cap neon saturation before any lightness work
  let l = hsl.l;
  const render = (lightness) => {
    const rgb = hslToRgb({ h: hsl.h, s, l: lightness });
    return rgbToHex(rgb.r, rgb.g, rgb.b);
  };
  let out = render(l);
  if (contrastRatio(out, surface) >= minContrast) return out;
  for (let i = 0; i < 40 && l < 96; i += 1) {
    l = Math.min(96, l + 3);
    out = render(l);
    if (contrastRatio(out, surface) >= minContrast) return out;
  }
  return out;
}

// --- semantic colours ------------------------------------------------------
// Kept in step with Vuetify 4's own defaults (light) and the Material dark
// palette (dark), so semantic chips, alerts and banners look the same as
// before -- the point of ZING-5 was to *define* them, not to re-colour them.

export const LIGHT_SEMANTIC_COLORS = Object.freeze({
  error: "#b00020",
  info: "#2196f3",
  success: "#4caf50",
  warning: "#fb8c00",
});

export const DARK_SEMANTIC_COLORS = Object.freeze({
  error: "#cf6679",
  info: "#64b5f6",
  success: "#81c784",
  warning: "#ffb74d",
});

// --- variables ---------------------------------------------------------------
// Full sets so a registered theme never inherits Vuetify's default light or
// dark `variables` by accident. The OLED overrides below are what remove the
// white elevation fog (and its grey haze) from pure-black themes.

export const LIGHT_THEME_VARIABLES = Object.freeze({
  "border-color": "#0f172a",
  "border-opacity": 0.12,
  "shadow-color": "#0f172a",
  "high-emphasis-opacity": 0.87,
  "medium-emphasis-opacity": 0.6,
  "disabled-opacity": 0.38,
  "idle-opacity": 0.04,
  "hover-opacity": 0.04,
  "focus-opacity": 0.12,
  "selected-opacity": 0.08,
  "activated-opacity": 0.12,
  "pressed-opacity": 0.12,
  "dragged-opacity": 0.08,
  "theme-kbd": "#e2e8f0",
  "theme-on-kbd": "#0f172a",
  "theme-code": "#f1f5f9",
  "theme-on-code": "#0f172a",
  "theme-on-dark": "#ffffff",
  "theme-on-light": "#0f172a",
  "elevation-overlay-color": "#0f172a",
  "elevation-overlay-opacity-step": "2%",
  "highlight-opacity": "8%",
});

export const DARK_THEME_VARIABLES = Object.freeze({
  "border-color": "#ffffff",
  "border-opacity": 0.14,
  "shadow-color": "#000000",
  "high-emphasis-opacity": 1,
  "medium-emphasis-opacity": 0.7,
  "disabled-opacity": 0.5,
  "idle-opacity": 0.1,
  "hover-opacity": 0.04,
  "focus-opacity": 0.12,
  "selected-opacity": 0.08,
  "activated-opacity": 0.12,
  "pressed-opacity": 0.16,
  "dragged-opacity": 0.08,
  "theme-kbd": "#334155",
  "theme-on-kbd": "#f8fafc",
  "theme-code": "#1e293b",
  "theme-on-code": "#e2e8f0",
  "theme-on-dark": "#ffffff",
  "theme-on-light": "#0f172a",
  "elevation-overlay-color": "#ffffff",
  "elevation-overlay-opacity-step": "2%",
  "highlight-opacity": "20%",
});

export const OLED_SURFACE_COLORS = Object.freeze({
  background: "#000000",
  surface: "#000000",
  "surface-light": "#0a0a0a",
  "surface-bright": "#121212",
  "surface-variant": "#0f0f0f",
  "on-surface": "#f8fafc",
  "on-background": "#f8fafc",
  "on-surface-variant": "#cbd5e1",
});

export const OLED_THEME_VARIABLE_OVERRIDES = Object.freeze({
  "elevation-overlay-color": "#000000",
  "elevation-overlay-opacity-step": "0%",
  "border-color": "#ffffff",
  "border-opacity": 0.14,
});

// --- preset palettes ----------------------------------------------------------
// The five original presets' primary / secondary / surface / background carry
// over UNCHANGED from the themes the app shipped before ZING-5; everything
// else is added here. ZING-35 appends three high-recognition presets
// (lavender / rose / crimson) to the same registry -- the display order below
// is the order the settings cards and the setup wizard render them in.

export const THEME_PRESETS = Object.freeze([
  "modern",
  "ocean",
  "forest",
  "sunset",
  "slate",
  "lavender",
  "rose",
  "crimson",
]);

const PRESET_PALETTE = Object.freeze({
  modern: {
    light: { primary: "#2563eb", secondary: "#0ea5e9", surface: "#ffffff", background: "#f4f7ff" },
    dark: { primary: "#60a5fa", secondary: "#22d3ee", surface: "#0f172a", background: "#020617" },
  },
  ocean: {
    light: { primary: "#0f766e", secondary: "#0891b2", surface: "#f8fffe", background: "#eefcfb" },
    dark: { primary: "#14b8a6", secondary: "#22d3ee", surface: "#082f49", background: "#00131f" },
  },
  sunset: {
    light: { primary: "#ea580c", secondary: "#e11d48", surface: "#fff9f7", background: "#fff3ed" },
    dark: { primary: "#fb923c", secondary: "#fb7185", surface: "#431407", background: "#1c0b05" },
  },
  forest: {
    light: { primary: "#166534", secondary: "#0f766e", surface: "#f6fff8", background: "#ecfdf3" },
    dark: { primary: "#4ade80", secondary: "#2dd4bf", surface: "#0b1f16", background: "#05140d" },
  },
  slate: {
    light: { primary: "#334155", secondary: "#475569", surface: "#ffffff", background: "#f1f5f9" },
    dark: { primary: "#cbd5e1", secondary: "#94a3b8", surface: "#111827", background: "#020617" },
  },
  // ZING-35: three new presets. The dark identity colours are hand-picked to
  // clear 4.5:1 on their own dark surface (verified by the contract test),
  // and the OLED variants inherit them through buildOledTheme.
  lavender: {
    light: { primary: "#7c3aed", secondary: "#a855f7", surface: "#fcfaff", background: "#f5f1fc" },
    dark: { primary: "#c4b5fd", secondary: "#d8b4fe", surface: "#201a2e", background: "#0e0b16" },
  },
  rose: {
    light: { primary: "#be185d", secondary: "#d97706", surface: "#fffafc", background: "#fdf2f7" },
    dark: { primary: "#f9a8d4", secondary: "#fcd34d", surface: "#2e1622", background: "#170a11" },
  },
  crimson: {
    light: { primary: "#dc2626", secondary: "#0d9488", surface: "#fffafa", background: "#fdf3f3" },
    dark: { primary: "#fca5a5", secondary: "#5eead4", surface: "#2b1416", background: "#160809" },
  },
});

function semanticOnColors(semantics) {
  const out = {};
  for (const [key, value] of Object.entries(semantics)) {
    out[`on-${key}`] = pickOnColor(value);
  }
  return out;
}

function buildLightTheme(def) {
  return {
    dark: false,
    colors: {
      primary: def.primary,
      secondary: def.secondary,
      background: def.background,
      surface: def.surface,
      "surface-bright": "#ffffff",
      "surface-light": mixHex(def.surface, "#64748b", 0.09),
      "surface-variant": mixHex(def.surface, "#64748b", 0.16),
      ...LIGHT_SEMANTIC_COLORS,
      "on-primary": pickOnColor(def.primary),
      "on-secondary": pickOnColor(def.secondary),
      "on-surface": "#0f172a",
      "on-background": "#0f172a",
      "on-surface-variant": "#334155",
      ...semanticOnColors(LIGHT_SEMANTIC_COLORS),
    },
    variables: { ...LIGHT_THEME_VARIABLES },
  };
}

function buildDarkTheme(def) {
  return {
    dark: true,
    colors: {
      primary: def.primary,
      secondary: def.secondary,
      background: def.background,
      surface: def.surface,
      // Derived from the preset's own surface so the dark family keeps its
      // hue; every stop stays dark, which is what excludes the default dark
      // theme's light-grey `#c8c8c8` surface-variant.
      "surface-light": mixHex(def.surface, "#ffffff", 0.1),
      "surface-bright": mixHex(def.surface, "#ffffff", 0.18),
      "surface-variant": mixHex(def.surface, "#ffffff", 0.14),
      ...DARK_SEMANTIC_COLORS,
      "on-primary": pickOnColor(def.primary),
      "on-secondary": pickOnColor(def.secondary),
      "on-surface": "#f8fafc",
      "on-background": "#f8fafc",
      "on-surface-variant": "#cbd5e1",
      ...semanticOnColors(DARK_SEMANTIC_COLORS),
    },
    variables: { ...DARK_THEME_VARIABLES },
  };
}

/**
 * OLED variant of a dark theme: identity colours (primary/secondary/accent/
 * semantics and their `on-*`) are kept from the base dark theme, every
 * surface becomes true black, and the elevation overlay is turned off so
 * cards, dialogs and menus stop stacking a white/grey fog over `#000000`.
 */
export function buildOledTheme(baseDarkTheme) {
  const base = baseDarkTheme || {};
  return {
    dark: true,
    colors: {
      ...(base.colors || {}),
      ...OLED_SURFACE_COLORS,
    },
    variables: {
      ...DARK_THEME_VARIABLES,
      ...(base.variables || {}),
      ...OLED_THEME_VARIABLE_OVERRIDES,
    },
  };
}

export const CUSTOM_THEME_DEFAULT_COLORS = Object.freeze({
  primary: "#2563eb",
  secondary: "#0ea5e9",
  accent: "#f59e0b",
});

/**
 * Build `customLight` / `customDark` from the user's three colours.
 *
 * Light: the background keeps a soft primary tint (mixed, never truncated to
 * `#ffffff` the way `shiftHex(primary, 235)` did), surfaces stay white with
 * derived light greys, and `info` keeps its own semantic colour instead of
 * being overwritten by `accent`.
 *
 * Dark: each identity colour goes through `adaptColorForDark` against the
 * theme's actual surface, so primary/secondary/accent all clear 4.5:1 while
 * keeping their hue. OLED black is *not* mixed in here -- that is
 * `buildOledTheme`'s job, kept separate so the dark theme stays usable on
 * its own.
 */
export function buildCustomThemes(colors = {}) {
  const primary = normalizeHexColor(colors.primary, CUSTOM_THEME_DEFAULT_COLORS.primary);
  const secondary = normalizeHexColor(colors.secondary, CUSTOM_THEME_DEFAULT_COLORS.secondary);
  const accent = normalizeHexColor(colors.accent, CUSTOM_THEME_DEFAULT_COLORS.accent);

  const customLight = {
    dark: false,
    colors: {
      primary,
      secondary,
      accent,
      background: mixHex("#ffffff", primary, 0.06),
      surface: "#ffffff",
      "surface-bright": "#ffffff",
      "surface-light": mixHex("#ffffff", "#64748b", 0.09),
      "surface-variant": mixHex("#e2e8f0", primary, 0.12),
      ...LIGHT_SEMANTIC_COLORS,
      "on-primary": pickOnColor(primary),
      "on-secondary": pickOnColor(secondary),
      "on-accent": pickOnColor(accent),
      "on-surface": "#0f172a",
      "on-background": "#0f172a",
      "on-surface-variant": "#334155",
      ...semanticOnColors(LIGHT_SEMANTIC_COLORS),
    },
    variables: { ...LIGHT_THEME_VARIABLES },
  };

  const darkSurface = mixHex("#1d1b20", primary, 0.05);
  const darkPrimary = adaptColorForDark(primary, darkSurface);
  const darkSecondary = adaptColorForDark(secondary, darkSurface);
  const darkAccent = adaptColorForDark(accent, darkSurface);
  const customDark = {
    dark: true,
    colors: {
      primary: darkPrimary,
      secondary: darkSecondary,
      accent: darkAccent,
      background: mixHex("#141218", primary, 0.06),
      surface: darkSurface,
      "surface-light": mixHex(darkSurface, "#ffffff", 0.08),
      "surface-bright": mixHex(darkSurface, "#ffffff", 0.15),
      "surface-variant": mixHex(darkSurface, "#ffffff", 0.12),
      ...DARK_SEMANTIC_COLORS,
      "on-primary": pickOnColor(darkPrimary),
      "on-secondary": pickOnColor(darkSecondary),
      "on-accent": pickOnColor(darkAccent),
      "on-surface": "#f8fafc",
      "on-background": "#f8fafc",
      "on-surface-variant": "#cbd5e1",
      ...semanticOnColors(DARK_SEMANTIC_COLORS),
    },
    variables: { ...DARK_THEME_VARIABLES },
  };

  return { customLight, customDark };
}

/**
 * The complete registered theme set: nine presets (eight built-in + custom) x
 * light / dark / dark-OLED. Registered wholesale in `main.js` so Vuetify's
 * `computedThemes` merges nothing unexpected underneath, and so
 * `useThemeManager` can rebuild only the custom entries at runtime.
 */
export function buildInitialThemes() {
  const themes = {};
  for (const preset of THEME_PRESETS) {
    const def = PRESET_PALETTE[preset];
    const light = buildLightTheme(def.light);
    const dark = buildDarkTheme(def.dark);
    themes[`${preset}Light`] = light;
    themes[`${preset}Dark`] = dark;
    themes[`${preset}DarkOled`] = buildOledTheme(dark);
  }
  const custom = buildCustomThemes(CUSTOM_THEME_DEFAULT_COLORS);
  themes.customLight = custom.customLight;
  themes.customDark = custom.customDark;
  themes.customDarkOled = buildOledTheme(custom.customDark);
  return themes;
}

// --- ZING-35: resolution + preview helpers ------------------------------------
// The settings page's visual cards must paint EXACTLY what the live theme
// resolves to (same private-mode / system / OLED rules as
// `useThemeManager`), and the mode cards need fixed mini-window palettes that
// do not follow the live theme at all -- a "light" preview stays light on a
// dark installation. All of that logic lives here as pure functions so the
// contract tests exercise it without an app, and the manager and the page
// share one source of truth.

/** The three stored `DATA_UI_THEME_MODE` values. */
export const THEME_MODES = Object.freeze(["light", "dark", "system"]);

/** Stored preset -> registered preset key; unknown values fall back to modern. */
export function normalizeThemePreset(value) {
  const v = String(value ?? "").trim().toLowerCase();
  return THEME_PRESETS.includes(v) || v === "custom" ? v : "modern";
}

/**
 * Resolve the saved UI-theme config into the runtime appearance. Pure: the
 * caller supplies `privateMode` (forced dark without touching the saved
 * value) and `systemDark` (the matchMedia result), so `useThemeManager` and
 * the settings page's preview cards resolve identically.
 *
 * `variant` is the preview / theme-name axis: "light" | "dark" | "oled"
 * (OLED only ever applies while dark is in effect).
 */
export function resolveThemeAppearance(config = {}, options = {}) {
  const { privateMode = false, systemDark = false } = options || {};
  // Same trim + lowercase normalisation the settings page's selected-mode
  // card uses, so a hand-edited or legacy " DARK " resolves identically in
  // the live theme and in the preview cards (AB round 1).
  const storedMode = String(config?.DATA_UI_THEME_MODE ?? "system").trim().toLowerCase();
  const mode = THEME_MODES.includes(storedMode) ? storedMode : "system";
  const dark = privateMode === true || mode === "dark" || (mode === "system" && systemDark === true);
  const preset = normalizeThemePreset(config?.DATA_UI_THEME_PRESET);
  const oled = dark && asBool(config?.DATA_UI_THEME_OLED);
  const variant = oled ? "oled" : dark ? "dark" : "light";
  return { mode, preset, dark, oled, variant };
}

/**
 * Fixed mini-window palettes for the three theme-mode cards. These are the
 * ONE place the mode schematics get real colours (a light preview must not
 * invert on a dark installation); every other surface stays theme-driven.
 * `system` carries both halves plus the shared frame.
 */
export const THEME_MODE_PREVIEWS = Object.freeze({
  // ZING-36 visual finish: the three mode previews must read as LIGHT / DARK /
  // SPLIT at a glance even on a foreign background. Light keeps a true white
  // canvas but a clearly grey sidebar and visible blue-grey cells (the old
  // white-on-white sidebar vanished), framed by a mid-slate border so the
  // white window pops on dark / OLED surfaces; dark goes deeper than the app's
  // own dark with low-luminance chrome and a frame that still shows on light.
  light: Object.freeze({ frame: "#8fa3b8", bg: "#ffffff", sidebar: "#d7dee8", topbar: "#eef2f7", cell: "#b9c6d8", cellAlt: "#cdd7e4" }),
  dark: Object.freeze({ frame: "#5b6b82", bg: "#0b1220", sidebar: "#16202e", topbar: "#1f2c3d", cell: "#26344a", cellAlt: "#1d2939" }),
  system: Object.freeze({ frame: "#94a3b8" }),
});

/**
 * The colours one palette-preview card paints for a preset at a resolved
 * variant: the preset's background / surface, its primary and secondary, and
 * (custom only) its accent. OLED shows the dark identity colours over true
 * black -- what `buildOledTheme` renders. Unknown presets read as modern.
 */
export function getPresetPreviewColors(preset, variant = "light", customColors = {}) {
  const key = normalizeThemePreset(preset);
  const isOled = variant === "oled";
  const dark = isOled || variant === "dark";
  if (key === "custom") {
    const primary = normalizeHexColor(customColors.primary, CUSTOM_THEME_DEFAULT_COLORS.primary);
    const secondary = normalizeHexColor(customColors.secondary, CUSTOM_THEME_DEFAULT_COLORS.secondary);
    const accent = normalizeHexColor(customColors.accent, CUSTOM_THEME_DEFAULT_COLORS.accent);
    const built = buildCustomThemes({ primary, secondary, accent });
    const source = dark ? built.customDark : built.customLight;
    return {
      background: isOled ? "#000000" : source.colors.background,
      surface: isOled ? "#000000" : source.colors.surface,
      primary: source.colors.primary,
      secondary: source.colors.secondary,
      accent: source.colors.accent,
    };
  }
  const def = PRESET_PALETTE[key];
  if (dark) {
    return {
      background: isOled ? "#000000" : def.dark.background,
      surface: isOled ? "#000000" : def.dark.surface,
      primary: def.dark.primary,
      secondary: def.dark.secondary,
    };
  }
  return {
    background: def.light.background,
    surface: def.light.surface,
    primary: def.light.primary,
    secondary: def.light.secondary,
  };
}
