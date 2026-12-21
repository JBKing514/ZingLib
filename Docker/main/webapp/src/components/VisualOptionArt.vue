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
      <rect x="8" y="6" width="80" height="52" rx="5" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="6 5" opacity="0.85" />
      <g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" opacity="0.95">
        <path d="M32 22 v-6 h7" />
        <path d="M64 22 v-6 h-7" />
        <path d="M32 42 v6 h7" />
        <path d="M64 42 v6 h-7" />
      </g>
      <text x="48" y="36.5" text-anchor="middle" font-size="13" font-weight="700" fill="currentColor" letter-spacing="1.5">AUTO</text>
    </template>

    <!-- UI template: phone -- ZING-36 visual finish: a ~9:16 portrait handset
         (27x48, rx 4.5), full and legible instead of a narrow remote. -->
    <template v-else-if="name === 'ui-phone'">
      <rect x="34.5" y="8" width="27" height="48" rx="4.5" fill="none" stroke="currentColor" stroke-width="2" />
      <rect x="37.5" y="12" width="21" height="32" rx="2" fill="currentColor" opacity="0.45" />
      <rect x="37.5" y="47" width="21" height="2.6" rx="1.3" fill="currentColor" opacity="0.85" />
      <rect x="37.5" y="51" width="12" height="2.6" rx="1.3" fill="currentColor" opacity="0.5" />
    </template>

    <!-- UI template: tablet -- landscape list grid + right parallel drawer -->
    <template v-else-if="name === 'ui-tablet'">
      <rect x="10" y="10" width="76" height="44" rx="5" fill="none" stroke="currentColor" stroke-width="2" />
      <g fill="currentColor" opacity="0.45">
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
      <rect x="58" y="14" width="24" height="36" rx="3" fill="currentColor" opacity="0.45" />
      <rect x="62" y="42" width="16" height="3" rx="1.5" fill="currentColor" opacity="0.95" />
    </template>

    <!-- UI template: desktop -- landscape frame + outer grid + centred hover window -->
    <template v-else-if="name === 'ui-desktop'">
      <rect x="10" y="10" width="76" height="44" rx="5" fill="none" stroke="currentColor" stroke-width="2" />
      <g fill="currentColor" opacity="0.45">
        <rect x="15" y="16" width="12" height="9" rx="1.5" />
        <rect x="69" y="16" width="12" height="9" rx="1.5" />
        <rect x="15" y="29" width="12" height="9" rx="1.5" />
        <rect x="69" y="29" width="12" height="9" rx="1.5" />
        <rect x="15" y="42" width="12" height="6" rx="1.5" />
        <rect x="69" y="42" width="12" height="6" rx="1.5" />
      </g>
      <rect x="31" y="14" width="34" height="36" rx="3" fill="currentColor" fill-opacity="0.3" stroke="currentColor" stroke-width="2" />
      <rect x="36" y="19" width="24" height="19" rx="2" fill="currentColor" opacity="0.45" />
      <rect x="36" y="42" width="18" height="3" rx="1.5" fill="currentColor" opacity="0.95" />
    </template>

    <!-- UI template: dual pane -- ZING-47: ONE landscape frame split by a
         seam: the left half a gallery grid, the right half a preview panel
         (cover block + two text lines). The generalized Surface Duo
         arrangement; same canvas / stroke ladder / opacity steps as the rest. -->
    <template v-else-if="name === 'ui-dual'">
      <rect x="10" y="10" width="76" height="44" rx="5" fill="none" stroke="currentColor" stroke-width="2" />
      <line x1="56" y1="12" x2="56" y2="52" stroke="currentColor" stroke-width="1.5" opacity="0.8" />
      <g fill="currentColor" opacity="0.45">
        <rect x="15" y="15" width="10" height="9" rx="1.5" />
        <rect x="28" y="15" width="10" height="9" rx="1.5" />
        <rect x="41" y="15" width="10" height="9" rx="1.5" />
        <rect x="15" y="28" width="10" height="9" rx="1.5" />
        <rect x="28" y="28" width="10" height="9" rx="1.5" />
        <rect x="41" y="28" width="10" height="9" rx="1.5" />
        <rect x="15" y="41" width="10" height="7" rx="1.5" />
        <rect x="28" y="41" width="10" height="7" rx="1.5" />
      </g>
      <rect x="60" y="15" width="22" height="24" rx="2" fill="currentColor" opacity="0.45" />
      <rect x="60" y="43" width="16" height="3" rx="1.5" fill="currentColor" opacity="0.95" />
      <rect x="60" y="48" width="10" height="3" rx="1.5" fill="currentColor" opacity="0.5" />
    </template>

    <!-- Handedness: unified right palm + wrist + thumb gripping the phone
         bezel with four bezel-hugging fingertips and a clear dashed swipe arc;
         left-handed card mirrors the exact same group across x=48. -->
    <template v-else-if="name === 'hand-right' || name === 'hand-left'">
      <g :transform="name === 'hand-left' ? 'scale(-1, 1) translate(-96, 0)' : undefined">
        <rect x="25" y="5" width="40" height="66" rx="6.5" fill="none" stroke="currentColor" stroke-width="2" />
        <g fill="currentColor" opacity="0.3">
          <rect x="30.5" y="11.5" width="12.5" height="12.5" rx="2" />
          <rect x="47" y="11.5" width="12.5" height="12.5" rx="2" />
          <rect x="30.5" y="28" width="12.5" height="12.5" rx="2" />
          <rect x="47" y="28" width="12.5" height="12.5" rx="2" />
          <rect x="30.5" y="44.5" width="12.5" height="12.5" rx="2" />
          <rect x="47" y="44.5" width="12.5" height="12.5" rx="2" />
        </g>
        <path
          d="M65 23 C74 28 79 39 79 54 C79 68 74 78 67 84 L67 90 A2 2 0 0 1 65 92 H47 A2 2 0 0 1 45 90 L45 82 C39 79.5 35.5 75.5 34 71 H58.5 A6.5 6.5 0 0 0 65 64.5 V59 C63 54 59.5 51 54.5 48.5 C49.5 46 46.5 43.5 46.2 39.8 C46 35.8 49.5 33.2 53.8 34.4 C61 36.4 67.5 42 71.5 48.5"
          fill="currentColor"
          fill-opacity="0.3"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <g fill="currentColor" fill-opacity="0.45" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
          <path d="M25 17 H20.5 A3.6 3.6 0 0 0 20.5 24.2 H25 Z" />
          <path d="M25 27 H19 A3.7 3.7 0 0 0 19 34.4 H25 Z" />
          <path d="M25 37 H20 A3.6 3.6 0 0 0 20 44.2 H25 Z" />
          <path d="M25 47 H21.5 A3.4 3.4 0 0 0 21.5 53.8 H25 Z" />
        </g>
        <path
          d="M34 42 C35.5 30 44 24.5 54 26"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-dasharray="4.5 4"
          opacity="0.92"
        />
      </g>
    </template>

    <!-- ZING-36 visual finish: the five density schematics share ONE canvas
         (80x52, rx 5) so density reads as quantity / size / spacing, never as
         a different canvas. roomy 2x2 wide gaps, standard 3x3 medium,
         compact 4x4 tight, custom three slider rows, auto the dashed frame. -->
    <!-- Grid density: auto -- dashed frame + AUTO -->
    <template v-else-if="name === 'grid-auto'">
      <rect x="8" y="6" width="80" height="52" rx="5" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="6 5" opacity="0.85" />
      <text x="48" y="36.5" text-anchor="middle" font-size="13" font-weight="700" fill="currentColor" letter-spacing="1.5">AUTO</text>
    </template>

    <!-- Grid density: roomy -- 2x2 large cells + wide spacing -->
    <template v-else-if="name === 'grid-roomy'">
      <rect x="8" y="6" width="80" height="52" rx="5" fill="none" stroke="currentColor" stroke-width="2" opacity="0.85" />
      <g fill="currentColor" opacity="0.45">
        <rect x="16" y="12" width="26" height="16" rx="2" />
        <rect x="54" y="12" width="26" height="16" rx="2" />
        <rect x="16" y="36" width="26" height="16" rx="2" />
        <rect x="54" y="36" width="26" height="16" rx="2" />
      </g>
    </template>

    <!-- Grid density: standard -- 3x3 medium cells + medium spacing -->
    <template v-else-if="name === 'grid-standard'">
      <rect x="8" y="6" width="80" height="52" rx="5" fill="none" stroke="currentColor" stroke-width="2" opacity="0.85" />
      <g fill="currentColor" opacity="0.45">
        <rect x="15" y="10" width="18" height="12" rx="2" />
        <rect x="39" y="10" width="18" height="12" rx="2" />
        <rect x="63" y="10" width="18" height="12" rx="2" />
        <rect x="15" y="26" width="18" height="12" rx="2" />
        <rect x="39" y="26" width="18" height="12" rx="2" />
        <rect x="63" y="26" width="18" height="12" rx="2" />
        <rect x="15" y="42" width="18" height="12" rx="2" />
        <rect x="39" y="42" width="18" height="12" rx="2" />
        <rect x="63" y="42" width="18" height="12" rx="2" />
      </g>
    </template>

    <!-- Grid density: compact -- 4x4 small cells + tight spacing -->
    <template v-else-if="name === 'grid-compact'">
      <rect x="8" y="6" width="80" height="52" rx="5" fill="none" stroke="currentColor" stroke-width="2" opacity="0.85" />
      <g fill="currentColor" opacity="0.45">
        <rect x="14.5" y="9.5" width="13" height="9" rx="2" />
        <rect x="32.5" y="9.5" width="13" height="9" rx="2" />
        <rect x="50.5" y="9.5" width="13" height="9" rx="2" />
        <rect x="68.5" y="9.5" width="13" height="9" rx="2" />
        <rect x="14.5" y="21.5" width="13" height="9" rx="2" />
        <rect x="32.5" y="21.5" width="13" height="9" rx="2" />
        <rect x="50.5" y="21.5" width="13" height="9" rx="2" />
        <rect x="68.5" y="21.5" width="13" height="9" rx="2" />
        <rect x="14.5" y="33.5" width="13" height="9" rx="2" />
        <rect x="32.5" y="33.5" width="13" height="9" rx="2" />
        <rect x="50.5" y="33.5" width="13" height="9" rx="2" />
        <rect x="68.5" y="33.5" width="13" height="9" rx="2" />
        <rect x="14.5" y="45.5" width="13" height="9" rx="2" />
        <rect x="32.5" y="45.5" width="13" height="9" rx="2" />
        <rect x="50.5" y="45.5" width="13" height="9" rx="2" />
        <rect x="68.5" y="45.5" width="13" height="9" rx="2" />
      </g>
    </template>

    <!-- Grid density: custom -- three horizontal slider rows -->
    <template v-else-if="name === 'grid-custom'">
      <rect x="8" y="6" width="80" height="52" rx="5" fill="none" stroke="currentColor" stroke-width="2" opacity="0.85" />
      <g stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.45">
        <path d="M18 20 H78" />
        <path d="M18 32 H78" />
        <path d="M18 44 H78" />
      </g>
      <g fill="currentColor" opacity="0.95">
        <circle cx="38" cy="20" r="4.5" />
        <circle cx="62" cy="32" r="4.5" />
        <circle cx="46" cy="44" r="4.5" />
      </g>
    </template>

    <!-- ZING-35 theme mode: three mini-window schematics. Unlike every other
         schematic these paint REAL colours (a light preview must stay light
         on a dark installation), so they read the fixed palettes from
         `THEME_MODE_PREVIEWS` -- passed in via the `palette` prop or the
         built-in default for the branch. Window = frame + top bar + sidebar +
         gallery grid cells; `theme-system` splits one window light/dark. -->
    <template v-else-if="name === 'theme-light' || name === 'theme-dark'">
      <rect x="4" y="6" width="88" height="52" rx="5" :fill="pv(name).bg" :stroke="pv(name).frame" stroke-width="2" />
      <rect x="7" y="9" width="82" height="9" rx="3" :fill="pv(name).topbar" />
      <rect x="7" y="21" width="20" height="34" rx="3" :fill="pv(name).sidebar" :stroke="pv(name).frame" stroke-width="1.5" opacity="0.9" />
      <g :fill="pv(name).cell">
        <rect x="31" y="21" width="17" height="15" rx="2" />
        <rect x="52" y="21" width="17" height="15" rx="2" />
        <rect x="73" y="21" width="13" height="15" rx="2" />
        <rect x="31" y="40" width="17" height="15" rx="2" />
        <rect x="52" y="40" width="17" height="15" rx="2" />
        <rect x="73" y="40" width="13" height="15" rx="2" />
      </g>
    </template>

    <template v-else-if="name === 'theme-system'">
      <!-- ZING-35 AB round: ONE unified 88x52 window split by a straight seam
           at x=48 -- the reference's "single window, light left / dark right".
           Two rounded halves with their own sidebars read as two patched
           windows and lost the outer frame on light cards; the half-window
           <path>s below keep the rounded OUTER corners and flat inner edges
           (no clipPath, so no id collisions between instances). -->
      <path d="M48 6 H10 A6 6 0 0 0 4 12 V52 A6 6 0 0 0 10 58 H48 Z" :fill="modeLight.bg" />
      <path d="M48 6 H86 A6 6 0 0 1 92 12 V52 A6 6 0 0 1 86 58 H48 Z" :fill="modeDark.bg" />
      <path d="M48 9 H10 A3 3 0 0 0 7 12 V15 A3 3 0 0 0 10 18 H48 Z" :fill="modeLight.topbar" />
      <path d="M48 9 H86 A3 3 0 0 1 89 12 V15 A3 3 0 0 1 86 18 H48 Z" :fill="modeDark.topbar" />
      <rect x="7" y="21" width="18" height="34" rx="3" :fill="modeLight.sidebar" :stroke="modeLight.frame" stroke-width="1.5" opacity="0.9" />
      <g :fill="modeLight.cell">
        <rect x="29" y="21" width="16" height="15" rx="2" />
        <rect x="29" y="40" width="16" height="15" rx="2" />
      </g>
      <g :fill="modeDark.cell">
        <rect x="51" y="21" width="16" height="15" rx="2" />
        <rect x="71" y="21" width="17" height="15" rx="2" />
        <rect x="51" y="40" width="16" height="15" rx="2" />
        <rect x="71" y="40" width="17" height="15" rx="2" />
      </g>
      <line x1="48" y1="6" x2="48" y2="58" :stroke="pv(name).frame" stroke-width="1.5" />
      <rect x="4" y="6" width="88" height="52" rx="5" fill="none" :stroke="pv(name).frame" stroke-width="2" />
    </template>

    <!-- ZING-36 reader mode: paged -- ONE page frame with a turn arrow on
         either side: the page flips, it does not flow. -->
    <template v-else-if="name === 'reader-mode-paged'">
      <rect x="31" y="9" width="34" height="46" rx="3" fill="currentColor" fill-opacity="0.3" stroke="currentColor" stroke-width="2" />
      <line x1="48" y1="13" x2="48" y2="51" stroke="currentColor" stroke-width="1.5" opacity="0.4" />
      <g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity="0.9">
        <path d="M27 25 L17 32 L27 39" />
        <path d="M69 25 L79 32 L69 39" />
      </g>
    </template>

    <!-- ZING-36 reader mode: continuous -- pages stacked vertically with an
         upward scroll arrow: the strip flows, nothing flips. -->
    <template v-else-if="name === 'reader-mode-continuous'">
      <g fill="currentColor">
        <rect x="26" y="6" width="34" height="14" rx="3" opacity="0.45" />
        <rect x="26" y="24" width="34" height="14" rx="3" opacity="0.3" />
        <rect x="26" y="42" width="34" height="14" rx="3" opacity="0.18" />
      </g>
      <g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity="0.9">
        <path d="M74 46 V20" />
        <path d="M68 27 L74 19 L80 27" />
      </g>
    </template>

    <!-- ZING-36 reader direction: LTR -- pages numbered 1 | 2 in reading
         order with a right-pointing arrow below them. -->
    <template v-else-if="name === 'reader-dir-ltr'">
      <g fill="currentColor" fill-opacity="0.3" stroke="currentColor" stroke-width="2">
        <rect x="16" y="8" width="28" height="38" rx="3" />
        <rect x="52" y="8" width="28" height="38" rx="3" />
      </g>
      <g fill="currentColor" font-size="15" font-weight="700" text-anchor="middle">
        <text x="30" y="32">1</text>
        <text x="66" y="32">2</text>
      </g>
      <g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity="0.9">
        <path d="M22 56 H70" />
        <path d="M63 50 L71 56 L63 62" />
      </g>
    </template>

    <!-- ZING-36 reader direction: RTL -- the SAME two pages numbered 2 | 1
         (the later page leads on the left) with a left-pointing arrow. -->
    <template v-else-if="name === 'reader-dir-rtl'">
      <g fill="currentColor" fill-opacity="0.3" stroke="currentColor" stroke-width="2">
        <rect x="16" y="8" width="28" height="38" rx="3" />
        <rect x="52" y="8" width="28" height="38" rx="3" />
      </g>
      <g fill="currentColor" font-size="15" font-weight="700" text-anchor="middle">
        <text x="30" y="32">2</text>
        <text x="66" y="32">1</text>
      </g>
      <g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity="0.9">
        <path d="M74 56 H26" />
        <path d="M33 50 L25 56 L33 62" />
      </g>
    </template>

    <!-- ZING-36 image fit: contain -- a SMALL complete page centred inside
         the frame: every pixel visible, letterboxed on every side. -->
    <template v-else-if="name === 'reader-fit-contain'">
      <rect x="24" y="6" width="48" height="52" rx="5" fill="none" stroke="currentColor" stroke-width="2" opacity="0.85" />
      <rect x="36" y="16" width="24" height="32" rx="3" fill="currentColor" fill-opacity="0.45" stroke="currentColor" stroke-width="1.5" />
    </template>

    <!-- ZING-36 image fit: width -- the page spreads edge to edge sideways
         (double-headed horizontal arrow): width fills, height may crop. -->
    <template v-else-if="name === 'reader-fit-width'">
      <rect x="24" y="6" width="48" height="52" rx="5" fill="none" stroke="currentColor" stroke-width="2" opacity="0.85" />
      <rect x="25" y="16" width="46" height="28" rx="3" fill="currentColor" fill-opacity="0.45" stroke="currentColor" stroke-width="1.5" />
      <g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.95">
        <path d="M34 30 H62" />
        <path d="M40 25 L33 30 L40 35" />
        <path d="M56 25 L63 30 L56 35" />
      </g>
    </template>

    <!-- ZING-36 image fit: height -- the page spreads edge to edge vertically
         (double-headed vertical arrow): height fills, width may crop. -->
    <template v-else-if="name === 'reader-fit-height'">
      <rect x="24" y="6" width="48" height="52" rx="5" fill="none" stroke="currentColor" stroke-width="2" opacity="0.85" />
      <rect x="34" y="7" width="28" height="50" rx="3" fill="currentColor" fill-opacity="0.45" stroke="currentColor" stroke-width="1.5" />
      <g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.95">
        <path d="M48 15 V49" />
        <path d="M43 22 L48 15 L53 22" />
        <path d="M43 42 L48 49 L53 42" />
      </g>
    </template>

    <!-- ZING-36 spread mode: single -- a landscape screen holding ONE centred
         page. -->
    <template v-else-if="name === 'reader-spread-single'">
      <rect x="10" y="12" width="76" height="40" rx="5" fill="none" stroke="currentColor" stroke-width="2" opacity="0.85" />
      <rect x="33" y="14" width="30" height="36" rx="3" fill="currentColor" fill-opacity="0.45" stroke="currentColor" stroke-width="1.5" />
      <text x="48" y="37" text-anchor="middle" font-size="14" font-weight="700" fill="currentColor">1</text>
    </template>

    <!-- ZING-36 spread mode: double -- the SAME landscape screen holding TWO
         pages side by side (1 | 2). -->
    <template v-else-if="name === 'reader-spread-double'">
      <rect x="10" y="12" width="76" height="40" rx="5" fill="none" stroke="currentColor" stroke-width="2" opacity="0.85" />
      <g fill="currentColor" fill-opacity="0.45" stroke="currentColor" stroke-width="1.5">
        <rect x="19" y="14" width="26" height="34" rx="3" />
        <rect x="51" y="14" width="26" height="34" rx="3" />
      </g>
      <g fill="currentColor" font-size="14" font-weight="700" text-anchor="middle">
        <text x="32" y="36">1</text>
        <text x="64" y="36">2</text>
      </g>
    </template>
  </svg>
</template>

<script>
import { VISUAL_OPTION_ART_NAMES } from "../utils/visualOptionArt";
import { THEME_MODE_PREVIEWS } from "../utils/themePalette";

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
  "ui-dual": "0 0 96 64",
  "hand-left": "0 0 96 96",
  "hand-right": "0 0 96 96",
  "grid-auto": "0 0 96 64",
  "grid-roomy": "0 0 96 64",
  "grid-standard": "0 0 96 64",
  "grid-compact": "0 0 96 64",
  "grid-custom": "0 0 96 64",
  "theme-light": "0 0 96 64",
  "theme-dark": "0 0 96 64",
  "theme-system": "0 0 96 64",
  "reader-mode-paged": "0 0 96 64",
  "reader-mode-continuous": "0 0 96 64",
  "reader-dir-ltr": "0 0 96 64",
  "reader-dir-rtl": "0 0 96 64",
  "reader-fit-contain": "0 0 96 64",
  "reader-fit-width": "0 0 96 64",
  "reader-fit-height": "0 0 96 64",
  "reader-spread-single": "0 0 96 64",
  "reader-spread-double": "0 0 96 64",
});

export default {
  name: "VisualOptionArt",
  props: {
    /** One of `VISUAL_OPTION_ART_NAMES`. Unknown names paint nothing. */
    name: { type: String, required: true },
    /**
     * Fixed colour palette for the theme-mode schematics (ZING-35): the
     * mini-window preview must show what light / dark LOOK like, not inherit
     * the live theme. Null falls back to the built-in `THEME_MODE_PREVIEWS`
     * entry for the branch; every currentColor schematic ignores it.
     */
    palette: { type: Object, default: null },
  },
  setup(props) {
    return {
      viewBoxFor: (name) => VIEW_BOXES[name] || "0 0 96 64",
      names: VISUAL_OPTION_ART_NAMES,
      modeLight: THEME_MODE_PREVIEWS.light,
      modeDark: THEME_MODE_PREVIEWS.dark,
      // The art names carry a `theme-` prefix while THEME_MODE_PREVIEWS is
      // keyed light / dark / system: strip the prefix before the lookup, or
      // the documented null-palette fallback degrades to an empty object and
      // the mini-window paints blank (AB round 1).
      pv: (name) =>
        props.palette ||
        THEME_MODE_PREVIEWS[String(name || "").replace(/^theme-/, "")] ||
        {},
    };
  },
};
</script>
