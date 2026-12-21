// ZING-22: the preview card's "quick add tags" entry (chip + dialog) is
// replaced by an in-place EDIT variant: an edit button between favorite and
// delete swaps the card into an editor form (title / category / namespaced
// tags / rating), and the save folds back through the same batch-update
// deltas. These tests pin the new contract: the old entry is gone, the edit
// button's position and visibility, the form's lazy mount, the edit-state
// resets, and the draft -> payload composition.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { computed, ref } from "vue";
import { createPinia, defineStore, setActivePinia } from "pinia";
import {
  buildMetaEditDraft,
  composeMetaEditPayload,
  editableTagsOf,
} from "./src/utils/previewMetaEdit.js";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const CARD = read("./src/components/dashboard/PreviewCard.vue");
const EDITOR = read("./src/components/dashboard/PreviewCardMetaEditor.vue");
const DASH = read("./src/views/DashboardScopePage.vue");
const TAG_OVERLAY = read("./src/components/dashboard/TagExploreOverlay.vue");

const worksRow = (extra = {}) => ({
  arcid: "local-abc123",
  source: "works",
  title: "我的标题",
  official_title: "官方标题",
  user_title: "我的标题",
  category: "doujinshi",
  tags: ["female:眼镜", "language:chinese", "category:doujinshi", "favorited", "system:reader"],
  ...extra,
});

test("the quick-add entry, its dialog and its events are gone everywhere", () => {
  // The card: no dashed chip, no quick-add emit, no handler.
  assert.doesNotMatch(CARD, /tag-quick-add-row/);
  assert.doesNotMatch(CARD, /dashed-add-btn/);
  assert.doesNotMatch(CARD, /quick-add-tag/);
  assert.doesNotMatch(CARD, /onQuickAddChipClick/);
  // The page: no dialog, no quickTag* state or methods left behind.
  assert.doesNotMatch(DASH, /quickTag/);
  assert.doesNotMatch(DASH, /quick-add-tag/);
  // The overlay forwards the edit result instead of the old chip event.
  assert.doesNotMatch(TAG_OVERLAY, /quick-add-tag/);
  assert.match(TAG_OVERLAY, /@meta-updated="onMetaUpdated"/);
});

test("the edit button is local-only and sits between favorite and delete", () => {
  // Visibility: a local work with an arcid -- the same pool as delete.
  assert.match(CARD, /const canEditItem = computed\(\(\) => \{\s*\n\s*const it = props\.item \|\| \{\};\s*\n\s*return String\(it\.source \|\| ""\) === "works" && !!String\(it\.arcid \|\| ""\)\.trim\(\);\s*\n\}\);/);
  const rowAt = CARD.indexOf('class="preview-actions-row');
  const row = CARD.slice(rowAt, CARD.indexOf("</div>", CARD.indexOf("mdi-delete-outline", rowAt)));
  const favAt = row.indexOf("home.favorite.");
  const editAt = row.indexOf("home.preview.edit");
  const delAt = row.indexOf("common.delete");
  assert.ok(favAt >= 0 && editAt > favAt && delAt > editAt, "favorite -> edit -> delete");
  assert.match(row, /v-if="canEditItem"[\s\S]*home\.preview\.edit/);
});

test("the edit form mounts lazily and the browse state stays node-cheap", () => {
  // The whole editor subtree exists only behind `v-if="editMode"`: the default
  // browse frame adds no form nodes (ZING-17/18/19 first-frame budgets hold).
  assert.match(CARD, /<PreviewCardMetaEditor\s*\n\s*v-if="editMode"/);
  // The browse sections the editor replaces are gated on the same flag.
  assert.match(CARD, /v-if="!editMode"[\s\S]{0,160}?class="preview-actions-row/);
  assert.match(CARD, /v-if="item\?\.category && !editMode"/);
  assert.match(CARD, /<div v-if="!editMode" class="mb-2">/);
  assert.match(CARD, /v-if="!editMode && \(renderedThumbSlots\.length/);
  // Save / cancel live in the form itself.
  assert.match(EDITOR, /t\('common\.save'\)/);
  assert.match(EDITOR, /t\('common\.cancel'\)/);
});

test("the edit variant keeps the desktop ghost open while the form is up", () => {
  // The form's select menus teleport to the body, so the pointer legitimately
  // LEAVES the hover ghost while editing -- the ghost must not close out from
  // under the form. The card reports its edit state; the page holds the ghost.
  assert.match(CARD, /watch\(editMode, \(v\) => emit\("edit-mode-changed", v\)\);/);
  assert.match(DASH, /@edit-mode-changed="onGhostEditModeChange"/);
  assert.match(DASH, /onGhostEditModeChange\(active\) \{\s*\n\s*this\.desktopGhostEditActive = !!active;\s*\n\s*\}/);
  // Both ghost-close guards honour the flag ...
  assert.match(DASH, /if \(!this\._hoverInsidePreview && !this\.desktopGhostEditActive\) \{/);
  const leaveStart = DASH.indexOf("onGhostPreviewLeave() {");
  const leave = DASH.slice(leaveStart, DASH.indexOf("onGhostEditModeChange", leaveStart));
  assert.match(leave, /if \(!this\.desktopGhostEditActive\) \{/);
  // ... and every ghost (re)open resets it: a fresh card starts in browse.
  const openStart = DASH.indexOf("_openDesktopHoverPreview(item, pos) {");
  const open = DASH.slice(openStart, DASH.indexOf("_scheduleDesktopHoverOpen", openStart));
  assert.match(open, /this\.desktopGhostEditActive = false;/);
  const closeStart = DASH.indexOf("closeDesktopHoverPreview() {");
  const close = DASH.slice(closeStart, DASH.indexOf("clearDesktopHoverTimer() {", closeStart));
  assert.match(close, /this\.desktopGhostEditActive = false;/);
  // The editor's two selects (category + composer namespace) stack ABOVE the
  // preview pane (2500) and the reader long-press dialog (3500): without the
  // lifted menu z-index the menus render BEHIND the pane and clicks never
  // land. (v-select has no direct zIndex prop -- it goes through menuProps.)
  assert.equal((EDITOR.match(/:menu-props="\{ zIndex: 3600 \}"/g) || []).length, 2, "both editor selects lift their menu z-index");
});

test("tag identity is namespace-aware end to end (B2)", () => {
  // The identity rule lives in ONE place (metaEditMerge); the draft layer and
  // the composer dedup consume it instead of keeping variant-set copies that
  // treat `female:眼镜` and `male:眼镜` as the same tag.
  const MERGE = read("./src/utils/metaEditMerge.js");
  const PEMU = read("./src/utils/previewMetaEdit.js");
  assert.match(MERGE, /export function sameTag\(a, b\) \{/);
  assert.doesNotMatch(MERGE, /export function tagVariants/);
  assert.doesNotMatch(PEMU, /tagVariants/);
  assert.match(PEMU, /import \{ sameTag \} from "\.\/metaEditMerge\.js";/);
  assert.match(EDITOR, /next\.some\(\(x\) => sameTag\(x, full\)\)/);
});

test("card switch, deactivation and unmount all leave the edit state", () => {
  // The identity watcher clears the flag BEFORE re-arming the strip, so a
  // draft never bleeds into the next gallery.
  const watcher = CARD.slice(CARD.indexOf("watch(\n  () => `${props.item?.source"), CARD.indexOf("{ immediate: true },\n);") + 24);
  const clearAt = watcher.indexOf("editMode.value = false;");
  const armAt = watcher.indexOf("cancelThumbLoad();");
  assert.ok(clearAt >= 0, "the switch watcher clears the edit state");
  assert.ok(armAt >= 0 && clearAt < armAt, "and it does so before any re-arm");
  // KeepAlive deactivation and unmount clear it too.
  const deactivated = CARD.slice(CARD.indexOf("onDeactivated(() => {"), CARD.indexOf("});", CARD.indexOf("onDeactivated(() => {")) + 3);
  assert.match(deactivated, /editMode\.value = false;/);
  const unmount = CARD.slice(CARD.indexOf("onBeforeUnmount(() => {"), CARD.indexOf("});", CARD.indexOf("onBeforeUnmount(() => {")) + 3);
  assert.match(unmount, /editMode\.value = false;/);
});

test("the draft seeds from the row and owns no system or category tags", () => {
  const own = editableTagsOf(worksRow());
  assert.deepEqual(own, ["female:眼镜", "language:chinese"], "favorited / system:* / category:* are not hand-editable here");
  const draft = buildMetaEditDraft(worksRow());
  assert.equal(draft.userTitle, "我的标题");
  assert.equal(draft.category, "doujinshi");
  assert.deepEqual(draft.tags, own);
  // The official title is never part of the draft -- it is the fallback.
  const cleared = buildMetaEditDraft(worksRow({ user_title: "", title: "官方标题" }));
  assert.equal(cleared.userTitle, "");
});

test("the save payload carries only the fields that differ", () => {
  const initial = buildMetaEditDraft(worksRow());

  // No edits at all: nothing to send, and `changed` says so.
  const same = composeMetaEditPayload(initial, buildMetaEditDraft(worksRow()));
  assert.equal(same.changed, false);
  assert.deepEqual(same.payload, { namespace: "other" });

  // Tag churn: one added (namespaced), one removed; the untouched tag stays.
  const tags = composeMetaEditPayload(initial, {
    ...buildMetaEditDraft(worksRow()),
    tags: ["female:眼镜", "female:丝袜"],
  });
  assert.equal(tags.changed, true);
  assert.deepEqual(Array.from(tags.payload.add_user_tags), ["female:丝袜"]);
  assert.deepEqual(Array.from(tags.payload.remove_user_tags), ["language:chinese"]);

  // A re-spelled tag is not a change: the bare spelling matches the stored one.
  const respell = composeMetaEditPayload(initial, {
    ...buildMetaEditDraft(worksRow()),
    tags: ["眼镜", "language:chinese"],
  });
  assert.equal(respell.changed, false, "variants of the same tag diff to nothing");

  // Cross-namespace rename (B2): the payload carries BOTH the removal and the
  // add -- a same-valued tag from another namespace is a different tag.
  const rename = composeMetaEditPayload(initial, {
    ...buildMetaEditDraft(worksRow()),
    tags: ["male:眼镜", "language:chinese"],
  });
  assert.equal(rename.changed, true);
  assert.deepEqual(Array.from(rename.payload.remove_user_tags), ["female:眼镜"]);
  assert.deepEqual(Array.from(rename.payload.add_user_tags), ["male:眼镜"]);

  // Adding a same-valued tag from ANOTHER namespace is a change, not a dup.
  const crossAdd = composeMetaEditPayload(initial, {
    ...buildMetaEditDraft(worksRow()),
    tags: ["female:眼镜", "male:眼镜", "language:chinese"],
  });
  assert.equal(crossAdd.changed, true);
  assert.deepEqual(Array.from(crossAdd.payload.add_user_tags), ["male:眼镜"]);

  // Title: typed text sets, emptied restores the official title.
  const setTitle = composeMetaEditPayload(initial, { ...buildMetaEditDraft(worksRow()), userTitle: "新标题" });
  assert.equal(setTitle.payload.set_user_title, "新标题");
  assert.equal(setTitle.payload.clear_user_title, undefined);
  const clearTitle = composeMetaEditPayload(initial, { ...buildMetaEditDraft(worksRow()), userTitle: "   " });
  assert.equal(clearTitle.payload.clear_user_title, true);
  assert.equal(clearTitle.payload.set_user_title, undefined);

  // Category: picking one sets, the empty option clears.
  const setCat = composeMetaEditPayload(initial, { ...buildMetaEditDraft(worksRow()), category: "manga" });
  assert.equal(setCat.payload.set_category, "manga");
  const clearCat = composeMetaEditPayload(initial, { ...buildMetaEditDraft(worksRow()), category: "" });
  assert.equal(clearCat.payload.clear_category, true);
  assert.equal(clearCat.payload.set_category, undefined);

  // The composer's namespace rides along so a late bare add merges canonically.
  const ns = composeMetaEditPayload(initial, buildMetaEditDraft(worksRow()), { defaultNamespace: "My-Space" });
  assert.equal(ns.payload.namespace, "my-space");
});

test("tools contains tasks, old routes redirect and duplicate state table is gone", () => {
  const router = read("./src/router/index.js");
  for (const path of ["control", "audit"]) assert.match(router, new RegExp(`path: "${path}"[^\\n]+redirect:.*tab: "tasks"`));
  const control = read("./src/views/ControlPage.vue");
  assert.match(control, /<AuditPage/);
  assert.doesNotMatch(control, /metric-card|v-for="task in tasks"/);
  assert.match(read("./src/views/ToolsPage.vue"), /<ControlPage v-if="active === 'tasks'"/);
});

test("leaving the tasks tab during startup does not resurrect polling", async () => {
  setActivePinia(createPinia());
  let release;
  let streams = 0;
  let timers = 0;
  const source = read("./src/stores/controlStore.js");
  const storeFactory = runInNewContext(source.slice(source.indexOf("export const")).replace("export const", "const") + "\nuseControlStore", {
    computed, ref, defineStore,
    getHealth: () => new Promise(resolve => { release = resolve; }),
    getSchedule: async () => ({ schedule: {} }),
    getTasks: async () => ({ tasks: [] }),
    EventSource: class { constructor() { streams += 1; } close() {} },
    setInterval: () => { timers += 1; return 1; }, clearInterval: () => {},
  });
  const store = storeFactory();
  const started = store.startControlPolling();
  store.stopControlPolling();
  release({ database: {} });
  await started;
  assert.equal(streams, 0);
  assert.equal(timers, 0);
});
