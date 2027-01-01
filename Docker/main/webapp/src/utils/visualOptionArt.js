/**
 * ZING-34: the shared illustration vocabulary of the visual option cards.
 *
 * Why this module exists: the settings page's Interaction card (UI template +
 * handedness), its Gallery grid density card and the Dashboard's display
 * settings popover all render the SAME compact schematic cards, and a later
 * appearance / reader visual rework will reuse the same language. The
 * illustrations live in ONE component (`VisualOptionArt.vue`) keyed by name,
 * so a surface never grows a private variant of a diagram; this module is the
 * name table the surfaces bind through (value -> art name), keeping the
 * mapping next to the cards instead of inside a template.
 *
 * Pure module, no Vue imports: the Node contract tests import it directly.
 */

/** UI template values (`REC_PREVIEW_UI_MODE`) -> illustration names. */
export const UI_TEMPLATE_ART = Object.freeze({
  auto: "ui-auto",
  phone: "ui-phone",
  tablet: "ui-tablet",
  desktop: "ui-desktop",
  /** ZING-47: the fifth template -- the generalized dual-pane arrangement. */
  duo: "ui-dual",
});

/** Grid density presets (`feedGridPrefs.preset`) -> illustration names. */
export const FEED_GRID_DENSITY_ART = Object.freeze({
  auto: "grid-auto",
  roomy: "grid-roomy",
  standard: "grid-standard",
  compact: "grid-compact",
  custom: "grid-custom",
});

/** Handedness values (`REC_PREVIEW_DRAWER_SIDE`) -> illustration names. */
export const DRAWER_SIDE_ART = Object.freeze({
  left: "hand-left",
  right: "hand-right",
});

/** Theme mode values (`DATA_UI_THEME_MODE`) -> illustration names (ZING-35). */
export const THEME_MODE_ART = Object.freeze({
  light: "theme-light",
  dark: "theme-dark",
  system: "theme-system",
});

/** Reader mode values (`READER_MODE`) -> illustration names (ZING-36). */
export const READER_MODE_ART = Object.freeze({
  paged: "reader-mode-paged",
  continuous: "reader-mode-continuous",
});

/** Reader direction values (`READER_DIRECTION`) -> illustration names (ZING-36). */
export const READER_DIRECTION_ART = Object.freeze({
  ltr: "reader-dir-ltr",
  rtl: "reader-dir-rtl",
});

/** Image fit values (`READER_FIT_MODE`) -> illustration names (ZING-36). */
export const READER_FIT_ART = Object.freeze({
  contain: "reader-fit-contain",
  width: "reader-fit-width",
  height: "reader-fit-height",
});

/** Spread mode values (`READER_SPREAD_MODE`) -> illustration names (ZING-36). */
export const READER_SPREAD_ART = Object.freeze({
  single: "reader-spread-single",
  double: "reader-spread-double",
});

/** Every illustration name `VisualOptionArt.vue` renders (contract pin). */
export const VISUAL_OPTION_ART_NAMES = Object.freeze([
  "ui-auto",
  "ui-phone",
  "ui-tablet",
  "ui-desktop",
  "ui-dual",
  "hand-left",
  "hand-right",
  "grid-auto",
  "grid-roomy",
  "grid-standard",
  "grid-compact",
  "grid-custom",
  "theme-light",
  "theme-dark",
  "theme-system",
  "reader-mode-paged",
  "reader-mode-continuous",
  "reader-dir-ltr",
  "reader-dir-rtl",
  "reader-fit-contain",
  "reader-fit-width",
  "reader-fit-height",
  "reader-spread-single",
  "reader-spread-double",
]);
