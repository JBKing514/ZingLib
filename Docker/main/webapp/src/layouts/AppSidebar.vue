<template>
  <v-navigation-drawer
    :model-value="modelValue"
    @update:model-value="emit('update:modelValue', $event)"
    :rail="effectiveRail"
    :width="280"
    :temporary="mobile || duoActive"
    class="app-sidebar-drawer"
  >
    <div class="drawer-brand px-3 py-4 d-flex align-center" style="min-height: 64px;">
      <v-avatar rounded="lg" size="36" class="mr-3">
        <img :src="brandLogo" alt="ZingLib" style="width: 100%; height: 100%; object-fit: cover;" />
      </v-avatar>
      <div v-if="!effectiveRail" class="text-subtitle-1 font-weight-bold text-truncate">ZingLib</div>
    </div>

    <v-divider />

    <v-list nav density="comfortable" class="px-2">
      <v-list-item
        v-for="item in homeNavItems"
        :key="`home-${item.homeTab}`"
        :active="tab === 'dashboard' && homeTab === item.homeTab"
        :prepend-icon="item.icon"
        :title="t(item.title)"
        color="primary"
        rounded="lg"
        class="mb-1"
        @click="onNavClick('go-home', item.homeTab)"
      />

      <v-divider class="my-2" />

      <v-list-item
        v-for="item in sideNavItems"
        :key="item.key"
        :active="tab === item.key"
        :prepend-icon="item.icon"
        :title="t(item.title)"
        color="primary"
        rounded="lg"
        class="mb-1"
        @click="onNavClick('go-tab', item.key)"
      />
    </v-list>

    <template #append>
      <v-divider />
      <div class="pa-2">
        <v-btn
          block
          variant="text"
          color="medium-emphasis"
          prepend-icon="mdi-bug-outline"
          href="https://github.com/JBKing514/ZingLib/issues"
          target="_blank"
          rel="noopener noreferrer"
          class="mb-1 justify-start"
        >
          <span v-if="mobile || !effectiveRail">{{ t('nav.feedback') }}</span>
        </v-btn>
        <v-btn
          v-if="!mobile && !duoActive"
          block
          variant="text"
          color="medium-emphasis"
          @click="emit('update:rail', !rail)"
          class="px-0"
        >
          <v-icon>{{ effectiveRail ? 'mdi-chevron-right' : 'mdi-chevron-left' }}</v-icon>
          <span v-if="!effectiveRail" class="ml-2">{{ t('nav.compact') }}</span>
        </v-btn>
      </div>
    </template>
  </v-navigation-drawer>
</template>

<script setup>
import { computed, watch } from "vue";
import { useDisplay } from "vuetify";
import { useDualScreen } from "../composables/useDualScreen";

const props = defineProps({
  modelValue: { type: Boolean, default: true },
  rail: { type: Boolean, default: false },
  brandLogo: { type: String, default: "" },
  navItems: { type: Array, default: () => [] },
  tab: { type: String, default: "dashboard" },
  // Which dashboard sub-tab the library rail is pointing at, so the active
  // highlight can tell "Local Library" apart from "Favorites" and "History".
  homeTab: { type: String, default: "local_gallery" },
  t: { type: Function, required: true },
});

const emit = defineEmits(["update:modelValue", "update:rail", "go-tab", "go-home"]);

const { mobile } = useDisplay();

// The duo layout is built on one assumption: the content spans the whole
// viewport, because the hinge marker, the header tracks, the feed grid tracks
// and the detail pane are all positioned against the viewport's centre line.
// A space-taking drawer (the desktop default above Vuetify's 1145px mobile
// breakpoint) shifts the content right and drags every one of those tracks off
// the physical hinge -- measured at 1200x800 as a 280px offset. Under duo the
// drawer therefore stays an overlay, exactly like the device's own temporary
// drawer; the rail (which also takes width) is disabled for the same reason.
const dual = useDualScreen();
const duoActive = computed(() => dual.isActive.value);

// The rail only ever applies to a PERMANENT drawer (mobile and duo force the
// overlay, where a rail would be a 56px strip floating over the content). The
// template reads this effective state everywhere -- the brand, the feedback
// label and the toggle itself -- so a duo desktop can never show a toggle that
// changes nothing, or hide the brand behind a rail that is not there.
const effectiveRail = computed(() => !mobile.value && !duoActive.value && Boolean(props.rail));

// The shared `drawer` store defaults to open (right for a permanent desktop
// sidebar), but a forced OVERLAY drawer opening on first paint drops a full
// screen scrim over the feed -- Vuetify's own isTemporary watcher is not
// immediate, and a cold direct load never fires the route watcher either. So
// the moment the duo layout claims the viewport, put the overlay away; the
// hamburger still opens it, and nav taps / the scrim close it as before.
// A plain desktop (duoActive false) keeps its permanent drawer open.
watch(
  duoActive,
  (active) => {
    if (active && props.modelValue) emit("update:modelValue", false);
  },
  { immediate: true },
);

// One tap has to both navigate and put the drawer away. Emitting the route change
// on its own left the drawer to close itself through the model round-trip, and on
// a phone the overlay drawer's own close transition swallowed the first tap
// (`inert` while it is momentarily inactive), so the user had to tap twice. Both
// halves are written here, in the order the user means them: the destination is
// chosen first, then the panel that carried the tap gets out of the way.
function onNavClick(event, value) {
  emit(event, value);
  // An overlay drawer (phone OR duo desktop) gets out of the way of the
  // destination; a permanent desktop drawer stays where the user parked it.
  if (mobile.value || duoActive.value) emit("update:modelValue", false);
}

const homeNavItems = computed(() => {
  return (props.navItems || []).filter((x) => String(x?.homeTab || "") !== "");
});

const sideNavItems = computed(() => {
  return (props.navItems || []).filter((x) => String(x?.homeTab || "") === "");
});
</script>

<style scoped>
.app-sidebar-drawer {
  flex-shrink: 0;
  z-index: 1006;
  overscroll-behavior: contain;
}

.app-sidebar-drawer :deep(.v-navigation-drawer__content) {
  overscroll-behavior: contain;
  overscroll-behavior-y: contain;
  -webkit-overflow-scrolling: touch;
  touch-action: pan-y pinch-zoom;
}

</style>
