<template>
  <div class="preview-meta-editor">
    <div class="d-flex align-center mb-2">
      <div class="text-subtitle-2">{{ t('home.preview.edit') }}</div>
    </div>

    <!-- Custom title: the text field holds the user title; the clear button
         restores the official (catalog) title in one tap. The official title
         stays visible as a caption so the fallback is never a guess. -->
    <div class="mb-2">
      <div class="preview-meta-title-row">
        <v-text-field
          v-model="draft.userTitle"
          density="compact"
          variant="outlined"
          hide-details
          clearable
          :label="t('home.preview.edit_title')"
          class="preview-meta-title"
        />
        <v-btn
          size="small"
          variant="tonal"
          color="secondary"
          :disabled="!String(draft.userTitle || '').trim()"
          @click="restoreOfficialTitle"
        >{{ t('home.preview.edit_title_restore') }}</v-btn>
      </div>
      <div v-if="officialTitle" class="text-caption text-medium-emphasis mt-1">
        {{ t('home.preview.edit_title_official') }}: {{ officialTitle }}
      </div>
    </div>

    <!-- Category: built-in + custom definitions, plus an explicit "no category"
         entry. The select owns the `category:*` tag entirely -- set_category /
         clear_category go through the batch-update payload. -->
    <v-select
      v-model="draft.category"
      :items="categoryOptions"
      density="compact"
      variant="outlined"
      hide-details
      :label="t('home.preview.edit_category')"
      class="mb-2"
      :menu-props="{ zIndex: 3600 }"
    />

    <!-- Tags: every editable tag grouped by namespace, each removable on its
         own; a namespace-first composer adds new ones (suggest or free text). -->
    <div class="text-caption text-medium-emphasis mb-1">{{ t('home.preview.edit_tags') }}</div>
    <div class="preview-meta-tag-block mb-2">
      <div v-for="group in tagGroups" :key="group.key" class="tag-namespace-row" :class="{ 'tag-namespace-row-no-pill': !group.label }">
        <span v-if="group.label" class="tag-namespace-pill" :style="group.pillStyle">{{ group.label }}</span>
        <div class="tag-chip-list">
          <v-chip
            v-for="tag in group.items"
            :key="tag"
            size="x-small"
            variant="outlined"
            closable
            @click:close="removeDraftTag(tag)"
          >{{ tagDisplayLabel(tag) }}</v-chip>
        </div>
      </div>
      <div v-if="!draft.tags.length" class="text-caption text-medium-emphasis">{{ t('home.preview.edit_tags_empty') }}</div>
    </div>

    <div class="preview-meta-composer mb-1">
      <v-select
        v-model="addNs"
        :items="namespaceOptions"
        density="compact"
        variant="outlined"
        hide-details
        :label="t('tools.metadata_editor.tag_namespace')"
        class="preview-meta-ns"
        :menu-props="{ zIndex: 3600 }"
        @update:model-value="onNamespaceChange"
      />
      <v-text-field
        v-model="addKeyword"
        density="compact"
        variant="outlined"
        hide-details
        clearable
        :label="t('tools.metadata_editor.tag_input')"
        class="preview-meta-input"
        @keydown.enter.prevent="commitAdd"
        @update:model-value="onKeywordInput"
      />
      <v-btn class="preview-meta-add" size="small" variant="tonal" :disabled="!String(addKeyword || '').trim()" @click="commitAdd">{{ t('tools.metadata_editor.tag_add') }}</v-btn>
    </div>
    <div v-if="suggestions.length" class="d-flex flex-wrap ga-1 mb-2">
      <v-chip
        v-for="s in suggestions"
        :key="`meta-sug-${s}`"
        size="x-small"
        variant="text"
        class="tag-suggest-chip"
        @mousedown.prevent
        @click.stop="pickSuggestion(s)"
      >{{ s }}</v-chip>
    </div>
    <div v-else-if="String(addKeyword || '').trim()" class="text-caption text-medium-emphasis mb-2">
      {{ t('tools.metadata_editor.tag_no_candidate') }}
    </div>

    <div class="d-flex justify-end ga-2 mt-2">
      <v-btn variant="text" :disabled="saving" @click="emit('cancel')">{{ t('common.cancel') }}</v-btn>
      <v-btn color="primary" :loading="saving" @click="onSave">{{ t('common.save') }}</v-btn>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from "vue";
import { batchUpdateLocalMeta, getHomeTagSuggest } from "../../api";
import { useSettingsStore } from "../../stores/settingsStore";
import { useToastStore } from "../../stores/useToastStore";
import { getCategoryLabel } from "../../utils/categoryPresets";
import {
  BUILTIN_NAMESPACE_DEFS,
  getNamespaceColor,
  getNamespaceDisplayLabel,
  normalizeNamespaceKey,
  normalizeUserTagInput,
  stripUserTagMarker,
  tagSuggestLabels,
} from "../../utils/tagNamespaces";
import {
  buildMetaEditDraft,
  composeMetaEditPayload,
} from "../../utils/previewMetaEdit";
import { sameTag } from "../../utils/metaEditMerge";

const props = defineProps({
  item: { type: Object, default: null },
  t: { type: Function, required: true },
});

// `cancel` -- back to the browse state, draft discarded.
// `saved`  -- { arcid, edit, namespace }: the batch-update answer for this
// gallery, folded back by the embedder (PreviewCard re-emits it as
// `meta-updated`). The editor itself never touches the feed.
const emit = defineEmits(["cancel", "saved"]);

const settingsStore = useSettingsStore();

const draft = ref(buildMetaEditDraft(props.item));
// The snapshot the save diffs against: exactly the draft the form opened with.
let initialSnapshot = buildMetaEditDraft(props.item);

const saving = ref(false);
const addNs = ref("other");
const addKeyword = ref("");
const suggestions = ref([]);
let suggestSeq = 0;

const itemIdentity = computed(() => `${String(props.item?.source || "")}:${String(props.item?.arcid || "")}`);

function resetDraft() {
  draft.value = buildMetaEditDraft(props.item);
  initialSnapshot = buildMetaEditDraft(props.item);
  addNs.value = "other";
  addKeyword.value = "";
  suggestions.value = [];
  suggestSeq += 1;
}

// The form is only mounted in edit mode, but an item switch inside one (a card
// change under a kept-alive pane) must not carry the old gallery's draft over.
watch(itemIdentity, resetDraft, { immediate: true });

const officialTitle = computed(() => {
  const it = props.item || {};
  return String(it.official_title || it.title || "").trim();
});

const customNamespaceDefs = computed(() => (Array.isArray(settingsStore.customNamespaceDefs) ? settingsStore.customNamespaceDefs : []));

// Every namespace the composer can offer: built-ins plus the custom ones from
// settings -- the same list the retired quick-add dialog used.
const namespaceOptions = computed(() => {
  const custom = customNamespaceDefs.value;
  const out = [];
  const seen = new Set();
  const push = (rawKey) => {
    const key = normalizeNamespaceKey(rawKey, { fallbackToOther: false });
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ title: getNamespaceDisplayLabel(key, props.t, custom), value: key });
  };
  for (const def of BUILTIN_NAMESPACE_DEFS) push(def?.key);
  for (const def of custom || []) push(def?.key);
  return out;
});

// Built-in + custom categories, plus the explicit "no category" entry that
// drives `clear_category`.
const categoryOptions = computed(() => {
  const defs = Array.isArray(settingsStore.localCategoryDefs) ? settingsStore.localCategoryDefs : [];
  const out = [{ title: props.t("tools.metadata_editor.category_none"), value: "" }];
  const seen = new Set();
  for (const def of defs) {
    const key = String(def?.key || "").trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ title: getCategoryLabel(def, props.t) || key, value: key });
  }
  return out;
});

function tagNamespaceKey(rawTag) {
  const s = String(rawTag || "").trim();
  if (s.toLowerCase().startsWith("user:")) {
    const parts = s.split(":", 3);
    if (parts.length >= 3) {
      const ns = normalizeNamespaceKey(parts[1], { fallbackToOther: true });
      if (ns && String(parts.slice(2).join(":") || "").trim()) return ns;
    }
  }
  const i = s.indexOf(":");
  if (i > 0) {
    const ns = normalizeNamespaceKey(s.slice(0, i), { fallbackToOther: true });
    if (ns && s.slice(i + 1).trim()) return ns;
  }
  return "other";
}

// Same grouping contract as the browse view: one row per namespace, colored
// pill, tags listed under it -- order follows first appearance.
const tagGroups = computed(() => {
  const out = [];
  const idx = new Map();
  for (const tag of draft.value?.tags || []) {
    const key = tagNamespaceKey(tag);
    if (!idx.has(key)) {
      idx.set(key, out.length);
      out.push({
        key,
        label: getNamespaceDisplayLabel(key, props.t, customNamespaceDefs.value),
        pillStyle: {
          backgroundColor: getNamespaceColor(key, customNamespaceDefs.value),
          borderColor: "rgba(15, 23, 42, 0.3)",
          color: "#ffffff",
        },
        items: [],
      });
    }
    out[idx.get(key)].items.push(tag);
  }
  return out;
});

function tagDisplayLabel(rawTag) {
  const s = stripUserTagMarker(rawTag);
  const i = s.indexOf(":");
  if (i > 0 && i < s.length - 1) return s.slice(i + 1);
  return s;
}

function restoreOfficialTitle() {
  draft.value.userTitle = "";
}

function removeDraftTag(tag) {
  // Chips map 1:1 to the draft's own strings -- an exact (case-folded) match
  // removes exactly the chip the user closed.
  const key = String(tag || "").trim().toLowerCase();
  draft.value.tags = (draft.value.tags || []).filter((x) => String(x || "").trim().toLowerCase() !== key);
}

function onNamespaceChange(v) {
  suggestSeq += 1;
  addNs.value = normalizeNamespaceKey(v || "other", { fallbackToOther: true }) || "other";
  suggestions.value = [];
  const kw = String(addKeyword.value || "").trim();
  if (kw) onKeywordInput(kw);
}

/**
 * Enter (or the add button) turns the box contents into a tag. The namespace is
 * a separate control, so the typed text IS the value -- a phrase that matched
 * no suggestion is added just the same. An explicit `ns:value` is honored as-is;
 * the picked namespace is only the fallback.
 */
function commitAdd() {
  const label = String(addKeyword.value || "").trim();
  if (!label) return;
  const ns = normalizeNamespaceKey(addNs.value, { fallbackToOther: true }) || "other";
  const full = normalizeUserTagInput(label, { fallbackNs: ns });
  if (!full) return;
  suggestSeq += 1;
  const next = Array.isArray(draft.value.tags) ? [...draft.value.tags] : [];
  // Identity-aware dedup: a same-valued tag from ANOTHER namespace is a
  // different tag and must be addable (ZING-22 review B2).
  if (!next.some((x) => sameTag(x, full))) {
    next.push(full);
    draft.value.tags = next;
  }
  addKeyword.value = "";
  suggestions.value = [];
}

function pickSuggestion(label) {
  addKeyword.value = String(label || "").trim();
  commitAdd();
}

async function onKeywordInput(q) {
  const seq = ++suggestSeq;
  const kw = String(q || "").trim();
  if (!kw) {
    suggestions.value = [];
    return;
  }
  // Suggestions are fetched per keystroke, so a slow early reply must not
  // overwrite the list a later one produced.
  try {
    const res = await getHomeTagSuggest({ q: kw, limit: 20, ui_lang: String(settingsStore.config?.DATA_UI_LANG || "zh") });
    if (seq !== suggestSeq) return;
    suggestions.value = tagSuggestLabels(Array.isArray(res?.items) ? res.items : [], addNs.value);
  } catch {
    if (seq !== suggestSeq) return;
    suggestions.value = [];
  }
}

async function onSave() {
  if (saving.value) return;
  const arcid = String(props.item?.arcid || "").trim();
  if (!arcid) {
    emit("cancel");
    return;
  }
  const { changed, payload } = composeMetaEditPayload(initialSnapshot, draft.value, {
    defaultNamespace: addNs.value,
  });
  if (!changed) {
    // Nothing differs: no request, straight back to the browse state.
    emit("cancel");
    return;
  }
  saving.value = true;
  try {
    const res = await batchUpdateLocalMeta({ arcids: [arcid], ...payload });
    const edit = (Array.isArray(res?.rows) ? res.rows : []).find(
      (r) => String(r?.arcid || "").trim() === arcid,
    );
    if (!edit || edit.ok === false) {
      // The row was not the one we thought, or the server refused it: keep the
      // edit state and the draft so nothing typed is lost.
      saving.value = false;
      useToastStore().open(String(edit?.reason || res?.detail || props.t("home.preview.edit_save_failed")), "warning");
      return;
    }
    saving.value = false;
    emit("saved", { arcid, edit, namespace: String(payload.namespace || "other") });
  } catch (e) {
    saving.value = false;
    useToastStore().open(String(e?.response?.data?.detail || e), "warning");
  }
}
</script>

<style scoped>
/* The title field + its restore button share one row; the button keeps its own
   width instead of stretching. */
.preview-meta-title-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  align-items: start;
}

.preview-meta-title {
  min-width: 0;
}

.preview-meta-tag-block {
  min-height: 32px;
}

/* Namespace-first composer: the select and the value field share a row, the
   add button gets its own right-aligned cell below -- the layout the retired
   quick-add dialog proved on narrow phones. */
.preview-meta-composer {
  display: grid;
  grid-template-columns: clamp(96px, 38%, 132px) minmax(0, 1fr);
  gap: 8px;
  align-items: start;
}

.preview-meta-ns {
  min-width: 0;
}

.preview-meta-input {
  min-width: 0;
}

.preview-meta-add {
  grid-column: 2;
  justify-self: end;
}

.tag-namespace-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 6px;
}

.tag-chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  flex: 1;
}

.tag-namespace-row-no-pill {
  gap: 0;
}

.tag-namespace-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 54px;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 18px;
  font-weight: 600;
  border: 1px solid rgba(15, 23, 42, 0.3);
  color: #0f172a;
  flex-shrink: 0;
}

.tag-suggest-chip {
  border: 1px solid rgba(148, 163, 184, 0.5);
}
</style>
