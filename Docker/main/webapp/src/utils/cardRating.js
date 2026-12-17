// Read-only rating maths for the feed card/list rating badge.
//
// The card used to mount a full interactive `<v-rating readonly>` just to
// *display* a score: 93 DOM nodes per card -- five half/full button pairs,
// hidden radios, ripple layers and aria plumbing -- 78.8% of the whole card
// (ZING-12 baseline: 118 nodes, of which the rating owned 93). These helpers
// are the pure half of the replacement badge (`CardRatingBadge.vue`): the
// star-state thresholds mirror Vuetify's `half-increments` rounding, so a
// 3.5 still draws three full stars plus one half star, and the numeric label
// keeps the old `toFixed(1)` presentation. Node contract tests import them
// directly -- no Vue/DOM dependency.

const RATING_MAX = 5;

function clampRating(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(RATING_MAX, n));
}

/**
 * The five star states for a rating value, left to right: `full` when the
 * value reaches the star, `half` when it reaches the star's midpoint,
 * otherwise `empty`. Same thresholds Vuetify's `half-increments` uses:
 * star i is full when `v >= i`, half when `v >= i - 0.5`. Out-of-range and
 * non-numeric values clamp/fall back to 0 -- five empty stars.
 */
export function ratingStarStates(value) {
  const v = clampRating(value);
  const states = [];
  for (let i = 1; i <= RATING_MAX; i += 1) {
    if (v >= i) states.push("full");
    else if (v >= i - 0.5) states.push("half");
    else states.push("empty");
  }
  return states;
}

/** The numeric label beside the stars: one decimal, same as the old span. */
export function formatRatingValue(value) {
  return Number(value).toFixed(1);
}