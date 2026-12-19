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
 * Which grid column each card lands in. With the default two cards per panel
 * (`4n+1 -> 1, 4n+2 -> 2, 4n+3 -> 4, 4n+4 -> 5` -- track 3 is the hinge slot)
 * the mapping is the historic one, period 4. With ONE card per panel the row
 * is `left card, hinge, right card` (`2n+1 -> 1, 2n+2 -> 3`), period 2.
 */
export function duoFeedColumn(index, perPanel = DUO_FEED_DEFAULT_PER_PANEL) {
  const n = Math.max(0, Math.floor(Number(index) || 0));
  const pp = duoPerPanelOf(perPanel);
  const k = n % (pp * 2);
  // Positions before the hinge land on tracks 1..pp; positions after it skip
  // the hinge track (pp + 1) and land on pp + 2 .. 2*pp + 1.
  return k < pp ? k + 1 : k + 2;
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
 * Row-level grid style: the five tracks (two left cards, hinge, two right
 * cards) plus the explicit gaps.
 *
 * Track math: each panel's content width is `panelWidth - inset`, and the two
 * cards inside share it with two gaps (one between the cards, one at the
 * hinge edge), so a card track is `(panelWidth - inset - 2 * gap) / 2`.
 * Summed up the row is exact for symmetric and asymmetric panels alike:
 *
 *     2*tL + 2*tR + hinge + 4*gap == clientWidth - 2 * inset
 *
 * so the grid always fills the container and never wraps. The inline style
 * this returns beats `.v-row`'s flex/gap regardless of Vuetify's defaults.
 *
 * ZING-24 generalized it: `perPanel` (1-2) drives how many card tracks each
 * panel gets -- `pp` tracks per panel instead of two -- and `previewColumns`
 * (1-2) drives the preview-open single-panel row. The defaults reproduce the
 * historic five-track geometry exactly; the identity above becomes
 * `pp*tL + hinge + pp*tR + 2*pp*gap == panelLeft + panelRight - 2*inset`,
 * which the `pp = 2` case already proved.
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
  const leftTrack = Math.max(0, (Number(leftWidth) - inset - pp * g) / pp);
  const rightTrack = Math.max(0, (Number(rightWidth) - inset - pp * g) / pp);
  const left = Array.from({ length: pp }, () => `${leftTrack}px`).join(" ");
  const right = Array.from({ length: pp }, () => `${rightTrack}px`).join(" ");
  return {
    gridTemplateColumns: `${left} ${Number(hinge)}px ${right}`,
    columnGap: `${g}px`,
    rowGap: `${g}px`,
  };
}
