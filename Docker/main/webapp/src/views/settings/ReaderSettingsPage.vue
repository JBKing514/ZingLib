<template>
  <!-- ZING-48 review round: the per-page safe area -- under a hinge
       band the whole column lives in the left screen with symmetric margins. -->
  <div class="settings-safe">
  <v-card class="pa-4 mb-4">
    <div class="text-subtitle-1 font-weight-medium mb-3">{{ t("settings.reader.title") }}</div>
    <div class="text-caption text-medium-emphasis mb-4">{{ t("settings.reader.hint") }}</div>

    <!-- ZING-36: the four core layout pickers become schematic card rows on
         the shared .vo-card primitive (8px rectangles, theme-variable colours,
         primary-tinted selected state -- light / dark / OLED / private all
         adapt for free). Every row binds the SAME config key the select used,
         through the existing auto-save chain. The direction row LOCKS while
         the reader mode is continuous (the reader forces ltr there anyway):
         dimmed, unclickable cards plus the retained lock hint. -->
    <div class="text-body-2 font-weight-medium mb-2">{{ t("settings.reader.mode") }}</div>
    <div class="vo-card-row" role="radiogroup" :aria-label="t('settings.reader.mode')">
      <VisualOptionCard
        v-for="opt in modeCards"
        :key="opt.value"
        :art="opt.art"
        :label="opt.title"
        :selected="modeValue === opt.value"
        @select="onModeSelect(opt.value)"
      />
    </div>

    <div class="text-body-2 font-weight-medium mt-4 mb-2">{{ t("settings.reader.direction") }}</div>
    <div class="vo-card-row" role="radiogroup" :aria-label="t('settings.reader.direction')">
      <VisualOptionCard
        v-for="opt in directionCards"
        :key="opt.value"
        :art="opt.art"
        :label="opt.title"
        :selected="directionValue === opt.value"
        :disabled="modeValue === 'continuous'"
        @select="onDirectionSelect(opt.value)"
      />
    </div>
    <div v-if="modeValue === 'continuous'" class="text-caption text-medium-emphasis mt-1">
      {{ t("settings.reader.direction_locked_hint") }}
    </div>

    <div class="text-body-2 font-weight-medium mt-4 mb-2">{{ t("settings.reader.fit_mode") }}</div>
    <!-- Strictly the THREE real enum values (contain / width / height): no
         crop-to-fill fourth mode. -->
    <div class="vo-card-row" role="radiogroup" :aria-label="t('settings.reader.fit_mode')">
      <VisualOptionCard
        v-for="opt in fitCards"
        :key="opt.value"
        :art="opt.art"
        :label="opt.title"
        :selected="fitValue === opt.value"
        @select="onFitSelect(opt.value)"
      />
    </div>

    <div class="text-body-2 font-weight-medium mt-4 mb-2">{{ t("settings.reader.spread_mode") }}</div>
    <div class="vo-card-row" role="radiogroup" :aria-label="t('settings.reader.spread_mode')">
      <VisualOptionCard
        v-for="opt in spreadCards"
        :key="opt.value"
        :art="opt.art"
        :label="opt.title"
        :selected="spreadValue === opt.value"
        @select="onSpreadSelect(opt.value)"
      />
    </div>

    <v-row class="mt-3">
      <v-col cols="12" md="6">
        <v-select
          v-model="config.READER_FILTER_PRESET"
          :items="filterItems"
          item-title="title"
          item-value="value"
          :label="t('settings.reader.filter_preset')"
          variant="outlined"
          density="compact"
          hide-details
        />
      </v-col>
      <v-col cols="12" md="6">
        <v-select
          v-model="config.READER_IMAGE_QUALITY_MODE"
          :items="imageQualityItems"
          item-title="title"
          item-value="value"
          :label="t('settings.reader.image_quality_mode')"
          variant="outlined"
          density="compact"
          hide-details
        />
      </v-col>
      <!-- ZING-36: the five wheel controls that duplicated the reader's quick
           panel (curve / range / extent / thumb scale / position) collapse
           into ONE full-row entry button. It opens the real reader in its
           empty wheel-tuning mode, where those controls live and adjust the
           same config keys with live preview. The adjacent preload count is
           NOT a wheel control and stays here. -->
      <v-col cols="12">
        <button type="button" class="vo-entry-card" @click="goWheelSetup">
          <span class="vo-entry-art" aria-hidden="true">
            <!-- Arc wheel schematic: five thumbnails along an upward arc,
                 the middle (selected) page larger and highlighted. -->
            <svg viewBox="0 0 96 64" preserveAspectRatio="xMidYMid meet" focusable="false">
              <g stroke="currentColor" stroke-width="2" fill="currentColor">
                <rect x="-9" y="-12" width="18" height="24" rx="3" fill-opacity="0.3" transform="translate(13 32) rotate(-30)" />
                <rect x="-9" y="-12" width="18" height="24" rx="3" fill-opacity="0.45" transform="translate(30 20) rotate(-15)" />
                <rect x="-10" y="-14" width="20" height="28" rx="3" fill-opacity="0.9" transform="translate(48 16)" />
                <rect x="-9" y="-12" width="18" height="24" rx="3" fill-opacity="0.45" transform="translate(66 20) rotate(15)" />
                <rect x="-9" y="-12" width="18" height="24" rx="3" fill-opacity="0.3" transform="translate(83 32) rotate(30)" />
              </g>
            </svg>
          </span>
          <span class="vo-entry-body">
            <span class="vo-entry-title">{{ t("settings.reader.wheel_setup_title") }}</span>
            <span class="vo-entry-sub">{{ t("settings.reader.wheel_setup_subtitle") }}</span>
          </span>
          <v-icon class="vo-entry-chevron" size="20" aria-hidden="true">mdi-chevron-right</v-icon>
        </button>
      </v-col>
      <v-col cols="12" md="6">
        <v-text-field
          v-model="config.READER_PRELOAD_COUNT"
          type="number"
          min="10"
          max="20"
          :label="t('settings.reader.preload')"
          variant="outlined"
          density="compact"
          hide-details
        />
      </v-col>
      <v-col cols="12" md="6" class="d-flex align-center">
        <v-switch v-model="config.READER_SWIPE_ENABLED" :label="t('settings.reader.swipe')" color="primary" inset hide-details />
      </v-col>
      <v-col cols="12" md="6" class="d-flex align-center">
        <v-switch v-model="config.READER_TAP_TO_TURN" :label="t('settings.reader.tap_turn')" color="primary" inset hide-details />
      </v-col>
      <v-col cols="12" md="6" class="d-flex align-center">
        <v-switch v-model="config.READER_PAGE_ANIM_ENABLED" :label="t('settings.reader.page_anim')" color="primary" inset hide-details />
      </v-col>
      <v-col cols="12" md="6" class="d-flex align-center">
        <v-switch v-model="config.READER_HIDE_APP_UI" :label="t('settings.reader.hide_app_ui')" color="primary" inset hide-details />
      </v-col>
      <v-col cols="12" md="6" class="d-flex align-center">
        <v-switch v-model="config.READER_VIEWPORT_FIT_COVER" :label="t('settings.reader.viewport_fit_cover')" color="primary" inset hide-details />
      </v-col>
    </v-row>
  </v-card>

  <!-- Global shortcuts: three independent input channels, each with its own
       switch so a user who only wants one of them is not forced into all. -->
  <v-card class="pa-4 mb-4">
    <div class="text-subtitle-1 font-weight-medium mb-3">{{ t("settings.reader.shortcuts_title") }}</div>
    <div class="text-caption text-medium-emphasis mb-4">{{ t("settings.reader.shortcuts_hint") }}</div>

    <v-row>
      <v-col cols="12" md="6">
        <v-text-field
          v-model="config.READER_KEY_PREV"
          :label="t('settings.reader.key_prev')"
          :hint="t('settings.reader.key_hint')"
          persistent-hint
          variant="outlined"
          density="compact"
        />
      </v-col>
      <v-col cols="12" md="6">
        <v-text-field
          v-model="config.READER_KEY_NEXT"
          :label="t('settings.reader.key_next')"
          :hint="t('settings.reader.key_hint')"
          persistent-hint
          variant="outlined"
          density="compact"
        />
      </v-col>
      <v-col cols="12" md="6" class="d-flex align-center">
        <v-switch v-model="config.READER_WHEEL_PAGING_ENABLED" :label="t('settings.reader.wheel_paging')" color="primary" inset hide-details />
      </v-col>
      <v-col cols="12" md="6" class="d-flex align-center">
        <v-switch
          v-model="config.READER_WHEEL_NATURAL"
          :label="t('settings.reader.wheel_natural')"
          :disabled="config.READER_WHEEL_PAGING_ENABLED !== true"
          color="primary"
          inset
          hide-details
        />
      </v-col>
    </v-row>
  </v-card>
  </div>
</template>

<script>
import { computed } from "vue";
import { useRouter } from "vue-router";
import VisualOptionCard from "../../components/VisualOptionCard.vue";
import { useSettingsStore } from "../../stores/settingsStore";
import {
  READER_DIRECTION_ART,
  READER_FIT_ART,
  READER_MODE_ART,
  READER_SPREAD_ART,
} from "../../utils/visualOptionArt";

export default {
  components: { VisualOptionCard },
  setup() {
    const settingsStore = useSettingsStore();
    const router = useRouter();
    const tt = (key, vars = {}) => settingsStore.t(key, vars);

    // --- ZING-36: the four visual card rows ---------------------------------
    // The cards bind the SAME config keys the selects used (one write path per
    // key, the auto-save chain untouched). Stored values are normalized
    // (trim + lowercase, then the reader's own fallback rules) so a hand-
    // edited or legacy config still highlights its card -- the same rule the
    // General settings visual cards follow.
    const norm = (raw, fallback) => {
      const v = String(raw ?? "").trim().toLowerCase();
      return v || fallback;
    };
    const modeValue = computed(() => norm(settingsStore.config?.READER_MODE, "paged"));
    const directionValue = computed(() =>
      norm(settingsStore.config?.READER_DIRECTION, "ltr") === "rtl" ? "rtl" : "ltr"
    );
    const fitValue = computed(() => {
      const v = norm(settingsStore.config?.READER_FIT_MODE, "contain");
      return ["contain", "width", "height"].includes(v) ? v : "contain";
    });
    const spreadValue = computed(() =>
      norm(settingsStore.config?.READER_SPREAD_MODE, "single") === "double" ? "double" : "single"
    );

    const modeCards = computed(() =>
      Object.entries(READER_MODE_ART).map(([value, art]) => ({
        value,
        art,
        // Review round 1 (non-blocking): the settings cards carry their own
        // copy ("连续滚动" per the issue's reference art); the reader's quick
        // panel keeps the compact `reader.mode.*` labels for its toggle.
        title: tt(`settings.reader.card_mode_${value}`),
      }))
    );
    const directionCards = computed(() =>
      Object.entries(READER_DIRECTION_ART).map(([value, art]) => ({
        value,
        art,
        title: tt(`settings.reader.direction_${value}`),
      }))
    );
    // Strictly the THREE real fit enum values -- one card each, no extras.
    const fitCards = computed(() =>
      Object.entries(READER_FIT_ART).map(([value, art]) => ({
        value,
        art,
        title: tt(`settings.reader.fit_${value}`),
      }))
    );
    const spreadCards = computed(() =>
      Object.entries(READER_SPREAD_ART).map(([value, art]) => ({
        value,
        art,
        title: tt(`settings.reader.spread_${value}`),
      }))
    );

    function onModeSelect(value) {
      settingsStore.config.READER_MODE = value;
    }
    function onDirectionSelect(value) {
      settingsStore.config.READER_DIRECTION = value;
    }
    function onFitSelect(value) {
      settingsStore.config.READER_FIT_MODE = value;
    }
    function onSpreadSelect(value) {
      settingsStore.config.READER_SPREAD_MODE = value;
    }

    /**
     * The five wheel controls are gone from this page: they live in the
     * reader's quick settings panel, and this entry opens the real reader in
     * its empty wheel-tuning mode (local sample pages, zero backend reads)
     * so every wheel parameter adjusts with a live preview.
     */
    function goWheelSetup() {
      router.push({ name: "reader-wheel-setup" }).catch(() => null);
    }

    const filterItems = computed(() => [
      { title: settingsStore.t("settings.reader.filter_none"), value: "none" },
      { title: settingsStore.t("settings.reader.filter_night_eink"), value: "night_eink" },
      { title: settingsStore.t("settings.reader.filter_warm_sepia"), value: "warm_sepia" },
      { title: settingsStore.t("settings.reader.filter_dark_invert"), value: "dark_invert" },
    ]);
    const imageQualityItems = computed(() => [
      { title: settingsStore.t("settings.reader.image_quality_auto"), value: "auto" },
      { title: settingsStore.t("settings.reader.image_quality_low"), value: "low" },
      { title: settingsStore.t("settings.reader.image_quality_mid"), value: "mid" },
      { title: settingsStore.t("settings.reader.image_quality_high"), value: "high" },
      { title: settingsStore.t("settings.reader.image_quality_original"), value: "original" },
    ]);
    return {
      ...settingsStore,
      modeValue,
      directionValue,
      fitValue,
      spreadValue,
      modeCards,
      directionCards,
      fitCards,
      spreadCards,
      onModeSelect,
      onDirectionSelect,
      onFitSelect,
      onSpreadSelect,
      goWheelSetup,
      filterItems,
      imageQualityItems,
    };
  },
};
</script>
