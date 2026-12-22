/**
 * Dual-screen feed grid geometry (Surface Duo and friends).
 *
 * Why this module exists: Vuetify 4 gave `.v-row` a CSS `gap` (default
 * `--v-col-gap-x: 24px`) and dropped the old negative-margin gutter model, so
 * the inline flex arithmetic the dashboard used -- `4 x (100% - hinge) / 4`
 * plus one hinge margin -- overflowed every row by three column gaps, wrapped
 * the fourth card onto the next line and staggered everything after it.
 * Instead of fighting the framework's gap again, the dual-screen feed row
 * becomes an explicit CSS Grid: fixed track widths derived from the measured
 * panel widths, a hinge slot between the second and third card, and one
 * explicit gap constant that no Vuetify density setting can change.
 *
 * Plain module, no Vue imports: the Node contract tests import it directly.
 */

/**
 * Explicit card spacing on the dual-screen feed. Fixed on purpose -- Vuetify's
 * `--v-col-gap-x/y` (0/16/24 depending on density) must not reach this
 * geometry, or a framework upgrade silently breaks the row arithmetic again.
 */
export const DUO_FEED_GAP = 12;

/**
 * `.v-container fluid pa-6` content inset -- the same 24px the `.duo-left-band`
 * `-48px` convention and the `.duo-header` tracks already assume. If the
 * container padding ever changes, this constant and the tests move with it.
 */
export const DUO_FEED_INSET = 24;

/**
 * How many cards sit in ONE panel of the duo feed. ZING-24 made it a parameter
 * (the density settings can ask for a 1- or 2-per-panel row); the default
 * keeps the historic two-per-panel geometry exactly.
 */
export const DUO_FEED_DEFAULT_PER_PANEL = 2;

/** Clamp a per-panel count into the geometry's legal 1-2 range. */
const duoPerPanelOf = (perPanel) => {
  const n = Math.floor(Number(perPanel));
  return Number.isFinite(n) ? Math.max(1, Math.min(DUO_FEED_MAX_PER_PANEL, n)) : DUO_FEED_DEFAULT_PER_PANEL;
};

/** The duo row's safety cap: two cards per panel, hinge slot between them. */
export const DUO_FEED_MAX_PER_PANEL = 2;

/**
 * Which grid column each card lands in. The track list alternates card and
 * gutter tracks (`card, gap, card, central gap, card, gap, card`), so every
 * card track is an odd column: `[1, 3, 5, 7]` for two per panel and `[1, 3]`
 * for one per panel, period `2 * perPanel`. The gutters are explicit tracks
 * (zero column-gap) so the central gap can be exactly the ordinary gap plus
 * the effective hinge rather than twice the ordinary gap around a hinge track.
 */
export function duoFeedColumn(index, perPanel = DUO_FEED_DEFAULT_PER_PANEL) {
  const n = Math.max(0, Math.floor(Number(index) || 0));
  const pp = duoPerPanelOf(perPanel);
  const k = n % (pp * 2);
  return 2 * k + 1;
}

/** Which grid ROW each card lands in: one painted row per `2 * perPanel` cards. */
export function duoFeedRow(index, perPanel = DUO_FEED_DEFAULT_PER_PANEL) {
  const n = Math.max(0, Math.floor(Number(index) || 0));
  const pp = duoPerPanelOf(perPanel);
  return Math.floor(n / (pp * 2)) + 1;
}

/**
 * Per-cell style for one feed card.
 *
 * - non-dual: `null` -- the row keeps Vuetify's responsive columns untouched.
 * - dual + preview open: no explicit column at all. The row is a plain
 *   2-across grid inside `.duo-feed-left`; emitting `gridColumn: 4/5` here
 *   would grow implicit tracks 3-5 and stack the cards again.
 * - dual: explicit column AND row, so no card can auto-place into the hinge
 *   track or wrap on its own.
 *
 * `min-width: 0` is what keeps a long history subtitle from forcing its cell
 * wider than the track (the old flex bug: one cell 9px wider pushed the
 * fourth card onto the next row and staggered every row after it).
 */
export function duoFeedCellStyle(index, { dualScreen = false, preview = false, perPanel = DUO_FEED_DEFAULT_PER_PANEL } = {}) {
  if (!dualScreen) return null;
  if (preview) return { minWidth: "0px", maxWidth: "none" };
  const n = Math.max(0, Math.floor(Number(index) || 0));
  return {
    gridColumn: String(duoFeedColumn(n, perPanel)),
    gridRow: String(duoFeedRow(n, perPanel)),
    minWidth: "0px",
    maxWidth: "none",
  };
}

/**
 * Row-level grid style: card tracks with explicit gutter tracks on both sides
 * of the seam (zero CSS column-gap), so the spacing between the two centre
 * cards is exactly the ordinary card gap plus the effective hinge width.
 *
 * Track math: each panel gives `gap / 2` clearance at the hinge edge plus
 * `gap` between its own cards. The left/right card tracks therefore are
 * `(panelWidth - inset - (pp - 1) * gap - gap / 2) / pp`, and the central
 * gutter track is `hinge + gap`. Summed up the row is exact for symmetric and
 * asymmetric panels alike at every hinge width (including 0):
 *
 *   pp*tL + (pp-1)*g + (hinge + g) + pp*tR + (pp-1)*g
 *     == panelLeft + panelRight + hinge - 2*inset
 *
 * so the grid always fills the container and never wraps. The inline style
 * this returns beats `.v-row`'s flex/gap regardless of Vuetify's defaults.
 * Eliminating the old hinge-track-plus-uniform-gap model removes the two
 * ordinary gaps flanking a zero-width hinge track (the historic extra gap).
 *
 * ZING-24 generalized it: `perPanel` (1-2) drives how many card tracks each
 * panel gets -- `pp` tracks per panel instead of two -- and `previewColumns`
 * (1-2) drives the preview-open single-panel row. The preview row is one panel
 * with a plain `gap`, no hinge gutter (the pane is one screen).
 */
export function duoFeedGridStyle({
  leftWidth = 0, rightWidth = 0, hinge = 27,
  gap = DUO_FEED_GAP, inset = DUO_FEED_INSET, preview = false,
  perPanel = DUO_FEED_DEFAULT_PER_PANEL, previewColumns = 2,
} = {}) {
  const g = Number(gap) || 0;
  if (preview) {
    // `.duo-feed-left` narrows the row to the left panel's content width
    // (`max-width: calc(var(--duo-left-width, 100%) - 48px)`); equal columns
    // with the same explicit gap sit beside each other, never stacked. The
    // count is the density-resolved preview columns (1 or 2), default 2.
    const cols = Math.max(1, Math.min(DUO_FEED_MAX_PER_PANEL, Math.floor(Number(previewColumns) || 2)));
    return {
      gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
      columnGap: `${g}px`,
      rowGap: `${g}px`,
    };
  }
  const pp = duoPerPanelOf(perPanel);
  const h = Math.max(0, Number(hinge) || 0);
  const insetN = Math.max(0, Number(inset) || 0);
  const leftTrack = Math.max(0, (Number(leftWidth) - insetN - (pp - 1) * g - g / 2) / pp);
  const rightTrack = Math.max(0, (Number(rightWidth) - insetN - (pp - 1) * g - g / 2) / pp);
  const tracks = [];
  for (let i = 0; i < pp; i += 1) {
    if (i > 0) tracks.push(`${g}px`);
    tracks.push(`${leftTrack}px`);
  }
  // One central gutter track spanning the physical hinge PLUS the ordinary
  // card gap -- no CSS column-gap, so it is painted exactly once.
  tracks.push(`${h + g}px`);
  for (let i = 0; i < pp; i += 1) {
    if (i > 0) tracks.push(`${g}px`);
    tracks.push(`${rightTrack}px`);
  }
  return {
    gridTemplateColumns: tracks.join(" "),
    columnGap: "0px",
    rowGap: `${g}px`,
  };
}
