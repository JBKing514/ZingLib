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
 * Which grid column each card lands in: `index % 4` -> track. Track 3 is the
 * hinge slot, so the third and fourth cards of a row map to tracks 4 and 5
 * (`4n+1 -> 1, 4n+2 -> 2, 4n+3 -> 4, 4n+4 -> 5`).
 */
const DUO_FEED_COLUMNS = [1, 2, 4, 5];

export function duoFeedColumn(index) {
  const n = Math.max(0, Math.floor(Number(index) || 0));
  return DUO_FEED_COLUMNS[n % 4];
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
export function duoFeedCellStyle(index, { dualScreen = false, preview = false } = {}) {
  if (!dualScreen) return null;
  if (preview) return { minWidth: "0px", maxWidth: "none" };
  const n = Math.max(0, Math.floor(Number(index) || 0));
  return {
    gridColumn: String(duoFeedColumn(n)),
    gridRow: String(Math.floor(n / 4) + 1),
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
 */
export function duoFeedGridStyle({
  leftWidth = 0, rightWidth = 0, hinge = 27,
  gap = DUO_FEED_GAP, inset = DUO_FEED_INSET, preview = false,
} = {}) {
  const g = Number(gap) || 0;
  if (preview) {
    // `.duo-feed-left` narrows the row to the left panel's content width
    // (`max-width: calc(var(--duo-left-width, 100%) - 48px)`); two equal
    // columns with the same explicit gap sit beside each other, never stacked.
    return {
      gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
      columnGap: `${g}px`,
      rowGap: `${g}px`,
    };
  }
  const leftTrack = Math.max(0, (Number(leftWidth) - inset - 2 * g) / 2);
  const rightTrack = Math.max(0, (Number(rightWidth) - inset - 2 * g) / 2);
  return {
    gridTemplateColumns:
      `${leftTrack}px ${leftTrack}px ${Number(hinge)}px ${rightTrack}px ${rightTrack}px`,
    columnGap: `${g}px`,
    rowGap: `${g}px`,
  };
}
