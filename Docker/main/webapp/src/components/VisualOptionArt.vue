<template>
  <!-- ZING-34: the shared schematic illustrations of the visual option cards.
       Every diagram paints in `currentColor` (with opacity steps for depth),
       so the card's theme variables -- not a hardcoded hue -- drive the whole
       drawing and light / dark / OLED / private modes all get it for free.
       The SVG is decorative: aria-hidden + focusable=false, the card's label
       carries the accessible name. -->
  <svg
    :viewBox="viewBoxFor(name)"
    class="vo-art"
    aria-hidden="true"
    focusable="false"
    preserveAspectRatio="xMidYMid meet"
  >
    <!-- UI template: auto -- dashed frame + corner brackets + AUTO -->
    <template v-if="name === 'ui-auto'">
      <rect x="18" y="10" width="60" height="44" rx="6" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="6 5" opacity="0.85" />
      <g fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" opacity="0.95">
        <path d="M32 22 v-6 h7" />
        <path d="M64 22 v-6 h-7" />
        <path d="M32 42 v6 h7" />
        <path d="M64 42 v6 h-7" />
      </g>
      <text x="48" y="36.5" text-anchor="middle" font-size="13" font-weight="700" fill="currentColor" letter-spacing="1.5">AUTO</text>
    </template>

    <!-- UI template: phone -- portrait phone frame + full-screen preview -->
    <template v-else-if="name === 'ui-phone'">
      <rect x="37" y="6" width="22" height="46" rx="5" fill="none" stroke="currentColor" stroke-width="2.5" />
      <rect x="40.5" y="10" width="15" height="30" rx="2" fill="currentColor" opacity="0.5" />
      <rect x="40.5" y="43" width="15" height="2.6" rx="1.3" fill="currentColor" opacity="0.85" />
      <rect x="40.5" y="47" width="9" height="2.6" rx="1.3" fill="currentColor" opacity="0.5" />
    </template>

    <!-- UI template: tablet -- landscape list grid + right parallel drawer -->
    <template v-else-if="name === 'ui-tablet'">
      <rect x="10" y="10" width="76" height="44" rx="5" fill="none" stroke="currentColor" stroke-width="2.5" />
      <g fill="currentColor" opacity="0.4">
        <rect x="16" y="16" width="10" height="9" rx="1.5" />
        <rect x="30" y="16" width="10" height="9" rx="1.5" />
        <rect x="44" y="16" width="10" height="9" rx="1.5" />
        <rect x="16" y="30" width="10" height="9" rx="1.5" />
        <rect x="30" y="30" width="10" height="9" rx="1.5" />
        <rect x="44" y="30" width="10" height="9" rx="1.5" />
        <rect x="16" y="44" width="10" height="6" rx="1.5" />
        <rect x="30" y="44" width="10" height="6" rx="1.5" />
        <rect x="44" y="44" width="10" height="6" rx="1.5" />
      </g>
      <rect x="58" y="14" width="24" height="36" rx="3" fill="currentColor" opacity="0.55" />
      <rect x="62" y="42" width="16" height="3" rx="1.5" fill="currentColor" opacity="0.95" />
    </template>

    <!-- UI template: desktop -- landscape list grid + centred hover window -->
    <template v-else-if="name === 'ui-desktop'">
      <g fill="currentColor" opacity="0.3">
        <rect x="12" y="14" width="14" height="11" rx="2" />
        <rect x="30" y="14" width="14" height="11" rx="2" />
        <rect x="52" y="14" width="14" height="11" rx="2" />
        <rect x="70" y="14" width="14" height="11" rx="2" />
        <rect x="12" y="34" width="14" height="11" rx="2" />
        <rect x="30" y="34" width="14" height="11" rx="2" />
        <rect x="52" y="34" width="14" height="11" rx="2" />
        <rect x="70" y="34" width="14" height="11" rx="2" />
        <rect x="12" y="50" width="14" height="8" rx="2" />
        <rect x="30" y="50" width="14" height="8" rx="2" />
        <rect x="52" y="50" width="14" height="8" rx="2" />
        <rect x="70" y="50" width="14" height="8" rx="2" />
      </g>
      <rect x="32" y="10" width="32" height="36" rx="4" fill="currentColor" opacity="0.6" stroke="currentColor" stroke-width="2" />
      <rect x="37" y="36" width="22" height="3.5" rx="1.75" fill="currentColor" opacity="0.95" />
    </template>

    <!-- Handedness: a COMPLETE single hand (palm + wrist + thumb + four
         fingertips) gripping the phone grid -- right hand: palm at the
         bottom-right, thumb over the right edge, fingertips wrapping the
         left edge. The left hand is the same group mirrored, so the two
         cards are exact mirror images and the thumb always rests on the
         side the value names. -->
    <template v-else-if="name === 'hand-right' || name === 'hand-left'">
      <g :transform="name === 'hand-left' ? 'scale(-1, 1) translate(-96, 0)' : undefined">
        <g fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round" opacity="0.9">
          <path d="M19 24 H36" />
          <path d="M19 36 H37" />
          <path d="M19 48 H36" />
          <path d="M20 60 H34" />
        </g>
        <rect x="30" y="8" width="36" height="64" rx="6" fill="none" stroke="currentColor" stroke-width="2.5" />
        <g fill="currentColor" opacity="0.4">
          <rect x="35" y="14" width="11" height="12" rx="2" />
          <rect x="50" y="14" width="11" height="12" rx="2" />
          <rect x="35" y="30" width="11" height="12" rx="2" />
          <rect x="50" y="30" width="11" height="12" rx="2" />
          <rect x="35" y="46" width="11" height="12" rx="2" />
          <rect x="50" y="46" width="11" height="12" rx="2" />
        </g>
        <path d="M67 71 L60 46" fill="none" stroke="currentColor" stroke-width="9" stroke-linecap="round" opacity="0.95" />
        <!-- Dashed thumb-swipe arc (requirement #3): the thumb's travel path
             across the screen face. It lives INSIDE the mirrored group, so
             the left-hand card gets the exact mirror arc for free. -->
        <path d="M61 44 Q53 35 44 39" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="4 4" opacity="0.8" />
        <ellipse cx="66" cy="78" rx="14" ry="11" fill="currentColor" opacity="0.95" />
        <!-- Wrist kept inside the 96x96 box: the round cap of a stroke-width
             12 line adds ~6px past its endpoint, so 84,91 clipped. -->
        <path d="M70 84 L82 89" fill="none" stroke="currentColor" stroke-width="12" stroke-linecap="round" opacity="0.95" />
      </g>
    </template>

    <!-- Grid density: auto -- dashed frame + AUTO -->
    <template v-else-if="name === 'grid-auto'">
      <rect x="18" y="10" width="60" height="44" rx="6" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="6 5" opacity="0.85" />
      <text x="48" y="36.5" text-anchor="middle" font-size="13" font-weight="700" fill="currentColor" letter-spacing="1.5">AUTO</text>
    </template>

    <!-- Grid density: roomy -- 2x2 large cells -->
    <template v-else-if="name === 'grid-roomy'">
      <g fill="currentColor" opacity="0.5">
        <rect x="20" y="14" width="24" height="18" rx="3" />
        <rect x="52" y="14" width="24" height="18" rx="3" />
        <rect x="20" y="36" width="24" height="18" rx="3" />
        <rect x="52" y="36" width="24" height="18" rx="3" />
      </g>
    </template>

    <!-- Grid density: standard -- 3x2 medium cells -->
    <template v-else-if="name === 'grid-standard'">
      <g fill="currentColor" opacity="0.5">
        <rect x="15" y="16" width="18" height="16" rx="2.5" />
        <rect x="39" y="16" width="18" height="16" rx="2.5" />
        <rect x="63" y="16" width="18" height="16" rx="2.5" />
        <rect x="15" y="36" width="18" height="16" rx="2.5" />
        <rect x="39" y="36" width="18" height="16" rx="2.5" />
        <rect x="63" y="36" width="18" height="16" rx="2.5" />
      </g>
    </template>

    <!-- Grid density: compact -- 4x2 small cells -->
    <template v-else-if="name === 'grid-compact'">
      <g fill="currentColor" opacity="0.5">
        <rect x="12" y="16" width="14" height="14" rx="2" />
        <rect x="31" y="16" width="14" height="14" rx="2" />
        <rect x="50" y="16" width="14" height="14" rx="2" />
        <rect x="69" y="16" width="14" height="14" rx="2" />
        <rect x="12" y="36" width="14" height="14" rx="2" />
        <rect x="31" y="36" width="14" height="14" rx="2" />
        <rect x="50" y="36" width="14" height="14" rx="2" />
        <rect x="69" y="36" width="14" height="14" rx="2" />
      </g>
    </template>

    <!-- Grid density: custom -- three horizontal slider rows -->
    <template v-else-if="name === 'grid-custom'">
      <g stroke="currentColor" stroke-width="2.5" stroke-linecap="round" opacity="0.45">
        <path d="M16 20 H80" />
        <path d="M16 32 H80" />
        <path d="M16 44 H80" />
      </g>
      <g fill="currentColor" opacity="0.95">
        <circle cx="38" cy="20" r="5" />
        <circle cx="62" cy="32" r="5" />
        <circle cx="46" cy="44" r="5" />
      </g>
    </template>
  </svg>
</template>

<script>
import { VISUAL_OPTION_ART_NAMES } from "../utils/visualOptionArt";

/**
 * Per-name aspect ratios: the landscape schematics are 96x64 (a 3:2 frame
 * that reads as a screen / grid at card size), the hands 96x96 (the grip is
 * square). The card CSS sizes the HEIGHT and lets `preserveAspectRatio`
 * letter-box the width, so a narrow phone column never overflows.
 */
const VIEW_BOXES = Object.freeze({
  "ui-auto": "0 0 96 64",
  "ui-phone": "0 0 96 64",
  "ui-tablet": "0 0 96 64",
  "ui-desktop": "0 0 96 64",
  "hand-left": "0 0 96 96",
  "hand-right": "0 0 96 96",
  "grid-auto": "0 0 96 64",
  "grid-roomy": "0 0 96 64",
  "grid-standard": "0 0 96 64",
  "grid-compact": "0 0 96 64",
  "grid-custom": "0 0 96 64",
});

export default {
  name: "VisualOptionArt",
  props: {
    /** One of `VISUAL_OPTION_ART_NAMES`. Unknown names paint nothing. */
    name: { type: String, required: true },
  },
  setup() {
    return {
      viewBoxFor: (name) => VIEW_BOXES[name] || "0 0 96 64",
      names: VISUAL_OPTION_ART_NAMES,
    };
  },
};
</script>
