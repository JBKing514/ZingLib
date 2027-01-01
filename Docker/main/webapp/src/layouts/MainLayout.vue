<template>
  <div v-if="ui.t">
    <app-sidebar
      v-if="!appStore.isRecoveryMode && !hideReaderChrome"
      :model-value="ui.drawer"
      :rail="ui.rail"
      :brand-logo="ui.brandLogo"
      :nav-items="ui.navItems"
      :tab="ui.tab"
      :home-tab="dashboardStore.homeTab"
      :t="ui.t"
      @update:model-value="ui.drawer = $event"
      @update:rail="ui.rail = $event"
      @go-tab="onSidebarGoTab"
      @go-home="onSidebarGoHome"
    />

    <app-top-bar
      v-if="!hideReaderChrome"
      :current-title-key="ui.currentTitleKey"
      :theme-mode-icon="ui.themeModeIcon"
      :lang-options="ui.langOptions"
      :lang="ui.lang"
      :notices="ui.notices"
      :auth-user="appStore.authUser"
      :safe-area-top-inset="settingsStore.config?.READER_VIEWPORT_FIT_COVER !== false"
      :t="ui.t"
      @toggle-drawer="ui.drawer = !ui.drawer"
      @cycle-theme="ui.cycleThemeMode"
      @update:lang="ui.setLangValue($event)"
      @dismiss-notice="ui.dismissNotice"
      @notice-action="ui.runNoticeAction"
      @clear-all-notices="ui.clearAllNotices"
      @go-settings="ui.goTab('settings')"
      @logout="ui.logoutNow"
    />

    <v-main ref="mainGestureSurface">
      <v-container fluid :class="[hideReaderChrome ? 'pa-0' : 'pa-6', ui.tab === 'chat' ? 'chat-page-container' : '']">
        <RouterView v-slot="{ Component }">
          <KeepAlive include="DashboardPage">
            <component :is="Component" />
          </KeepAlive>
        </RouterView>
      </v-container>
    </v-main>

    <duo-hinge-marker />

    <div
      v-if="!hideReaderChrome && ui.tab === 'dashboard' && dashboardStore.showScrollQuickActions"
      class="quick-fab-wrap"
      :style="dashboardStore.quickFabStyle"
    >
      <v-btn color="secondary" icon="mdi-magnify" size="large" class="quick-fab" @click="dashboardStore.quickSearchOpen = true" />
      <v-btn color="info" icon="mdi-filter-variant" size="large" class="quick-fab" @click="dashboardStore.homeFiltersOpen = true" />
      <v-btn
        v-if="dashboardTab === 'local_gallery'"
        color="primary"
        icon="mdi-sort"
        size="large"
        class="quick-fab"
        @click="dashboardStore.openLocalSortDialog()"
      />
      <v-btn color="primary" icon="mdi-arrow-up" size="large" class="quick-fab" @click="dashboardStore.scrollToTop" />
    </div>
  </div>
</template>

<script setup>
import { computed, ref, toRef, watch } from "vue";
import { useRoute } from "vue-router";
import { useLayoutStore } from "../stores/layoutStore";
import { useDashboardStore } from "../stores/dashboardStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useAppStore } from "../stores/appStore";
import { useSidebarSwipe } from "../composables/useSidebarSwipe";
import { useDualScreen, setPreviewUiModeProvider } from "../composables/useDualScreen";
import AppSidebar from "./AppSidebar.vue";
import AppTopBar from "./AppTopBar.vue";
import DuoHingeMarker from "../components/DuoHingeMarker.vue";

const ui = useLayoutStore();
const dashboardStore = useDashboardStore();
const settingsStore = useSettingsStore();
const appStore = useAppStore();
const route = useRoute();
const mainGestureSurface = ref(null);

const hideReaderChrome = computed(() => {
  // ZING-36: the wheel-tuning demo is a reader surface even though it is not
  // the `reader` route -- it always hides the sidebar / top bar so the wheel
  // gets the full screen, independent of READER_HIDE_APP_UI.
  if (route.name === "reader-wheel-setup") return true;
  if (route.name !== "reader") return false;
  return settingsStore.config?.READER_HIDE_APP_UI !== false;
});

const dashboardTab = computed(() => String(dashboardStore.homeTab || "local_gallery"));


// Owned by the shell so every page sees the same geometry, including the ones
// that never mount the marker. It also sets the `--duo-*` custom properties that
// the layout reads. The shell also feeds the resolver the live UI-template
// preference (ZING-47): the settings page writes `REC_PREVIEW_UI_MODE` through
// the store, so a watch here re-runs the probe the moment the user picks a
// template -- the Auto hint, the dashboard preview path and the probe all read
// one resolution.
const dualScreen = useDualScreen();
setPreviewUiModeProvider(() => settingsStore.config?.REC_PREVIEW_UI_MODE);
watch(() => settingsStore.config?.REC_PREVIEW_UI_MODE, () => dualScreen.refresh(), { immediate: true });
// ZING-47 AB #1: the legacy LocalLib switch stays a BROWSER-LOCAL preference.
// An explicit phone/tablet/desktop/duo pick in the shared config wins over it,
// and handling it must never rewrite the shared config -- a stored `on` under
// Auto keeps the manual dual-pane effect through the resolver (see
// dualPaneLayout.js), so a phone-only browser preference cannot change the
// template on every other device. A stored `off` keeps its Auto veto until an
// explicit pick clears it (the settings page calls clearLegacyMode on every
// selection), so the historic exit survives the upgrade but never sticks.

// The shell, not the page, owns the sidebar gesture -- so the toolbox, the XP map
// and the settings pages all behave like the feed does. The reader hides the whole
// chrome, and the recovery screen has no sidebar, so both opt out: there the swipe
// would move something the user cannot see.
const sidebarSwipeEnabled = computed(() => !appStore.isRecoveryMode && !hideReaderChrome.value);

useSidebarSwipe({
  target: mainGestureSurface,
  drawer: toRef(ui, "drawer"),
  enabled: sidebarSwipeEnabled,
  // The dashboard's long-press picker is scrubbed by a horizontal drag, i.e. the
  // same gesture that opens the sidebar. While it is up, that drag belongs to
  // the picker and the shell must not act on it.
  longPressActive: toRef(dashboardStore, "longPressPickerActive"),
});

function onSidebarGoTab(key) {
  ui.goTab(key);
}

function onSidebarGoHome(homeTab) {
  const key = String(homeTab || "local_gallery");
  // Set the store value first so `pathForTab("dashboard")` builds the right
  // ?local_tab= URL, then let goTab drive the navigation and the highlight.
  ui.setHomeTab(key);
  dashboardStore.setHomeTab(key);
  ui.goTab("dashboard");
}

</script>
