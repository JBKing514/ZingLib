<template>
  <v-card
    ref="cardEl"
    class="pa-2 hover-preview-card preview-card"
    :class="previewSurfaceClass"
    :style="popoverSurfaceStyle"
    variant="flat"
    @scroll.passive="onCardScroll"
    @touchstart.stop
    @touchmove.stop
    @touchend.stop
    @touchcancel.stop
    @pointerdown.stop
  >
    <div class="preview-cover-wrap mb-2" @contextmenu.prevent>
      <!-- ZING-17: the cover is the first-frame priority -- eager (no lazy),
           high fetch priority, async decode so the re-decode stays off the
           main thread. The wrap's own background paints while it decodes. -->
      <img
        v-if="item?.thumb_url"
        :src="item.thumb_url"
        alt="cover"
        class="preview-cover"
        decoding="async"
        fetchpriority="high"
        draggable="false"
        @dragstart.prevent
        @error="emit('image-error', item)"
      />
      <div v-else class="preview-cover preview-fallback"><v-icon size="42">mdi-image-outline</v-icon></div>
    </div>

    <div class="text-body-2 font-weight-medium mb-1 cover-link-title">{{ getGalleryTitle(item) }}</div>

    <div v-if="canRateItem || resolvedRating !== null" class="d-flex align-center ga-1 mb-2">
      <!-- ZING-17 (review #1): the interactive rating is the heaviest node in
           the pane's first frame (93 nodes); the acceptance first frame keeps
           cover, title, action buttons and tags, so the widget mounts one
           frame later behind a same-height static glyph row. -->
      <v-rating
        v-if="ratingReady"
        :model-value="resolvedRating ?? 0"
        :readonly="!canRateItem"
        :hover="canRateItem"
        :clearable="canRateItem"
        half-increments
        density="compact"
        :size="isMobile ? 'default' : 'x-small'"
        color="amber"
        empty-icon="mdi-star-outline"
        full-icon="mdi-star"
        half-icon="mdi-star-half-full"
        @update:model-value="onRatingChange"
      />
      <span v-else class="preview-rating-glyphs" aria-hidden="true">
        <span
          v-for="i in 5"
          :key="i"
          class="preview-rating-star"
          :class="i <= Math.round(Number(resolvedRating ?? 0)) ? 'on' : 'off'"
        >★</span>
      </span>
      <span class="text-caption text-medium-emphasis">{{ (resolvedRating ?? 0).toFixed(1) }}</span>
    </div>


    <!-- ZING-21: the action row mirrors with the handedness setting. The DOM
         order stays 开始阅读 -> 从第N页继续 -> 收藏 -> 编辑 -> 删除 (the edit
         slot feat 5/7 reserved is now filled -- ZING-22);
         `preview-actions-mirror` flips only the VISUAL order (row-reverse), so
         the edit button between favorite and delete adapts every layout
         automatically -- no per-layout ordering work. -->
    <div
      v-if="!editMode"
      ref="actionsRowEl"
      class="preview-actions-row d-flex ga-2 mb-2 flex-wrap"
      :class="{ 'preview-actions-mirror': actionsRowMirror, 'preview-actions-compact': actionsCompact }"
    >
      <v-btn
        v-if="canStartReader"
        size="small"
        color="primary"
        variant="tonal"
        prepend-icon="mdi-eye-outline"
        @click.stop="onStartReaderClick"
      >{{ t('reader.start') }}</v-btn>
      <v-btn
        v-if="canStartReader && resumePage > 1"
        size="small"
        color="secondary"
        variant="outlined"
        prepend-icon="mdi-history"
        @click.stop="onResumeClick"
      >{{ t('reader.resume_at', { page: resumePage }) }}</v-btn>
      <v-btn
        v-if="String(item?.source || '') === 'works'"
        size="small"
        class="preview-actions-secondary"
        :color="isFavorited ? 'warning' : 'secondary'"
        variant="tonal"
        :title="isFavorited ? t('home.favorite.on') : t('home.favorite.off')"
        :aria-label="isFavorited ? t('home.favorite.on') : t('home.favorite.off')"
        @click.stop="emit('favorite-toggle', item)"
      ><span class="preview-actions-face"><v-icon aria-hidden="true">{{ isFavorited ? 'mdi-star' : 'mdi-star-outline' }}</v-icon><span class="preview-actions-label">{{ isFavorited ? t('home.favorite.on') : t('home.favorite.off') }}</span></span></v-btn>
      <!-- ZING-22: the edit button -- only local works, and only between
           favorite and delete, so the ZING-21 mirror rules place it in every
           layout without any ordering work. It swaps the card into its
           in-place edit variant (the form mounts behind `v-if="editMode"`, so
           the browse state keeps its first-frame node budget). -->
      <v-btn
        v-if="canEditItem"
        size="small"
        class="preview-actions-secondary"
        color="secondary"
        variant="tonal"
        :title="t('home.preview.edit')"
        :aria-label="t('home.preview.edit')"
        @click.stop="onEditClick"
      ><span class="preview-actions-face"><v-icon aria-hidden="true">mdi-pencil-outline</v-icon><span class="preview-actions-label">{{ t('home.preview.edit') }}</span></span></v-btn>
      <v-btn
        v-if="allowDeleteLocal && String(item?.source || '') === 'works'"
        size="small"
        class="preview-actions-secondary"
        color="error"
        variant="tonal"
        :title="t('common.delete')"
        :aria-label="t('common.delete')"
        @click.stop="emit('delete-local', item)"
      ><span class="preview-actions-face"><v-icon aria-hidden="true">mdi-delete-outline</v-icon><span class="preview-actions-label">{{ t('common.delete') }}</span></span></v-btn>
    </div>

    <!-- ZING-22: the edit variant replaces the browse sections in place -- the
         cover, the title and the rating stay visible, the action row / category
         / tag strip / thumb grid give way to the editor form. -->
    <PreviewCardMetaEditor
      v-if="editMode"
      :item="item"
      :t="t"
      @cancel="exitEditMode"
      @saved="onEditorSaved"
    />

    <div v-if="item?.category && !editMode" class="text-caption text-medium-emphasis mb-1">{{ item.category }}</div>
    <div v-if="!editMode" class="mb-2">
      <div v-for="group in groupedDisplayTags" :key="`${item?.id}-${group.key}`" class="tag-namespace-row" :class="{ 'tag-namespace-row-no-pill': !group.label }">
        <span v-if="group.label" class="tag-namespace-pill" :style="group.pillStyle">{{ group.label }}</span>
        <div class="tag-chip-list">
          <v-chip
            v-for="row in group.items"
            :key="`${item?.id}-${group.key}-${row.tag}`"
            size="x-small"
            variant="outlined"
            class="hover-tag"
            :class="{ active: isTagActive(row.tag) }"
            @click.stop="emit('apply-tag-filter', { tag: row.tag, source: String(item?.source || '') })"
          >{{ row.label }}</v-chip>
        </div>
      </div>
    </div>

    <div v-if="!editMode && (renderedThumbSlots.length || thumbLoading || initialThumbLoading)" class="preview-thumb-grid mt-2">
      <button
        v-for="th in renderedThumbSlots"
        :key="`${item?.id}-p-${th.page}-${th.__placeholder ? 'ph' : 'ok'}`"
        class="preview-thumb-item"
        :class="{ masked: item?.source === 'works', placeholder: th.__placeholder, shimmer: th.__placeholder && !deferLoadingActive }"
        type="button"
        :disabled="th.__placeholder"
        @click.stop="onThumbClick(th)"
      >
        <div v-if="th.__placeholder" class="preview-thumb-skeleton" />
        <template v-else>
          <img
            v-if="!canUseSprite(th)"
            :src="th.src"
            :alt="`p${th.page}`"
            class="preview-thumb-img"
            loading="lazy"
            decoding="async"
            fetchpriority="low"
            draggable="false"
            @dragstart.prevent
          />
          <div
            v-else
            class="preview-thumb-sprite"
            :style="spriteStyle(th)"
          />
        </template>
        <span class="preview-thumb-label">{{ th.page }}</span>
      </button>
      <div v-if="thumbLoading || initialThumbLoading" class="preview-thumb-loading">...</div>
    </div>

  </v-card>
</template>

<script setup>
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, onUpdated, ref, watch } from "vue";
import { getReaderManifest } from "../../api";
import { useSettingsStore } from "../../stores/settingsStore";
import { usePreviewProgressStore } from "../../stores/previewProgressStore";
import PreviewCardMetaEditor from "./PreviewCardMetaEditor.vue";
import {
  getNamespaceColor,
  getNamespaceDisplayLabel,
  normalizeNamespaceKey,
} from "../../utils/tagNamespaces";

const props = defineProps({
  item: { type: Object, default: null },
  isMobile: { type: Boolean, default: false },
  hideStartButton: { type: Boolean, default: false },
  isFavorited: { type: Boolean, default: false },
  t: { type: Function, required: true },
  getGalleryTitle: { type: Function, required: true },
  itemHoverTags: { type: Function, required: true },
  isTagFilterActive: { type: Function, required: true },
  itemRatingValue: { type: Function, default: null },
  allowDeleteLocal: { type: Boolean, default: false },
  deferThumbLoadMs: { type: Number, default: 0 },
  // ZING-21: the handedness preference and the layout context that drive the
  // action row's alignment/mirroring (see resolveActionsRowMirror). Both are
  // optional -- embedders that pass neither (the tag-explore overlay, the
  // reader long-press search) keep the historic left-aligned row.
  actionHandedness: { type: String, default: "" },
  actionLayoutContext: { type: String, default: "" },
  // ZING-27: the presentation contract -- the EMBEDDER declares how the card
  // is shown; the viewport width no longer guesses it. "desktop-popover" is
  // the dashboard hover ghost (bounded height, fills the ghost's content
  // width, the card itself is the only vertical scroller); "mobile-panel" is
  // the phone sheet / tablet drawer / duo pane (fills the pane, no self height
  // cap, square corners); "" keeps the historic default -- base sizing plus
  // the <=960px panel override (the reader long-press dialog relies on it).
  presentationMode: { type: String, default: "" },
  // ZING-27: the desktop popover's available height in px, computed by the
  // embedder from the SAME source that places the ghost, so the card's bottom
  // edge can never leave the viewport. 0 / absent falls back to 85vh.
  popoverMaxHeightPx: { type: Number, default: 0 },
});

const emit = defineEmits(["start-reader", "start-reader-at-page", "favorite-toggle", "delete-local", "toggle-tag", "apply-tag-filter", "set-rating", "image-error", "meta-updated", "edit-mode-changed"]);
const settingsStore = useSettingsStore();
const previewProgressStore = usePreviewProgressStore();

const thumbItems = ref([]);
const renderedCount = ref(0);
const thumbLoading = ref(false);
const initialThumbLoading = ref(false);
const deferLoadingActive = ref(false);
// ZING-17 (review #1): the interactive rating mounts one frame after the pane
// (a same-height static glyph row holds the layout meanwhile) -- the pane's
// first frame keeps only cover, title, buttons and tags.
const ratingReady = ref(false);
let ratingPaintTimer = 0;

function armRatingPaint() {
  ratingReady.value = false;
  if (ratingPaintTimer) {
    clearTimeout(ratingPaintTimer);
    ratingPaintTimer = 0;
  }
  if (typeof setTimeout !== "function" || Number(props.deferThumbLoadMs || 0) <= 0) {
    // Desktop hover ghost / non-browser: no deferred pane and no transition
    // frame to protect -- the widget paints with the card.
    ratingReady.value = true;
    return;
  }
  // Past the pane's enter transition and outside the open/close measurement's
  // frame budget (review round 3, blocker #1): the 93-node rating widget
  // mounts on a timer, never inside the rAF2 window.
  ratingPaintTimer = setTimeout(() => {
    ratingPaintTimer = 0;
    ratingReady.value = true;
  }, 180);
}
// The card is its own scroll container, so it survives the gallery switch that
// swaps `item` -- and would otherwise keep the previous gallery's offset.
const cardEl = ref(null);
let warmLoadTimer = null;

// A preview only ever shows its page images in ~140px grid cells, while the
// reader renders full quality (1080px / q85 WEBP). ZING-19 moved the strip to
// the reader wheel's OWN cheap mode (`thumb`, 200px / q55): the wheel strip
// already preloads those URLs for the same galleries, so a preview open hits
// the browser disk cache AND the backend `_reader_wheel_thumb_cache` /
// derivative disk cache instead of re-encoding a third size. `low` (360px)
// stayed reachable for callers that need more detail; nothing in the preview
// shows a strip cell larger than the thumb tier.
const THUMB_PAGE_QUALITY = "thumb";
// Bumped by every cancel. Async thumbnail work re-checks it before touching
// state, so a manifest that lands after the user already left cannot refill the
// grid behind their back.
let loadGeneration = 0;
// True while the grid is deliberately stopped (reader entry / deactivation).
let thumbCancelled = false;
// ZING-18: the manifest fallback's in-flight request. The generation bump
// retires a late ANSWER; the abort retires the REQUEST itself, so a closing
// pane (whose component stays mounted through the leave transition) stops
// occupying the mobile connection pool and decode memory at once.
let thumbAbort = null;
const debugSignals = computed(() => (props.item && typeof props.item.signals === "object" ? props.item.signals : {}));
const tagContribMap = computed(() => {
  const terms = Array.isArray(debugSignals.value?.tag_terms) ? debugSignals.value.tag_terms : [];
  const m = new Map();
  const put = (k, payload) => {
    const key = String(k || "").trim().toLowerCase();
    if (!key) return;
    if (m.has(key)) return;
    m.set(key, payload || { weightPct: 0, raw: 0 });
  };
  for (const row of terms) {
    const payload = {
      weightPct: Number(row?.weight_pct ?? row?.contrib_pct ?? 0),
      raw: Number(row?.raw ?? 0),
    };
    put(row?.tag, payload);
    put(row?.tag_short, payload);
    put(row?.translated, payload);
    put(row?.translated_short, payload);
  }
  return m;
});
const customNamespaceDefs = computed(() => Array.isArray(settingsStore.customNamespaceDefs) ? settingsStore.customNamespaceDefs : []);
const canRateItem = computed(() => {
  const src = String(props.item?.source || "").trim();
  return src === "works";
});
// ZING-22: the edit button shows for local works only -- the same pool the
// delete button lives in, one slot to its left.
const canEditItem = computed(() => {
  const it = props.item || {};
  return String(it.source || "") === "works" && !!String(it.arcid || "").trim();
});
// ZING-22: the edit variant's state. The form itself mounts in the child
// component behind this flag, so the browse state's first frame keeps its
// node budget (ZING-17/18/19). Every exit path -- card switch, deactivation,
// unmount -- clears it, so a draft never bleeds into the next gallery.
const editMode = ref(false);
// ZING-22: the embedder needs the edit state too -- the desktop hover ghost
// closes on mouseleave, and while the edit form is up the pointer legitimately
// leaves the ghost (its select menus teleport to the body). The page holds the
// ghost open while this flag is true.
watch(editMode, (v) => emit("edit-mode-changed", v));
const resolvedRating = computed(() => {
  if (typeof props.itemRatingValue === "function") {
    const v = Number(props.itemRatingValue(props.item || null));
    if (Number.isFinite(v)) return Math.max(0, Math.min(5, v));
  }
  const raw = props.item?.raw?.rating ?? props.item?.meta?.rating ?? props.item?.rating;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(5, n));
});
const displayTags = computed(() => {
  const tags = props.itemHoverTags(props.item || {});
  return tags.map((tag) => {
    const t = String(tag || "").trim();
    if (!t) return { tag: t, label: t };
    if (!debugSignals.value || !Object.keys(debugSignals.value).length) return { tag: t, label: t };
    const row = tagContribMap.value.get(t.toLowerCase()) || {};
    const pct = Number(row?.weightPct || 0);
    const raw = Number(row?.raw || 0);
    if ((!Number.isFinite(pct) || pct <= 0) && (!Number.isFinite(raw) || raw <= 0)) return { tag: t, label: t };
    if (Number.isFinite(pct) && pct > 0) {
      return { tag: t, label: `${t} (${pct.toFixed(1)}% | ${fmtNum(raw)})` };
    }
    return { tag: t, label: `${t} (${fmtNum(raw)})` };
  }).filter((x) => {
    const raw = String(x.tag || "").trim();
    if (!raw) return false;
    return !shouldHideSystemTag(raw);
  });
});
const groupedDisplayTags = computed(() => {
  const out = [];
  const idx = new Map();
  for (const row of displayTags.value) {
    const part = parseTagPartsResolved(row.tag);
    const key = part.key;
    if (!idx.has(key)) {
      idx.set(key, out.length);
      out.push({
        key,
        label: displayNsLabelResolved(part.nsLabel, { allowRaw: !!part.allowRawNsLabel }),
        pillStyle: namespacePillStyleResolved(key),
        items: [],
      });
    }
    const g = out[idx.get(key)];
    g.items.push({
      tag: row.tag,
      label: part.tagLabel,
    });
  }
  return out;
});
const placeholderCount = 20;
const renderedThumbItems = computed(() => thumbItems.value.slice(0, Math.max(0, Number(renderedCount.value || 0))));
const renderedThumbSlots = computed(() => {
  const loaded = renderedThumbItems.value;
  const loadingAny = !!thumbLoading.value || !!initialThumbLoading.value;
  if (!loadingAny) return loaded.map((x) => ({ ...x, __placeholder: false }));
  const base = Math.max(loaded.length, placeholderCount);
  const slots = [];
  for (let i = 0; i < base; i += 1) {
    const row = loaded[i];
    if (row) slots.push({ ...row, __placeholder: false });
    else slots.push({ page: i + 1, __placeholder: true, mode: "image", src: "" });
  }
  return slots;
});
const canStartReader = computed(() => {
  if (props.hideStartButton) return false;
  const it = props.item || {};
  if (String(it.source || "") === "works") return !!String(it.arcid || "").trim();
  return false;
});
const resumePage = computed(() => previewProgressStore.resumePage(props.item));

/**
 * ZING-21 / ZING-37: the ONE mirror rule for the action row. The row's
 * primary button (开始阅读 / start reading) always sits on the thumb side:
 * - edge-docked contexts (phone sheet, tablet drawer, duo right panel): the
 *   row docks at the screen edge's thumb side -- right hands get the mirrored
 *   right-aligned row (primary button closest to the right thumb, delete kept
 *   inboard against mis-taps), left hands the plain left-aligned one.
 *   ZING-37 moved the phone sheet onto this rule: its action row now matches
 *   the tablet drawer's handedness alignment (the DOM / tab order never moves,
 *   only the visual direction).
 * - full-width contexts (desktop hover ghost): the standard left-aligned row;
 *   the layout layer pins desktop handedness to RIGHT upstream, so the ghost
 *   never mirrors.
 * An empty, missing or invalid handedness reads as RIGHT (the historic
 * default), so embedders that pass nothing keep the current appearance.
 */
function resolveActionsRowMirror(handedness, layoutContext) {
  const left = String(handedness || "").trim().toLowerCase() === "left";
  const edgeAligned = ["phone", "tablet-drawer", "duo"].includes(String(layoutContext || "").trim().toLowerCase());
  return left !== edgeAligned;
}
const actionsRowMirror = computed(() => resolveActionsRowMirror(props.actionHandedness, props.actionLayoutContext));

/**
 * ZING-47 review #3: the compact switch MEASURES the row's real available
 * space against the single-line width its buttons need. A fixed container
 * threshold cannot serve two label languages (the English buttons need ~500px
 *+, the Chinese ones ~460px), so the measurement compares the painted row:
 * a compacted label leaves the flow but stays measurable (absolute + hidden),
 * which makes the required width identical in both states -- the predicate
 * cannot oscillate. The row's own width moves with the pane (resize, drawer
 * open/close, duo fold); the buttons' width moves with the item, the
 * favourite state, the resume button and the UI language, so every one of
 * those re-measures.
 *
 * ZING-47 AB #2: the required width of a secondary button is summed from its
 * PARTS (padding + border + icon + face gap + label), never from the painted
 * button: a compacted button carries the 40px minimum width, and adding the
 * label on top of it OVERESTIMATES the icon+text width -- at the borderline
 * that keeps the row compacted at widths where the full row actually fits
 * (the two 840px states the arbitration caught). Part sums are identical in
 * both compact states, so the predicate stays history-free.
 *
 * The row sits behind `v-if`: edit mode REPLACES the node, so the observer is
 * re-bound on the ref swap and the fit re-measured immediately -- onUpdated
 * alone misses the resizes of the new node.
 */
const actionsRowEl = ref(null);
const actionsCompact = ref(false);
let actionsFitRo = null;
function buttonFullWidth(button) {
  const label = button.querySelector(".preview-actions-label");
  if (!label) return button.offsetWidth; // start / resume: text stays in flow
  const cs = getComputedStyle(button);
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const borderX = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
  const icon = button.querySelector(".v-icon, svg");
  const iconW = icon ? icon.getBoundingClientRect().width : 0;
  const face = label.parentElement;
  const faceGap = face ? parseFloat(getComputedStyle(face).gap) || 0 : 0;
  return padX + borderX + iconW + faceGap + label.offsetWidth;
}
function measureActionsFit() {
  const row = actionsRowEl.value;
  if (!row || typeof row.querySelectorAll !== "function") return;
  const available = row.clientWidth;
  if (!(available > 0)) return;
  const buttons = [...row.querySelectorAll("button")];
  if (!buttons.length) return;
  const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
  let required = gap * Math.max(0, buttons.length - 1);
  for (const button of buttons) {
    required += buttonFullWidth(button);
  }
  actionsCompact.value = required > available;
}
function observeActionsRow() {
  if (typeof ResizeObserver !== "function") return;
  if (!actionsFitRo) actionsFitRo = new ResizeObserver(() => measureActionsFit());
  // Re-bind on the ref swap: the v-if'd row is a NEW node after edit mode.
  actionsFitRo.disconnect();
  const el = actionsRowEl.value;
  if (el) actionsFitRo.observe(el);
}
watch(actionsRowEl, () => {
  observeActionsRow();
  measureActionsFit();
});
onMounted(() => {
  observeActionsRow();
  measureActionsFit();
});
onActivated(() => {
  observeActionsRow();
  measureActionsFit();
});
// Every re-render re-checks: the buttons' own widths are the signal (item
// switch, favourite label, resume button, language). Setting the ref to the
// same value does not re-trigger, so a settled row costs nothing.
onUpdated(() => measureActionsFit());

/**
 * ZING-27: the surface contract. The mode comes from the embedder's prop
 * ONLY -- never from a viewport width -- so a 950px desktop window keeps the
 * popover contract while a wide phone sheet still gets the panel one.
 */
function resolvePreviewSurfaceMode(mode) {
  const m = String(mode || "").trim().toLowerCase();
  if (m === "desktop-popover") return "desktop-popover";
  if (m === "mobile-panel") return "mobile-panel";
  return "";
}
const previewSurfaceMode = computed(() => resolvePreviewSurfaceMode(props.presentationMode));
const isDesktopPopoverSurface = computed(() => previewSurfaceMode.value === "desktop-popover");
const isMobilePanelSurface = computed(() => previewSurfaceMode.value === "mobile-panel");
const previewSurfaceClass = computed(() => ({
  "preview-surface-popover": isDesktopPopoverSurface.value,
  "preview-surface-panel": isMobilePanelSurface.value,
}));
// The popover's height budget lands as an INLINE max-height: it outranks every
// stylesheet rule (including the <=960px override), and short content keeps its
// natural height because max-height only LIMITS -- no stray scrollbar.
const popoverSurfaceStyle = computed(() => {
  if (!isDesktopPopoverSurface.value) return null;
  const h = Math.round(Number(props.popoverMaxHeightPx || 0));
  return h > 0 ? { maxHeight: `${h}px` } : null;
});

function onEditClick() {
  if (!canEditItem.value || editMode.value) return;
  // The browse sections (thumb grid included) are hidden while editing: stop
  // their loads instead of warming a strip nobody sees.
  cancelThumbLoad();
  editMode.value = true;
}

function exitEditMode() {
  editMode.value = false;
  if (props.item) armThumbLoad();
}

/**
 * The editor saved: hand its batch-update answer up as `meta-updated` (the
 * embedder folds it back into the feed row and the open panes in place) and
 * return to the browse state -- the pane then shows the merged row.
 */
function onEditorSaved(payload) {
  editMode.value = false;
  if (props.item) armThumbLoad();
  emit("meta-updated", payload);
}

function isTagActive(tag) {
  return props.isTagFilterActive(tag);
}

function shouldHideSystemTag(rawTag) {
  const s = String(rawTag || "").trim().toLowerCase();
  if (!s) return true;
  if (s === "favorited") return true;
  if (s.startsWith("system:favorite")) return true;
  if (s.startsWith("system:reader")) return true;
  if (s.startsWith("system:bookmark")) return true;
  if (s.startsWith("system:progress")) return true;
  return false;
}

function canonicalNs(raw) {
  const s = String(raw || "").trim();
  const lower = s.toLowerCase();
  const normalized = normalizeNamespaceKey(s, { fallbackToOther: false });
  if (normalized) return normalized;
  if (lower.startsWith("date_")) return "date";
  if (lower.includes("uploader")) return "uploader";
  if (lower.includes("source")) return "source";
  if (lower.includes("date") || lower.includes("time")) return "date";
  return "other";
}

function displayNsLabel(nsKey) {
  const key = canonicalNs(nsKey);
  if (typeof props.t !== "function") return "";
  const k = `home.tag_ns.${key}`;
  const translated = String(props.t(k) || "").trim();
  if (!translated || translated === k) return "";
  return translated;
}

function parseTagParts(rawTag) {
  const raw = String(rawTag || "").trim();
  if (!raw) return { key: "misc", nsLabel: "misc", tagLabel: raw };
  if (raw.toLowerCase().startsWith("user:")) {
    const parts = raw.split(":", 3);
    if (parts.length >= 3) {
      const ns = canonicalNs(parts[1]);
      const val = String(parts.slice(2).join(":") || "").trim();
      if (val) return { key: ns, nsLabel: ns, tagLabel: val };
    }
  }
  const sep = raw.includes(":") ? ":" : "";
  if (!sep) return { key: "misc", nsLabel: "misc", tagLabel: raw };
  const pos = raw.indexOf(sep);
  const ns = raw.slice(0, pos).trim();
  const val = raw.slice(pos + 1).trim();
  if (!ns || !val) return { key: "misc", nsLabel: "misc", tagLabel: raw };
  const nsKey = canonicalNs(ns);
  return {
    key: nsKey,
    nsLabel: nsKey,
    tagLabel: val,
  };
}

function namespaceToneClass(nsKey) {
  const k = canonicalNs(nsKey);
  if (k === "parody") return "tone-peach";
  if (k === "character") return "tone-indigo";
  if (k === "group") return "tone-lavender";
  if (k === "artist") return "tone-mint";
  if (k === "female") return "tone-violet";
  if (k === "male") return "tone-blue";
  if (k === "language") return "tone-sky";
  if (k === "reclass") return "tone-amber";
  if (k === "uploader") return "tone-neutral";
  if (k === "source") return "tone-neutral";
  if (k === "date") return "tone-neutral";
  if (k === "other") return "tone-neutral";
  return "tone-neutral";
}

function resolveNamespaceKey(raw) {
  const normalized = normalizeNamespaceKey(raw, { fallbackToOther: false });
  if (normalized) return normalized;
  return canonicalNs(raw);
}

function displayNsLabelResolved(nsKey, options = {}) {
  const key = resolveNamespaceKey(nsKey);
  const label = getNamespaceDisplayLabel(key, props.t, customNamespaceDefs.value);
  if (label) return label;
  return options.allowRaw ? key : "";
}

function parseTagPartsResolved(rawTag) {
  const raw = String(rawTag || "").trim();
  if (!raw) return { key: "misc", nsLabel: "misc", tagLabel: raw, allowRawNsLabel: false };
  if (raw.toLowerCase().startsWith("user:")) {
    const parts = raw.split(":", 3);
    if (parts.length >= 3) {
      const ns = resolveNamespaceKey(parts[1]);
      const val = String(parts.slice(2).join(":") || "").trim();
      if (val) return { key: ns, nsLabel: ns, tagLabel: val, allowRawNsLabel: true };
    }
  }
  const sep = raw.includes(":") ? ":" : "";
  if (!sep) return { key: "misc", nsLabel: "misc", tagLabel: raw, allowRawNsLabel: false };
  const pos = raw.indexOf(sep);
  const ns = raw.slice(0, pos).trim();
  const val = raw.slice(pos + 1).trim();
  if (!ns || !val) return { key: "misc", nsLabel: "misc", tagLabel: raw, allowRawNsLabel: false };
  const nsKey = resolveNamespaceKey(ns);
  return {
    key: nsKey,
    nsLabel: nsKey,
    tagLabel: val,
    allowRawNsLabel: false,
  };
}

function namespacePillStyleResolved(nsKey) {
  const k = resolveNamespaceKey(nsKey);
  return {
    backgroundColor: getNamespaceColor(k, customNamespaceDefs.value),
    borderColor: "rgba(15, 23, 42, 0.3)",
    color: "#ffffff",
  };
}

function fmtNum(v) {
  const n = Number(v || 0);
  if (!Number.isFinite(n)) return "0";
  return n.toFixed(4);
}

function onRatingChange(v) {
  if (!canRateItem.value) return;
  const n = Number(v);
  const rating = Number.isFinite(n) ? Math.max(0, Math.min(5, Math.round(n * 2) / 2)) : null;
  emit("set-rating", { item: props.item, rating });
}

async function loadThumbs(generation) {
  const it = props.item || {};
  const arcid = String(it.arcid || "").trim();
  if (String(it.source || "") !== "works" || !arcid) {
    if (generation === loadGeneration) initialThumbLoading.value = false;
    return;
  }
  try {
    // v1.2.6-beta: feed rows carry `page_count` -- build the strip from it
    // instead of a manifest round trip per preview open; the manifest stays
    // the fallback for rows without a count.
    let n = Math.max(0, Number(it.page_count || 0));
    // ZING-19: the feed row carries the gallery's shared revision token; the
    // manifest fallback carries the same one. Both pin the strip URLs with
    // `v=` so they share one cache key with the reader wheel (see below).
    let revision = String(it.revision || "").trim();
    if (n <= 0) {
      // ZING-18: carry an abort signal so `cancelThumbLoad` (close / switch /
      // deactivate / unmount) retires the in-flight request, not just its
      // late answer. The generation guard below still protects the state.
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      thumbAbort = controller;
      const m = await getReaderManifest(arcid, controller ? { signal: controller.signal } : {});
      // The user may have opened the reader while this was still in flight;
      // dropping the result leaves the <img> rows unmounted, and an unmounted
      // <img> is how the browser is told to drop its queued page requests.
      if (generation !== loadGeneration) return;
      n = Math.max(0, Number(m?.page_count || 0));
      revision = String(m?.revision || "").trim();
    }
    buildThumbItems(n, revision);
  } catch {
    if (generation === loadGeneration) thumbItems.value = [];
  } finally {
    if (generation === loadGeneration) {
      initialThumbLoading.value = false;
      thumbAbort = null;
    }
  }
}

// The strip's rows, built from a page count: lazy, low-priority <img> targets
// (the grid mounts them behind `renderedCount`, a bounded first batch).
// ZING-19: when the row (or the manifest fallback) carries the gallery
// revision token, every strip URL pins it with `v=` -- the SAME token the
// reader wheel's `mode=thumb` URLs carry, so both hit one browser disk-cache
// key and the backend's shared wheel-thumb / derivative caches. A row without
// a revision keeps the revalidating URL shape (the version never gates
// correctness, only the cache header).
function buildThumbItems(n, revision = "") {
  const arcid = String(props.item?.arcid || "").trim();
  const revQuery = revision ? `&v=${encodeURIComponent(revision)}` : "";
  thumbItems.value = Array.from({ length: n }).map((_, i) => ({
    page: i + 1,
    mode: "image",
    src: `/api/reader/${encodeURIComponent(arcid)}/page/${i + 1}?mode=${THUMB_PAGE_QUALITY}${revQuery}`,
  }));
}

/**
 * Stop the thumbnail grid. This is the whole point of the component's exit
 * paths: every queued thumbnail competes with the reader the user is trying to
 * open, for both the browser's per-origin connections and the server's image
 * threadpool. Emptying the rows unmounts the <img> elements so the browser drops
 * the queued loads, and the generation bump retires whatever is already in
 * flight. Never blocks: callers cancel and then emit immediately.
 */
function cancelThumbLoad() {
  loadGeneration += 1;
  thumbCancelled = true;
  clearWarmLoadTimer();
  // ZING-18: retire the in-flight manifest REQUEST too. The mobile pane's
  // `v-if` flip unmounts this component SYNCHRONOUSLY at the close (Vue runs
  // the unmount hooks immediately; only the DOM removal waits for the leave
  // transition), so `onBeforeUnmount`/`onDeactivated`/the item switch all
  // reach this abort at the close itself -- without it the manifest fetch
  // (and the page images it would trigger) kept the mobile connection pool
  // busy behind an already-closed pane.
  if (thumbAbort) {
    try {
      thumbAbort.abort();
    } catch {
      // An already-settled controller: nothing to retire.
    }
    thumbAbort = null;
  }
  thumbItems.value = [];
  renderedCount.value = 0;
  thumbLoading.value = false;
  initialThumbLoading.value = false;
  deferLoadingActive.value = false;
}

function armThumbLoad() {
  thumbCancelled = false;
  // Idempotent re-arm: the activation / item-switch paths cancel before
  // arming, so a re-arm always starts from clean loading flags.
  initialThumbLoading.value = false;
  thumbLoading.value = false;
  deferLoadingActive.value = false;
  const delay = Math.max(0, Number(props.deferThumbLoadMs || 0));
  if (delay > 0) {
    // ZING-17: the transition's first frame keeps ONLY the cover, the title,
    // the action buttons and the tags -- the thumbnail strip (skeletons
    // included) waits for the timer. The old path armed 20 placeholder nodes
    // and a loading flag on the very first frame; that burst is exactly what
    // the zero-black-screen open must not pay for.
    deferLoadingActive.value = true;
    scheduleWarmLoadTimer(delay);
    return;
  }
  // Immediate path (no delay passed -- the desktop hover ghost keeps it):
  // the historic behaviour, skeletons first.
  initialThumbLoading.value = true;
  renderedCount.value = placeholderCount;
  scheduleWarmLoadTimer(0);
}

function onStartReaderClick() {
  cancelThumbLoad();
  emit("start-reader", props.item);
}

function onResumeClick() {
  cancelThumbLoad();
  emit("start-reader-at-page", { item: props.item, page: resumePage.value });
}

function onThumbClick(th) {
  if (!th || th.__placeholder) return;
  cancelThumbLoad();
  emit("start-reader-at-page", { item: props.item, page: Number(th.page || 1) });
}

function ensureRenderMore(step = 18) {
  const n = Math.max(0, Number(renderedCount.value || 0));
  const total = thumbItems.value.length;
  if (n >= total) return;
  renderedCount.value = Math.min(total, n + Math.max(1, Number(step || 18)));
}

function onCardScroll(event) {
  const el = event?.target;
  if (!el) return;
  const nearBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 120;
  if (!nearBottom) return;
  ensureRenderMore(20);
}

async function warmLoadInBackground() {
  const generation = loadGeneration;
  const inlineCount = Math.max(0, Number(props.item?.page_count || 0));
  if (inlineCount > 0) {
    // ZING-17: the feed row already carries `page_count` -- no manifest round
    // trip and no skeleton frame: build the strip and mount a bounded first
    // batch directly (the rest follows on the card's own scroll).
    // ZING-19: the row's shared revision token pins the strip URLs, so the
    // preview strip and the reader wheel hit one browser cache key (see
    // buildThumbItems). A row without a revision keeps the old shape.
    const inlineRevision = String(props.item?.revision || "").trim();
    buildThumbItems(inlineCount, inlineRevision);
    await Promise.resolve();
    if (generation !== loadGeneration) return;
    renderedCount.value = Math.min(18, thumbItems.value.length);
    return;
  }
  // Manifest fallback (rows without a count): the minimal loading state is
  // the only honest first frame there is.
  initialThumbLoading.value = true;
  renderedCount.value = Math.max(Number(renderedCount.value || 0), placeholderCount);
  await loadThumbs(generation);
  if (generation !== loadGeneration) return;
  renderedCount.value = Math.min(18, thumbItems.value.length);
}

function clearWarmLoadTimer() {
  if (!warmLoadTimer) return;
  clearTimeout(warmLoadTimer);
  warmLoadTimer = null;
}

function scheduleWarmLoadTimer(delay) {
  clearWarmLoadTimer();
  if (delay <= 0) {
    warmLoadInBackground().catch(() => null);
    return;
  }
  warmLoadTimer = setTimeout(() => {
    warmLoadTimer = null;
    deferLoadingActive.value = false;
    warmLoadInBackground().catch(() => null);
  }, delay);
}

function spriteStyle(th) {
  const w = Math.max(20, Number(th?.width || 100));
  const h = Math.max(20, Number(th?.height || 140));
  const bgw = Number(th?.sheet_w || 0);
  const bgh = Number(th?.sheet_h || 0);
  const hasSheetSize = bgw > 1 && bgh > 1;
  return {
    backgroundImage: `url(${String(th?.src || th?.sprite_url || "")})`,
    backgroundRepeat: "no-repeat",
    backgroundPosition: `${Number(th?.offset_x || 0)}px ${Number(th?.offset_y || 0)}px`,
    backgroundSize: hasSheetSize ? `${bgw}px ${bgh}px` : "auto",
    width: `${w}px`,
    height: `${h}px`,
    maxWidth: "100%",
    margin: "0 auto",
  };
}

function canUseSprite(th) {
  if (String(th?.mode || "") !== "sprite") return false;
  const src = String(th?.src || th?.sprite_url || "").trim();
  if (!src) return false;
  const w = Number(th?.width || 0);
  const h = Number(th?.height || 0);
  const ox = Number(th?.offset_x || 0);
  const oy = Number(th?.offset_y || 0);
  const sw = Number(th?.sheet_w || 0);
  const sh = Number(th?.sheet_h || 0);
  const hasSpriteMeta = Math.abs(ox) > 0 || Math.abs(oy) > 0 || (sw > 1 && sh > 1);
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && hasSpriteMeta;
}

/**
 * Put the card back at the top. The tablet pane (and the phone sheet, and the
 * hover ghost) each keep one PreviewCard instance across galleries, so a switch
 * must clear the offset: the user asked for a new gallery, not for the middle of
 * the previous one. A component ref on a Vuetify component is the instance, and
 * `$el` is its single root -- the element that actually scrolls.
 */
function resetCardScroll() {
  const r = cardEl.value;
  if (!r) return;
  const el = r.$el || r;
  if (el && "scrollTop" in el) el.scrollTop = 0;
}

watch(
  () => `${props.item?.source || ""}:${props.item?.arcid || ""}`,
  () => {
    // A gallery switch always drops the edit state: the draft belonged to the
    // previous card.
    editMode.value = false;
    cancelThumbLoad();
    armThumbLoad();
    resetCardScroll();
    armRatingPaint();
  },
  { immediate: true },
);

// DashboardPage sits under <KeepAlive include="DashboardPage">, so entering the
// reader deactivates this card rather than unmounting it -- and Vue propagates
// that to nested children. Cancelling here covers every exit, not just the two
// buttons: browser Back/Forward and any programmatic navigation too.
onDeactivated(() => {
  cancelThumbLoad();
  editMode.value = false;
  if (ratingPaintTimer) {
    clearTimeout(ratingPaintTimer);
    ratingPaintTimer = 0;
  }
});

// Fires on mount too, but by then the immediate watcher above has already armed
// the grid, so the first activation is a no-op. It matters on the way back from
// the reader, where the grid was cancelled and needs re-arming.
onActivated(() => {
  if (thumbCancelled) armThumbLoad();
  if (!ratingReady.value) armRatingPaint();
});

onBeforeUnmount(() => {
  cancelThumbLoad();
  editMode.value = false;
  if (ratingPaintTimer) {
    clearTimeout(ratingPaintTimer);
    ratingPaintTimer = 0;
  }
  if (actionsFitRo) {
    actionsFitRo.disconnect();
    actionsFitRo = null;
  }
});
</script>

<style scoped>
.preview-card {
  width: min(460px, 92vw);
  max-height: 85vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  overscroll-behavior: contain;
  overscroll-behavior-y: contain;
  overscroll-behavior-x: contain;
  -webkit-overflow-scrolling: touch;
  touch-action: pan-y pinch-zoom;
}

/* ZING-47 (LESSON-27 pattern): the glyph and the label live in ONE centring
   face inside the default slot -- a `prepend-icon` keeps Vuetify's asymmetric
   margins, so hiding the label alone would push the icon off-centre of the
   icon-only button. With the face, the compact state leaves a single flex
   child and the icon stays centred. */
.preview-actions-face {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

/* ZING-47 review #3: the compact state is MEASURED (measureActionsFit), not
   keyed off a fixed container width -- two label languages do not share one
   threshold. The compacted label leaves the flow but stays measurable, so
   the single-line requirement is identical in both states. The icon-only
   button keeps a 40px touch width; the row's `flex-wrap` stays the
   last-resort fallback on extreme widths. Start / resume keep their full
   text, the DOM order, the alignment and the mirror are untouched. */
.preview-actions-compact .preview-actions-secondary .preview-actions-label {
  position: absolute;
  visibility: hidden;
  pointer-events: none;
}

.preview-actions-compact .preview-actions-secondary {
  min-width: 40px;
}

/* ZING-27: the two declared surfaces. The embedder picks the mode via the
   `presentationMode` prop; a viewport width no longer guesses it:
   - preview-surface-popover (desktop hover ghost): fills the ghost's content
     width -- the ~20px of dead space beside the historic 460px card was a
     scroll-through zone whose wheel events fell to the page behind -- and the
     embedder's inline max-height (fallback: the base 85vh rule above) bounds
     it, making the card the ONLY vertical scroller (the overscroll-behavior
     above keeps the wheel from chaining to the background at the ends).
   - preview-surface-panel (phone sheet / tablet drawer / duo pane): fills the
     pane, no self height cap, square corners -- the same rules the embedders'
     :deep(.preview-card) overrides already apply, now declared by the
     component itself instead of the viewport width. */
.preview-card.preview-surface-popover {
  width: 100%;
}

.preview-card.preview-surface-panel {
  width: 100%;
  max-height: none;
  height: 100%;
  border-radius: 0;
}

/* ZING-21: the action row's alignment contract. `flex-start` packs toward the
   row's start edge; under `row-reverse` the start edge IS the right edge, so
   the mirrored row docks right with one rule and no second justify value.
   The mirror flips only the VISUAL order -- the DOM order (and therefore the
   tab/a11y order) stays 开始阅读 -> 继续 -> 收藏 -> [编辑位] -> 删除. */
.preview-actions-row {
  justify-content: flex-start;
}

.preview-actions-row.preview-actions-mirror {
  flex-direction: row-reverse;
  justify-content: flex-start;
}

/* ZING-21: narrow-phone compaction -- 4-5 action buttons must stay visible on
   a 360-480px portrait screen without horizontal clipping. Compact gap /
   padding / font shrink every button and `min-width: 0` lets the row shrink
   instead of overflowing; the `flex-wrap` utility stays as the last-resort
   guard (a long resume label drops to a second line rather than clipping), and
   the buttons keep their `size="small"` touch height. The mirrored row
   compacts identically -- row-reverse changes direction, never sizing. */
@media (max-width: 480px) {
  .preview-card .preview-actions-row {
    gap: 4px;
  }

  .preview-card .preview-actions-row :deep(.v-btn) {
    padding-inline: 8px;
    font-size: 0.72rem;
    min-width: 0;
  }
}

@media (max-width: 960px) {
  /* ZING-27: the legacy phone-sheet override stays for embedders that declare
     no mode (the reader long-press dialog), but the two declared surfaces opt
     out explicitly -- a 950/960px desktop window keeps its popover contract
     instead of losing the height cap and turning the card unscrollable. */
  .preview-card:not(.preview-surface-popover):not(.preview-surface-panel) {
    width: 100%;
    max-height: none;
    height: 100%;
    border-radius: 0;
  }
}

.preview-cover-wrap {
  width: 100%;
  height: clamp(220px, 42vh, 400px);
  border-radius: 8px;
  overflow: hidden;
  position: relative;
  background: rgba(var(--v-theme-surface-variant), 0.62);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.preview-cover {
  max-width: 100%;
  max-height: 100%;
  width: 100%;
  height: 100%;
  object-fit: contain !important;
  object-position: center;
  display: block;
  user-select: none;
  -webkit-user-drag: none;
}

.preview-fallback {
  min-height: 140px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.preview-dislike-banner {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 8px;
  display: flex;
  justify-content: center;
  background: linear-gradient(to top, rgba(0, 0, 0, 0.52), rgba(0, 0, 0, 0.08));
}

.rec-debug {
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  padding: 6px 8px;
  background: rgba(12, 16, 22, 0.55);
}

.rec-debug-title {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.9);
  margin-bottom: 4px;
  font-weight: 600;
}

.rec-debug-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px 8px;
  font-size: 10px;
  color: rgba(255, 255, 255, 0.8);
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

.tone-neutral { background: #cbd5e1; border-color: #94a3b8; }
.tone-peach { background: #fb7185; border-color: #e11d48; }
.tone-indigo { background: #818cf8; border-color: #4338ca; }
.tone-lavender { background: #a78bfa; border-color: #6d28d9; }
.tone-mint { background: #34d399; border-color: #059669; }
.tone-violet { background: #c084fc; border-color: #9333ea; }
.tone-blue { background: #60a5fa; border-color: #2563eb; }
.tone-sky { background: #38bdf8; border-color: #0284c7; }
.tone-amber { background: #f59e0b; border-color: #b45309; }

.preview-thumb-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  padding-bottom: 16px;
}

.preview-thumb-item {
  position: relative;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  border: 0;
  border-radius: 8px;
  overflow: hidden;
  background: rgba(var(--v-theme-surface-variant), 0.45);
  padding: 0;
  min-height: 54px;
  background: linear-gradient(180deg, rgba(var(--v-theme-surface-variant), 0.45), rgba(var(--v-theme-surface), 0.85));
}

.preview-thumb-item > * {
  position: relative;
  z-index: 1;
}

.preview-thumb-item.masked::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
  background: linear-gradient(to bottom, rgba(0, 0, 0, 0.02), rgba(0, 0, 0, 0.35));
}

:global(html.zgl-theme-light .preview-thumb-item.masked::after) {
  background: linear-gradient(to bottom, rgba(255, 255, 255, 0.05), rgba(148, 163, 184, 0.28));
}

:global(html.zgl-theme-light .preview-thumb-item) {
  background: linear-gradient(180deg, rgba(241, 245, 249, 0.72), rgba(226, 232, 240, 0.92));
}

.preview-thumb-img {
  width: 100%;
  height: 100%;
  object-fit: contain !important;
  object-position: center;
  display: block;
}

.preview-thumb-sprite {
  width: 100%;
  min-height: 54px;
  display: block;
}

.preview-thumb-label {
  position: absolute;
  right: 4px;
  bottom: 4px;
  font-size: 10px;
  line-height: 1;
  color: #fff;
  background: rgba(0, 0, 0, 0.7);
  border-radius: 999px;
  padding: 2px 6px;
}

.preview-thumb-loading {
  grid-column: 1 / -1;
  text-align: center;
  color: rgba(255, 255, 255, 0.7);
  font-size: 12px;
  padding: 8px 0;
}

.preview-thumb-item.placeholder {
  background: linear-gradient(90deg, rgba(var(--v-theme-surface-variant), 0.36) 0%, rgba(var(--v-theme-surface), 0.62) 50%, rgba(var(--v-theme-surface-variant), 0.36) 100%);
  background-size: 220% 100%;
}

.preview-thumb-item.placeholder.shimmer {
  animation: thumb-skeleton-shimmer 1.2s linear infinite;
}

.preview-thumb-skeleton {
  width: 100%;
  height: 100%;
  min-height: 54px;
}

@keyframes thumb-skeleton-shimmer {
  0% { background-position: 100% 0; }
  100% { background-position: -100% 0; }
}

/* ZING-17 (review #1): the one-frame stand-in for the interactive rating --
   same row height so the layout does not jump when the widget mounts. */
.preview-rating-glyphs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 20px;
  line-height: 24px;
  min-height: 24px;
}

.preview-rating-star.on {
  color: #ffc107;
}

.preview-rating-star.off {
  color: rgba(var(--v-theme-on-surface), 0.26);
}
</style>
