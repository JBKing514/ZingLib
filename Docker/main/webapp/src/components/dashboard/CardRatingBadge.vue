<template>
  <!-- ZING-15: the read-only rating as pure presentation. The old
       `<v-rating readonly>` owned 93 DOM nodes per card (78.8% of 118 --
       five half/full button pairs, hidden radios, labels, ripple layers and
       aria plumbing) just to *show* a score. This badge is a single
       `role="img"` root carrying the whole rating as one aria-label, five
       aria-hidden glyph elements and the numeric label as a pseudo-element:
       six DOM nodes in total, no interactive control anywhere inside.
       The parent usage rows keep their historic layout classes; the scoped
       `gap: 0` cancels `ga-1` between the stars (they sit at the Vuetify
       pitch) and the numeric label re-opens the 4px gap by itself. -->
  <span
    class="card-rating-badge text-amber"
    role="img"
    :data-value="formattedValue"
    :aria-label="`Rating ${formattedValue} of 5`"
  ><i
      v-for="(state, index) in starStates"
      :key="index"
      class="mdi rating-star"
      :class="[
        state === 'empty' ? 'mdi-star-outline' : 'mdi-star',
        { 'rating-star--half': state === 'half' },
      ]"
      aria-hidden="true"
    /></span>
</template>

<script>
import { formatRatingValue, ratingStarStates } from "../../utils/cardRating";

// Pure presentational: the value is passed in already resolved, so this never
// touches a store. `mdi-star` / `mdi-star-outline` reuse the app's existing
// `@mdi/font` bundle -- no new dependency, and the half star is painted as the
// outline glyph with a clipped solid glyph over its left half, the same
// "left solid + right outline" look Vuetify's `mdi-star-half-full` gave.
export default {
  name: "CardRatingBadge",
  props: {
    value: { type: Number, required: true },
  },
  computed: {
    starStates() {
      return ratingStarStates(this.value);
    },
    formattedValue() {
      return formatRatingValue(this.value);
    },
  },
};
</script>

<style scoped>
/* Vuetify's amber utility is a static colour (`.text-amber { color: #ffc107 }`),
   identical across light/dark/OLED -- exactly what the old `color="amber"`
   rating resolved to in every theme. The badge root keeps that colour for the
   stars; the numeric label overrides it below. */
.card-rating-badge {
  gap: 0;
}

/* Baseline geometry (measured on the running 1.2.6-beta build): glyph boxes
   are 15px wide inside 12px slots, so every star overflowed 3px into its
   neighbour -- that overlap IS the 12px pitch. The negative margin reproduces
   the pitch without Vuetify's button chrome. */
.rating-star {
  position: relative;
  font-size: 15px;
  line-height: 15px;
  margin-right: -3px;
}

/* Vuetify centred the 15px glyph inside its 12px button, so the baseline's
   first icon started 1.5px LEFT of the rating container (icon boxes at
   31.5/43.5/... against a container at 33). Shifting the group by the same
   amount keeps the measured star positions pixel-identical; the value's
   left margin below absorbs the last star's overflow so the numeric label
   lands on the baseline x too. */
.rating-star:first-child {
  margin-left: -1.5px;
}

/* Half star: the `::before` outline glyph (from `.mdi-star-outline`) stays as
   the base; a clipped solid `mdi-star` (F04CE) paints the left half over it.
   Pseudo-elements add no DOM nodes. Font metrics mirror `.mdi::before`. */
.rating-star--half::after {
  content: "\F04CE";
  font: normal normal normal 24px/1 "Material Design Icons";
  font-size: inherit;
  line-height: inherit;
  position: absolute;
  left: 0;
  top: 0;
  clip-path: polygon(0 0, 50% 0, 50% 100%, 0 100%);
}

/* The numeric label -- a pseudo-element so the badge stays root + five stars.
   Typography mirrors the old `text-caption text-medium-emphasis` span: Vuetify
   4 ships no `.text-caption` rule, so that span rendered at the inherited
   16px/24px with the medium-emphasis colour; the pseudo-element inherits the
   same font and reproduces the colour declaration verbatim. The 4px left
   margin re-opens the gap the old row's `ga-1` had between rating and value. */
.card-rating-badge::after {
  content: attr(data-value);
  /* The baseline row put the value 4px past the 60px rating container --
     which is 2.5px past the last glyph's ink (it overflows the container).
     Here the star group's margin box ends 3px before its ink (the -3px
     pitch margin), so 3px + 2.5px lands the value on the same x. */
  margin-left: 5.5px;
  color: color-mix(in srgb, rgb(var(--v-theme-on-background)) calc(var(--v-medium-emphasis-opacity) * 100%), transparent);
}
</style>