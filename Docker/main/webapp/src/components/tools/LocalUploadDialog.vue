<template>
  <v-dialog
    v-model="dialogOpen"
    max-width="920"
    persistent
    scrollable
    :content-class="modalClass"
  >
    <v-card variant="flat" class="local-upload-dialog">
      <v-card-title class="text-subtitle-1 font-weight-medium">
        {{ t("tools.upload.title") }}
      </v-card-title>
      <v-card-subtitle class="pb-2">
        {{ t("tools.upload.dest_line", { path: destLabel }) }}
      </v-card-subtitle>
      <v-divider />

      <v-card-text style="max-height: 60vh">
        <!-- Two explicit, large tap targets. Neither relies on drag & drop, so
             mobile users (iOS Safari has no webkitdirectory) can still upload. -->
        <div class="d-flex flex-wrap ga-2 mb-2 upload-actions">
          <v-btn
            color="primary"
            variant="flat"
            prepend-icon="mdi-file-multiple-outline"
            :disabled="busy"
            @click="fileInputRef?.click?.()"
          >
            {{ t("tools.upload.pick_files") }}
          </v-btn>
          <v-btn
            color="primary"
            variant="tonal"
            prepend-icon="mdi-folder-upload-outline"
            :disabled="busy || !webkitDirectorySupported"
            @click="folderInputRef?.click?.()"
          >
            {{ t("tools.upload.pick_folder") }}
          </v-btn>
          <v-btn
            v-if="allEntries.length"
            variant="text"
            color="error"
            size="small"
            :disabled="busy"
            prepend-icon="mdi-delete-sweep-outline"
            @click="clearAll"
          >
            {{ t("tools.upload.clear_all") }}
          </v-btn>
        </div>
        <input
          ref="fileInputRef"
          type="file"
          multiple
          accept=".zip,.cbz,.jpg,.jpeg,.png,.webp,.avif,.gif"
          class="d-none"
          @change="onFilesPicked"
        />
        <input
          ref="folderInputRef"
          type="file"
          webkitdirectory
          directory
          multiple
          class="d-none"
          @change="onFilesPicked"
        />
        <v-alert v-if="!webkitDirectorySupported" type="info" variant="tonal" density="compact" class="mb-3">
          {{ t("tools.upload.folder_not_supported") }}
        </v-alert>

        <!-- Desktop drag target. A depth counter keeps nested dragenter/leave
             pairs from clearing the highlight while the pointer is still over a
             child element. -->
        <div
          class="upload-dropzone"
          :class="{ 'is-dragging': dragging, 'is-busy': busy || uploadFinished }"
          role="button"
          tabindex="0"
          :aria-label="t('tools.upload.pick_files')"
          @dragenter="onDragEnter"
          @dragover="onDragOver"
          @dragleave="onDragLeave"
          @drop="onDrop"
          @click="onDropzoneClick"
          @keydown.enter.prevent="onDropzoneClick"
          @keydown.space.prevent="onDropzoneClick"
        >
          <v-icon size="30" color="primary">mdi-cloud-upload-outline</v-icon>
          <div class="text-body-2 mt-1">{{ t("tools.upload.drop_hint") }}</div>
          <div class="text-caption text-medium-emphasis">{{ t("tools.upload.drop_subhint", { path: destLabel }) }}</div>
        </div>

        <div v-if="hasLooseImages" class="mt-3">
          <v-text-field
            v-model="looseName"
            density="compact"
            variant="outlined"
            :label="t('tools.upload.loose_name_label')"
            :hint="t('tools.upload.loose_name_hint')"
            persistent-hint
            :error-messages="nameError ? [nameErrorText] : []"
            :disabled="busy"
            maxlength="255"
          />
        </div>

        <div class="d-flex align-center justify-space-between mt-3 mb-2">
          <div class="text-caption text-medium-emphasis">
            {{ t("tools.upload.review_hint", { count: rows.length, selected: selectedCount }) }}
          </div>
          <div class="d-flex ga-1">
            <v-btn size="x-small" variant="text" :disabled="busy" @click="selectAll">{{ t("tools.upload.select_all") }}</v-btn>
            <v-btn size="x-small" variant="text" :disabled="busy" @click="selectNone">{{ t("tools.upload.select_none") }}</v-btn>
          </div>
        </div>

        <v-table density="compact" class="tools-upload-table">
          <thead>
            <tr>
              <th style="width: 40px" />
              <th style="width: 36px" />
              <th>{{ t("tools.upload.col_name") }}</th>
              <th style="width: 72px">{{ t("tools.upload.col_pages") }}</th>
              <th style="width: 180px">{{ t("tools.upload.col_progress") }}</th>
              <th style="width: 36px" />
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in pagedRows" :key="row.path">
              <td>
                <v-checkbox-btn
                  :model-value="isChecked(row.path)"
                  :disabled="busy || !row.ingestable || row.over_limit"
                  @update:model-value="toggle(row.path)"
                />
              </td>
              <td>
                <v-icon size="18" :color="row.kind === 'archive' ? 'deep-purple' : 'amber'">
                  {{ row.kind === 'archive' ? "mdi-archive-outline" : "mdi-folder-outline" }}
                </v-icon>
              </td>
              <td>
                <div class="d-flex align-center ga-2 flex-wrap">
                  <span class="text-body-2">{{ row.name }}</span>
                  <v-chip size="x-small" variant="tonal" :color="row.kind === 'archive' ? 'deep-purple' : 'amber'">
                    {{ row.kind === 'archive' ? t("tools.upload.type_archive") : t("tools.upload.type_folder") }}
                  </v-chip>
                </div>
                <div v-if="row.errorText" class="text-caption text-error">{{ row.errorText }}</div>
                <div v-else-if="!row.ingestable || row.over_limit" class="text-caption text-error">
                  {{ row.over_limit ? t("tools.upload.over_limit", { max: maxPages }) : t("tools.upload.not_ingestable") }}
                </div>
              </td>
              <td>
                <span class="text-body-2">{{ row.page_count ?? "—" }}</span><span v-if="row.page_count != null" class="text-caption text-medium-emphasis">P</span>
              </td>
              <td>
                <div v-if="row.state" class="d-flex align-center ga-2">
                  <v-progress-linear
                    :model-value="row.pct"
                    :color="row.state === 'error' ? 'error' : row.state === 'done' ? 'success' : 'primary'"
                    height="6"
                    rounded
                    class="flex-grow-1"
                  />
                  <span class="text-caption text-medium-emphasis tools-upload-pct">
                    {{ row.state === "error" ? t("tools.upload.state_error") : `${row.done}/${row.page_count}P` }}
                  </span>
                </div>
                <span v-else class="text-caption text-medium-emphasis">{{ t("tools.upload.state_pending") }}</span>
              </td>
              <td>
                <v-btn
                  icon="mdi-close-circle-outline"
                  size="x-small"
                  variant="text"
                  color="error"
                  :disabled="busy"
                  :title="t('tools.upload.remove')"
                  @click="removeRow(row)"
                />
              </td>
            </tr>
            <tr v-if="!rows.length">
              <td colspan="6" class="text-caption text-medium-emphasis text-center py-4">
                {{ t("tools.upload.detected_none") }}
              </td>
            </tr>
          </tbody>
        </v-table>

        <div class="d-flex align-center justify-space-between mt-2">
          <span class="text-caption text-medium-emphasis">
            {{ t("tools.upload.page_of", { page: page, pages: pageCount }) }} · {{ t("tools.upload.per_page") }}
          </span>
          <v-pagination
            v-if="pageCount > 1"
            v-model="page"
            :length="pageCount"
            density="compact"
            :total-visible="7"
          />
        </div>

        <!-- Transparent "why was this skipped" panel. -->
        <v-expansion-panels v-if="ignored.length" class="mt-3" variant="accordion">
          <v-expansion-panel>
            <v-expansion-panel-title>
              {{ t("tools.upload.ignored.title", { count: ignored.length }) }}
            </v-expansion-panel-title>
            <v-expansion-panel-text>
              <div class="text-caption text-medium-emphasis mb-2">{{ t("tools.upload.ignored.hint") }}</div>
              <div
                v-for="(item, idx) in ignored"
                :key="`ign-${idx}-${item.path}`"
                class="text-caption d-flex ga-2 flex-wrap py-1"
              >
                <span class="text-medium-emphasis">{{ item.path || t("tools.upload.ignored.unnamed") }}</span>
                <span class="text-error">— {{ reasonText(item.reason) }}</span>
              </div>
            </v-expansion-panel-text>
          </v-expansion-panel>
        </v-expansion-panels>
      </v-card-text>

      <v-divider />
      <v-card-actions class="flex-wrap ga-2">
        <span v-if="statusText" class="text-caption text-medium-emphasis flex-grow-1">{{ statusText }}</span>
        <span v-else-if="busy" class="text-caption text-medium-emphasis flex-grow-1">{{ t("tools.upload.busy_close_hint") }}</span>
        <v-spacer />
        <v-btn v-if="!uploadFinished" variant="text" color="error" :disabled="busy" @click="cancelAll">
          {{ t("tools.upload.cancel_review") }}
        </v-btn>
        <v-btn
          color="primary"
          variant="flat"
          :loading="busy"
          :disabled="!uploadFinished && !selectedCount"
          @click="uploadFinished ? finishReview() : startUpload()"
        >
          {{ uploadFinished ? t("tools.upload.complete") : t("tools.upload.start") }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup>
import { computed, ref, watch } from "vue";
import { commitStagedGallery, discardStagedBatch, uploadLocalFolder } from "../../api";
import {
  appendUploadEntries,
  describeLocalFiles,
  mergeUploadSelection,
  normalizeGalleryName,
  readDataTransferEntries,
  selectedPathsFrom,
  uploadChunks,
  uploadRowKey,
  validateGalleryName,
} from "../../utils/localUpload";
import { useLayoutStore } from "../../stores/layoutStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useUploadDialogStore } from "../../stores/uploadDialogStore";
import { useOcclusionDock } from "../../composables/useOcclusionDock";

const dialog = useUploadDialogStore();
const layoutStore = useLayoutStore();
const settingsStore = useSettingsStore();
const { occluded: dockOccluded, side: dockSide } = useOcclusionDock({ defaultSide: "right" });
const modalClass = computed(() => (
  dockOccluded.value ? ["occ-modal", `occ-modal--${dockSide.value}`] : ""
));

const PAGE_SIZE = 50;
const imagePattern = /\.(jpe?g|png|webp|avif|gif)$/i;

const fileInputRef = ref(null);
const folderInputRef = ref(null);
const busy = ref(false);
const statusText = ref("");
const batchId = ref("");
const allEntries = ref([]);
const ignoredExtra = ref([]);
const ignored = ref([]);
const rows = ref([]);
const checkedPaths = ref([]);
const selection = ref(new Map());
const maxPages = ref(10000);
const page = ref(1);
const uploadFinished = ref(false);
const dragDepth = ref(0);
const looseName = ref(defaultLooseName());

const webkitDirectorySupported = typeof document !== "undefined" && "webkitdirectory" in document.createElement("input");

function defaultLooseName() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `Imported_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function t(key, vars = {}) {
  return layoutStore.t(key, vars);
}

function notify(msg, color = "success") {
  settingsStore.notify(String(msg || ""), color);
}

const destLabel = computed(() => (dialog.targetPath ? `/${dialog.targetPath}` : "/"));
const dialogOpen = computed({
  get: () => dialog.open,
  // `persistent` blocks ESC / outside clicks; this also guards programmatic
  // closes while an upload is in flight, so a stray close cannot lose work.
  set: (value) => { if (value === false && !busy.value) cancelAll(); },
});
const dragging = computed(() => dragDepth.value > 0);
const pageCount = computed(() => Math.max(1, Math.ceil(rows.value.length / PAGE_SIZE)));
const pagedRows = computed(() => {
  const start = (page.value - 1) * PAGE_SIZE;
  return rows.value.slice(start, start + PAGE_SIZE);
});
const checked = computed(() => new Set(checkedPaths.value));
const selectedCount = computed(() => checkedPaths.value.length);
const hasLooseImages = computed(() => allEntries.value.some((e) => !e.path.includes("/") && imagePattern.test(e.file?.name || e.path)));
const nameError = computed(() => {
  if (!hasLooseImages.value) return "";
  if (rows.value.some((r) => !r.loose && r.path === normalizeGalleryName(looseName.value))) return "duplicate";
  return validateGalleryName(looseName.value);
});
const nameErrorText = computed(() => (nameError.value ? t(`tools.upload.name.${nameError.value}`) : ""));

function reasonText(reason) {
  return t(`tools.upload.ignored.reason.${reason}`);
}

function isChecked(path) {
  return checked.value.has(path);
}

watch(() => dialog.open, (open) => {
  if (open) resetSession();
});

watch(looseName, () => {
  recompute();
});

function resetSession() {
  allEntries.value = [];
  ignoredExtra.value = [];
  ignored.value = [];
  rows.value = [];
  checkedPaths.value = [];
  selection.value = new Map();
  looseName.value = defaultLooseName();
  busy.value = false;
  statusText.value = "";
  batchId.value = "";
  uploadFinished.value = false;
  page.value = 1;
  dragDepth.value = 0;
}

function recompute() {
  const result = describeLocalFiles(allEntries.value, { looseName: looseName.value });
  rows.value = result.rows;
  ignored.value = [...ignoredExtra.value, ...result.ignored];
  // Selection is keyed by row identity (not by path): the loose row keeps its
  // state across a rename, and only genuinely new rows are default-selected.
  selection.value = mergeUploadSelection(selection.value, result.rows);
  checkedPaths.value = selectedPathsFrom(selection.value, result.rows);
  // Removing the last row of the current page must not strand the user on a
  // blank page.
  if (page.value > pageCount.value) page.value = pageCount.value;
}

function appendEntries(entries, extraIgnored = []) {
  // Once the upload finished the action button is "Done"; silently accepting
  // more files here would throw them away when the dialog closes.
  if (uploadFinished.value) return;
  // Normalise and de-duplicate at the entry boundary (see appendUploadEntries)
  // so the stored paths always match the row paths used for removal.
  const { entries: merged, ignored: dupIgnored } = appendUploadEntries(allEntries.value, entries);
  ignoredExtra.value = [...ignoredExtra.value, ...extraIgnored, ...dupIgnored];
  allEntries.value = merged;
  recompute();
  statusText.value = allEntries.value.length
    ? t("tools.upload.detected", { count: rows.value.length })
    : t("tools.upload.detected_none");
}

function onFilesPicked(event) {
  const files = Array.from(event?.target?.files || []);
  if (event?.target) event.target.value = "";
  if (!files.length) return;
  appendEntries(files.map((f) => ({
    file: f,
    path: String(f.webkitRelativePath || f.name || "").replace(/\\/g, "/"),
  })), []);
}

function onDragEnter(event) {
  if (busy.value || uploadFinished.value) return;
  event.preventDefault();
  dragDepth.value += 1;
}

function onDragOver(event) {
  if (busy.value || uploadFinished.value) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
}

function onDragLeave(event) {
  if (busy.value || uploadFinished.value) return;
  event.preventDefault();
  dragDepth.value = Math.max(0, dragDepth.value - 1);
}

function onDropzoneClick() {
  // A keyboard/click equivalent of the drop target: it only opens the same
  // file picker as the button above, never uploads by itself.
  if (busy.value || uploadFinished.value) return;
  fileInputRef.value?.click?.();
}

async function onDrop(event) {
  event.preventDefault();
  dragDepth.value = 0;
  if (busy.value || uploadFinished.value || !event.dataTransfer) return;
  try {
    const { entries, ignored: dropIgnored } = await readDataTransferEntries(event.dataTransfer);
    appendEntries(entries, dropIgnored);
  } catch (e) {
    notify(friendlyError(e), "warning");
  }
}

function toggle(path) {
  const row = rows.value.find((r) => r.path === path);
  if (!row) return;
  const key = uploadRowKey(row);
  const next = new Map(selection.value);
  next.set(key, !next.get(key));
  selection.value = next;
  checkedPaths.value = selectedPathsFrom(next, rows.value);
}

function selectAll() {
  const next = new Map(selection.value);
  for (const row of rows.value) {
    if (row.ingestable && !row.over_limit) next.set(uploadRowKey(row), true);
  }
  selection.value = next;
  checkedPaths.value = selectedPathsFrom(next, rows.value);
}

function selectNone() {
  const next = new Map(selection.value);
  for (const row of rows.value) next.set(uploadRowKey(row), false);
  selection.value = next;
  checkedPaths.value = selectedPathsFrom(next, rows.value);
}

function removeRow(row) {
  if (busy.value) return;
  if (row.loose) {
    allEntries.value = allEntries.value.filter((e) => e.path.includes("/") || !imagePattern.test(e.file?.name || e.path));
  } else {
    const paths = new Set((row.files || []).map((e) => e.path));
    allEntries.value = allEntries.value.filter((e) => !paths.has(e.path));
  }
  // Forget the row explicitly: re-adding the same gallery afterwards is a new
  // row and gets the default-checked behaviour again.
  const next = new Map(selection.value);
  next.delete(uploadRowKey(row));
  selection.value = next;
  recompute();
}

function clearAll() {
  if (busy.value) return;
  allEntries.value = [];
  ignoredExtra.value = [];
  // mergeUploadSelection keeps remembered keys, so an empty recompute would
  // leave stale choices behind: re-adding a previously unchecked gallery
  // (or a fresh loose image hitting the shared "__loose__" key) would come
  // back unchecked. Explicitly forget the whole selection here.
  selection.value = new Map();
  recompute();
  statusText.value = t("tools.upload.detected_none");
}

async function startUpload() {
  if (busy.value) return;
  if (nameError.value) {
    notify(nameErrorText.value, "warning");
    return;
  }
  const targets = rows.value.filter((r) => checkedPaths.value.includes(r.path));
  if (!targets.length) return;
  busy.value = true;
  let done = 0;
  let failed = 0;
  try {
    for (const target of targets) {
      setRow(target.path, { state: "running", done: 0, pct: 0 });
      statusText.value = t("tools.upload.importing", { name: target.name });
      try {
        let uploaded = 0;
        for (const chunk of uploadChunks(target.files)) {
          const staged = await uploadLocalFolder(
            chunk.map((e) => e.file), chunk.map((e) => e.path), target.path.split("/")[0],
            { batchId: batchId.value, inspect: false },
          );
          batchId.value = String(staged.batch_id);
          uploaded += chunk.length;
          setRow(target.path, { pct: Math.round(uploaded / target.files.length * 90) });
        }
        const res = await commitStagedGallery({
          batch_id: batchId.value,
          path: target.path,
          name: target.name,
          kind: target.kind,
          target_path: String(dialog.targetPath || ""),
        });
        const pages = Math.max(Number(res?.pages) || target.page_count, 0);
        target.page_count = pages || target.page_count;
        setRow(target.path, { state: "done", done: pages, pct: 100 });
        done += 1;
      } catch (e) {
        const errorText = friendlyError(e);
        setRow(target.path, { state: "error", done: 0, pct: 100, errorText });
        failed += 1;
      }
    }
  } finally {
    if (batchId.value) {
      try { await discardStagedBatch(batchId.value); }
      catch (e) { notify(friendlyError(e), "warning"); }
    }
    busy.value = false;
  }
  checkedPaths.value = [];
  batchId.value = "";
  uploadFinished.value = true;
  statusText.value = t("tools.upload.import_summary", { done, failed });
  if (done > 0) dialog.notifyUploaded();
  notify(t("tools.upload.import_summary", { done, failed }), failed > 0 ? "warning" : "success");
}

function finishReview() {
  dialog.closeDialog();
  resetSession();
}

function setRow(path, patch) {
  const idx = rows.value.findIndex((r) => r.path === path);
  if (idx < 0) return;
  rows.value[idx] = { ...rows.value[idx], ...patch };
}

/** Abort the whole batch: drop the staging directory, import nothing. */
async function cancelAll() {
  if (busy.value) return;
  const id = batchId.value;
  resetSession();
  dialog.closeDialog();
  if (id) {
    try {
      await discardStagedBatch(id);
    } catch {
      // The staging dir is transient; a failed cleanup is not worth a toast.
    }
  }
}

function friendlyError(e) {
  const detail = e?.response?.data?.detail;
  const detailText = String(typeof detail === "object" ? detail?.message || "" : detail || "").toLowerCase();
  if (
    detail?.code === "no_recognizable_images" ||
    detailText.includes("gallery has no readable images") ||
    detailText.includes("no recognizable images")
  ) {
    return t("tools.upload.error_no_images");
  }
  if (detail) {
    return String(typeof detail === "object" ? detail.message || JSON.stringify(detail) : detail);
  }
  if (e?.response?.status === 413) return t("tools.upload.error_over_limit");
  if (e?.request && !e?.response) return t("tools.upload.error_network");
  return String(e?.message || e);
}
</script>

<style scoped>
.tools-upload-table :deep(td),
.tools-upload-table :deep(th) {
  white-space: nowrap;
}
.tools-upload-pct {
  min-width: 56px;
  text-align: right;
}
.upload-dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-height: 104px;
  padding: 16px;
  border: 2px dashed rgba(var(--v-theme-primary), 0.45);
  border-radius: 10px;
  background: rgba(var(--v-theme-primary), 0.04);
  transition: background 0.15s ease, border-color 0.15s ease;
  text-align: center;
}
.upload-dropzone.is-dragging {
  border-color: rgb(var(--v-theme-primary));
  background: rgba(var(--v-theme-primary), 0.16);
}
.upload-dropzone.is-busy {
  opacity: 0.6;
  pointer-events: none;
}
.local-upload-dialog {
  max-width: 100vw;
}
@media (max-width: 600px) {
  .upload-actions {
    flex-direction: column;
    align-items: stretch;
  }
  .upload-actions .v-btn {
    width: 100%;
    min-height: 48px;
  }
  .tools-upload-table :deep(td),
  .tools-upload-table :deep(th) {
    white-space: normal;
  }
  .upload-dropzone {
    min-height: 88px;
    padding: 10px;
  }
}
</style>
