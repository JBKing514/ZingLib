/**
 * Gallery grid density resolution (ZING-24, feat 7/7).
 *
 * Why this module exists: before ZING-24 the feed's column count was ONE
 * hardcoded breakpoint ladder (`homeGridColumns()`) and the row gap was a
 * fixed constant, so a user could not choose how dense the gallery is. The
 * three persisted config keys (`FEED_GRID_DENSITY` / `FEED_GRID_COLUMNS` /
 * `FEED_GRID_GAP`, all text, all defaulting to "auto") replace that with a
 * preset + explicit-column + gap-tier model, and this module is the single
 * place that turns those stored strings into the effective geometry:
 *
 *   - an EXPLICIT column count (1-5, clamped) wins over a preset;
 *   - a preset (roomy / standard / compact) contributes its own column count
 *     and gap while the explicit keys stay on "auto";
 *   - everything on "auto" reproduces the pre-ZING-24 behaviour EXACTLY: the
 *     caller's breakpoint column count and the historic gaps (24px single
 *     screen -- Vuetify's `.v-row` default -- and 12px on the duo grid).
 *
 * The list view is always one column with no gap, and the dual-screen layout
 * folds to at most two cards per panel (four across the hinge): the duo's
 * five-track geometry and its performance envelope are the safety cap, so a
 * hand-picked 5 columns renders as 4 on a Duo instead of crushing the row.
 * With the preview pane open the duo feed narrows to one panel and the column
 * count halves (clamped to 1-2) -- the same halving the historic layout did.
 *
 * Pure module, no Vue imports: the Node contract tests import it directly,
 * and the page's `feedGridDensity` computed is a thin wrapper over it.
 */

/** Density presets, in UI order. `custom` contributes nothing by itself. */
export const FEED_GRID_PRESETS = Object.freeze(["auto", "roomy", "standard", "compact", "custom"]);

/**
 * The explicit gap tiers, in px. Fixed values on purpose -- a hand-edited or
 * future config value snaps to the nearest tier, so the painted gap and the
 * virtual window's row math can never disagree.
 */
export const FEED_GRID_GAP_TIERS = Object.freeze({ tight: 4, compact: 8, standard: 12, roomy: 16 });

/** The gap config's accepted values ("auto" plus the tier keys). */
export const FEED_GRID_GAP_KEYS = Object.freeze(["auto", ...Object.keys(FEED_GRID_GAP_TIERS)]);

/**
 * What each density preset contributes while the explicit column / gap keys
 * stay on "auto". roomy = 3 wide cards with a roomy gap, standard = the
 * classic 4-up, compact = the densest 5-up.
 */
export const FEED_GRID_PRESET_DENSITY = Object.freeze({
  roomy: Object.freeze({ columns: 3, gap: "roomy" }),
  standard: Object.freeze({ columns: 4, gap: "standard" }),
  compact: Object.freeze({ columns: 5, gap: "compact" }),
});

export const FEED_GRID_MIN_COLUMNS = 1;
export const FEED_GRID_MAX_COLUMNS = 5;

/**
 * The auto gaps -- the pre-ZING-24 painted geometry, kept byte-identical so
 * an upgrade with everything on "auto" changes nothing: 24px is Vuetify 4's
 * `.v-row` column/row gap off the duo, 12px is the duo grid's explicit
 * `DUO_FEED_GAP`.
 */
export const FEED_GRID_AUTO_GAP_PX = 24;
export const FEED_GRID_DUO_GAP_PX = 12;

/** The duo's safety cap: at most two cards per panel, hinge geometry intact. */
export const FEED_GRID_DUO_MAX_PER_PANEL = 2;

const clampInt = (value, min, max) => Math.min(max, Math.max(min, Math.floor(Number(value))));

/**
 * Normalize a stored preset value. Trimmed + lower-cased; anything unknown
 * (missing key, hand-edit, future value) falls back to "auto" -- the default
 * that reproduces the old behaviour.
 */
export function normalizeFeedGridPreset(value) {
  const s = String(value ?? "").trim().toLowerCase();
  return FEED_GRID_PRESETS.includes(s) ? s : "auto";
}

/**
 * Normalize a stored column count: "auto" (or missing / garbage) stays "auto";
 * a number clamps into 1-5 (an out-of-range hand edit becomes the nearest
 * legal column instead of a crash or an empty grid).
 */
export function normalizeFeedGridColumns(value) {
  const s = String(value ?? "").trim().toLowerCase();
  if (s === "" || s === "auto") return "auto";
  const n = Number(s);
  if (!Number.isFinite(n)) return "auto";
  return clampInt(n, FEED_GRID_MIN_COLUMNS, FEED_GRID_MAX_COLUMNS);
}

/**
 * Normalize a stored gap value: a tier key passes through, "auto" (or missing)
 * stays "auto", and a bare pixel figure ("8", "8px", "10") snaps to the
 * NEAREST tier so a hand-edited value still paints a geometry the virtual
 * window's row math knows.
 */
export function normalizeFeedGridGap(value) {
  const s = String(value ?? "").trim().toLowerCase();
  if (s === "" || s === "auto") return "auto";
  if (FEED_GRID_GAP_KEYS.includes(s)) return s;
  const n = Number.parseFloat(s);
  if (Number.isFinite(n)) {
    let best = "auto";
    let bestDist = Infinity;
    for (const key of Object.keys(FEED_GRID_GAP_TIERS)) {
      const dist = Math.abs(FEED_GRID_GAP_TIERS[key] - n);
      if (dist < bestDist) {
        bestDist = dist;
        best = key;
      }
    }
    return best;
  }
  return "auto";
}

/**
 * Resolve the effective gallery grid geometry.
 *
 * @param {object} options
 * @param {string} [options.preset]          Stored FEED_GRID_DENSITY value.
 * @param {string} [options.columns]         Stored FEED_GRID_COLUMNS value.
 * @param {string} [options.gap]             Stored FEED_GRID_GAP value.
 * @param {string} [options.viewMode]        `wide` / `compact` / `list`.
 * @param {number} [options.breakpointColumns] The viewport-breakpoint column
 *                                          count for everything-left-on-auto
 *                                          (the caller's old `homeGridColumns`
 *                                          ladder, duo branch excluded).
 * @param {boolean} [options.duoActive]     Dual-screen layout active.
 * @param {boolean} [options.duoPreview]    Duo AND the preview pane open.
 * @returns {object} `{ columns, gapPx, gapTier, gapSource, columnsSource,
 *                    duoPerPanel, auto, preset }` -- `columns` is the count
 *                    the PAINTED grid uses (and the virtual window's row math
 *                    must use), `gapPx` the row/column gap in px. The `*Source`
 *                    fields say WHERE the winning value came from
 *                    (`explicit` / `preset` / `breakpoint` / `auto` / `list`),
 *                    which is what keeps the UI honest about overrides.
 */
export function resolveFeedGridDensity(options = {}) {
  const preset = normalizeFeedGridPreset(options.preset);
  const columns = normalizeFeedGridColumns(options.columns);
  const gap = normalizeFeedGridGap(options.gap);
  const viewMode = String(options.viewMode || "wide").trim().toLowerCase();
  const duoActive = Boolean(options.duoActive);
  const duoPreview = Boolean(options.duoPreview);

  // The list view is one column of full-width rows with no gap -- the density
  // knobs simply do not apply there (and the virtual window's stride is 0).
  if (viewMode === "list") {
    return {
      columns: 1,
      gapPx: 0,
      gapTier: gap,
      gapSource: "list",
      columnsSource: "list",
      duoPerPanel: 1,
      auto: true,
      preset,
    };
  }

  // --- columns: explicit > preset > breakpoint -----------------------------
  let cols;
  let columnsSource;
  if (columns !== "auto") {
    cols = columns;
    columnsSource = "explicit";
  } else if (FEED_GRID_PRESET_DENSITY[preset]) {
    cols = FEED_GRID_PRESET_DENSITY[preset].columns;
    columnsSource = "preset";
  } else {
    // Auto mode keeps the caller's breakpoint ladder VERBATIM -- it can exceed
    // 5 (the compact view's lg tier is 6), so no clamp here.
    cols = Math.max(1, Math.floor(Number(options.breakpointColumns) || 1));
    columnsSource = "breakpoint";
  }

  // --- gap: explicit tier > preset gap > the historic auto gap --------------
  let gapPx;
  let gapSource;
  if (gap !== "auto") {
    gapPx = FEED_GRID_GAP_TIERS[gap];
    gapSource = "explicit";
  } else if (FEED_GRID_PRESET_DENSITY[preset]) {
    gapPx = FEED_GRID_GAP_TIERS[FEED_GRID_PRESET_DENSITY[preset].gap];
    gapSource = "preset";
  } else {
    gapPx = duoActive ? FEED_GRID_DUO_GAP_PX : FEED_GRID_AUTO_GAP_PX;
    gapSource = "auto";
  }

  // --- duo folding: the hinge geometry caps the row at two cards per panel --
  let duoPerPanel = FEED_GRID_DUO_MAX_PER_PANEL;
  if (duoActive) {
    if (columnsSource === "breakpoint") {
      // Everything left on auto: the historic duo geometry -- four across
      // (two per panel), two across with the preview open.
      cols = duoPreview ? 2 : 4;
      duoPerPanel = FEED_GRID_DUO_MAX_PER_PANEL;
    } else {
      duoPerPanel = Math.max(1, Math.min(FEED_GRID_DUO_MAX_PER_PANEL, Math.ceil(cols / 2)));
      if (duoPreview) {
        // The feed lives in ONE panel now: halve the count, clamped to the
        // panel's own 1-2 column range -- a 5-column pick becomes 2, never a
        // crushed 5.
        cols = Math.max(1, Math.min(FEED_GRID_DUO_MAX_PER_PANEL, Math.floor(cols / 2) || 1));
      } else {
        cols = duoPerPanel * 2;
      }
    }
    // An auto gap on the duo is the grid's explicit 12px (the resolver already
    // folded it in above); an explicit / preset tier rides the duo geometry
    // too, so the row gap always matches the painted gap.
    if (gapSource === "auto") gapPx = FEED_GRID_DUO_GAP_PX;
  }

  return {
    columns: cols,
    gapPx,
    gapTier: gap,
    gapSource,
    columnsSource,
    duoPerPanel,
    auto: columnsSource === "breakpoint" && gapSource === "auto",
    preset,
  };
}

/**
 * ZING-24 review AB #2: the UI-side linkage, as one pure step.
 *
 * `resolveFeedGridDensity` keeps the explicit > preset > breakpoint priority as
 * the config-resolution fallback (a hand-edited combination still resolves
 * sanely), but the INTERACTION layers need the presets to be one-click:
 * picking a named preset (auto / roomy / standard / compact) resets the
 * explicit column / gap keys to "auto" so the preset actually paints; picking
 * `custom` keeps whatever columns / gap are set for fine-tuning.
 *
 * @param {string} preset            the preset the user just picked.
 * @param {object} [current]         `{ columns, gap }` as stored.
 * @returns {{preset: string, columns: string, gap: string}} the next stored
 *          values for all three keys.
 */
export function applyFeedGridPresetSelection(preset, { columns = "auto", gap = "auto" } = {}) {
  const p = normalizeFeedGridPreset(preset);
  if (p === "custom") {
    const c = normalizeFeedGridColumns(columns);
    const g = normalizeFeedGridGap(gap);
    return {
      preset: "custom",
      columns: c === "auto" ? "auto" : String(c),
      gap: g === "auto" ? "auto" : g,
    };
  }
  return { preset: p, columns: "auto", gap: "auto" };
}

/**
 * The mirror step: picking an explicit column count or gap tier flips the
 * preset to `custom` (the explicit pair IS the custom scheme), and returning
 * both keys to "auto" while the preset sits on `custom` puts it back to
 * `auto` -- so `custom` is a real state, never a dead option.
 *
 * @param {object} options `{ preset, columns, gap }` -- the columns / gap the
 *                          user just picked, plus the current preset.
 * @returns {{preset: string, columns: string, gap: string}}
 */
export function applyFeedGridExplicitSelection({ preset = "auto", columns = "auto", gap = "auto" } = {}) {
  const c = normalizeFeedGridColumns(columns);
  const g = normalizeFeedGridGap(gap);
  const explicit = c !== "auto" || g !== "auto";
  const p = normalizeFeedGridPreset(preset);
  if (explicit) {
    return {
      preset: "custom",
      columns: c === "auto" ? "auto" : String(c),
      gap: g === "auto" ? "auto" : g,
    };
  }
  return { preset: p === "custom" ? "auto" : p, columns: "auto", gap: "auto" };
}
