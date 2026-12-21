/**
 * ZING-47: the ONE layout resolution for the dual-pane arrangement -- the
 * generalized Surface Duo layout.
 *
 * Why this module exists: the duo decision used to live entirely inside
 * `composables/useDualScreen.js` (a reactive singleton) while the dashboard
 * resolved its preview UI mode from a SECOND rule set (config + viewport +
 * touch). Two sources meant two opinions: the settings page could not show
 * what Auto actually resolves to, and a foldable / manually-chosen dual pane
 * had no single place to be decided. This module is the pure decision -- no
 * Vue imports, no DOM -- so the shell, the dashboard and the settings page all
 * read ONE answer, and the Node contract tests can run the exact arithmetic.
 *
 * Detection priority under `auto` (ZING-47):
 *   1. Surface Duo model / UA detection (the historic trigger, unchanged).
 *   2. An unfolded foldable, by screen geometry: the two screen edges within
 *      0.80 of each other (`min/max >= 0.80`), the long edge at least 700px,
 *      and touch or a coarse pointer present. Device posture only SUPPRESSES
 *      (a folded device is a phone, not two panels); it never gates HTTPS or
 *      the UA model.
 *
 * Geometry per path:
 *   - Surface Duo / `?duo=1`: the historic 900px minimum width and the
 *     calibrated 27px hinge.
 *   - Foldable auto-detection and the manual dual-pane choice: 700px minimum
 *     width and gap 0 (a foldable's seam is not a hinge band).
 *
 * Manual choice (`REC_PREVIEW_UI_MODE = "duo"`) is device-agnostic: any device
 * may pick it; a window below 700px safely falls back to the single-panel
 * arrangement WITHOUT rewriting the stored preference. Legacy
 * `zinglib.duoMode` stays compatible while Auto is selected: `"on"` keeps the
 * manual dual-pane effect, `"off"` is an explicit exit Auto must not overturn.
 */

/** Calibrated on a Duo 2: 33 left a few px of clearance on both sides. */
export const DEFAULT_HINGE_CSS = 27;

/** The historic Surface Duo minimum layout width (two ~537px panels + hinge). */
export const MIN_DUAL_WIDTH_DUO = 900;

/** Foldable auto-detection and the manual dual-pane minimum layout width. */
export const MIN_DUAL_WIDTH_FOLDABLE = 700;

/** An unfolded foldable's screen edges stay within this ratio of each other. */
export const FOLDABLE_ASPECT_MIN = 0.8;

/** The foldable long-edge floor: below it a square screen is just a tablet. */
export const FOLDABLE_MIN_LONG_EDGE = 700;

/** The stored UI-template values (`REC_PREVIEW_UI_MODE`), in card order. */
export const UI_TEMPLATE_MODES = Object.freeze(["auto", "phone", "tablet", "desktop", "duo"]);

/** The values a resolved effective mode may take (never "auto"). */
export const EFFECTIVE_UI_MODES = Object.freeze(["phone", "tablet", "desktop", "duo"]);

/** `"duo"` wins on a tie-free normalize; anything unknown reads as auto. */
export function normalizeUiMode(raw) {
  const value = String(raw ?? "").trim().toLowerCase();
  return UI_TEMPLATE_MODES.includes(value) ? value : "auto";
}

/**
 * The panel split as a pure function, so the contract tests can exercise the
 * exact arithmetic the browser runs instead of asserting source strings.
 *
 * Measured segments (a future Chrome that restores `getWindowSegments`) win
 * outright -- the hinge is then the real gap between them. Otherwise the
 * viewport splits in half with the hinge taken out of the middle; the hinge
 * width is the calibrated constant. `viewport` is the LAYOUT width
 * (`documentElement.clientWidth`): with a classic scrollbar `innerWidth` is
 * ~15px wider than the area the content actually lays out in, and splitting
 * that instead puts the content midline -- and every card grid built on it --
 * ~7.5px off the physical hinge.
 */
export function dualPanelWidths({ viewport, gap = DEFAULT_HINGE_CSS, segments = [] } = {}) {
  let hinge = Math.max(0, Number(gap) || 0);
  let leftWidth = 0;
  let rightWidth = 0;
  let measured = false;
  if (Array.isArray(segments) && segments.length >= 2) {
    hinge = Math.max(0, Math.round(segments[1].left - segments[0].right));
    leftWidth = Math.round(segments[0].width);
    rightWidth = Math.round(segments[1].width);
    measured = true;
  } else if (Number(viewport) > 0) {
    const content = Math.max(0, Number(viewport) - hinge);
    leftWidth = Math.floor(content / 2);
    rightWidth = Number(viewport) - leftWidth - hinge;
  }
  return { gap: hinge, leftWidth, rightWidth, measured };
}

/**
 * An unfolded foldable by screen geometry: the two edges within `FOLDABLE_ASPECT_MIN`
 * of each other, the long edge at `FOLDABLE_MIN_LONG_EDGE` or more, and a touch
 * or coarse pointer. A plain tablet / touch desktop fails the ratio; a folded
 * device is suppressed by the caller (posture), never by this geometry.
 */
export function isFoldableGeometry({ screenWidth = 0, screenHeight = 0, touch = false, coarsePointer = false } = {}) {
  const a = Math.max(0, Number(screenWidth) || 0);
  const b = Math.max(0, Number(screenHeight) || 0);
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  if (!(hi >= FOLDABLE_MIN_LONG_EDGE) || !(lo > 0)) return false;
  if (lo / hi < FOLDABLE_ASPECT_MIN) return false;
  return Boolean(touch) || Boolean(coarsePointer);
}

/**
 * The single resolution. Inputs (all plain values, so tests drive them):
 *
 *   uiMode         the stored `REC_PREVIEW_UI_MODE` (auto/phone/tablet/desktop/duo)
 *   legacyDuoMode  the stored `zinglib.duoMode` ("auto" | "on" | "off") -- consulted
 *                  ONLY while uiMode is auto, for the historic toggle's compat
 *   viewport       the layout content width (clientWidth), 0 when unknown
 *   touch          maxTouchPoints > 0
 *   coarsePointer  `(pointer: coarse)` media query
 *   isDuoModel     Surface Duo model / UA detection
 *   posture        devicePosture.type ("" when absent); "folded" suppresses
 *   secure         isSecureContext (drives the debug reason only)
 *   forced         `?duo=1` / the debug overlay: the Duo geometry, force on
 *   hingeOverride  `?duo_hinge=` calibration value, or null
 *   segments       measured window segments (win outright when >= 2)
 *   screenWidth / screenHeight  the physical screen edges for foldable detection
 *
 * Output:
 *   effectiveUiMode  "phone" | "tablet" | "desktop" | "duo" -- what the UI
 *                    template row resolves to (the settings Auto hint and the
 *                    dashboard preview path read the same value)
 *   active           the dual pane paints
 *   available        the dual pane is reachable on this device / chosen
 *   tooNarrow        a candidate existed but the viewport is below its minimum
 *   reason           the debug marker's explanation
 *   gap / leftWidth / rightWidth / measured / viewport  the split geometry
 */
export function resolveDualPaneLayout(input = {}) {
  const uiMode = normalizeUiMode(input.uiMode);
  const legacy = input.legacyDuoMode === "on" || input.legacyDuoMode === "off" ? input.legacyDuoMode : "auto";
  const viewport = Math.max(0, Number(input.viewport) || 0);
  const touch = Boolean(input.touch);
  const coarse = Boolean(input.coarsePointer);
  const isDuo = Boolean(input.isDuoModel);
  const posture = String(input.posture || "").trim().toLowerCase();
  const folded = posture === "folded";
  const secure = input.secure !== false;
  const forced = Boolean(input.forced);
  // `Number(null)` is 0, which would read as "a zero hinge" and collapse the
  // split; an absent override has to stay distinguishable from an explicit 0.
  const rawOverride = Number(input.hingeOverride);
  const override = input.hingeOverride !== null && input.hingeOverride !== undefined && Number.isFinite(rawOverride) && rawOverride >= 0 && rawOverride <= 120
    ? rawOverride
    : null;
  const segments = Array.isArray(input.segments) ? input.segments : [];

  // The single-panel arrangement every fallback shares: the historic
  // width+touch ladder, with an explicit choice winning over it (a stored
  // "tablet" at 750px stays tablet -- only sub-700px collapses to phone).
  const singlePanelMode = () => {
    if (viewport > 0 && viewport < MIN_DUAL_WIDTH_FOLDABLE) return "phone";
    if (uiMode === "phone" || uiMode === "tablet" || uiMode === "desktop") return uiMode;
    // Auto, or an explicit dual-pane choice that safely fell back: the
    // historic width+touch ladder decides the single-panel arrangement.
    if (touch) return viewport >= 768 ? "tablet" : "phone";
    return "desktop";
  };

  const foldable = isFoldableGeometry({
    screenWidth: input.screenWidth,
    screenHeight: input.screenHeight,
    touch,
    coarsePointer: coarse,
  });

  // Which detection path turns the dual pane on, and the geometry it brings.
  // `null` = no candidate: the single-panel arrangement owns this device.
  // The folded posture does NOT drop the candidate here -- it suppresses
  // inside the block below, so the reason keeps saying what was detected.
  //
  // ZING-47 review #1: the geometry follows the DEVICE, not the choice path.
  // A recognised Surface Duo (or the dev force) always keeps the historic
  // 900px minimum and the calibrated 27px hinge -- under Auto, the manual
  // fifth template or the legacy `on` alike; only a non-Duo foldable and the
  // manual choice on other devices get the 700px / gap-0 foldable geometry.
  const duoGeometry = isDuo || forced;
  const duoSpec = { min: MIN_DUAL_WIDTH_DUO, gap: DEFAULT_HINGE_CSS };
  const foldSpec = { min: MIN_DUAL_WIDTH_FOLDABLE, gap: 0 };
  let candidate = null;
  if (forced) {
    candidate = { ...duoSpec, on: "dev-query" };
  } else if (uiMode === "duo") {
    candidate = { ...(duoGeometry ? duoSpec : foldSpec), on: "user-duo" };
  } else if (uiMode === "auto") {
    if (legacy === "on") {
      candidate = { ...(duoGeometry ? duoSpec : foldSpec), on: "legacy-on" };
    } else if (legacy !== "off") {
      if (isDuo) candidate = { ...duoSpec, on: "duo-model" };
      else if (foldable) candidate = { ...foldSpec, on: "foldable-geometry" };
    }
    // legacy === "off": the historic explicit exit -- Auto must not overturn it.
  }

  let active = false;
  let reason = "";
  let tooNarrow = false;

  if (candidate) {
    tooNarrow = viewport > 0 && viewport < candidate.min;
    if (viewport <= 0) {
      // Zero / invalid viewport: safe fallback, never active with 0+0 widths.
      reason = "no-viewport";
    } else if (tooNarrow) {
      reason = forced ? "dev-query-too-narrow" : "too-narrow";
    } else if (folded && !forced) {
      // A folded device is a laptop or a phone -- not two panels side by side.
      reason = candidate.on === "duo-model" ? "duo-but-folded" : "folded";
    } else {
      active = true;
      reason = candidate.on;
    }
  } else {
    reason = uiMode === "auto"
      ? (legacy === "off" ? "legacy-off" : secure ? "auto-single" : "insecure-context")
      : `user-${uiMode}`;
  }

  let gap = override !== null ? override : (candidate ? candidate.gap : DEFAULT_HINGE_CSS);
  let leftWidth = 0;
  let rightWidth = 0;
  let measured = false;
  // Measured segments win even while the layout is off (the numbers are the
  // device's own); otherwise only an active layout splits the viewport.
  if (active || segments.length >= 2) {
    const widths = dualPanelWidths({ viewport, gap, segments });
    // Measured segments restate the hinge as the real band between them.
    if (widths.measured) gap = widths.gap;
    leftWidth = widths.leftWidth;
    rightWidth = widths.rightWidth;
    measured = widths.measured;
  }

  return {
    effectiveUiMode: active ? "duo" : singlePanelMode(),
    active,
    available: forced || uiMode === "duo" || legacy !== "auto" || isDuo || foldable || (touch && viewport >= MIN_DUAL_WIDTH_FOLDABLE),
    tooNarrow,
    reason,
    gap,
    leftWidth,
    rightWidth,
    measured,
    viewport,
  };
}
