import { computed, markRaw, reactive, ref, watch } from "vue";
import { defineStore } from "pinia";
import { getHomeFavorite, getHomeHistory, getHomeLocal, getHomeTagSuggest, getLocalFolderList, getReaderManifest, postHomeFavoriteToggle, postHomeRatingSet, searchByImage, searchByImageUpload, searchByText } from "../api";
import { useSettingsStore } from "./settingsStore";
import { useLayoutStore } from "./layoutStore";
import { usePreviewProgressStore } from "./previewProgressStore";
import { getCategoryLabel } from "../utils/categoryPresets";
import { ensureHexColor, shiftHex } from "../utils/helpers";
import {
  applyFeedGridExplicitToPrefs,
  applyFeedGridPresetToPrefs,
  defaultFeedGridPrefs,
  migrateFeedGridPrefsFromServerConfig,
  normalizeFeedGridViewMode,
  readFeedGridPrefs,
  writeFeedGridPrefs,
} from "../utils/feedGridPrefs";

// The dashboard tabs that exist in a local-only build.
//
// Both the tab normaliser and the refresh affordance read this one list. They
// used to be maintained separately, and the refresh list was never updated when
// the online tabs were removed: isRealtimeRefreshTab() kept comparing against
// tab keys that no longer existed, so it returned false for every reachable
// tab and silently disabled the refresh button, the refresh hint and the
// stale-feed auto-refresh on the whole dashboard.
export const LOCAL_HOME_TABS = ["local_gallery", "local_favorite", "local_upload", "local_history"];

// How the library feeds present their rows. The two modes are mutually
// exclusive by construction: they are two values of ONE setting, never two
// independent switches that could both be on.
export const FEED_MODE_INFINITE = "infinite";
export const FEED_MODE_PAGED = "paged";
// The sizes the settings offer. The backend caps a page at MAX_HOME_FEED_LIMIT
// (100), so anything above the largest entry here would be a 422.
export const FEED_PAGE_SIZES = [10, 20, 50, 100];
export const FEED_DEFAULT_PAGE_SIZE = 20;
// Rows per request while appending on scroll. Unchanged from the pre-paging
// behaviour so switching nothing keeps nothing different.
export const FEED_INFINITE_LIMIT = 24;

// Max concurrent fallback manifest requests while backfilling page counts
// for rows the backend did not carry a `page_count` for. Bounded so a cold
// library cannot fire one manifest per visible card at once (the ZING-12
// storm); the normal path never reaches this -- list feeds carry the count.
export const PAGE_COUNT_FETCH_CONCURRENCY = 4;

export function normalizeFeedMode(value) {
  return String(value ?? "").trim().toLowerCase() === FEED_MODE_PAGED ? FEED_MODE_PAGED : FEED_MODE_INFINITE;
}

export function normalizeFeedPageSize(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return FEED_DEFAULT_PAGE_SIZE;
  // Snap to the nearest offered size: a hand-edited config must not be able to
  // ask for a page the endpoint would reject.
  return FEED_PAGE_SIZES.reduce(
    (best, size) => (Math.abs(size - n) < Math.abs(best - n) ? size : best),
    FEED_PAGE_SIZES[0]
  );
}

export const useDashboardStore = defineStore("dashboard", () => {
  const settingsStore = useSettingsStore();
  const homeTab = ref("local_gallery");

  // --- ZING-29: browser-local display preferences ---------------------------
  // The gallery view mode and the grid density are per-BROWSER preferences
  // now: ONE shared record behind BOTH settings entries (the dashboard's
  // display panel and the General settings density card), persisted to
  // localStorage instead of the server config's auto-save chain. The record
  // holds the user's choices only -- the effective column count / gap is
  // still resolved live from the viewport, the duo state and the preview pane
  // (`utils/feedGridDensity.js`), so a window resize never rewrites storage.
  //
  // Adoption rules (the one-shot migration contract):
  //   - a local record read at store creation wins over everything;
  //   - a user pick made BEFORE the server config arrives wins over the
  //     migration too (the record is persisted on every pick);
  //   - the server's old FEED_GRID_* values seed the record exactly ONCE --
  //     on the config's first arrival with the keys present -- and later
  //     loads (refresh, backup restore, re-login) never overwrite it;
  //   - defaults are never persisted ahead of the migration, or the empty
  //     pre-wizard config would swallow the old density.
  const _localFeedGridPrefs = readFeedGridPrefs();
  const feedGridPrefs = reactive(_localFeedGridPrefs || defaultFeedGridPrefs());
  // Session-only: whether the panel's custom fine-tune area is expanded. It
  // follows the linked preset (open under custom, collapsed under a named
  // preset) and resets on every panel close -- never persisted.
  const feedGridCustomOpen = ref(false);
  let _feedGridPrefsAdopted = Boolean(_localFeedGridPrefs);
  let _feedGridConfigWatchArmed = false;

  function _feedGridPersistPrefs() {
    // Best effort: a refused write degrades to session-only, never to an
    // error toast -- the in-memory choice stays authoritative either way.
    writeFeedGridPrefs(feedGridPrefs);
  }

  /** Commit a prefs update from an entry: adopt, persist, and move the panel's
   *  custom area with the linked preset. */
  function _feedGridCommitPrefs(prefs, customOpen) {
    Object.assign(feedGridPrefs, prefs);
    feedGridCustomOpen.value = customOpen;
    _feedGridPrefsAdopted = true;
    _feedGridPersistPrefs();
  }

  /** The one-shot migration trigger (wired to the server config's arrival in
   *  `init`): seeds the record from the old FEED_GRID_* values when -- and
   *  only when -- no local record exists and the user has not picked yet. */
  function _migrateFeedGridPrefsFromConfig(cfg) {
    if (_feedGridPrefsAdopted) return;
    const c = cfg && typeof cfg === "object" ? cfg : {};
    // The empty pre-wizard config carries none of the keys: wait for the real
    // arrival instead of persisting defaults over the old values' heads.
    if (c.FEED_GRID_DENSITY === undefined && c.FEED_GRID_COLUMNS === undefined && c.FEED_GRID_GAP === undefined) return;
    _feedGridCommitPrefs(migrateFeedGridPrefsFromServerConfig(c), feedGridCustomOpen.value);
  }

  /**
   * Set the feed's view mode. Persisted with the rest of the record; the
   * writable `homeViewMode` computed below funnels every direct write through
   * here, so there is one path into the preference.
   */
  function setFeedViewMode(value) {
    feedGridPrefs.viewMode = normalizeFeedGridViewMode(value);
    _feedGridPrefsAdopted = true;
    _feedGridPersistPrefs();
  }

  /** Pick a density preset (the panel's segments and the settings card's
   *  preset select share this one action). */
  function setFeedGridPreset(value) {
    const result = applyFeedGridPresetToPrefs(feedGridPrefs, value);
    _feedGridCommitPrefs(result.prefs, result.customOpen);
  }

  /** Pick an explicit column count (flips the preset to custom when explicit). */
  function setFeedGridColumns(value) {
    const result = applyFeedGridExplicitToPrefs(feedGridPrefs, { columns: value, gap: feedGridPrefs.gap });
    _feedGridCommitPrefs(result.prefs, result.customOpen);
  }

  /** Pick an explicit gap tier (flips the preset to custom when explicit). */
  function setFeedGridGap(value) {
    const result = applyFeedGridExplicitToPrefs(feedGridPrefs, { columns: feedGridPrefs.columns, gap: value });
    _feedGridCommitPrefs(result.prefs, result.customOpen);
  }

  // The view mode the feed renders in -- a view onto the persisted record, so
  // both the display panel's cards and every consumer (the grid branches, the
  // virtual window, the reader-return path) read ONE source, and a direct
  // write (`this.homeViewMode = v`) lands in the record through the setter.
  const homeViewMode = computed({
    get: () => feedGridPrefs.viewMode,
    set: (value) => { setFeedViewMode(value); },
  });
  const homeSearchQuery = ref("");
  const imageSearchQuery = ref("");
  const homeSentinel = ref(null);
  const homeHistory = ref({ items: [], cursor: "", hasMore: true, loading: false, error: "" });
  const homeLocal = ref({ items: [], cursor: "", hasMore: true, loading: false, error: "" });
  const homeLocalFavorite = ref({ items: [], cursor: "", hasMore: true, loading: false, error: "" });
  const homeSearchState = ref({ items: [], cursor: "", hasMore: false, loading: false, error: "" });
  const homePlaceholderState = ref({ items: [], cursor: "", hasMore: false, loading: false, error: "" });
  const localSortOpen = ref(false);
  const localSortBy = ref("xp");
  const localSortOrder = ref("desc");
  const localGalleryMode = ref("flat");
  // Private (incognito) reading. While it is on the reader must not write
  // history or bookmarks, and the whole UI shifts its tone so the state is
  // never ambiguous -- a mode that silently discards data has to be visible.
  // Session-scoped on purpose: it is a deliberate, temporary posture, not a
  // preference the user should be surprised by after a reload.
  const privateMode = ref(false);
  const localFolderPath = ref("");
  const localFolderBreadcrumbs = ref([{ name: "local_lib", path: "" }]);
  const localFolderNodes = ref([]);
  const localSortAsc = computed({
    get: () => String(localSortOrder.value || "desc") === "asc",
    set: (v) => {
      localSortOrder.value = v ? "asc" : "desc";
    },
  });
  const homeFiltersOpen = ref(false);
  const homeFilters = ref({ categories: [], tags: [], minRating: 0 });
  const filterTagInput = ref("");
  const filterTagSuggestions = ref([]);
  const lastSearchContext = ref({ mode: "", query: "", hasImage: false });
  const imageSearchDialog = ref(false);
  const imageDropActive = ref(false);
  const selectedImageFile = ref(null);
  const imageFileInputRef = ref(null);
  const mobilePreviewItem = ref(null);
  // One-shot handoff used when a reader recommendation returns to the
  // dashboard's real PreviewCard. It is consumed by key and never persisted.
  const pendingPreviewItem = ref(null);
  const isMobile = ref(false);
  const quickSearchOpen = ref(false);
  const showScrollQuickActions = ref(false);
  // Raised for as long as the dashboard's long-press row picker owns the
  // pointer. The picker is scrubbed by a horizontal drag on a card, which is the
  // exact gesture the shell reads as "pull the sidebar out" -- so the shell has
  // to stand down while this is true. Lives in the store because the gesture is
  // owned by MainLayout, not by the page that opens the picker.
  const longPressPickerActive = ref(false);
  const lastWindowScrollY = ref(0);
  // Fine-grained page-count cache. A reactive Map tracks per key, so one
  // backfilled gallery re-renders only the cards reading that key; the old
  // `ref({...})` whole-object replacement re-rendered the entire feed on
  // every manifest answer -- the O(N^2) storm ZING-12 measured.
  const pageCountCache = reactive(new Map());
  // Fallback backfill bookkeeping. Closure state on purpose: no template
  // renders "this arcid is loading", so these are not reactive dependencies.
  //   pending: queued arcids awaiting a free fetch slot (insertion-ordered);
  //   active:  arcids whose manifest request is in flight;
  //   results: answers waiting for the next batched flush into the cache.
  const pageCountPending = new Set();
  const pageCountActive = new Set();
  const pageCountResults = new Map();
  let pageCountFlushScheduled = false;
  const feedRequestSeq = ref({});
  const feedLastFetchedAt = ref({});
  // Which page each feed is on (1-based), plus the highest page it has ever
  // loaded. The high-water mark is what bounds the "jump to page" box: an
  // offset-paged feed reports `has_more` but no total, so the only honest limit
  // is "one past the furthest page you have actually reached".
  const feedPages = ref({});
  const feedHighPages = ref({});

  const categoryDefs = computed(() => Array.isArray(settingsStore.localCategoryDefs) ? settingsStore.localCategoryDefs : []);
  const pinnedHomeFilterCategoryDefs = computed(() => Array.isArray(settingsStore.pinnedLocalCategoryDefs) ? settingsStore.pinnedLocalCategoryDefs : []);
  const categoryMap = computed(() => Object.fromEntries((categoryDefs.value || []).map((x) => [String(x.key || "").toLowerCase(), x])));
  watch(
    pinnedHomeFilterCategoryDefs,
    (nextDefs, prevDefs) => {
      const nextKeys = (nextDefs || []).map((x) => String(x?.key || "")).filter(Boolean);
      const prevKeys = (prevDefs || []).map((x) => String(x?.key || "")).filter(Boolean);
      const current = (homeFilters.value.categories || []).map((x) => String(x || "")).filter(Boolean);
      const currentSet = new Set(current);
      const prevMatchesAll = prevKeys.length > 0
        && current.length === prevKeys.length
        && prevKeys.every((key) => currentSet.has(key));
      if (!current.length || prevMatchesAll) {
        homeFilters.value.categories = [...nextKeys];
      }
    },
    { immediate: true }
  );

  // Opening the filter dialog snapshots the live filters; closing it without
  // Apply puts them back. The minimum-rating slider filters the rows on screen
  // as it moves (categories and tags only bite on the next fetch), so the
  // dialog's own Cancel button would be a lie without this.
  //
  // The rollback lives on the close edge of this one watcher rather than in
  // `cancelHomeFilters`, because the Cancel button is not the only way out:
  // `v-dialog` defaults to `persistent: false`, so a backdrop click and Esc both
  // write `homeFiltersOpen = false` straight through the v-model without
  // touching any handler, and `closeAllOverlayPanels` closes it too. Apply is
  // the one exit that must keep the edits, so it drops the snapshot before
  // closing -- that is the whole "commit" signal.
  const homeFiltersDraft = ref(null);
  watch(homeFiltersOpen, (open) => {
    if (open) {
      homeFiltersDraft.value = JSON.parse(JSON.stringify(homeFilters.value || {}));
      return;
    }
    if (homeFiltersDraft.value) {
      homeFilters.value = homeFiltersDraft.value;
      homeFiltersDraft.value = null;
    }
  });

  let _getConfig = () => ({});
  let _configRef = null;
  let _getLang = () => "zh";
  let _getTab = () => "dashboard";
  let _t = (k) => k;
  let _notify = () => {};
  let _formatDateMinute = (v) => String(v || "-");

  let homeObserver = null;
  const imageTracebackStamp = new Map();

  const activeHomeState = computed(() => {
    if (isUploadTab()) return homePlaceholderState.value;
    if (isHistoryTab()) return homeHistory.value;
    if (isLocalGalleryTab()) return homeLocal.value;
    if (isLocalFavoriteTab()) return homeLocalFavorite.value;
    if (isPlaceholderTab()) return homePlaceholderState.value;
    return homeLocal.value;
  });

  // ZING-47: the dual-pane dock the dashboard page publishes -- `{ side,
  // offsetPx }` or null outside the dual pane. Lives in the store because the
  // stack is rendered by MainLayout, not by the page that owns the handedness.
  const quickFabDock = ref(null);

  const quickFabStyle = computed(() => {
    // ZING-47: inside the dual pane the dashboard page publishes the dock --
    // the side the stack hugs (the gallery panel's thumb-side corner, mirrored
    // by handedness) plus its offset -- and it wins over the rail/drawer
    // offsets AND the mobile no-position case, because the dual pane owns the
    // positioning boundary there.
    const dock = quickFabDock.value;
    if (dock && dock.side === "right") {
      return { left: "auto", right: `${Number(dock.offsetPx) || 24}px` };
    }
    if (dock) {
      return { left: `${Number(dock.offsetPx) || 24}px`, right: "auto" };
    }
    // ZING-47 user round 3: the 960px-breakpoint / rail-preference GUESS is
    // gone -- the dashboard page publishes the MEASURED gallery-boundary dock
    // on mount and on every sidebar geometry change. Before that paints, the
    // CSS home (22px) stands, which matches the overlay-state gallery edge.
    return {};
  });

  const filteredHomeItems = computed(() => {
    const rows = activeHomeState.value?.items || [];
    const minRating = Number(homeFilters.value?.minRating || 0);
    let out = rows;
    if (isLocalHistoryTab()) out = out.filter((x) => String(x?.source || "") === "works");
    if (Number.isFinite(minRating) && minRating > 0) {
      out = out.filter((x) => {
        const r = itemRatingValue(x);
        return r !== null && r >= minRating;
      });
    }
    return out;
  });

  // True when the local feed is empty for the honest reason: this library holds
  // no galleries at all, as opposed to "your filters matched nothing". Only the
  // first deserves an offer to upload, and the difference is invisible from
  // `filteredHomeItems` alone because the category/tag filters are applied by the
  // server, not in that computed.
  //
  // Three ways to get this wrong, each of which claims "your library is empty"
  // about a library that is not:
  //   * reading `homeFilters.categories` raw. "All categories selected" is the
  //     normal state, and `effectiveFilterCategories()` deliberately reports that
  //     as no filter ([]) while a raw count sees several -- so the offer could
  //     never appear at all. Deselecting every category is the mirror case: `[]`
  //     raw, but a real filter (`["__none__"]`). Ask the helper, not the array.
  //   * ignoring an applied search. A search writes its results into `homeLocal`
  //     (through `activeSearchTargetState()`), so "no matches" is otherwise
  //     indistinguishable from "no galleries".
  //   * ignoring folder mode. An empty *nested* folder is not an empty library;
  //     the root listing is the whole library, so only that one still counts.
  const libraryEmptyWithoutFilters = computed(() => {
    if (!isLocalGalleryTab()) return false;
    if (String((lastSearchContext.value || {}).mode || "").trim()) return false;
    if (isLocalFolderMode() && String(localFolderPath.value || "").trim()) return false;
    if (effectiveFilterCategories().length > 0) return false;
    const f = homeFilters.value || {};
    if ((f.tags || []).length > 0 || Number(f.minRating || 0) > 0) return false;
    const state = homeLocal.value || {};
    if (state.loading || state.error) return false;
    return !(state.items || []).length;
  });

  // --- presentation mode (infinite scroll vs paged) --------------------------
  // Both modes drive the same feeds through the same endpoints; the difference
  // is whether a fetch appends to what is on screen or replaces it with one
  // page. The mode is a single setting, so it cannot be "both on".
  const feedMode = computed(() => normalizeFeedMode(settingsStore.config?.LOCAL_LIB_FEED_MODE));
  const feedPageSize = computed(() => normalizeFeedPageSize(settingsStore.config?.LOCAL_LIB_PAGE_SIZE));
  const feedPaged = computed(() => feedMode.value === FEED_MODE_PAGED);
  // Meaningless outside paged mode, and deliberately reported as false there so
  // a stale "true" cannot leave the bottom affordance armed.
  const feedPullToPage = computed(() => feedPaged.value && settingsStore.config?.LOCAL_LIB_PULL_TO_PAGE === true);

  const feedPage = computed(() => Math.max(1, Number(feedPages.value?.[currentFeedTabKey()] || 1)));

  function setFeedPage(page) {
    const key = currentFeedTabKey();
    const next = Math.max(1, Math.floor(Number(page) || 1));
    feedPages.value = { ...(feedPages.value || {}), [key]: next };
    const high = Number(feedHighPages.value?.[key] || 0);
    if (next > high) feedHighPages.value = { ...(feedHighPages.value || {}), [key]: next };
    return next;
  }

  const feedCanPrev = computed(() => feedPage.value > 1);
  const feedCanNext = computed(() => !!activeHomeState.value?.hasMore);
  // Furthest page the jump box may target: everything reached so far, plus one
  // more when the server says there is more. Never invented beyond that.
  const feedMaxJump = computed(() => {
    const key = currentFeedTabKey();
    const high = Math.max(Number(feedHighPages.value?.[key] || 0), feedPage.value);
    return high + (feedCanNext.value ? 1 : 0);
  });

  function normalizeHomeTab(raw) {
    const key = String(raw || "").trim();
    const legacy = {
      recommend: "local_gallery",
      favorite: "local_favorite",
      local: "local_gallery",
      history: "local_history",
      search: "local_gallery",
    };
    const next = legacy[key] || key;
    const allowed = new Set(LOCAL_HOME_TABS);
    return allowed.has(next) ? next : "local_gallery";
  }

  function currentFeedTabKey() {
    return String(homeTab.value || "local_gallery");
  }

  function _nextFeedRequestId(tabKey) {
    const key = String(tabKey || "");
    const next = Number(feedRequestSeq.value?.[key] || 0) + 1;
    feedRequestSeq.value = { ...(feedRequestSeq.value || {}), [key]: next };
    return next;
  }

  function _isFeedRequestCurrent(tabKey, requestId) {
    const key = String(tabKey || "");
    return Number(feedRequestSeq.value?.[key] || 0) === Number(requestId || 0);
  }

  function markFeedFetched(tabKey) {
    const key = String(tabKey || "");
    feedLastFetchedAt.value = { ...(feedLastFetchedAt.value || {}), [key]: Date.now() };
  }

  function isRealtimeRefreshTab(tabKey = "") {
    const key = String(tabKey || currentFeedTabKey());
    return LOCAL_HOME_TABS.includes(key);
  }

  function isFeedStale(tabKey = "", ttlMs = 5 * 60 * 1000) {
    const key = String(tabKey || currentFeedTabKey());
    const ts = Number(feedLastFetchedAt.value?.[key] || 0);
    if (!ts) return true;
    return Date.now() - ts > Math.max(1000, Number(ttlMs || 0));
  }

  function setHomeTab(next) {
    homeTab.value = normalizeHomeTab(next);
  }

  function isLocalGalleryTab() {
    return homeTab.value === "local_gallery";
  }

  function isLocalFavoriteTab() {
    return homeTab.value === "local_favorite";
  }

  function isHistoryTab() {
    return homeTab.value === "local_history";
  }

  function isLocalHistoryTab() {
    return homeTab.value === "local_history";
  }

  function isUploadTab() {
    return homeTab.value === "local_upload";
  }

  function isPlaceholderTab() {
    return false;
  }

  function init(deps = {}) {
    if (deps.configRef) {
      _configRef = deps.configRef;
      // ZING-29: arm the one-shot display-prefs migration on the server
      // config's arrival -- `loadConfigData` REPLACES the config object, so a
      // shallow watch fires exactly then (in-place settings edits do not).
      // The current value is checked too: a config that already arrived
      // before this store was wired migrates immediately.
      if (!_feedGridConfigWatchArmed) {
        _feedGridConfigWatchArmed = true;
        watch(_configRef, (cfg) => { _migrateFeedGridPrefsFromConfig(cfg); });
        _migrateFeedGridPrefsFromConfig(_configRef.value);
      }
    }
    if (typeof deps.getConfig === "function") _getConfig = deps.getConfig;
    if (typeof deps.getLang === "function") _getLang = deps.getLang;
    if (typeof deps.getTab === "function") _getTab = deps.getTab;
    if (typeof deps.t === "function") _t = deps.t;
    if (typeof deps.notify === "function") _notify = deps.notify;
    if (typeof deps.formatDateMinute === "function") _formatDateMinute = deps.formatDateMinute;
  }

  const config = computed({
    get() {
      if (_configRef && typeof _configRef === "object" && "value" in _configRef) {
        return _configRef.value || {};
      }
      return _getConfig();
    },
    set(v) {
      if (_configRef && typeof _configRef === "object" && "value" in _configRef) {
        _configRef.value = v || {};
      }
    },
  });

  function parseBool(value, defaultValue = false) {
    if (value === true || value === false) return value;
    if (value === 1 || value === "1") return true;
    if (value === 0 || value === "0") return false;
    const s = String(value ?? "").trim().toLowerCase();
    if (["true", "yes", "on"].includes(s)) return true;
    if (["false", "no", "off"].includes(s)) return false;
    return !!defaultValue;
  }

  function t(key, vars = {}) {
    return _t(key, vars);
  }

  function getGalleryTitle(item) {
    if (item.display_title) return item.display_title;
    if (item.user_title) return item.user_title;
    if (config.value.REC_SHOW_JPN_TITLE && item.subtitle) {
      return item.subtitle;
    }
    return item.title || "-";
  }

  function searchResultLimit() {
    const config = _getConfig();
    if (config.SEARCH_RESULT_INFINITE) return 300;
    const n = Number(config.SEARCH_RESULT_SIZE || 20);
    if (n === 50 || n === 100) return n;
    return 20;
  }

  function formatEpoch(v) {
    const ep = Number(v || 0);
    if (!ep) return "-";
    return _formatDateMinute(new Date(ep * 1000).toISOString());
  }

  function categoryLabel(item) {
    const raw = String(item?.category || "").trim().toLowerCase();
    if (raw && categoryMap.value[raw]) return getCategoryLabel(categoryMap.value[raw], _t);
    if (raw) return raw;
    return "";
  }

  /**
   * The row's metadata subtitle.
   *
   * ZING-23: list rows render the category as a coloured badge beside the
   * metadata line, so they pass `omitCategory` and the text keeps only
   * source / time / page count -- the truncation budget on narrow screens
   * goes to the info the badge does not carry. Folder text is unchanged
   * (a folder is a container, not a categorised work). The tag-explore
   * overlay and every other default caller keep the old output verbatim
   * (the grid card's full view joined the dedup callers in ZING-30).
   *
   * ZING-30: the second argument is an options object OR the historic
   * boolean (`true` == `{ omitCategory: true }`). `omitSource` drops the
   * constant "Local" source word; the grid card's FULL view and both list
   * branches pass `{ omitCategory: true, omitSource: true }`, so a work
   * reads as `time · page count` -- the category, progress and rating
   * badges already carry the rest. Segments are joined from the non-empty
   * parts only, so dropping either word leaves no stray or doubled
   * separator, and a missing time keeps the "-" placeholder. Folders and
   * every default / boolean call keep the old output verbatim.
   */
  function itemSubtitle(item, opts = false) {
    const o = typeof opts === "boolean" ? { omitCategory: opts } : (opts || {});
    if (String(item?.source || "") === "folder") {
      const c = Number(item?.meta?.folder_gallery_count || 0);
      return c > 0 ? `${_t("home.local.folder_item")} · ${c} ${_t("home.local.folder_galleries")}` : _t("home.local.folder_item");
    }
    const epoch = item?.meta?.read_time || item?.meta?.posted || item?.meta?.date_added;
    const cat = o.omitCategory ? "" : categoryLabel(item);
    const page = isLocalGalleryTab() && isLocalFolderMode() ? "" : pageCountText(item);
    return [o.omitSource ? "" : "Local", formatEpoch(epoch), cat, page]
      .filter((part) => part !== "" && part != null)
      .join(" · ");
  }

  function itemRatingValue(item) {
    const raw = item?.raw?.rating ?? item?.meta?.rating ?? item?.rating;
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    const clamped = Math.max(0, Math.min(5, n));
    return Math.round(clamped * 10) / 10;
  }

  function shouldShowPageCount() {
    return config.value.REC_SHOW_PAGE_COUNT !== false;
  }

  /**
   * Page count a row already carries, normalised to a positive integer.
   *
   * Priority follows the shapes the backend (and older payloads) use: the
   * top-level `page_count` the list feeds now return, then `meta`, then the
   * `raw` spellings. A hit here is all a card needs -- no cache lookup, no
   * manifest request -- which is what keeps the feed's main path at zero
   * `/manifest` traffic.
   */
  function inlinePageCount(item) {
    const candidates = [
      item?.page_count,
      item?.meta?.page_count,
      item?.raw?.page_count,
      item?.raw?.pagecount,
    ];
    for (const candidate of candidates) {
      const n = Number(candidate);
      if (Number.isFinite(n) && n > 0) return Math.floor(n);
    }
    return 0;
  }

  /**
   * Fallback backfill for rows the backend did not carry a page_count for.
   *
   * Idempotent per arcid: an inline count, a cached answer (including the 0
   * negative cache for failed/empty lookups), an in-flight request or a
   * queued arcid all short-circuit, so the two render paths that ask for a
   * count (`pageCount` and `itemProgressPercent`) can call this on every
   * render without stacking requests. Queued arcids are fetched at most
   * `PAGE_COUNT_FETCH_CONCURRENCY` at a time; answers land in `pageCountResults`
   * and are committed to the reactive cache in one batched flush per
   * microtask window, never one whole-store mutation per response.
   */
  function requestWorkPageCount(item) {
    const arcid = String(item?.arcid || "").trim();
    if (!arcid) return;
    // Inline first: a list that now carries the count must not be shadowed by
    // an earlier failed-lookup 0 in the cache.
    if (inlinePageCount(item) > 0) return;
    if (pageCountCache.has(arcid)) return;
    if (pageCountActive.has(arcid) || pageCountPending.has(arcid)) return;
    pageCountPending.add(arcid);
    schedulePageCountFlush();
  }

  function schedulePageCountFlush() {
    if (pageCountFlushScheduled) return;
    pageCountFlushScheduled = true;
    // Microtask coalescing: every request queued in the same render pass
    // shares one flush, so a batch of new cards commits together instead of
    // mutating the cache once per manifest answer.
    queueMicrotask(flushPageCounts);
  }

  function flushPageCounts() {
    pageCountFlushScheduled = false;
    while (pageCountActive.size < PAGE_COUNT_FETCH_CONCURRENCY && pageCountPending.size > 0) {
      const next = pageCountPending.values().next();
      if (next.done) break;
      const arcid = next.value;
      pageCountPending.delete(arcid);
      pageCountActive.add(arcid);
      getReaderManifest(arcid).then((res) => {
        const n = Number(res?.page_count || 0);
        pageCountResults.set(arcid, Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
      }).catch(() => {
        // Negative cache: a failed lookup stores 0 so a broken gallery is not
        // re-fetched on every render, and no progress denominator is published
        // for it.
        pageCountResults.set(arcid, 0);
      }).finally(() => {
        pageCountActive.delete(arcid);
        // Commit this answer together with everything else that landed in the
        // same window -- one flush per microtask, not per response.
        schedulePageCountFlush();
      });
    }
    commitPageCountResults();
  }

  function commitPageCountResults() {
    if (!pageCountResults.size) return;
    const progressStore = usePreviewProgressStore();
    for (const [arcid, total] of pageCountResults) {
      // Reactive Map, per-key tracking: setting one gallery re-renders only
      // the readers of that key, never the whole feed.
      pageCountCache.set(arcid, total);
      if (total > 0) {
        // The feed row already carries raw.bookmark. Publishing the denominator
        // lets the progress store combine persisted history with the manifest
        // count instead of requiring the gallery to be opened this session.
        progressStore.publish({ arcid, total });
      }
    }
    pageCountResults.clear();
  }

  function pageCount(item) {
    if (!shouldShowPageCount()) return 0;
    if (String(item?.source || "") === "works") {
      const arcid = String(item?.arcid || "").trim();
      if (!arcid) return 0;
      // Inline first: a hit returns without touching the cache Map and never
      // fires a manifest request.
      const inline = inlinePageCount(item);
      if (inline > 0) return inline;
      const cached = Number(pageCountCache.get(arcid));
      if (Number.isFinite(cached) && cached > 0) return Math.floor(cached);
      // Unknown only: a cached 0 (negative) stays cached -- the backend or a
      // later list refresh supplies the inline count instead.
      if (!pageCountCache.has(arcid)) requestWorkPageCount(item);
    }
    return 0;
  }

  function pageCountText(item) {
    const n = pageCount(item);
    return n > 0 ? `${n}P` : "";
  }

  function itemPrimaryLink(item) {
    if (String(item?.source || "") === "folder") return "#";
    return item?.link_url || "#";
  }

  function isLocalFolderMode() {
    return String(localGalleryMode.value || "flat") === "folder";
  }

  function normalizeFolderRows(folders = []) {
    return (folders || []).map((f) => {
      const p = String(f?.path || "").trim();
      const n = String(f?.name || p || "folder").trim();
      const count = Math.max(0, Number(f?.gallery_count || 0));
      return {
        id: `folder:${p}`,
        source: "folder",
        title: n,
        subtitle: "",
        tags: [],
        tags_translated: [],
        link_url: "#",
        thumb_url: "",
        category: "",
        score: 0,
        folder_path: p,
        meta: {
          folder_path: p,
          folder_gallery_count: count,
        },
        raw: {},
      };
    });
  }

  async function openLocalFolder(path = "") {
    localFolderPath.value = String(path || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!isLocalGalleryTab() || !isLocalFolderMode()) return;
    await loadHomeFeed(true);
  }

  async function enterLocalFolderFromItem(item) {
    const p = String(item?.folder_path || item?.meta?.folder_path || "").trim();
    if (!p) return;
    await openLocalFolder(p);
  }

  async function goParentLocalFolder() {
    const cur = String(localFolderPath.value || "").trim();
    if (!cur) return;
    const parts = cur.split("/").filter(Boolean);
    parts.pop();
    await openLocalFolder(parts.join("/"));
  }

  function normalizeHomeItem(item) {
    return { ...(item || {}) };
  }

  function normalizeHomeRows(rows) {
    return (rows || []).map((x) => markRaw(normalizeHomeItem(x)));
  }

  function setPendingPreviewItem(item) {
    const arcid = String(item?.arcid || "").trim();
    pendingPreviewItem.value = arcid ? markRaw({ ...(item || {}), source: "works", arcid }) : null;
  }

  function takePendingPreviewItem(key = "") {
    const item = pendingPreviewItem.value;
    const expected = String(key || "").trim();
    const actual = item?.arcid ? `works:${String(item.arcid).trim()}` : "";
    if (!item || (expected && expected !== actual)) return null;
    pendingPreviewItem.value = null;
    return item;
  }

  function categoryBadgeStyle(item) {
    const raw = String(item?.category || "").trim().toLowerCase();
    const c = ensureHexColor(categoryMap.value[raw]?.color, "#475569");
    return {
      background: `linear-gradient(135deg, ${shiftHex(c, 28)}, ${shiftHex(c, -28)})`,
    };
  }

  /**
   * Reading-progress percentage for a card's capsule, or `null` to hide it.
   *
   * Deliberately excludes folders: a folder is a container, not something that
   * can be read, so it has no progress to report. The value is drawn from the
   * session progress overlay or a persisted bookmark. Persisted bookmarks fetch
   * their manifest denominator on demand; an unread gallery is not "0%".
   */
  function itemProgressPercent(item) {
    if (String(item?.source || "") !== "works") return null;
    const arcid = String(item?.arcid || "").trim();
    if (!arcid) return null;
    // Progress owns its denominator lookup. Previously only itemSubtitle()
    // reached requestWorkPageCount(), so compact cards loaded by infinite
    // scroll had a bookmark numerator but never fetched their manifest total.
    // The fallback is queued only when the denominator is genuinely unknown:
    // an inline page count, a cached answer (including a failed-lookup 0) or
    // an already queued/in-flight request all answer, so repeated renders of
    // the same card never stack manifest requests.
    const bookmark = Number(item?.raw?.bookmark ?? item?.bookmark ?? 0);
    if (Number.isFinite(bookmark) && bookmark > 0
      && inlinePageCount(item) <= 0
      && !pageCountCache.has(arcid)
      && !pageCountActive.has(arcid)
      && !pageCountPending.has(arcid)) {
      requestWorkPageCount(item);
    }
    return usePreviewProgressStore().progressPercent(item);
  }

  function itemHoverTags(item) {
    const useTranslated = config.value.REC_USE_TRANSLATED_TAGS;
    const tags = useTranslated && Array.isArray(item?.tags_translated) && item.tags_translated.length
      ? item.tags_translated
      : (item?.tags || []);
    return tags.map((x) => String(x || "").trim()).filter(Boolean);
  }

  function isFavorited(item) {
    const tags = [
      ...((item?.tags || []).map((x) => String(x || "").trim().toLowerCase())),
      ...((item?.tags_translated || []).map((x) => String(x || "").trim().toLowerCase())),
    ];
    return tags.includes("favorited");
  }

  function withFavoritedTag(tags, on) {
    const arr = (tags || []).map((x) => String(x || "").trim()).filter(Boolean);
    const filtered = arr.filter((x) => String(x || "").trim().toLowerCase() !== "favorited");
    return on ? [...filtered, "favorited"] : filtered;
  }

  function applyFavoritedToStates(item, on) {
    const key = String(item?.arcid || "").trim();
    if (!key) return;
    const updateState = (stateRef) => {
      stateRef.value = {
        ...(stateRef.value || {}),
        items: (stateRef.value?.items || []).map((row) => String(row?.arcid || "").trim() === key
          ? { ...row, tags: withFavoritedTag(row?.tags || [], on) }
          : row),
      };
    };
    [homeLocal, homeHistory, homeSearchState, homeLocalFavorite].forEach(updateState);
    if (String(mobilePreviewItem.value?.arcid || "").trim() === key) {
      mobilePreviewItem.value = {
        ...mobilePreviewItem.value,
        tags: withFavoritedTag(mobilePreviewItem.value?.tags || [], on),
      };
    }
  }

  function updateLocalWorkItem(arcid, updates) {
    const key = String(arcid || "").trim();
    if (!key) return;
    const patchState = (stateRef) => {
      stateRef.value = {
        ...(stateRef.value || {}),
        items: (stateRef.value?.items || []).map((row) => String(row?.arcid || "").trim() === key
          ? { ...row, ...(updates || {}) }
          : row),
      };
    };
    [homeLocal, homeHistory, homeSearchState, homeLocalFavorite].forEach(patchState);
  }

  /**
   * Flip the star first, talk to the server second -- the same optimistic shape
   * `setItemRating` uses. Waiting for the POST leaves the icon stale for a whole
   * round trip, and the desktop hover preview holds a *snapshot* of the item, so
   * a later "rewrite the feed rows" pass cannot reach it either. Callers that own
   * such a snapshot patch it themselves and roll back when this returns false.
   */
  async function toggleFavorite(item) {
    const arcid = String(item?.arcid || "").trim();
    if (String(item?.source || "") !== "works" || !arcid) return false;
    const prev = isFavorited(item);
    const next = !prev;
    applyFavoritedToStates(item, next);
    try {
      await postHomeFavoriteToggle({ source: "works", arcid, favorited: next });
    } catch (e) {
      applyFavoritedToStates(item, prev);
      _notify(String(e?.response?.data?.detail || e), "warning");
      return false;
    }
    _notify(_t(next ? "home.favorite.added" : "home.favorite.removed"), "success");
    return true;
  }


  function effectiveFilterCategories() {
    const all = pinnedHomeFilterCategoryDefs.value.map((x) => x.key);
    const selected = homeFilters.value.categories || [];
    if (selected.length === all.length) return [];
    if (selected.length === 0) return ["__none__"];
    return selected;
  }

  function isTagFilterActive(tag) {
    const t = String(tag || "").trim().toLowerCase();
    return (homeFilters.value.tags || []).map((x) => String(x || "").trim().toLowerCase()).includes(t);
  }

  function toggleTagFilter(tag) {
    const t = String(tag || "").trim();
    if (!t) return;
    const arr = [...(homeFilters.value.tags || [])];
    const i = arr.findIndex((x) => String(x).toLowerCase() === t.toLowerCase());
    if (i >= 0) arr.splice(i, 1);
    else arr.push(t);
    homeFilters.value.tags = arr;
    if (String(homeSearchQuery.value || "").trim()) rerunSearchWithFilters().catch(() => null);
  }

  async function applyTagFilterFromCard(payload) {
    const t = String(typeof payload === "object" && payload !== null ? (payload.tag || "") : (payload || "")).trim();
    if (!t) return;
    const arr = [...(homeFilters.value.tags || [])];
    const idx = arr.findIndex((x) => String(x || "").toLowerCase() === t.toLowerCase());
    if (idx >= 0) arr.splice(idx, 1);
    else arr.push(t);
    homeFilters.value.tags = arr;
    if (String(homeSearchQuery.value || "").trim()) {
      await rerunSearchWithFilters();
      return;
    }
    await resetHomeFeed();
  }

  function _patchItemRating(row, rating) {
    if (!row || typeof row !== "object") return row;
    const nextMeta = { ...(row.meta || {}) };
    nextMeta.rating = rating;
    const nextRaw = { ...(row.raw || {}) };
    nextRaw.rating = rating === null ? "" : String(rating);
    return { ...row, meta: nextMeta, raw: nextRaw };
  }

  function _matchItemKey(src, row, key) {
    void src;
    return String(row?.arcid || "").trim() === key;
  }

  function _applyRatingToStates(item, rating) {
    const src = String(item?.source || "").trim();
    const key = String(item?.arcid || "").trim();
    if (!key) return;
    const patchState = (stateRef) => {
      stateRef.value = {
        ...(stateRef.value || {}),
        items: (stateRef.value?.items || []).map((row) => (_matchItemKey(src, row, key) ? _patchItemRating(row, rating) : row)),
      };
    };
    patchState(homeHistory);
    patchState(homeLocal);
    patchState(homeSearchState);
    patchState(homeLocalFavorite);
    if (mobilePreviewItem.value && _matchItemKey(src, mobilePreviewItem.value, key)) {
      mobilePreviewItem.value = _patchItemRating(mobilePreviewItem.value, rating);
    }
  }

  async function setItemRating(payload = {}) {
    const item = payload?.item || null;
    const rawRating = payload?.rating;
    if (!item) return;
    const src = String(item?.source || "").trim();
    if (src !== "works") return;
    const parsed = Number(rawRating);
    const rating = Number.isFinite(parsed) ? Math.max(0, Math.min(5, Math.round(parsed * 2) / 2)) : null;
    const prev = itemRatingValue(item);
    _applyRatingToStates(item, rating);
    try {
      await postHomeRatingSet({
        source: src,
        arcid: String(item?.arcid || ""),
        rating,
      });
    } catch (e) {
      _applyRatingToStates(item, prev);
      _notify(String(e?.response?.data?.detail || e), "warning");
    }
  }

  /**
   * Fold a freshly hydrated row back into every list that already holds it.
   *
   * The preview panes are handed a row object at open time; a metadata edit
   * afterwards changes the server's answer but not that snapshot. Replacing the
   * whole feed (a reset) is too coarse -- it drops the scroll position and
   * reorders the list under the user -- so patch by identity instead.
   *
   * Shallow merge on purpose: the incoming row is the same shape from the same
   * endpoint, and a deep merge would resurrect keys the server deliberately
   * removed (a cleared title comes back as an empty string, not "absent").
   */
  function patchHomeItem(item) {
    const key = String(item?.arcid || "").trim();
    if (!key) return;
    const row = (item && typeof item === "object") ? item : {};
    const patchState = (stateRef) => {
      stateRef.value = {
        ...(stateRef.value || {}),
        items: (stateRef.value?.items || []).map((cur) => (_matchItemKey(row.source, cur, key)
          ? { ...cur, ...row, meta: { ...(cur?.meta || {}), ...(row?.meta || {}) } }
          : cur)),
      };
    };
    patchState(homeHistory);
    patchState(homeLocal);
    patchState(homeSearchState);
    patchState(homeLocalFavorite);
    if (String(mobilePreviewItem.value?.arcid || "").trim() === key) {
      mobilePreviewItem.value = {
        ...(mobilePreviewItem.value || {}),
        ...row,
        meta: { ...(mobilePreviewItem.value?.meta || {}), ...(row?.meta || {}) },
      };
    }
  }

  function scrollToTop() {
    if (typeof window !== "undefined") {
      // ZING-19: a long-distance return to top must not sweep the whole feed
      // per frame -- a `smooth` scroll past hundreds of rows fires a cover
      // request for every card it passes and fills the 6-connection pool with
      // covers nobody sees. Beyond two viewport heights jump synchronously
      // (`auto`); a short distance keeps the smooth animation. The virtual
      // window's own scroll sync remounts the top rows the moment it lands.
      const y = Number(window.scrollY || 0);
      const vh = Number(window.innerHeight || 0);
      const far = vh > 0 && y > 2 * vh;
      window.scrollTo({ top: 0, behavior: far ? "auto" : "smooth" });
    }
  }

  function onMobilePreviewToggle(v) {
    if (!v) mobilePreviewItem.value = null;
  }

  function onCoverClick(item) {
    if (!isMobile.value) return;
    mobilePreviewItem.value = item || null;
  }

  function onMobileDetailLinkClick() {
    mobilePreviewItem.value = null;
  }

  function openLocalSortDialog() {
    localSortOpen.value = true;
  }

  // Private mode is a *posture*, so it announces itself and stays visible for
  // as long as it lasts. The notice is not a toast: it must outlive a page
  // change, and its action closes the mode from the notification centre as
  // well as the switch. `pushNotice` keys by type, so re-entering replaces the
  // previous banner instead of stacking duplicates.
  const PRIVATE_MODE_NOTICE_TYPE = "private-mode";

  function setPrivateMode(on) {
    const next = on === true;
    privateMode.value = next;
    const layout = useLayoutStore();
    if (next) {
      layout.pushNotice(
        PRIVATE_MODE_NOTICE_TYPE,
        layout.t("home.local.private_mode_notice_title"),
        layout.t("home.local.private_mode_notice_body"),
        {
          actionLabel: layout.t("home.local.private_mode_notice_action"),
          onAction: () => setPrivateMode(false),
        },
      );
    } else {
      layout.dismissNoticeType(PRIVATE_MODE_NOTICE_TYPE);
    }
  }

  // The one question every write path asks before persisting anything about a
  // reading. Kept as a getter rather than a bare ref so a caller cannot read
  // `.value` and then act on a stale answer.
  function isPrivateMode() {
    return privateMode.value === true;
  }

  async function applyLocalSort() {
    localSortOpen.value = false;
    if (isLocalGalleryTab() && !isLocalFolderMode()) {
      await resetHomeFeed();
    }
  }

  function updateViewportFlags() {
    if (typeof window === "undefined") return;
    isMobile.value = window.innerWidth < 960;
  }

  function onWindowScroll() {
    if (typeof window === "undefined") return;
    const y = Math.max(
      Number(window.scrollY || 0),
      Number(document?.documentElement?.scrollTop || 0),
      Number(document?.body?.scrollTop || 0),
    );
    lastWindowScrollY.value = y;
    const isDashboard = _getTab() === "dashboard";
    showScrollQuickActions.value = isDashboard && (isMobile.value ? y > 220 : y > 120);
  }

  function runQuickSearch() {
    quickSearchOpen.value = false;
    runHomeSearchPlaceholder().catch(() => null);
  }

  function quickImageSearch() {
    quickSearchOpen.value = false;
    imageSearchDialog.value = true;
  }

  function openQuickFilters() {
    quickSearchOpen.value = false;
    homeFiltersOpen.value = true;
  }

  function toggleHomeFilterCategory(key) {
    const k = String(key || "");
    const set = new Set(homeFilters.value.categories || []);
    if (set.has(k)) set.delete(k);
    else set.add(k);
    homeFilters.value.categories = Array.from(set);
  }

  function selectAllHomeFilterCategories() {
    homeFilters.value.categories = pinnedHomeFilterCategoryDefs.value.map((x) => x.key);
  }

  function clearAllHomeFilterCategories() {
    homeFilters.value.categories = [];
  }

  function homeFilterCategoryStyle(key, color) {
    const on = (homeFilters.value.categories || []).includes(key);
    return {
      backgroundColor: on ? color : "#424242",
      color: "#ffffff",
      opacity: on ? 1 : 0.45,
    };
  }

  function clearHomeFilters() {
    homeFilters.value = { categories: pinnedHomeFilterCategoryDefs.value.map((x) => x.key), tags: [], minRating: 0 };
    filterTagInput.value = "";
    filterTagSuggestions.value = [];
  }

  function isNlSearchAllowed(tab = "") {
    const t = String(tab || homeTab.value || "").trim();
    return !isRealtimeRefreshTab(t);
  }

  function searchScopeForCurrentTab(tab = "") {
    void tab;
    return "works";
  }

  function activeSearchTargetState() {
    return activeHomeState.value || homeLocal.value;
  }

  async function loadTagSuggestions() {
    const q = String(filterTagInput.value || "").trim();
    if (q.length < 2) {
      filterTagSuggestions.value = [];
      return;
    }
    try {
      const res = await getHomeTagSuggest({ q, limit: 10, ui_lang: _getLang() });
      filterTagSuggestions.value = res.items || [];
    } catch {
      filterTagSuggestions.value = [];
    }
  }

  async function rerunSearchWithFilters() {
    const config = _getConfig();
    const cats = effectiveFilterCategories();
    const tags = homeFilters.value.tags || [];
    const minRating = Number(homeFilters.value?.minRating || 0);
    const targetTab = String(homeTab.value || "").trim();
    const ctx0 = lastSearchContext.value || {};
    const fallbackQ = String(homeSearchQuery.value || "").trim();
    const q = String(ctx0.query || fallbackQ || "").trim();
    const scope = searchScopeForCurrentTab(targetTab);
    const useLlm = isNlSearchAllowed(targetTab) && !!config.SEARCH_NL_ENABLED;
    const target = activeSearchTargetState();
    if (ctx0.mode === "text" && String(ctx0.query || "").trim()) {
      const res = await searchByText({ query: q, scope, limit: searchResultLimit(), use_llm: useLlm, ui_lang: _getLang(), include_categories: cats, include_tags: tags, min_rating: minRating });
      target.items = normalizeHomeRows(res.items || []);
      target.cursor = "";
      target.hasMore = false;
      lastSearchContext.value = { mode: "text", query: q, hasImage: false };
      return;
    }
    if ((ctx0.mode === "image" || selectedImageFile.value) && selectedImageFile.value) {
      const res = await searchByImageUpload(selectedImageFile.value, {
        scope,
        limit: searchResultLimit(),
        query: q,
        ui_lang: _getLang(),
        text_weight: Number(config.SEARCH_MIXED_TEXT_WEIGHT ?? 0.5),
        visual_weight: Number(config.SEARCH_MIXED_VISUAL_WEIGHT ?? 0.5),
        include_categories: cats.join(","),
        include_tags: tags.join(","),
        min_rating: minRating,
      });
      target.items = normalizeHomeRows(res.items || []);
      target.cursor = "";
      target.hasMore = false;
      lastSearchContext.value = { mode: "image", query: q, hasImage: true };
      return;
    }
    if (q) {
      const res = await searchByText({ query: q, scope, limit: searchResultLimit(), use_llm: useLlm, ui_lang: _getLang(), include_categories: cats, include_tags: tags, min_rating: minRating });
      target.items = normalizeHomeRows(res.items || []);
      target.cursor = "";
      target.hasMore = false;
      lastSearchContext.value = { mode: "text", query: q, hasImage: false };
    }
  }

  async function applyHomeFilters() {
    // Commit: drop the snapshot first, so the watcher's close edge sees nothing
    // to roll back and the edits survive.
    homeFiltersDraft.value = null;
    homeFiltersOpen.value = false;
    if (String(homeSearchQuery.value || "").trim()) {
      await rerunSearchWithFilters();
      return;
    }
    if (isHistoryTab() || isLocalGalleryTab() || isLocalFavoriteTab()) {
      await resetHomeFeed();
    }
  }

  function mergeUniqueItems(oldRows = [], newRows = []) {
    const out = [];
    const seen = new Set();
    for (const row of [...(oldRows || []), ...(newRows || [])]) {
      const key = `works:${String(row?.arcid || "").trim()}`;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(row);
    }
    return out;
  }

  // Shared request shaping for both presentation modes. `cursor` is an offset in
  // every feed the dashboard shows (all four endpoints parse it as one), which is
  // what makes page arithmetic possible without inventing a new API.
  function _buildHomeFeedParams({ limit, cursor = "" }) {
    const params = { limit: Number(limit) || FEED_INFINITE_LIMIT };
    if (cursor) params.cursor = String(cursor);
    const cats = effectiveFilterCategories();
    const tags = (homeFilters.value.tags || []).map((x) => String(x || "").trim()).filter(Boolean);
    if (cats.length) params.include_categories = cats.join(",");
    if (tags.length) params.include_tags = tags.join(",");
    const minRating = Number(homeFilters.value?.minRating || 0);
    if (Number.isFinite(minRating) && minRating > 0) params.min_rating = minRating;
    if (isLocalGalleryTab() && !isLocalFolderMode()) {
      params.sort_by = String(localSortBy.value || "xp");
      params.sort_order = String(localSortOrder.value || "desc");
    }
    return params;
  }

  async function _requestHomeFeed({ limit, cursor = "" }) {
    const params = _buildHomeFeedParams({ limit, cursor });
    if (isLocalGalleryTab() && isLocalFolderMode()) {
      return getLocalFolderList({
        path: String(localFolderPath.value || ""),
        cursor: String(cursor || ""),
        limit: Number(limit) || FEED_INFINITE_LIMIT,
      });
    }
    if (isHistoryTab()) return getHomeHistory(params);
    if (isLocalFavoriteTab()) return getHomeFavorite(params);
    return getHomeLocal(params);
  }

  // Writes a fetched payload onto the active feed. `replace` is the whole
  // difference between the two modes: paging shows exactly one page, while
  // scrolling appends onto what the user has already seen.
  function _applyHomeFeedPayload(res, { replace }) {
    const state = activeHomeState.value;
    if (isLocalGalleryTab() && isLocalFolderMode()) {
      const folderRows = normalizeFolderRows(res.folders || []);
      const galleryRows = normalizeHomeRows(res.galleries || []);
      localFolderBreadcrumbs.value = Array.isArray(res?.breadcrumbs) && res.breadcrumbs.length ? res.breadcrumbs : [{ name: "local_lib", path: "" }];
      localFolderNodes.value = folderRows;
      const oldGalleries = replace ? [] : (state.items || []).filter((x) => String(x?.source || "") === "works");
      state.items = [...folderRows, ...mergeUniqueItems(oldGalleries, galleryRows)];
    } else {
      const rows = normalizeHomeRows(res.items || []);
      state.items = replace ? rows : mergeUniqueItems(state.items || [], rows);
    }
    state.cursor = String(res?.next_cursor || "");
    state.hasMore = !!res?.has_more;
  }

  async function loadHomeFeed(reset = false) {
    // A paged feed never appends. Every existing trigger (first paint, refresh,
    // the emptied-feed recovery, the scroll observer) still funnels through here,
    // so redirecting is what keeps one entry point instead of two.
    if (feedPaged.value) {
      return loadHomePage(reset ? 1 : feedPage.value);
    }
    const state = activeHomeState.value;
    if (isUploadTab() || state.loading || (!state.hasMore && !reset)) return;
    const tabKey = currentFeedTabKey();
    const requestId = _nextFeedRequestId(tabKey);
    state.loading = true;
    state.error = "";
    try {
      const res = await _requestHomeFeed({
        limit: FEED_INFINITE_LIMIT,
        cursor: (!reset && state.cursor) ? state.cursor : "",
      });
      if (!_isFeedRequestCurrent(tabKey, requestId)) return;
      _applyHomeFeedPayload(res, { replace: !!reset });
      markFeedFetched(tabKey);
      // Re-observe the sentinel after an append. An append followed quickly
      // by a scroll back can happen between two IntersectionObserver
      // computations, and the sentinel's exit crossing is then never
      // delivered -- the feed would sit idle with the sentinel still in view
      // (the ZING-14 stall rounds). A fresh observer delivers the current
      // state on its first frame, so the next page fires on the next real
      // entry, or immediately when a small tail append left it in view.
      bindHomeInfiniteScroll();
    } catch (e) {
      if (_isFeedRequestCurrent(tabKey, requestId)) state.error = String(e?.response?.data?.detail || e);
    } finally {
      if (_isFeedRequestCurrent(tabKey, requestId)) state.loading = false;
    }
  }

  /**
   * Load exactly one page of the active feed, replacing whatever is on screen.
   *
   * The endpoints report `has_more` but no total, so nothing here invents a page
   * count: "next" is enabled by `has_more`, and the jump box is bounded by
   * `feedMaxJump` (the furthest page actually reached, plus one).
   */
  async function loadHomePage(page = 1) {
    const state = activeHomeState.value;
    if (isUploadTab() || state.loading) return;
    const size = Number(feedPageSize.value) || FEED_DEFAULT_PAGE_SIZE;
    const target = Math.max(1, Math.floor(Number(page) || 1));
    const tabKey = currentFeedTabKey();
    const requestId = _nextFeedRequestId(tabKey);
    state.loading = true;
    state.error = "";
    let landed = target;
    try {
      const res = await _requestHomeFeed({ limit: size, cursor: String((target - 1) * size) });
      if (!_isFeedRequestCurrent(tabKey, requestId)) return;
      _applyHomeFeedPayload(res, { replace: true });
      // An empty page is always a page past the end -- either the feed shrank or
      // a jump overshot. Step back instead of parking the user on a blank screen.
      if (!(state.items || []).length && target > 1) landed = target - 1;
    } catch (e) {
      if (_isFeedRequestCurrent(tabKey, requestId)) state.error = String(e?.response?.data?.detail || e);
      return;
    } finally {
      if (_isFeedRequestCurrent(tabKey, requestId)) state.loading = false;
    }
    if (landed !== target) return loadHomePage(landed);
    setFeedPage(target);
  }

  async function goToFeedPage(page) {
    if (!feedPaged.value) return;
    return loadHomePage(page);
  }

  async function nextFeedPage() {
    if (!feedPaged.value || !feedCanNext.value) return;
    return loadHomePage(feedPage.value + 1);
  }

  async function prevFeedPage() {
    if (!feedPaged.value || !feedCanPrev.value) return;
    return loadHomePage(feedPage.value - 1);
  }

  // Switching presentation invalidates what is on screen: the appended pile of an
  // infinite feed is not a page, and a single page is not something infinite
  // scrolling may append onto.
  //
  // Emptying is not enough on its own. The user flips the switch over in the
  // settings tab, so nothing on the dashboard is running to refetch: `activated`
  // only restores the scroll offset, and the tab watcher does not fire because the
  // tab did not change. They came back to a blank feed. Rebuild the active feed
  // here, in the background, so it is already populated on arrival.
  let feedModeSeen = false;
  watch(feedPaged, () => {
    clearHomeObserver();
    [homeLocal, homeHistory, homeLocalFavorite, homeSearchState].forEach((stateRef) => {
      stateRef.value = { ...(stateRef.value || {}), items: [], cursor: "", hasMore: true };
    });
    feedPages.value = {};
    feedHighPages.value = {};

    // The very first observation of `infinite` is just the default being confirmed
    // while the config loads -- the dashboard's own mount already fetches that one.
    // Every other transition leaves a feed that must be fetched again.
    const worthRebuilding = feedModeSeen || feedPaged.value;
    feedModeSeen = true;
    if (!worthRebuilding || isUploadTab()) return;
    setFeedPage(1);
    loadHomeFeed(true).catch(() => null);
  });


  async function refreshCurrentHomeFeed(opts = {}) {
    if (isUploadTab()) return;
    const force = opts?.force !== false;
    if (!force && !isFeedStale(currentFeedTabKey(), 5 * 60 * 1000)) return;
    await loadHomeFeed(true);
  }

  async function resetHomeFeed() {
    const target = activeHomeState.value;
    // A reset supersedes an in-flight append. Otherwise clearing the rows while
    // loading drops the reset request and keeps only the append's later page.
    _nextFeedRequestId(currentFeedTabKey());
    target.loading = false;
    target.items = [];
    target.cursor = "";
    target.hasMore = !isUploadTab() && !(isLocalGalleryTab() && isLocalFolderMode());
    if (!isUploadTab()) {
      // A reset means "start over", which in paged mode is page one.
      if (feedPaged.value) setFeedPage(1);
      await loadHomeFeed(true);
    }
  }

  async function runHomeSearchPlaceholder() {
    const config = _getConfig();
    const q = String(homeSearchQuery.value || "").trim();
    if (!q) {
      lastSearchContext.value = { mode: "", query: "", hasImage: false };
      await resetHomeFeed();
      _notify(_t("common.refresh"), "success");
      return;
    }
    const targetTab = String(homeTab.value || "").trim();
    try {
      const target = activeSearchTargetState();
      const scope = searchScopeForCurrentTab(targetTab);
      const res = await searchByText({
        query: q,
        scope,
        limit: searchResultLimit(),
        use_llm: isNlSearchAllowed(targetTab) && !!config.SEARCH_NL_ENABLED,
        ui_lang: _getLang(),
        include_categories: effectiveFilterCategories(),
        include_tags: homeFilters.value.tags || [],
        min_rating: Number(homeFilters.value?.minRating || 0),
      });
      target.items = normalizeHomeRows(res.items || []);
      target.cursor = "";
      target.hasMore = false;
      lastSearchContext.value = { mode: "text", query: q, hasImage: false };
      _notify(_t("home.search.done"), "success");
    } catch (e) {
      _notify(String(e?.response?.data?.detail || e), "warning");
    }
  }

  async function runImageSearchQuick() {
    try {
      if (!homeHistory.value.items.length) {
        await (isHistoryTab() ? loadHomeFeed(false) : getHomeHistory({ limit: 12 }).then((res) => {
          homeHistory.value.items = res.items || [];
          homeHistory.value.cursor = res.next_cursor || "";
          homeHistory.value.hasMore = !!res.has_more;
        }));
      }
      const refItem = (homeHistory.value.items || []).find((x) => x.source === "works" && x.arcid);
      if (!refItem?.arcid) {
        _notify(_t("home.search.camera_placeholder"), "info");
        return;
      }
      const res = await searchByImage({ arcid: refItem.arcid, scope: "works", limit: searchResultLimit() });
      homeLocal.value.items = normalizeHomeRows(res.items || []);
      homeLocal.value.cursor = "";
      homeLocal.value.hasMore = false;
      homeTab.value = "local_gallery";
      _notify(_t("home.search.image_ready"), "success");
    } catch (e) {
      _notify(String(e?.response?.data?.detail || e), "warning");
    }
  }

  function triggerImagePicker() {
    if (imageFileInputRef.value) imageFileInputRef.value.click();
  }

  function onImagePickChange(event) {
    const file = event?.target?.files?.[0];
    selectedImageFile.value = file || null;
  }

  async function onImageDrop(event) {
    imageDropActive.value = false;
    const file = event?.dataTransfer?.files?.[0];
    if (!file) return;
    if (!String(file.type || "").startsWith("image/")) {
      _notify(_t("home.image_upload.only_image"), "warning");
      return;
    }
    selectedImageFile.value = file;
    if (String(homeSearchQuery.value || "").trim()) {
      await runImageUploadSearch();
    }
  }

  async function runImageUploadSearch() {
    if (!selectedImageFile.value) return;
    const config = _getConfig();
    const targetTab = String(homeTab.value || "").trim();
    const target = activeSearchTargetState();
    try {
      const res = await searchByImageUpload(selectedImageFile.value, {
        scope: searchScopeForCurrentTab(targetTab),
        limit: searchResultLimit(),
        ui_lang: _getLang(),
        query: String(imageSearchQuery.value || "").trim(),
        text_weight: Number(config.SEARCH_MIXED_TEXT_WEIGHT ?? 0.5),
        visual_weight: Number(config.SEARCH_MIXED_VISUAL_WEIGHT ?? 0.5),
        include_categories: effectiveFilterCategories().join(","),
        include_tags: (homeFilters.value.tags || []).join(","),
        min_rating: Number(homeFilters.value?.minRating || 0),
      });
      target.items = normalizeHomeRows(res.items || []);
      target.cursor = "";
      target.hasMore = false;
      lastSearchContext.value = { mode: "image", query: String(imageSearchQuery.value || "").trim(), hasImage: true };
      imageSearchDialog.value = false;
      _notify(_t("home.search.image_uploaded_ready"), "success");
    } catch (e) {
      _notify(String(e?.response?.data?.detail || e), "warning");
    }
  }

  function bindHomeInfiniteScroll() {
    clearHomeObserver();
    if (feedPaged.value) {
      // Nothing appends on scroll in paged mode -- but mounting still has to fetch
      // the page that is on screen. Without this, unbinding the observer would
      // leave the feed permanently empty because the observer *was* the trigger.
      const state = activeHomeState.value;
      if (!isUploadTab() && !state.loading && !(state.items || []).length) {
        loadHomePage(feedPage.value).catch(() => null);
      }
      return;
    }
    if (!homeSentinel.value || typeof IntersectionObserver === "undefined") return;
    homeObserver = new IntersectionObserver((entries) => {
      const first = entries[0];
      if (!first?.isIntersecting) return;
      loadHomeFeed(false).catch(() => null);
    }, { root: null, rootMargin: "600px 0px", threshold: 0.01 });
    homeObserver.observe(homeSentinel.value);
  }

  function clearHomeObserver() {
    if (homeObserver) {
      homeObserver.disconnect();
      homeObserver = null;
    }
  }

   async function showImageLoadTraceback(item, failedUrl = "") {
    const url = String(failedUrl || item?._thumb_primary || item?.thumb_url || "").trim();
    if (!url) return;
    const keyBase = String(item?.arcid || "unknown");
    const dedupeKey = `${keyBase}|${url}`;
    const now = Date.now();
    const prev = Number(imageTracebackStamp.get(dedupeKey) || 0);
    if (now - prev < 3000) return;
    imageTracebackStamp.set(dedupeKey, now);
    try {
      const res = await fetch(url, { method: "GET", cache: "no-store", credentials: "same-origin" });
      if (res.ok) return;
      const body = await res.text();
      const detail = String(body || `HTTP ${res.status} ${res.statusText || ""}`).trim();
      _notify(detail || `image load failed: ${url}`, "warning");
    } catch (e) {
      _notify(String(e?.message || e || `image load failed: ${url}`), "warning");
    }
  }

  return {
    config,
    homeTab,
    setHomeTab,
    homeViewMode,
    // ZING-29: the browser-local display preferences, shared by BOTH settings
    // entries. `feedGridCustomOpen` is the panel's session-only custom-area
    // state (follows the linked preset, reset on every panel close).
    feedGridPrefs,
    feedGridCustomOpen,
    setFeedViewMode,
    setFeedGridPreset,
    setFeedGridColumns,
    setFeedGridGap,
    homeSearchQuery,
    imageSearchQuery,
    homeSentinel,
    homeHistory,
    homeLocal,
    homeLocalFavorite,
    homeSearchState,
    localSortOpen,
    localSortBy,
    localSortOrder,
    localSortAsc,
    localGalleryMode,
    privateMode,
    setPrivateMode,
    isPrivateMode,
    localFolderPath,
    localFolderBreadcrumbs,
    localFolderNodes,
    homeFiltersOpen,
    homeFilters,
    filterTagInput,
    filterTagSuggestions,
    lastSearchContext,
    imageSearchDialog,
    imageDropActive,
    selectedImageFile,
    imageFileInputRef,
    mobilePreviewItem,
    pendingPreviewItem,
    setPendingPreviewItem,
    takePendingPreviewItem,
    isMobile,
    quickSearchOpen,
    showScrollQuickActions,
    quickFabDock,
    longPressPickerActive,
    lastWindowScrollY,
    localCategoryDefs: categoryDefs,
    pinnedHomeFilterCategoryDefs,
    activeHomeState,
    filteredHomeItems,
    libraryEmptyWithoutFilters,
    feedLastFetchedAt,
    quickFabStyle,
    t,
    init,
    searchResultLimit,
    itemSubtitle,
    itemRatingValue,
    itemPrimaryLink,
    categoryLabel,
    pageCountText,
    categoryBadgeStyle,
    itemProgressPercent,
    itemHoverTags,
    isFavorited,
    toggleFavorite,
    effectiveFilterCategories,
    isTagFilterActive,
    toggleTagFilter,
    applyTagFilterFromCard,
    isRealtimeRefreshTab,
    isFeedStale,
    refreshCurrentHomeFeed,
    setItemRating,
    patchHomeItem,
    scrollToTop,
    onMobilePreviewToggle,
    onCoverClick,
    onMobileDetailLinkClick,
    openLocalSortDialog,
    applyLocalSort,
    isLocalFolderMode,
    openLocalFolder,
    enterLocalFolderFromItem,
    goParentLocalFolder,
    updateViewportFlags,
    onWindowScroll,
    runQuickSearch,
    quickImageSearch,
    openQuickFilters,
    toggleHomeFilterCategory,
    selectAllHomeFilterCategories,
    clearAllHomeFilterCategories,
    homeFilterCategoryStyle,
    clearHomeFilters,
    loadTagSuggestions,
    rerunSearchWithFilters,
    applyHomeFilters,
    loadHomeFeed,
    resetHomeFeed,
    loadHomePage,
    feedMode,
    feedPageSize,
    feedPaged,
    feedPullToPage,
    feedPage,
    feedCanPrev,
    feedCanNext,
    feedMaxJump,
    goToFeedPage,
    nextFeedPage,
    prevFeedPage,
    runHomeSearchPlaceholder,
    runImageSearchQuick,
    triggerImagePicker,
    onImagePickChange,
    onImageDrop,
    runImageUploadSearch,
    showImageLoadTraceback,
    bindHomeInfiniteScroll,
    clearHomeObserver,
    getGalleryTitle,
    updateLocalWorkItem,
  };
});
