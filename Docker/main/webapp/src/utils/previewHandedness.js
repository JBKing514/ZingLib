/**
 * ZING-36 AB closing: the layout-level handedness resolution.
 *
 * Why this module exists: the preview layouts consumed the raw
 * `REC_PREVIEW_DRAWER_SIDE` preference everywhere, so a left-handed user got
 * a MIRRORED desktop hover ghost -- but the desktop ghost is a fixed
 * full-width surface, not a thumb-reachable edge pane, and mirroring it read
 * wrong. The phone sheet and the tablet drawer DO follow the preference (they
 * are edge-docked / thumb-reachable), and `auto` is already resolved upstream
 * by `effectivePreviewUiMode` (width + touch), so there is no second
 * window-size rule to keep in sync: resizing re-resolves the mode and the
 * layout layer simply re-reads this resolution.
 *
 * Pure module, no Vue imports: the Node contract tests import it directly.
 */

/** `"left"` wins; every other value (empty, null, typos) falls back right. */
export function normalizeHandedness(raw) {
  return String(raw ?? "").trim().toLowerCase() === "left" ? "left" : "right";
}

/**
 * The handedness a layout surface must render with.
 *
 * - `desktop`: ALWAYS `"right"` -- the hover ghost keeps the standard
 *   layout regardless of the user's phone/tablet preference.
 * - `phone` / `tablet`: the normalized user preference (only `"left"`
 *   survives; anything else is `"right"`).
 * - anything else: treated like phone/tablet -- callers pass the ALREADY
 *   resolved `effectivePreviewUiMode`, so `auto` never reaches here.
 */
export function resolveEffectiveHandedness(effectivePreviewUiMode, rawHandedness) {
  const mode = String(effectivePreviewUiMode ?? "").trim().toLowerCase();
  if (mode === "desktop") return "right";
  return normalizeHandedness(rawHandedness);
}