/**
 * Browser-local gallery display preferences (ZING-29).
 *
 * Why this module exists: ZING-24 persisted the gallery grid density through
 * the server config's auto-save chain (`FEED_GRID_DENSITY` / `FEED_GRID_COLUMNS`
 * / `FEED_GRID_GAP`), and ZING-28 merged the view-mode toggle and the density
 * menu into one display-settings panel -- but the view mode itself was still a
 * plain store ref that reset to "wide" on every reload, and the density trio
 * lived in the database. ZING-29 moves BOTH into ONE per-browser record:
 *
 *   - the record holds the USER'S CHOICES only -- view mode, the current
 *     preset, the current column / gap values and the last custom pick the
 *     panel restores -- never the resolved effective geometry (the painted
 *     column count still depends on the live viewport, the duo state and the
 *     preview pane, resolved by `feedGridDensity.js` at render time);
 *   - it is persisted to `localStorage` (key `zinglib.feedGridPrefs`) and is
 *     shared by BOTH settings entries (the dashboard's display panel and the
 *     General settings density card) through `dashboardStore`'s reactive
 *     state, so the two surfaces never drift and no `/api/config` write ever
 *     fires for a display change;
 *   - the server's three `FEED_GRID_*` keys survive ONLY as the one-time
 *     migration source: an upgraded browser with no local record inherits its
 *     old density once (the pre-existing custom pair also seeds the custom
 *     memory), and from then on server config loads -- refresh, backup
 *     restore, re-login -- never overwrite the local choice.
 *
 * Everything here is pure and storage-injectable: the read / write helpers
 * take an optional storage object (defaulting to the browser's
 * `localStorage`, guarded because a sandboxed context can refuse access), so
 * the Node contract tests drive corrupt, throwing and empty storages without
 * a DOM. Invalid or out-of-range values fall back PER FIELD to the default --
 * a hand-edited record degrades gracefully instead of blanking the grid.
 */

import {
  applyFeedGridExplicitSelection,
  applyFeedGridPresetSelection,
  normalizeFeedGridColumns,
  normalizeFeedGridGap,
  normalizeFeedGridPreset,
} from "./feedGridDensity.js";

/** The single localStorage key carrying the whole preference record. */
export const FEED_GRID_PREFS_STORAGE_KEY = "zinglib.feedGridPrefs";

/** The view modes the display panel offers (the pre-ZING-29 store default is "wide"). */
export const FEED_VIEW_MODES = Object.freeze(["wide", "compact", "list"]);

/**
 * The default record: the exact pre-ZING-29 behaviour -- the wide view, the
 * density everything-left-on-auto reproduces (viewport breakpoints, the
 * historic gaps) and no custom memory yet.
 */
export function defaultFeedGridPrefs() {
  return {
    viewMode: "wide",
    preset: "auto",
    columns: "auto",
    gap: "auto",
    customMemory: null,
  };
}

/**
 * Normalize a stored view mode. Trimmed + lower-cased; anything unknown
 * (missing key, hand edit, future value) falls back to "wide" -- the default
 * the store ref carried before ZING-29.
 */
export function normalizeFeedGridViewMode(value) {
  const s = String(value ?? "").trim().toLowerCase();
  return FEED_VIEW_MODES.includes(s) ? s : "wide";
}

/**
 * The stored column value as a STRING ("auto" / "1".."5") -- the same shape
 * the config keys and the selects use. `normalizeFeedGridColumns` answers a
 * number for explicit counts; the record keeps the stored-string convention
 * so a JSON round trip and the `v-select` bindings never disagree.
 */
function storedColumns(value) {
  const c = normalizeFeedGridColumns(value);
  return c === "auto" ? "auto" : String(c);
}

/**
 * Normalize the stored custom memory: `null` when absent / corrupt, otherwise
 * the normalized `{ columns, gap }` pair. An auto/auto pair is kept as-is (the
 * panel's restore is a no-op on it, exactly like the in-page memory ZING-28
 * carried) -- only a missing / garbage record collapses to `null`.
 */
export function normalizeFeedGridCustomMemory(value) {
  if (!value || typeof value !== "object") return null;
  return {
    columns: storedColumns(value.columns),
    gap: normalizeFeedGridGap(value.gap),
  };
}

/**
 * Normalize a whole preference record, FIELD BY FIELD: a missing, corrupt or
 * out-of-range value falls back to its own default instead of dropping the
 * rest of the record (a record that half-survives an upgrade is still better
 * than one that blanks the grid).
 */
export function normalizeFeedGridPrefs(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    viewMode: normalizeFeedGridViewMode(src.viewMode),
    preset: normalizeFeedGridPreset(src.preset),
    columns: storedColumns(src.columns),
    gap: normalizeFeedGridGap(src.gap),
    customMemory: normalizeFeedGridCustomMemory(src.customMemory),
  };
}

/**
 * The browser's localStorage, or null when the context refuses it (SSR, Node
 * contract tests, a sandboxed iframe with storage disabled). Access itself is
 * guarded: some privacy modes throw on the PROPERTY access, not on getItem.
 */
function resolveDefaultStorage() {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
  } catch {
    // refuse-to-access counts as unavailable
  }
  return null;
}

/**
 * Read the preference record. Returns the NORMALIZED record, or `null` when
 * there is no record yet, the stored JSON is corrupt, or the storage is
 * unavailable -- every one of those means "no local choice", which is what
 * arms the one-time server migration and the per-field defaults.
 */
export function readFeedGridPrefs(storage) {
  const store = storage === undefined ? resolveDefaultStorage() : storage;
  try {
    const raw = store && typeof store.getItem === "function"
      ? store.getItem(FEED_GRID_PREFS_STORAGE_KEY)
      : null;
    if (raw == null || raw === "") return null;
    const parsed = JSON.parse(raw);
    // The record is a plain object: an array, a number or a bare string is
    // corrupt (not a record this version knows), so it answers null -- the
    // migration stays armed and the defaults apply -- instead of half-defaults.
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return normalizeFeedGridPrefs(parsed);
  } catch {
    return null;
  }
}

/**
 * Write the preference record (normalized on the way out, so a record this
 * module wrote can always be read back). Returns false when the storage is
 * unavailable or refuses the write -- the caller keeps the in-memory choice
 * either way, so a storage failure degrades to session-only, never to an
 * error toast.
 */
export function writeFeedGridPrefs(prefs, storage) {
  const store = storage === undefined ? resolveDefaultStorage() : storage;
  try {
    if (!store || typeof store.setItem !== "function") return false;
    store.setItem(FEED_GRID_PREFS_STORAGE_KEY, JSON.stringify(normalizeFeedGridPrefs(prefs)));
    return true;
  } catch {
    return false;
  }
}

/**
 * The ONE-SHOT migration: an upgraded browser's first server-config arrival
 * seeds the local record from the old `FEED_GRID_*` values, through the same
 * normalization the resolver uses (a hand-edited server value degrades to
 * "auto" instead of crashing). A pre-existing explicit column / gap pair also
 * seeds the custom memory, so the panel's custom restore finds it. Returns
 * the density part only -- the view mode was never persisted before, so it
 * keeps whatever the record already holds (the default "wide").
 */
export function migrateFeedGridPrefsFromServerConfig(configValues) {
  const cfg = configValues && typeof configValues === "object" ? configValues : {};
  const preset = normalizeFeedGridPreset(cfg.FEED_GRID_DENSITY);
  const columns = storedColumns(cfg.FEED_GRID_COLUMNS);
  const gap = normalizeFeedGridGap(cfg.FEED_GRID_GAP);
  const explicit = columns !== "auto" || gap !== "auto";
  return {
    preset,
    columns,
    gap,
    customMemory: explicit ? { columns, gap } : null,
  };
}

/**
 * ZING-28's panel interaction, lifted onto the persisted record as one pure
 * step (the store action is a thin apply-and-commit wrapper):
 *
 *   - picking `custom` expands the fine-tune area and, when the current
 *     columns / gap are both "auto", restores the last custom pick from the
 *     memory;
 *   - picking a named preset remembers the EFFECTIVE custom pair when one is
 *     in force (including a pre-existing migrated pair with no session pick
 *     yet) -- an auto/auto state is not a custom pick and never clobbers the
 *     memory -- and collapses the area;
 *   - the linkage itself stays in `applyFeedGridPresetSelection` (a named
 *     preset resets the explicit keys to auto so it really paints).
 *
 * @param {object} current   the full record `{ viewMode, preset, columns,
 *                           gap, customMemory }`.
 * @param {string} presetValue the preset the user just picked.
 * @returns {{prefs: object, customOpen: boolean}} the NEXT FULL record (the
 *          view mode rides through untouched) and whether the fine-tune area
 *          should be open.
 */
export function applyFeedGridPresetToPrefs(current, presetValue) {
  const cur = current && typeof current === "object" ? current : {};
  const p = normalizeFeedGridPreset(presetValue);
  const curColumns = normalizeFeedGridColumns(cur.columns);
  const curGap = normalizeFeedGridGap(cur.gap);
  let cols = curColumns;
  let gap = curGap;
  let memory = normalizeFeedGridCustomMemory(cur.customMemory);
  let customOpen;
  if (p === "custom") {
    // Restore the remembered pick when nothing explicit is in force.
    if (memory && curColumns === "auto" && curGap === "auto") {
      cols = normalizeFeedGridColumns(memory.columns);
      gap = normalizeFeedGridGap(memory.gap);
    }
    customOpen = true;
  } else {
    // Leaving a custom state through a named preset: remember the effective
    // pair (a pre-existing server-loaded one included); auto/auto never does.
    if (curColumns !== "auto" || curGap !== "auto") {
      memory = { columns: storedColumns(curColumns), gap: curGap };
    }
    customOpen = false;
  }
  const next = applyFeedGridPresetSelection(p, { columns: cols, gap });
  const prefs = {
    viewMode: normalizeFeedGridViewMode(cur.viewMode),
    preset: next.preset,
    columns: next.columns,
    gap: next.gap,
    customMemory: memory,
  };
  if (p === "custom" && (next.columns !== "auto" || next.gap !== "auto")) {
    prefs.customMemory = { columns: next.columns, gap: next.gap };
  }
  return { prefs, customOpen };
}

/**
 * The mirror step, lifted onto the persisted record: picking an explicit
 * column count or gap tier flips the preset to `custom` and keeps the area
 * open, returning BOTH to "auto" puts the preset back to `auto` and collapses
 * it (the open state FOLLOWS the linked preset -- highlight and area can never
 * disagree). The pick is always remembered as the new custom memory.
 *
 * @param {object} current the full record `{ viewMode, preset, columns, gap,
 *                         customMemory }`.
 * @param {object} [pick]  `{ columns?, gap? }` -- the value just picked; the
 *                         other key keeps its current value.
 * @returns {{prefs: object, customOpen: boolean}} the NEXT FULL record (the
 *          view mode rides through untouched).
 */
export function applyFeedGridExplicitToPrefs(current, pick = {}) {
  const cur = current && typeof current === "object" ? current : {};
  const next = applyFeedGridExplicitSelection({
    preset: cur.preset,
    columns: pick.columns === undefined ? cur.columns : pick.columns,
    gap: pick.gap === undefined ? cur.gap : pick.gap,
  });
  return {
    prefs: {
      viewMode: normalizeFeedGridViewMode(cur.viewMode),
      preset: next.preset,
      columns: next.columns,
      gap: next.gap,
      customMemory: { columns: next.columns, gap: next.gap },
    },
    customOpen: next.preset === "custom",
  };
}