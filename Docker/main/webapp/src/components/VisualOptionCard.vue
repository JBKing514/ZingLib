<template>
  <!-- ZING-34: the shared visual option card -- ONE primitive for every
       schematic picker (settings Interaction, grid density, the Dashboard
       popover's pocket row, and the planned appearance / reader reworks).
       A real <button type="button"> inside a role="radiogroup" container:
       keyboard focus + Enter/Space come from the button itself, the selected
       state is exposed with aria-pressed, and the geometry (8px rectangle,
       never a pill; theme-variable colours; compact full / pocket sizes)
       lives in the app.css `.vo-card` classes so every surface matches. -->
  <button
    type="button"
    class="vo-card"
    :class="[variant === 'pocket' ? 'vo-card--pocket' : 'vo-card--full', { 'is-selected': selected, 'is-disabled': disabled }]"
    :aria-pressed="selected ? 'true' : 'false'"
    :disabled="disabled"
    :aria-label="ariaLabel || undefined"
    :title="title || undefined"
    @click="$emit('select')"
  >
    <span class="vo-card-art" aria-hidden="true">
      <VisualOptionArt :name="art" :palette="palette" />
    </span>
    <span class="vo-card-title">{{ label }}</span>
    <span v-if="sublabel" class="vo-card-sub">{{ sublabel }}</span>
  </button>
</template>

<script>
import VisualOptionArt from "./VisualOptionArt.vue";

export default {
  name: "VisualOptionCard",
  components: { VisualOptionArt },
  props: {
    /** Illustration name (`VISUAL_OPTION_ART_NAMES` in utils/visualOptionArt.js). */
    art: { type: String, required: true },
    /** Visible label under the illustration. */
    label: { type: String, default: "" },
    /** Optional second line (e.g. the UI template's 副标题). */
    sublabel: { type: String, default: "" },
    /** Selected state: theme-tinted surface + primary border via app.css. */
    selected: { type: Boolean, default: false },
    /** `full` (settings cards, ~96px tall) or `pocket` (popover row). */
    variant: { type: String, default: "full" },
    /**
     * ZING-36: a locked option (e.g. the reading direction while the reader
     * scrolls continuously). The native disabled attribute stops clicks AND
     * focus; `.is-disabled` dims the card so the lock reads visually too.
     */
    disabled: { type: Boolean, default: false },
    /** Accessible name override (defaults to the visible label). */
    ariaLabel: { type: String, default: "" },
    /** Tooltip / extra description. */
    title: { type: String, default: "" },
    /**
     * Fixed colour palette passthrough for the theme-mode schematics
     * (ZING-35): null keeps the component's built-in `THEME_MODE_PREVIEWS`.
     */
    palette: { type: Object, default: null },
  },
  emits: ["select"],
};
</script>
