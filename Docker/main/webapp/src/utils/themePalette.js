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
// primary / secondary / surface / background carry over unchanged from the
// themes the app shipped before ZING-5; everything else is added here.

export const THEME_PRESETS = Object.freeze(["modern", "ocean", "sunset", "forest", "slate"]);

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
 * The complete registered theme set: six presets (five fixed + custom) x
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