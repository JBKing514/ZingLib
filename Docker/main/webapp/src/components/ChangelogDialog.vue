<template>
  <v-dialog
    :model-value="dialog.open"
    max-width="640"
    scrollable
    :content-class="modalClass"
    @update:model-value="onModelUpdate"
  >
    <v-card variant="flat" class="changelog-dialog">
      <v-card-title class="text-subtitle-1 font-weight-medium">
        {{ t("changelog.title") }}
      </v-card-title>
      <v-card-subtitle class="pb-2">{{ t("changelog.subtitle") }}</v-card-subtitle>
      <v-divider />

      <!-- Height-capped body with its own smooth scrolling, so a long digest
           never stretches past the viewport on desktop OR on a 390x844 phone. -->
      <v-card-text class="changelog-body">
        <div class="changelog-head">
          <div class="text-body-1 font-weight-medium">{{ currentVersionLabel }}</div>
          <div v-if="headMetaLabel" class="text-caption text-medium-emphasis">{{ headMetaLabel }}</div>
        </div>

        <div v-for="group in currentGroups" :key="group.key" class="changelog-group">
          <div class="text-subtitle-2 font-weight-medium mb-1">{{ t(`changelog.group.${group.key}`) }}</div>
          <ul class="changelog-list">
            <li v-for="(item, idx) in group.items" :key="idx">{{ itemLabel(item) }}</li>
          </ul>
        </div>

        <template v-if="historyReleases.length">
          <div class="text-subtitle-2 font-weight-medium mt-4 mb-1">{{ t("changelog.history") }}</div>
          <div v-for="rel in historyReleases" :key="rel.version" class="changelog-history">
            <div class="text-body-2 font-weight-medium">{{ rel.version }} · {{ rel.releasedAt }}</div>
            <ul class="changelog-list">
              <li v-for="(item, idx) in historyItems(rel)" :key="`${rel.version}-${idx}`">{{ itemLabel(item) }}</li>
            </ul>
          </div>
        </template>
      </v-card-text>

      <v-divider />
      <v-card-actions class="justify-end">
        <v-btn color="primary" variant="flat" @click="close">{{ t("changelog.close") }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup>
import { computed, ref, watch } from "vue";
import { useChangelogDialogStore } from "../stores/changelogDialogStore";
import { useLayoutStore } from "../stores/layoutStore";
import { CHANGELOG_GROUP_KEYS, CHANGELOG_RELEASES } from "../utils/changelogData";
import { useOcclusionDock } from "../composables/useOcclusionDock";
import {
  defaultStorage,
  fetchVersionInfo,
  fallbackVersionInfo,
  versionKeyOf,
  writeSeenVersion,
} from "../utils/appVersion";

/**
 * ZING-33: the single global changelog dialog.
 *
 * Mounted once in App.vue next to LocalUploadDialog; raised either by the
 * upgrade auto-detection (which hands it the version info it already
 * fetched) or by the settings page's Changelog button (no info -- the dialog
 * fetches the live stamp itself when it opens). Closing it -- button, Esc or
 * scrim -- is the user confirming the shown version, which is the moment the
 * "seen" identity is written to localStorage; the same version therefore
 * never pops again, while any later version / build upgrade pops once more.
 *
 * Everything is a Vuetify surface over the theme colours (no hard-coded
 * hex), so light / dark / OLED / private mode all ride the existing theme;
 * the body caps its height and scrolls internally, and every list entry is
 * `overflow-wrap: anywhere` so 390px phones get no horizontal overflow.
 */
const dialog = useChangelogDialogStore();
const { occluded: dockOccluded, side: dockSide } = useOcclusionDock({ defaultSide: "right" });
const modalClass = computed(() => (
  dockOccluded.value ? ["occ-modal", `occ-modal--${dockSide.value}`] : ""
));
const layoutStore = useLayoutStore();

const info = ref(null);
let loadSeq = 0;

function t(key, vars = {}) {
  return layoutStore.t(key, vars);
}

const currentRelease = computed(() => CHANGELOG_RELEASES[0] || null);
const historyReleases = computed(() => CHANGELOG_RELEASES.slice(1));

const displayedInfo = computed(() => info.value || fallbackVersionInfo());
const currentVersionLabel = computed(
  () => displayedInfo.value.version || currentRelease.value?.version || "",
);

const headMetaLabel = computed(() => {
  const parts = [];
  const date = String(displayedInfo.value.publishedAt || currentRelease.value?.releasedAt || "").slice(0, 10);
  if (date) parts.push(t("changelog.published_at", { date }));
  const build = String(displayedInfo.value.build || "");
  if (build) parts.push(t("changelog.build", { build }));
  return parts.join(" · ");
});

const currentGroups = computed(() => {
  const groups = currentRelease.value?.groups || {};
  return CHANGELOG_GROUP_KEYS.filter(
    (key) => Array.isArray(groups[key]) && groups[key].length,
  ).map((key) => ({ key, items: groups[key] }));
});

function historyItems(rel) {
  const groups = rel?.groups || {};
  return CHANGELOG_GROUP_KEYS.flatMap((key) => (Array.isArray(groups[key]) ? groups[key] : []));
}

function itemLabel(item) {
  return layoutStore.lang === "en" ? item?.en : item?.zh;
}

watch(
  () => dialog.open,
  async (open) => {
    if (!open) return;
    const seq = ++loadSeq;
    // The auto-detection already resolved the stamp; a manual open has none
    // and fetches it now (falling back to the embedded version on failure).
    const pending = dialog.consumePendingInfo();
    if (pending) {
      info.value = pending;
      return;
    }
    const fetched = await fetchVersionInfo();
    if (seq === loadSeq) info.value = fetched || fallbackVersionInfo();
  },
  { immediate: true },
);

function close() {
  // Any close is a confirmation of the shown identity: write it as seen so
  // refresh / reopen on the same version never pops automatically again.
  writeSeenVersion(defaultStorage(), versionKeyOf(displayedInfo.value));
  dialog.closeDialog();
}

function onModelUpdate(value) {
  if (value === false) close();
}
</script>

<style scoped>
.changelog-body {
  max-height: 62vh;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.changelog-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-bottom: 4px;
}

.changelog-group {
  margin-top: 12px;
}

.changelog-list {
  margin: 0;
  padding-inline-start: 1.25em;
}

.changelog-list li {
  margin: 2px 0;
  overflow-wrap: anywhere;
}

.changelog-history {
  margin-bottom: 10px;
}
</style>
