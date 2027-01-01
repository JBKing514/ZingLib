<template>
  <!-- ZING-15: the grid card, extracted from DashboardScopePage's monolithic
       `v-for`. The split of responsibilities:

       * This component owns everything a card DISPLAYS. `getGalleryTitle`,
         `itemSubtitle`, `itemRatingValue`, `categoryLabel`/`categoryBadgeStyle`,
         `itemProgressPercent` and `t` are called right here in the template,
         so every read runs inside THIS render effect -- a per-key progress
         publish, a `lang` switch or an in-place `config.*` edit re-renders
         only the card that reads it (the ZING-14 per-key contract), and the
         card's own `v-memo` never freezes those updates: the memo gates only
         parent-driven re-renders, never the component's own reactive deps.
       * The parent owns the grid GEOMETRY (`v-row`/`v-col` styles) and the
         gesture bookkeeping. No layout value (`showMobilePreview`, hover
         state, dialog state) is ever passed in or watched here: toggling the
         preview pane changes only the column styles, so an unchanged card is
         not patched at all.
       * Every gesture leaves through an emitted event with the original
         arguments -- `event.currentTarget` is still this card's root element
         during the synchronous forwarding, so the long-press `.card-pressing`
         mark keeps writing straight to the DOM. -->
  <v-card
    class="home-card"
    :class="{ compact: viewMode === 'compact' }"
    variant="flat"
    :ref="attachCard"
    @touchstart.passive="onTouchStart"
    @touchmove.passive="onTouchMove"
    @touchend.passive="onTouchEnd"
    @touchcancel.passive="onTouchCancel"
    @contextmenu.prevent
    @mouseenter="onMouseEnter"
    @mousemove="onMouseMove"
    @mouseleave="onMouseLeave"
    @click="onClick"
  >
    <div class="cover-anchor">
      <div class="cover-ph">
        <template v-if="item.source === 'folder'">
          <v-icon size="40" color="amber">mdi-folder-multiple-image</v-icon>
        </template>
        <template v-else>
          <FeedCoverImage v-if="item.thumb_url" :item="item" :cover-key="previewKey" :deferred-keys="deferredKeys" alt="cover" class="cover-img" loading="lazy" draggable="false" @dragstart.prevent @load="onCoverLoad" @error="onCoverError" />
          <v-icon v-else size="30">mdi-image-outline</v-icon>
        </template>
        <div class="cover-guard" @contextmenu.prevent />
        <!-- The progress capsule mirrors the category capsule across the cover:
             category is bottom-right, so progress takes bottom-left. -->
        <CardProgressBadge
          v-if="itemProgressPercent(item) !== null"
          class="progress-badge-anchor"
          :percent="itemProgressPercent(item)"
          :title="t('home.progress.title', { percent: itemProgressPercent(item) })"
        />
        <!-- ZING-30: the capsule is width-capped inside the cover and
             ellipsizes a long category name; the title carries the full
             name for the hover / long-press hint. -->
        <div
          v-if="categoryLabel(item)"
          class="cat-badge"
          :style="categoryBadgeStyle(item)"
          :title="categoryLabel(item)"
        >{{ categoryLabel(item) }}</div>
      </div>
      <div v-if="viewMode === 'compact'" class="cover-title-overlay">{{ getGalleryTitle(item) }}</div>
    </div>
    <div v-if="viewMode !== 'compact'" class="pa-2">
      <div v-if="item.source !== 'folder'" class="text-body-2 font-weight-medium text-truncate cover-link-title d-block">{{ getGalleryTitle(item) }}</div>
      <div v-else class="text-body-2 font-weight-medium text-truncate cover-link-title d-block">{{ getGalleryTitle(item) }}</div>
      <!-- ZING-30: the full view's subtitle drops the redundant "Local"
           source word and the category text (the cover badge spells the
           category out); time and the configured page count remain. -->
      <div class="text-caption text-medium-emphasis text-truncate">{{ itemSubtitle(item, { omitCategory: true, omitSource: true }) }}</div>
      <CardRatingBadge v-if="itemRatingValue(item) !== null" class="d-flex align-center ga-1 mt-1" :value="itemRatingValue(item)" />
    </div>
  </v-card>
</template>

<script>
import { useDashboardStore } from "../../stores/dashboardStore";
import FeedCoverImage from "../FeedCoverImage.vue";
import CardProgressBadge from "./CardProgressBadge.vue";
import CardRatingBadge from "./CardRatingBadge.vue";

export default {
  name: "FeedCard",
  components: { FeedCoverImage, CardProgressBadge, CardRatingBadge },
  props: {
    // The raw (markRaw) feed row: its identity changes only when the row
    // itself is patched (favourited / rated / hydrated), which is exactly
    // when the card must re-render.
    item: { type: Object, required: true },
    // Loop local, forwarded verbatim to the long-press picker bookkeeping.
    itemIndex: { type: Number, required: true },
    // `homeViewMode`: drives the compact overlay only -- layout geometry
    // stays in the parent's `v-col`.
    viewMode: { type: String, required: true },
    // `previewItemKey(item)`: the stable row key the cover window and the
    // anchor registry use. A plain string -- no parent closure reaches the
    // card, and the key does not change across row patches.
    previewKey: { type: String, required: true },
    // The parent's reactive Set proxy: cover source visibility, tracked per
    // key inside FeedCoverImage's own render effect.
    deferredKeys: { type: Set, required: true },
  },
  emits: [
    "register-card",
    "card-click",
    "card-touch-start",
    "card-touch-move",
    "card-touch-end",
    "card-touch-cancel",
    "card-mouse-enter",
    "card-mouse-move",
    "card-mouse-leave",
    "cover-loaded",
    "cover-error",
  ],
  setup() {
    return useDashboardStore();
  },
  methods: {
    // Function ref on the card root. Vue calls it with the component instance
    // on mount and `null` on unmount; the parent's `registerFeedCard` unwraps
    // `$el` exactly as the old inline `:ref` did, with the same ref/insertion
    // timing. A stable method reference means the callback runs once per
    // mount -- the old inline arrow re-registered on every card re-render for
    // nothing (the registration is idempotent per node).
    attachCard(el) {
      // ZING-19: carry the global item index so the dashboard's virtual-window
      // branch can admit in-viewport cards to their real cover immediately.
      this.$emit("register-card", el, this.item, this.itemIndex);
    },
    onTouchStart(event) {
      this.$emit("card-touch-start", this.item, this.itemIndex, event);
    },
    onTouchMove(event) {
      this.$emit("card-touch-move", event);
    },
    onTouchEnd(event) {
      this.$emit("card-touch-end", event);
    },
    onTouchCancel() {
      this.$emit("card-touch-cancel");
    },
    onMouseEnter(event) {
      this.$emit("card-mouse-enter", this.item, event);
    },
    onMouseMove(event) {
      this.$emit("card-mouse-move", this.item, event);
    },
    onMouseLeave() {
      this.$emit("card-mouse-leave");
    },
    onClick() {
      this.$emit("card-click", this.item);
    },
    onCoverLoad(event) {
      this.$emit("cover-loaded", this.item, event);
    },
    onCoverError(event) {
      this.$emit("cover-error", this.item, event);
    },
  },
};
</script>

<style scoped>
/* Migrated here together with the card markup (ZING-15): a scoped rule only
   reaches elements carrying THIS component's scope id, so the card-wide
   selection/callout guards must live in FeedCard to keep covering the card's
   own subtree -- and the roots of the child components it composes
   (FeedCoverImage's `<img>`, CardProgressBadge, CardRatingBadge), which
   inherit this scope id as component roots, exactly as they inherited the
   parent page's before the extraction. */

.home-card,
.home-card * {
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
}

/* The long-press picker competes with the browser's own long-press gesture.
   `user-select: none` stops the *selection* highlight, but on Android/iOS a
   sustained press over text or an image still raises the callout / drag-to-
   select machinery, and the browser answers it with `touchcancel` -- which the
   card read as "the user let go", so the picker closed the instant the timer
   fired. `touch-action: pan-y` (inherited from .v-main) additionally reserves
   the horizontal axis for the browser, which is exactly the axis the picker
   scrubs on. Declaring the card as a self-managed surface removes both: the
   browser keeps vertical scrolling, gives up everything else. */
.home-card {
  touch-action: pan-y pinch-zoom;
  -webkit-touch-callout: none;
  -webkit-user-drag: none;
  user-select: none;
  /* feat-5: a 1000-item feed put ~115k nodes in the DOM and every one of them in
     the layout/paint path, which is where the scroll stutter came from. Skipping
     layout and paint for cards outside the viewport is the cheapest way to take
     that back. `auto` in `contain-intrinsic-size` makes the browser remember a
     card's real height after it has been rendered once, so the scrollbar and the
     saved scroll position do not drift as cards re-enter. 301px is the measured
     four-up card pitch, used only for cards that have never been painted. */
  content-visibility: auto;
  contain-intrinsic-size: auto 301px;
}

/* While the finger is down waiting for the 430ms timer, nothing in the card may
   be selected or dragged. Do not change touch-action here: browsers decide who
   owns a gesture at touchstart, so switching pan-y to none creates a dead zone
   before a normal vertical scroll can begin. The open picker has its own host
   below and takes full control only after the long press is confirmed. */
.home-card.card-pressing,
.home-card.card-pressing * {
  user-select: none !important;
  -webkit-user-select: none !important;
  -webkit-touch-callout: none !important;
}
</style>
