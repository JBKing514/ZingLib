// ZING-15: the read-only rating badge -- the pure-display replacement for the
// `<v-rating readonly half-increments>` widget that owned 93 of every rated
// card's 118 DOM nodes (ZING-12 baseline: five half/full button pairs, hidden
// radios, labels, ripple layers and aria plumbing just to SHOW a score).
//
// Pins:
//   * the star-state maths at every half-increment boundary (0 / 0.5 / 3.5 /
//     5.0, plus 3.7 and out-of-range values);
//   * the badge's DOM budget -- one root + five glyph elements, the numeric
//     label rendered as a pseudo-element -- which is what takes a rated card
//     from 118 nodes down to <= 28;
//   * no interactive control, no new icon dependency, one merged aria-label;
//   * the interactive `<v-rating>` inside PreviewCard stays untouched.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

import { formatRatingValue, ratingStarStates } from "./src/utils/cardRating.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const badge = read("./src/components/dashboard/CardRatingBadge.vue");
const preview = read("./src/components/dashboard/PreviewCard.vue");
const dash = read("./src/views/DashboardScopePage.vue");
const card = read("./src/components/dashboard/FeedCard.vue");
const badgeTemplate = badge.match(/<template>[\s\S]*?<\/template>/)[0]
  .replace(/<!--[\s\S]*?-->/g, "");

test("star states follow the half-increment thresholds at every boundary", () => {
  assert.deepEqual(ratingStarStates(0), ["empty", "empty", "empty", "empty", "empty"]);
  assert.deepEqual(ratingStarStates(0.5), ["half", "empty", "empty", "empty", "empty"]);
  assert.deepEqual(ratingStarStates(1), ["full", "empty", "empty", "empty", "empty"]);
  assert.deepEqual(ratingStarStates(3.5), ["full", "full", "full", "half", "empty"]);
  assert.deepEqual(ratingStarStates(4), ["full", "full", "full", "full", "empty"]);
  assert.deepEqual(ratingStarStates(5), ["full", "full", "full", "full", "full"]);
  // A 3.7 shows "3.7" as the number but three full stars + one half: the
  // stars round by threshold, the label never lies.
  assert.deepEqual(ratingStarStates(3.7), ["full", "full", "full", "half", "empty"]);
  assert.equal(formatRatingValue(3.7), "3.7");
  assert.equal(formatRatingValue(0.5), "0.5");
});

test("out-of-range and non-numeric values clamp or fall back to zero", () => {
  assert.deepEqual(ratingStarStates(-2), ["empty", "empty", "empty", "empty", "empty"]);
  assert.deepEqual(ratingStarStates(7.2), ["full", "full", "full", "full", "full"]);
  assert.deepEqual(ratingStarStates(null), ["empty", "empty", "empty", "empty", "empty"]);
  assert.deepEqual(ratingStarStates(undefined), ["empty", "empty", "empty", "empty", "empty"]);
  assert.deepEqual(ratingStarStates("abc"), ["empty", "empty", "empty", "empty", "empty"]);
  assert.equal(formatRatingValue(0), "0.0");
  assert.equal(formatRatingValue(5), "5.0");
});

test("the badge is pure presentation: no interactive control, one aria-label", () => {
  assert.doesNotMatch(badgeTemplate, /<v-btn|<v-icon|<button|<input|<label|<textarea|<select/,
    "no interactive element inside the badge");
  assert.doesNotMatch(badgeTemplate, /ripple|\bradio\b/i, "no ripple layer, no hidden radios");
  assert.match(badgeTemplate, /v-for="\(state, index\) in starStates"/,
    "the five stars render from a single loop");
  assert.equal((badgeTemplate.match(/aria-hidden="true"/g) || []).length, 1,
    "the star loop marks its glyph elements aria-hidden");
  assert.match(badgeTemplate, /role="img"/, "the badge presents as one image");
  assert.equal((badgeTemplate.match(/:aria-label=/g) || []).length, 1,
    "a single merged aria-label on the root");
  assert.match(badgeTemplate, /Rating \$\{formattedValue\} of 5/,
    "the aria-label carries the whole rating");
});

test("the badge DOM budget: root + five stars, the value is a pseudo-element", () => {
  // Runtime node count: one root span + five <i> glyphs = 6 DOM nodes; the
  // numeric label is `content: attr(data-value)` on ::after, so neither an
  // element nor a text node carries it. Well inside the <= 8 budget, and the
  // reason a rated card lands at <= 28 nodes (ZING-15 acceptance).
  const elements = badgeTemplate.match(/<(span|i)\b/g) || [];
  assert.equal(elements.length, 2, "the template declares exactly a root span and one star element");
  assert.equal((badgeTemplate.match(/v-for=/g) || []).length, 1,
    "the only loop is the star loop -- nothing multiplies the node count");
  assert.match(badge, /content: attr\(data-value\)/, "the numeric label renders from data-value");
  assert.match(badge, /:data-value="formattedValue"/, "the root carries the value for the pseudo-element");
});

test("the half star is an outline base + clipped solid glyph, existing font only", () => {
  assert.match(badge, /\.rating-star--half::after/, "the half overlay is a pseudo-element (no DOM node)");
  assert.match(badge, /content: "\\F04CE"/, "the mdi-star codepoint from the installed @mdi/font bundle");
  assert.match(badge, /clip-path: polygon\(0 0, 50% 0, 50% 100%, 0 100%\)/, "only the left half paints");
  // The base glyph selection must NOT be satisfiable by the empty branch
  // alone: only `full` picks the solid glyph, half AND empty share the
  // outline base -- otherwise a half star paints solid-over-solid and reads
  // as a full star (the ZING-15 review regression).
  assert.match(badgeTemplate, /state === 'full' \? 'mdi-star' : 'mdi-star-outline'/,
    "only the full state picks the solid glyph; half and empty share the outline base");
  assert.match(badgeTemplate, /\{ 'rating-star--half': state === 'half' \}/,
    "the half modifier (clipped solid overlay on the outline base) rides on the half state");
  assert.doesNotMatch(badgeTemplate, /state === 'empty' \? 'mdi-star-outline' : 'mdi-star'/,
    "the inverted ternary that made half stars read as full stars is gone");
  assert.doesNotMatch(badge, /@mdi\/js|materialdesignicons\.css|import .*font/,
    "no new icon dependency -- the global @mdi/font classes do the work");
});

test("both read-only usages moved off <v-rating>; PreviewCard keeps its interactive one", () => {
  assert.doesNotMatch(dash, /<v-rating/, "the dashboard page keeps no read-only rating");
  assert.doesNotMatch(card, /<v-rating/, "the grid card uses the badge");
  assert.match(dash, /<CardRatingBadge[\s\S]{0,220}?list-rating-row/,
    "the list row renders the badge with its historic classes");
  assert.match(card, /<CardRatingBadge[\s\S]{0,220}?ga-1 mt-1/,
    "the grid card renders the badge with its historic classes");
  assert.match(preview, /<v-rating/, "the preview card keeps its rating widget");
  assert.match(preview, /:readonly="!canRateItem"/, "still interactive where the user can rate");
});