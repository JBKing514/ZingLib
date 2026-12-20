<template>
  <v-app-bar flat color="surface" :class="{ 'app-header': safeAreaTopInset }">
    <v-app-bar-nav-icon @click="emit('toggle-drawer')" />
    <v-app-bar-title class="font-weight-bold">{{ t(currentTitleKey) }}</v-app-bar-title>
    <v-spacer />
    <v-btn :icon="themeModeIcon" variant="text" @click="handleCycleTheme()" />
    <v-menu location="bottom end">
      <template #activator="{ props }">
        <v-btn
          v-bind="props"
          variant="text"
          class="topbar-lang-btn"
          :title="t('topbar.language.switch')"
          :aria-label="t('topbar.language.switch')"
        >
          <span class="topbar-lang-glyph" aria-hidden="true">🌐</span>
        </v-btn>
      </template>
      <v-list density="compact" min-width="220">
        <v-list-subheader>{{ t('topbar.settings.language') }}</v-list-subheader>
        <v-list-item
          v-for="opt in langOptions"
          :key="opt.value"
          :title="opt.title"
          :active="lang === opt.value"
          @click="handleLanguageChange(opt.value)"
        />
      </v-list>
    </v-menu>
    <v-menu location="bottom end">
      <template #activator="{ props }">
        <v-badge :content="String(notices.length)" :model-value="notices.length > 0" color="error" inline>
          <v-btn v-bind="props" icon="mdi-bell-outline" variant="text" />
        </v-badge>
      </template>
      <v-list density="compact" min-width="360" class="notice-list">
        <v-list-item v-for="n in notices" :key="n.id" class="notice-item">
          <template #title>
            <div class="notice-title">{{ n.title }}</div>
          </template>
          <template #subtitle>
            <div class="notice-text">{{ n.text }}</div>
          </template>
          <template #append>
            <v-btn
              v-if="n.actionLabel"
              size="x-small"
              variant="tonal"
              color="warning"
              class="mr-1"
              @click="emit('notice-action', n.id)"
            >
              {{ n.actionLabel }}
            </v-btn>
            <v-btn size="x-small" variant="text" icon="mdi-close" @click="emit('dismiss-notice', n.id)" />
          </template>
        </v-list-item>
        <v-list-item v-if="!notices.length" :title="t('notice.empty')" />
        <v-list-item v-if="notices.length" :title="t('notice.clear_all')" @click="emit('clear-all-notices')" />
      </v-list>
    </v-menu>
    <v-menu location="bottom end">
      <template #activator="{ props }">
        <v-btn v-bind="props" icon="mdi-account-circle-outline" variant="text" />
      </template>
      <v-list density="compact" min-width="180">
        <v-list-item :title="authUser.username || '-'">
          <template #prepend><v-icon icon="mdi-account" /></template>
        </v-list-item>
        <v-list-item :title="t('auth.menu.edit_profile')" @click="emit('go-settings')">
          <template #prepend><v-icon icon="mdi-account-cog-outline" /></template>
        </v-list-item>
        <v-list-item :title="t('auth.menu.logout')" @click="emit('logout')">
          <template #prepend><v-icon icon="mdi-logout" /></template>
        </v-list-item>
      </v-list>
    </v-menu>
  </v-app-bar>
</template>

<script setup>
import { useSettingsStore } from "../stores/settingsStore";

defineProps({
  currentTitleKey: { type: String, required: true },
  themeModeIcon: { type: String, required: true },
  langOptions: { type: Array, default: () => [] },
  lang: { type: String, default: "zh" },
  notices: { type: Array, default: () => [] },
  authUser: { type: Object, default: () => ({}) },
  t: { type: Function, required: true },
  safeAreaTopInset: { type: Boolean, default: false },
});

const emit = defineEmits([
  "toggle-drawer",
  "cycle-theme",
  "update:lang",
  "dismiss-notice",
  "notice-action",
  "clear-all-notices",
  "go-settings",
  "logout",
]);

const settings = useSettingsStore();
const handleLanguageChange = async (newLang) => {
  emit("update:lang", newLang);
  settings.config.DATA_UI_LANG = newLang;
  try {
    await settings.saveConfig();
  } catch (e) {
    console.error("Failed to save language to DB", e);
  }
};
const handleCycleTheme = async () => {
  // One writer: `layoutStore.cycleThemeMode()` owns the
  // system -> light -> dark -> system cycle (MainLayout wires this emit to
  // it). The old version advanced the setting here *and* let the parent
  // advance it again, so one click jumped two steps. Persist after the
  // single advance so the new mode survives a refresh.
  emit("cycle-theme");
  try {
    await settings.saveConfig();
  } catch (e) {
    console.error("Failed to save theme to DB", e);
  }
};
</script>

<style scoped>
.app-header {
  /* Vuetify 4 puts its component styles in cascade layers; the unlayered app
     CSS wins, so `color="surface"` alone stopped controlling the bar. Use the
     resolved theme surface explicitly: light deployments stay light, dark
     deployments stay dark, and private mode's palette still overrides this. */
  background-color: rgb(var(--v-theme-surface));
}

.notice-title {
  white-space: pre-wrap;
  line-height: 1.25;
  word-break: break-word;
}

.notice-text {
  white-space: pre-wrap;
  line-height: 1.3;
  word-break: break-word;
  max-width: 520px;
}

.notice-item :deep(.v-list-item-subtitle) {
  -webkit-line-clamp: unset;
  white-space: pre-wrap;
  overflow: visible;
}

/* ZING-31: the language entry is the globe emoji itself (user-confirmed),
   replacing the gear. The glyph is decorative -- the button carries the
   localized tooltip and accessible name -- so assistive tech reads
   "Switch language", not the emoji. The box mirrors Vuetify's icon-button
   geometry (calc(var(--v-btn-height) + 12px), zero padding, min-width
   cleared) so swapping the gear for the globe never shifts the bar, and the
   emoji font stack falls back across platforms instead of depending on the
   MDI icon font. */
.topbar-lang-btn {
  width: calc(var(--v-btn-height) + 12px);
  height: calc(var(--v-btn-height) + 12px);
  min-width: 0;
  padding: 0;
}

.topbar-lang-glyph {
  font-family: "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji",
    "Twemoji Mozilla", "EmojiOne Color", sans-serif;
  font-size: 22px;
  line-height: 1;
}

@media (max-width: 959px) {
  .app-header {
    padding-top: env(safe-area-inset-top);
    padding-top: max(20px, env(safe-area-inset-top));
  }
}
</style>
