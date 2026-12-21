// ZING-7 / v1.2.5-beta: the two halves of the "scroll jumps up when coming
// back from the Preview Card / reader" fix, as behaviour rather than shape.
//
//   1. The background refresh must not reset a multi-page feed behind the
//      user: the 30s tick pauses with <KeepAlive>, and even while the page is
//      live it only refreshes from the top of a feed that nothing else owns
//      (no overlay, no anchor, no deep scroll, no paged stack).
//   2. The Preview Card / reader detour must land back exactly where the user
//      was: an anchor (offset + target card) is captured BEFORE the pane
//      re-lays the feed, frozen against the relayout's scroll noise, and
//      consumed when the feed is looked at again -- by card viewport position
//      when the card is still on screen, by exact offset when it is not.
//
// The real methods are sliced out of DashboardScopePage.vue and exercised in
// a VM with a fake window; only the browser is fake.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import {
  FEED_SCROLL_SAME,
  FEED_SCROLL_STALE,
  classifyFeedScrollRestore,
  clearFeedScroll,
  forgetFeedScroll,
  readFeedScroll,
  writeFeedScroll,
} from "./src/utils/feedScrollMemory.js";
import {
  FEED_VIRTUAL_DEFAULT_OVERSCAN_ROWS,
  FEED_VIRTUAL_MAX_RENDERED_ITEMS,
  feedVirtualAnchorTarget,
  feedVirtualBrowseAnchor,
  feedVirtualGrid,
  feedVirtualViewportRowRange,
} from "./src/utils/feedVirtualGrid.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const json = (value) => JSON.stringify(value);
const SRC = read("./src/views/DashboardScopePage.vue");

/** Slice a brace-balanced body, skipping any destructuring in the parameters. */
function sliceBody(source, start, name) {
  let parens = 0;
  let open = -1;
  for (let i = start; i < source.length; i += 1) {
    const c = source[i];
    if (c === "(") parens += 1;
    else if (c === ")") parens -= 1;
    else if (c === "{" && parens === 0) { open = i; break; }
  }
  if (open < 0) throw new Error(`no body: ${name}`);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced: ${name}`);
}

/** Slice a `name(...) {` method or hook out of the component options. */
function extractCallable(source, name) {
  const decl = new RegExp(`(?:async\\s+)?function ${name}\\(`).exec(source);
  if (decl) return sliceBody(source, decl.index, name);
  const method = new RegExp(`^\\s*(?:async\\s+)?${name}\\(`, "m").exec(source);
  if (!method) throw new Error(`not found: ${name}`);
  return sliceBody(source, method.index, name);
}

/** Slice an options-API watcher body (its signature is not unique enough for extractCallable). */
function extractWatcher(source, signature) {
  const at = source.indexOf(signature);
  if (at < 0) throw new Error(`watcher not found: ${signature}`);
  return sliceBody(source, at, signature);
}

/** The AUTO_REFRESH_* constants, straight out of the component module scope. */
function autoRefreshConstants(source) {
  const start = source.indexOf("const AUTO_REFRESH_INTERVAL_MS");
  const mark = source.indexOf("const AUTO_REFRESH_TOP_SLOP");
  const end = source.indexOf("\n", mark);
  if (start < 0 || mark <= start || end < mark) throw new Error("auto-refresh constants missing");
  return source.slice(start, end);
}

/** The anchor user-input event list, straight out of the component scope. */
function anchorUserInputEvents(source) {
  const start = source.indexOf("const FEED_ANCHOR_USER_INPUT_EVENTS");
  const end = source.indexOf("\n", start);
  if (start < 0 || end <= start) throw new Error("anchor user-input constant missing");
  return source.slice(start, end);
}

/** The ZING-17 preview browse tolerance, straight out of the component scope. */
function previewTolerance(source) {
  const start = source.indexOf("const FEED_PREVIEW_BROWSE_TOLERANCE_PX");
  const end = source.indexOf("\n", start);
  if (start < 0 || end <= start) throw new Error("preview tolerance constant missing");
  return source.slice(start, end);
}

/** The ZING-19 preview-back fallback window, straight out of the scope. */
function previewBackFallbackConstant(source) {
  const start = source.indexOf("const PREVIEW_BACK_FALLBACK_MS");
  const end = source.indexOf("\n", start);
  if (start < 0 || end <= start) throw new Error("preview back fallback constant missing");
  return source.slice(start, end);
}

const METHOD_NAMES = [
  // feed scroll memory (existing + anchor-aware)
  "_feedScrollKeyFor", "_feedRowId", "_feedSavedRowIds", "_feedLiveRowIds",
  "_rememberFeedRowIds", "_currentScrollY", "_scrollPinnedToDocumentEnd",
  "_saveFeedScroll", "_restoreFeedScroll", "_scrollFeedToTop", "onFeedScroll",
  // the anchor itself
  "_feedAnchorForCurrentFeed", "_resolveFeedAnchorEl", "_rememberFeedAnchorEl",
  "_captureFeedAnchor", "_captureFeedAnchorForPreview", "_landFeedAnchor",
  "_applyFeedAnchorScroll", "_scheduleFeedAnchorRetry", "_clearFeedAnchorRetry",
  "_correctFeedAnchorSettle", "_restoreFeedAnchor", "_forgetFeedAnchor",
  // ZING-16: the virtual grid's anchor fallback (the row-height estimate is
  // a ctx stub -- the tests only need sane geometry, not the page's constants)
  "_feedItemIndexOf", "_feedVirtualGridAt", "_feedVirtualAnchorY",
  // ZING-17: the preview open/close virtual landings
  "_markPreviewLanding", "_feedPreviewOpenTargetY", "_landPreviewOpenAnchor",
  "_refineFeedVirtualPreviewLanding", "_updateFeedVirtualListOffsetTopOnce",
  "_releaseVirtualViewportCovers", "_previewEffectiveAnchor",
  "_restorePreviewVirtualAnchor", "_landPreviewVirtualTarget",
  // ZING-19: the shared viewport row-range gate and the preview-history
  // teardown the close paths funnel through.
  "_feedViewportRowRange", "_teardownPreviewRoute",
  // ZING-47: mounted publishes the quick-action dock; the harness ctx has no
  // dual-pane state, so the extracted method must run against the stubs.
  "_syncQuickFabDock",
  "_observeFeedZone",
  // ZING-17 review fixes: landing prediction / cache seeding / browse state
  "_primePreviewRowCache", "_feedVirtualPredictedOffsetTop",
  "_stampFeedVirtualOffsetTop", "_previewBrowseState", "_feedVirtualOverscanRows",
  // refresh gating
  "_startAutoRefreshTimer", "_stopAutoRefreshTimer", "_canAutoRefreshFeedNow",
  "_onAutoRefreshTick", "_feedTabSwitchCanRefresh",
  // entry points
  "registerFeedCard", "openDetailCard", "closeMobilePreview", "startReader",
  "syncMobilePreviewFromRoute", "applyReaderOriginRestore", "previewItemKey",
  "findPreviewItemByKey", "onHomeSearchSubmit", "closeAllOverlayPanels",
  // lifecycle hooks
  "mounted", "activated", "deactivated", "beforeUnmount",
];

function makePage(options = {}) {
  clearFeedScroll();
  const env = {
    window: undefined,
    document: undefined,
    readFeedScroll,
    writeFeedScroll,
    clearFeedScroll,
    forgetFeedScroll,
    classifyFeedScrollRestore,
    FEED_SCROLL_SAME,
    FEED_SCROLL_STALE,
    markRaw: (value) => value,
    createFeedCoverWindow: () => ({ register() {}, pause() {}, resume() {}, dispose() {} }),
    FEED_THUMB_PLACEHOLDER: "__placeholder__",
    useReaderQueueStore: () => ({ setQueue() {} }),
    // ZING-16: the virtual grid engine -- the sliced anchor methods reach
    // for it through these globals.
    feedVirtualGrid,
    // ZING-17: the preview-landing pure functions.
    feedVirtualAnchorTarget,
    feedVirtualBrowseAnchor,
    feedVirtualViewportRowRange,
    FEED_VIRTUAL_ROW_HEIGHT_CACHE: new Map(),
    // ZING-17 review #1: the per-signature content-origin memory.
    FEED_VIRTUAL_OFFSET_BY_KEY: new Map(),
    FEED_VIRTUAL_DEFAULT_OVERSCAN_ROWS,
    FEED_VIRTUAL_MAX_RENDERED_ITEMS,
  };
  const globals = { Number, Math, JSON, String, Object, Array, Map, Set, Promise, Date, performance };
  const constants = autoRefreshConstants(SRC);
  const anchorEvents = anchorUserInputEvents(SRC);
  const tolerance = previewTolerance(SRC);
  const backFallback = previewBackFallbackConstant(SRC);
  const methods = runInNewContext(
    `(() => { ${constants}\n${anchorEvents}\n${tolerance}\n${backFallback}\n return ({ ${METHOD_NAMES.map((n) => extractCallable(SRC, n)).join(",\n")} }); })()`,
    globals,
  );
  const watchers = runInNewContext(
    `(() => { ${constants}\n${anchorEvents}\n${tolerance}\n return ({ ${[
      extractWatcher(SRC, "showMobilePreview(next) {"),
      extractWatcher(SRC, "homeTab(next, prev) {"),
      extractWatcher(SRC, "feedPaged() {"),
      extractWatcher(SRC, "localGalleryMode(next) {"),
    ].join(",\n")} }); })()`,
    globals,
  );
  const state = {
    y: 0,
    maxY: Number(options.maxY || 100000),
    scrolls: [],
    timers: [],
    intervals: [],
    written: [],
    storage: new Map(),
    refreshCalls: [],
    routerCalls: [],
    queueCalls: [],
    stale: true,
    // Window listeners, so a test can fire them (the settle correction's
    // user-input cancellation listens on touchstart/wheel/pointerdown/key).
    listeners: [],
  };
  const ctx = {
    homeTab: "local_gallery",
    isLocalFolderMode: () => false,
    localFolderPath: "",
    $route: { name: "dashboard", query: {} },
    $router: {
      push: (to) => { state.routerCalls.push(["push", to]); return Promise.resolve(); },
      replace: (to) => { state.routerCalls.push(["replace", to]); return Promise.resolve(); },
      // ZING-19 review B1: vue-router 5's `back()` returns VOID (its `go`
      // queues history.go(-1) and answers undefined) -- the mock mirrors the
      // real API, so a `.catch` chained onto the return value throws here
      // exactly like it does in the delivered bundle.
      back: () => { state.routerCalls.push(["back"]); return undefined; },
    },
    $nextTick: (cb) => cb(),
    config: {},
    activeHomeState: { items: [], loading: false, error: "", hasMore: true },
    filteredHomeItems: [],
    homeViewMode: "wide",
    useRoutePreview: true,
    showMobilePreview: false,
    showDesktopHoverPreview: false,
    tagExploreOpen: false,
    tagExploreSeedTag: "",
    longPressPickerOpen: false,
    feedPaged: false,
    feedPage: 1,
    _feedRestoreUntil: 0,
    _feedRestoreTarget: 0,
    _feedRowIdsByKey: {},
    _feedAnchor: null,
    _feedAnchorEls: null,
    _pageActive: true,
    _autoRefreshTimer: null,
    _feedPendingTop: false,
    _feedCoverWindow: null,
    _previewCloseSeq: 0,
    // ZING-19: preview-history ownership -- the close pops the entry only
    // while this flag is true (the page pushed it on first open).
    _previewHistoryPushed: false,
    _pressedCardEl: null,
    _longPressTimer: null,
    _longPressActive: false,
    _longPressOpenedAt: 0,
    _longPressSuppressClickUntil: 0,
    longPressPickerActive: false,
    longPressPickerItems: [],
    longPressPickerLayout: null,
    longPressPickerIndex: 0,
    _longPressBodyLocked: false,
    _longPressBodyPrevOverflow: "",
    // ZING-16: virtual grid bookkeeping -- the sliced methods read these.
    feedVirtualColumns: 4,
    feedVirtualListOffsetTop: 0,
    feedVirtualViewportHeight: 800,
    feedVirtualLayoutKey: "vm-test",
    feedVirtualScrollY: 0,
    dualScreenActive: false,
    _feedVirtualScrollRaf: 0,
    _feedVirtualMeasureRaf: 0,
    // ZING-17: preview landing bookkeeping -- the sliced methods read these.
    _feedPreviewLandToken: 0,
    _feedPreviewLandingActive: false,
    feedVirtualCards: [],
    $refs: {},
    // Stubs for the virtual wiring the sliced hooks call (the row-height
    // estimate only needs to be sane; the tests assert row MATH, not the
    // page's estimate constants).
    _feedVirtualRowEstimate: () => ({ rowHeight: 280, rowGap: 24 }),
    _syncFeedVirtualScroll: () => {},
    _measureFeedVirtualLayout: () => {},
    _measureFeedVirtualRowHeight: () => {},
    // store-side stubs
    isRealtimeRefreshTab: () => true,
    isFeedStale: () => state.stale !== false,
    refreshCurrentHomeFeed: (opts) => { state.refreshCalls.push(opts); return Promise.resolve(); },
    resetHomeFeed: () => Promise.resolve(),
    loadHomeFeed: () => Promise.resolve(),
    getGalleryTitle: (row) => String(row?.title || row?.arcid || ""),
    takePendingPreviewItem: () => null,
    isTabInScope: (t) => String(t || "").startsWith("local_"),
    scopeDefaultTab: () => "local_gallery",
    setHomeTab: (tab) => { ctx.homeTab = tab; },
    isLocalScope: () => true,
    ensureScopeTab: () => {},
    ensureLeftTabletPreviewRailMode: () => {},
    restoreLeftTabletPreviewRailMode: () => {},
    syncRouteScopedTab: () => {},
    applyRouteScopedTab: () => {},
    refreshTouchInteraction: () => {},
    updateViewportFlags: () => {},
    bindHomeInfiniteScroll: () => {},
    closeLongPressPicker: () => {},
    closeDesktopHoverPreview: () => {},
    runHomeSearchPlaceholder: () => "searched",
    enterLocalFolderFromItem: () => Promise.resolve(),
    // the real sliced methods, wired as instance members
    ...methods,
    // The window's own scroll position is the source of truth for the tests;
    // the real reader takes max(window, documentElement, body) -- same answer.
    _currentScrollY: () => state.y,
  };
  env.window = {
    scrollY: 0,
    innerHeight: 800,
    innerWidth: 1280,
    scrollTo: (o) => {
      const top = Math.max(0, Number(o?.top || 0));
      state.scrolls.push(top);
      state.y = Math.min(top, state.maxY);
      env.window.scrollY = state.y;
    },
    requestAnimationFrame: (cb) => { cb(); return 0; },
    setTimeout: (cb) => { state.timers.push(cb); return state.timers.length; },
    // DOM-spec fidelity (Lessons Learned #11): listeners are matched on the
    // (type, callback, capture) triple -- a removeEventListener that drops
    // the capture flag would silently keep the listener alive, exactly the
    // bug the VM stubs used to hide.
    clearTimeout: (id) => {
      if (id && state.timers[id - 1] !== undefined) state.timers[id - 1] = null;
    },
    addEventListener: (evt, fn, opt) => {
      const capture = typeof opt === "boolean" ? opt : Boolean(opt && opt.capture);
      state.listeners.push([evt, fn, capture]);
    },
    removeEventListener: (evt, fn, opt) => {
      const capture = typeof opt === "boolean" ? opt : Boolean(opt && opt.capture);
      const at = state.listeners.findIndex(([e, f, c]) => e === evt && f === fn && c === capture);
      if (at >= 0) state.listeners.splice(at, 1);
    },
    sessionStorage: {
      getItem: (k) => (state.storage.has(k) ? state.storage.get(k) : null),
      setItem: (k, v) => { state.storage.set(k, String(v)); },
      removeItem: (k) => { state.storage.delete(k); },
    },
  };
  env.document = {
    documentElement: { scrollTop: 0, scrollHeight: 5000 },
    body: { scrollTop: 0, scrollHeight: 5000 },
  };
  // Let the harness record what the scroll-memory module would have stored.
  env.writeFeedScroll = (key, y) => { state.written.push([key, y]); return writeFeedScroll(key, y); };
  env.useReaderQueueStore = () => ({
    setQueue: (feed, tab) => { state.queueCalls.push({ feed, tab }); },
  });
  env.setInterval = (cb, ms) => {
    const id = state.intervals.length + 1;
    state.intervals.push({ id, cb, ms, cleared: false });
    return id;
  };
  env.clearInterval = (id) => {
    const entry = state.intervals.find((t) => t.id === id);
    if (entry) entry.cleared = true;
  };
  // Expose every env key to the VM -- after all of them are in place, so the
  // getters see the final values (and the ones added late at all).
  for (const key of Object.keys(env)) {
    Object.defineProperty(globals, key, { get: () => env[key], configurable: true });
  }
  return { ctx, state, env, methods, watchers };
}

const rows = (...ids) => ids.map((a) => ({ source: "works", arcid: a, id: `id-${a}` }));

/** A feed card whose document position can move (the layout reflows). */
function fakeCard(state, docTop) {
  const ref = typeof docTop === "function" ? docTop : () => docTop;
  return {
    isConnected: true,
    getBoundingClientRect() {
      const top = ref() - state.y;
      return { top, left: 0, right: 200, bottom: top + 300, width: 200, height: 300 };
    },
  };
}

/** Run the deferred microtask queues the page schedules (nextTick -> rAF). */
function makeDeferredQueue() {
  const ticks = [];
  const frames = [];
  return {
    install(ctx, env) {
      ctx.$nextTick = (cb) => { ticks.push(cb); };
      env.window.requestAnimationFrame = (cb) => { frames.push(cb); return 0; };
    },
    flush() {
      let guard = 0;
      while ((ticks.length || frames.length) && guard++ < 100) {
        while (ticks.length) ticks.shift()();
        while (frames.length) frames.shift()();
      }
    },
  };
}

// --- 1. the background refresh pauses with the page and gates on safety -------

test("the refresh timer is idempotent and stops with the page", () => {
  const { ctx, state, methods } = makePage();
  ctx._feedCoverWindow = { resume() {}, pause() {}, dispose() {} };
  methods.activated.call(ctx);
  assert.equal(state.intervals.length, 1, "activated starts the timer");
  assert.equal(ctx._autoRefreshTimer, 1);
  methods.activated.call(ctx);
  assert.equal(state.intervals.length, 1, "a repeated activation makes no second timer");
  methods.deactivated.call(ctx);
  assert.equal(ctx._pageActive, false);
  assert.equal(state.intervals[0].cleared, true, "deactivated stops it");
  assert.equal(ctx._autoRefreshTimer, null);
  methods.deactivated.call(ctx);
  assert.equal(state.intervals[0].cleared, true, "stopping twice is safe");
  methods.beforeUnmount.call(ctx);
  assert.equal(state.intervals.length, 1, "unmount makes no new timer");
});

test("activated returns without a whole-table refresh and folded-in origin", () => {
  const { ctx, state, methods } = makePage();
  ctx._feedCoverWindow = { resume() {}, pause() {}, dispose() {} };
  ctx.$route = { name: "dashboard", query: {} };
  // A reader origin waiting in sessionStorage is consumed by activated().
  state.storage.set("zgl_reader_origin", json({
    tab: "local_gallery", viewMode: "wide", scrollY: 900, pv: "", at: 1,
  }));
  methods.activated.call(ctx);
  assert.equal(state.storage.has("zgl_reader_origin"), false, "the origin is consumed exactly once");
  assert.equal(state.refreshCalls.length, 0, "returning does not reset the feed");
  assert.equal(state.intervals.length, 1);
  assert.equal(ctx._pageActive, true);
  // The legacy offset lands through the pixel-memory path.
  assert.ok(state.scrolls.includes(900), "the legacy origin offset is restored");
  assert.equal(readFeedScroll("local_gallery"), 900);
});

test("a stale feed is only refreshed from the top with nothing in the way", () => {
  const { ctx, state } = makePage();
  const items = rows("a", "b", "c", "d", "e", "f");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  state.stale = true;

  state.y = 3200;
  ctx._onAutoRefreshTick();
  assert.equal(state.refreshCalls.length, 0, "a deep scroll position outranks staleness");
  assert.equal(ctx.activeHomeState.items.length, items.length, "the appended pages survive");

  state.y = 16;
  ctx._onAutoRefreshTick();
  assert.equal(state.refreshCalls.length, 1, "the top refreshes");

  state.y = 17;
  state.refreshCalls.length = 0;
  ctx._onAutoRefreshTick();
  assert.equal(state.refreshCalls.length, 0, "16px is the slop, 17px is deep");

  for (const flag of [
    "showMobilePreview", "showDesktopHoverPreview", "tagExploreOpen",
    "longPressPickerOpen",
  ]) {
    state.y = 0;
    state.refreshCalls.length = 0;
    ctx[flag] = true;
    ctx._onAutoRefreshTick();
    assert.equal(state.refreshCalls.length, 0, `${flag} blocks the refresh`);
    ctx[flag] = false;
  }

  // An anchor mid-flight owns the feed's place.
  const card = fakeCard(state, 3420);
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[0], card);
  ctx._captureFeedAnchor(items[0]);
  assert.equal(state.refreshCalls.length, 0);
  state.refreshCalls.length = 0;
  ctx._onAutoRefreshTick();
  assert.equal(state.refreshCalls.length, 0, "a standing anchor blocks the refresh");
  ctx._feedAnchor = null;

  // Paged mode: page one refreshes, a deep page does not.
  ctx.feedPaged = true;
  ctx.feedPage = 2;
  state.refreshCalls.length = 0;
  ctx._onAutoRefreshTick();
  assert.equal(state.refreshCalls.length, 0, "paged page 2+ is a place, not a reset");
  ctx.feedPage = 1;
  ctx._onAutoRefreshTick();
  assert.equal(state.refreshCalls.length, 1, "paged page one may refresh");

  // A fresh feed never refreshes, and neither does an out-of-scope tab.
  state.stale = false;
  state.refreshCalls.length = 0;
  ctx.feedPaged = false;
  ctx._onAutoRefreshTick();
  assert.equal(state.refreshCalls.length, 0);
  ctx.isRealtimeRefreshTab = () => false;
  state.stale = true;
  ctx._onAutoRefreshTick();
  assert.equal(state.refreshCalls.length, 0, "a non-realtime tab is left alone");
});

test("the tab watcher only refreshes a feed that is free to be reset", () => {
  const { ctx, state, watchers } = makePage();
  ctx.activeHomeState = { items: rows("a", "b"), loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = ctx.activeHomeState.items;

  writeFeedScroll("local_history", 0);
  assert.equal(ctx._feedTabSwitchCanRefresh("local_history"), true, "an empty feed may refresh");

  writeFeedScroll("local_history", 900);
  assert.equal(ctx._feedTabSwitchCanRefresh("local_history"), false, "a deep saved offset outranks the refresh");
  writeFeedScroll("local_history", 16);
  assert.equal(ctx._feedTabSwitchCanRefresh("local_history"), true);

  ctx.showMobilePreview = true;
  assert.equal(ctx._feedTabSwitchCanRefresh("local_history"), false, "an open pane blocks it");
  ctx.showMobilePreview = false;

  ctx._feedAnchor = { feedKey: "local_history", rowKey: "works:a", arcid: "a", scrollY: 0, viewportTop: null, rowIds: [], capturedAt: 1 };
  assert.equal(ctx._feedTabSwitchCanRefresh("local_history"), false, "an anchor for the target feed blocks it");
  assert.equal(ctx._feedTabSwitchCanRefresh("local_gallery"), true, "another feed's anchor does not block");

  // The watcher itself: stale + gated in -> no reset; gated out -> reset.
  ctx._feedAnchor = null;
  writeFeedScroll("local_history", 900);
  state.refreshCalls.length = 0;
  watchers.homeTab.call(ctx, "local_history", "local_gallery");
  assert.equal(state.refreshCalls.length, 0, "the stale target tab is not yanked to page one");
  writeFeedScroll("local_history", 0);
  state.refreshCalls.length = 0;
  watchers.homeTab.call(ctx, "local_history", "local_gallery");
  assert.equal(state.refreshCalls.length, 1, "a free target tab refreshes");
});

// --- 2. the anchor: capture, freeze, restore ----------------------------------

test("openDetailCard locks the anchor before the pane opens", () => {
  const { ctx, state, env } = makePage();
  const items = rows("a", "b", "c");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  state.y = 3200;
  env.window.scrollY = 3200;
  const doc = { top: 3420 };
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[1], fakeCard(state, () => doc.top));

  ctx.openDetailCard(items[1]);

  const anchor = ctx._feedAnchor;
  assert.ok(anchor, "an anchor is captured");
  assert.equal(anchor.rowKey, "works:b");
  assert.equal(anchor.arcid, "b");
  assert.equal(anchor.feedKey, "local_gallery");
  assert.equal(anchor.scrollY, 3200, "the pre-pane offset");
  assert.equal(anchor.viewportTop, 220, "the card's viewport position at capture");
  assert.equal(readFeedScroll("local_gallery"), 3200, "the feed memory freezes at capture");
  assert.deepEqual(ctx._feedRowIdsByKey.local_gallery, ["works:a", "works:b", "works:c"]);
  // The pane state and the URL follow the capture.
  assert.equal(ctx.mobilePreviewItem, items[1]);
  assert.equal(ctx.tempMobileItem, items[1]);
  assert.equal(json(state.routerCalls.at(-1)), json(["push", { query: { pv: "works:b" } }]));

  // Re-opening the same target keeps the original capture.
  state.y = 3600;
  env.window.scrollY = 3600;
  ctx.openDetailCard(items[1]);
  assert.equal(ctx._feedAnchor.scrollY, 3200, "the same target does not re-capture");

  // A different target re-captures at the current place.
  ctx._rememberFeedAnchorEl(items[2], fakeCard(state, () => 3620));
  ctx.openDetailCard(items[2]);
  assert.equal(ctx._feedAnchor.rowKey, "works:c");
  assert.equal(ctx._feedAnchor.scrollY, 3600);

  // Source contract: the capture runs before the pane state is written.
  const open = SRC.slice(SRC.indexOf("openDetailCard(item) {"), SRC.indexOf("closeMobilePreview() {"));
  assert.ok(
    open.indexOf("this._captureFeedAnchorForPreview(item);") < open.indexOf("this.tempMobileItem = item || null;"),
    "capture before the pane opens",
  );
});

test("registerFeedCard keeps card nodes across the ref/insertion timing", () => {
  const { ctx } = makePage();
  const item = { source: "works", arcid: "a", id: 1 };
  const node = { isConnected: true, getBoundingClientRect: () => ({ top: 220 }) };
  // A component instance is unwrapped to its element.
  ctx.registerFeedCard({ $el: node }, item);
  assert.equal(ctx._feedAnchorEls.get("works:a"), node);
  // Folder rows carry no preview key: not registered.
  ctx.registerFeedCard(node, { source: "folder", name: "f" });
  assert.equal(ctx._feedAnchorEls.size, 1);
  // Vue fires the ref BEFORE the fresh node is inserted into the document --
  // the real browser probe showed every first-screen card landing in this
  // window. The node is registered anyway; only the resolve side gates on
  // connectivity.
  const fresh = { isConnected: false, getBoundingClientRect: () => ({ top: 0 }) };
  ctx.registerFeedCard(fresh, { source: "works", arcid: "z" });
  assert.equal(ctx._feedAnchorEls.get("works:z"), fresh, "registered while not yet connected");
  assert.equal(ctx._resolveFeedAnchorEl("works:z"), null, "not resolvable while disconnected");
  fresh.isConnected = true;
  assert.equal(ctx._resolveFeedAnchorEl("works:z"), fresh, "resolvable once inserted");
  // A torn-down ref drops the stale registration instead of letting the old
  // node linger.
  ctx.registerFeedCard(null, { source: "works", arcid: "z" });
  assert.equal(ctx._feedAnchorEls.has("works:z"), false);
  // Re-registration replaces the stale node.
  const live = { isConnected: true, getBoundingClientRect: () => ({ top: 5 }) };
  ctx.registerFeedCard(live, item);
  assert.equal(ctx._feedAnchorEls.get("works:a"), live);
});

test("a first-paint card anchors with a real viewportTop", () => {
  const { ctx, state, env } = makePage();
  const items = rows("a", "b", "c");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  // The mount-time ref fired before insertion: the first-screen card is
  // registered while disconnected, exactly like the real browser's feed.
  const doc = { top: 3420 };
  const card = fakeCard(state, () => doc.top);
  card.isConnected = false;
  ctx._feedAnchorEls = new Map();
  ctx.registerFeedCard(card, items[1]);
  assert.equal(ctx._resolveFeedAnchorEl("works:b"), null, "not measurable before insertion");
  // The user scrolls and clicks: by capture time the card is in the document.
  card.isConnected = true;
  state.y = 3200;
  env.window.scrollY = 3200;
  ctx._captureFeedAnchor(items[1]);
  assert.ok(ctx._feedAnchor, "the anchor is captured");
  assert.equal(ctx._feedAnchor.viewportTop, 220, "the first-paint card anchors for real -- never null");
  assert.equal(ctx._feedAnchor.scrollY, 3200);
});

test("an appended list and a +323px reflow still land the target at its original viewport position", () => {
  const { ctx, state, env } = makePage();
  // The reviewer's real-browser numbers: 48 rows with the target card at
  // docTop 14606 / viewport top 185 / scrollY 14421; the observer then
  // appends a third page (58 rows) and content-visibility reflow moves the
  // card to docTop 14929 (+323) while the window stays at 14421.
  const items = [];
  for (let i = 0; i < 48; i += 1) items.push({ source: "works", arcid: `r${i}`, id: i });
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  const target = items[44];
  const doc = { top: 14606 };
  const card = fakeCard(state, () => doc.top);
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(target, card);
  state.y = 14421;
  env.window.scrollY = 14421;
  ctx._captureFeedAnchor(target);
  assert.equal(ctx._feedAnchor.viewportTop, 185);
  // The feed appends page three and the layout reflows under the anchor.
  const grown = items.concat([...Array(10)].map((_, i) => ({ source: "works", arcid: `r${48 + i}`, id: 48 + i })));
  ctx.activeHomeState = { items: grown, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = grown;
  doc.top = 14929;
  state.y = 14421;
  env.window.scrollY = 14421;
  // Closing the pane: the exact offset alone would leave the card 323px low
  // -- the viewport anchor must win even though the list grew.
  assert.equal(ctx._restoreFeedAnchor("local_gallery", { consume: true }), true);
  assert.equal(state.scrolls.at(-1), 14744, "14421 + 508 - 185 = 14744");
  assert.ok(Math.abs(card.getBoundingClientRect().top - 185) <= 2, "back at the original viewport position");
  assert.equal(ctx.activeHomeState.items.length, 58, "the appended list did not collapse");
  assert.equal(ctx._feedAnchor, null, "consumed");
});

test("the relayout's scroll noise never rewrites the frozen place", () => {
  const { ctx, state, env } = makePage();
  const items = rows("a", "b", "c");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  state.y = 3200;
  env.window.scrollY = 3200;
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[1], fakeCard(state, () => 3420));
  ctx._captureFeedAnchor(items[1]);

  // The tablet drawer / duo re-layout shifts the window and fires scroll events.
  state.y = 3600;
  env.window.scrollY = 3600;
  ctx.onFeedScroll();
  assert.equal(readFeedScroll("local_gallery"), 3200, "a relayout scroll does not overwrite the anchor");
  // The deactivate save keeps reporting the anchor's place, not the relaid-out one.
  ctx._saveFeedScroll();
  assert.equal(readFeedScroll("local_gallery"), 3200, "deactivated() freezes at the anchor");
  assert.deepEqual(ctx._feedRowIdsByKey.local_gallery, ["works:a", "works:b", "works:c"]);

  // Once the anchor is consumed, normal scroll writing resumes.
  ctx._feedAnchor = null;
  ctx.onFeedScroll();
  assert.equal(readFeedScroll("local_gallery"), 3600);
});

test("viewport anchoring puts the card back where it was, after a relayout", () => {
  const { ctx, state, env } = makePage();
  const items = rows("a", "b", "c");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  state.y = 3200;
  env.window.scrollY = 3200;
  const doc = { top: 3420 };
  ctx._feedAnchorEls = new Map();
  const card = fakeCard(state, () => doc.top);
  ctx._rememberFeedAnchorEl(items[1], card);
  ctx._captureFeedAnchor(items[1]);
  assert.equal(ctx._feedAnchor.viewportTop, 220);

  // The pane re-lays the feed: the card moves down the document, and the
  // window follows. Restoring the old offset alone would jump.
  doc.top = 3800;
  state.y = 3600;
  env.window.scrollY = 3600;
  ctx.onFeedScroll();
  assert.equal(readFeedScroll("local_gallery"), 3200);

  // The pane closes: the card goes back to viewport top 220 -- y 3580, not 3200.
  assert.equal(ctx._restoreFeedAnchor("local_gallery", { consume: true }), true, "the anchor takes the restore over");
  assert.deepEqual(state.scrolls, [3580], "3600 + (3800 - 3600) - 220 = 3580");
  assert.equal(state.y, 3580);
  assert.equal(Math.round(card.getBoundingClientRect().top), 220, "the card sits exactly where it was");
  assert.equal(ctx._feedAnchor, null, "consumed");
  assert.equal(readFeedScroll("local_gallery"), 3580, "the memory follows the restored place");
  assert.deepEqual(ctx._feedRowIdsByKey.local_gallery, ["works:a", "works:b", "works:c"]);

  // No relayout at all (the phone's fixed overlay): the exact offset comes back.
  clearFeedScroll();
  state.y = 3200;
  env.window.scrollY = 3200;
  state.scrolls.length = 0;
  state.written.length = 0;
  ctx._feedRowIdsByKey = {};
  ctx._feedAnchor = null;
  doc.top = 3420;
  ctx._captureFeedAnchor(items[1]);
  ctx._restoreFeedAnchor("local_gallery", { consume: true });
  assert.deepEqual(state.scrolls, [3200]);
  assert.equal(Math.round(card.getBoundingClientRect().top), 220);
});

test("phone, tablet drawer and duo relayouts all land within 2px", () => {
  const { ctx, state, env } = makePage();
  const items = rows("a", "b", "c");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  state.y = 3200;
  env.window.scrollY = 3200;
  const doc = { top: 3420 };
  ctx._feedAnchorEls = new Map();
  const card = fakeCard(state, () => doc.top);
  ctx._rememberFeedAnchorEl(items[1], card);
  ctx._captureFeedAnchor(items[1]);

  const layouts = [
    { name: "phone overlay (no reflow)", docTop: 3420, currentY: 3200 },
    { name: "tablet drawer (card pushed down)", docTop: 3800, currentY: 3600 },
    { name: "tablet drawer (card pulled up)", docTop: 3100, currentY: 2900 },
    { name: "duo two-column (rows taller)", docTop: 4200, currentY: 3900 },
  ];
  for (const layout of layouts) {
    doc.top = layout.docTop;
    state.y = layout.currentY;
    env.window.scrollY = layout.currentY;
    state.scrolls.length = 0;
    // consume:false -- one standing anchor, every layout restored against it.
    const taken = ctx._restoreFeedAnchor("local_gallery", { consume: false });
    assert.equal(taken, true, layout.name);
    const landed = state.scrolls.at(-1);
    assert.equal(landed, layout.docTop - 220, `${layout.name}: y = docTop - viewportTop`);
    assert.ok(Math.abs(card.getBoundingClientRect().top - 220) <= 2, `${layout.name}: within 2px`);
  }
});

test("a gone card falls back to the exact offset; a different list drops the anchor", () => {
  const items3 = rows("a", "b", "c");

  // SAME rows, card detached (re-rendered away): the exact offset is the answer.
  const p1 = makePage();
  p1.ctx.activeHomeState = { items: items3, loading: false, error: "", hasMore: true };
  p1.ctx.filteredHomeItems = items3;
  p1.state.y = 0;
  p1.ctx._feedAnchorEls = new Map();
  p1.ctx._feedAnchor = {
    feedKey: "local_gallery", rowKey: "works:a", arcid: "a", scrollY: 900,
    viewportTop: 220, rowIds: ["works:a", "works:b", "works:c"], capturedAt: 1,
  };
  assert.equal(p1.ctx._restoreFeedAnchor("local_gallery", { consume: true }), true);
  assert.deepEqual(p1.state.scrolls, [900], "the exact captured offset lands");
  assert.equal(p1.ctx._feedAnchor, null, "consumed");
  assert.equal(readFeedScroll("local_gallery"), 900);

  // STALE: a different list and the card is gone -> the claim is dropped.
  const p2 = makePage();
  p2.ctx.activeHomeState = { items: rows("x", "y", "z"), loading: false, error: "", hasMore: true };
  p2.ctx.filteredHomeItems = p2.ctx.activeHomeState.items;
  p2.ctx._feedAnchorEls = new Map();
  p2.ctx._feedAnchor = {
    feedKey: "local_gallery", rowKey: "works:a", arcid: "a", scrollY: 900,
    viewportTop: 220, rowIds: ["works:a", "works:b", "works:c"], capturedAt: 1,
  };
  assert.equal(p2.ctx._restoreFeedAnchor("local_gallery", { consume: true }), false);
  assert.equal(readFeedScroll("local_gallery"), 0, "the stale offset is forgotten");
  assert.equal(p2.ctx._feedRowIdsByKey.local_gallery, undefined, "and its row claim");
  assert.equal(p2.ctx._feedAnchor, null, "and the anchor");

  // PENDING: the rows have not landed -- the anchor stays, the pixel path takes over.
  const p3 = makePage();
  p3.ctx.activeHomeState = { items: [], loading: true };
  p3.ctx._feedAnchorEls = new Map();
  p3.ctx._feedAnchor = {
    feedKey: "local_gallery", rowKey: "works:a", arcid: "a", scrollY: 700,
    viewportTop: null, rowIds: ["works:a"], capturedAt: 1,
  };
  assert.equal(p3.ctx._restoreFeedAnchor("local_gallery", { consume: true }), false);
  assert.ok(p3.ctx._feedAnchor, "pending keeps the anchor for the rows that land");
  assert.equal(readFeedScroll("local_gallery"), 700, "and the offset is frozen");

  // Appended pages (the same rows plus more): the card is still on screen, so
  // the anchor still wins -- this is the "list appended while away" case.
  const p4 = makePage();
  const items5 = rows("a", "b", "c", "d", "e");
  p4.ctx.activeHomeState = { items: items5, loading: false, error: "", hasMore: true };
  p4.ctx.filteredHomeItems = items5;
  p4.state.y = 3500;
  p4.env.window.scrollY = 3500;
  p4.ctx._feedAnchorEls = new Map();
  p4.ctx._rememberFeedAnchorEl(items5[1], fakeCard(p4.state, () => 3700));
  p4.ctx._feedAnchor = {
    feedKey: "local_gallery", rowKey: "works:b", arcid: "b", scrollY: 3200,
    viewportTop: 220, rowIds: ["works:a", "works:b", "works:c"], capturedAt: 1,
  };
  // rect.top at y=3500 is 200 -> desired y = 3500 + 200 - 220 = 3480.
  assert.equal(p4.ctx._restoreFeedAnchor("local_gallery", { consume: true }), true);
  assert.deepEqual(p4.state.scrolls, [3480], "an appended list still anchors to the card");
  assert.equal(p4.ctx._feedAnchor, null);
});

test("ZING-16: an unmounted anchor card is re-derived from the row math", () => {
  const { ctx, state, env } = makePage();
  const items = rows("a", "b", "c", "d", "e", "f", "g", "h");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  // A 2-column grid, 280+24 rows, content origin at 100: item 5 (index 5)
  // sits in row 2 -> rowTop = 100 + floor(5/2) * 304 = 708.
  ctx.feedVirtualColumns = 2;
  ctx.feedVirtualListOffsetTop = 100;
  ctx._feedVirtualRowEstimate = () => ({ rowHeight: 280, rowGap: 24 });

  // Capture with the card MOUNTED: card doc top 758 (= rowTop + 50),
  // viewport top 120 -> scrollY 638. The capture derives the global index
  // and the in-row offset while the DOM is still there.
  state.y = 638;
  env.window.scrollY = 638;
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[5], fakeCard(state, () => 758));
  ctx._captureFeedAnchor(items[5]);
  assert.equal(ctx._feedAnchor.itemIndex, 5, "the anchor carries the GLOBAL index");
  assert.equal(ctx._feedAnchor.inRowOffset, 50, "and the card's offset inside its row");
  assert.equal(ctx._feedAnchor.layoutKey, ctx.feedVirtualLayoutKey, "and the layout signature");
  assert.equal(ctx._feedAnchor.scrollY, 638);

  // The virtual window scrolls the card away: the ref tears down, so the
  // anchor can no longer be measured -- it must survive via the anchor.
  ctx.registerFeedCard(null, items[5]);
  assert.equal(ctx._resolveFeedAnchorEl("works:f"), null, "the card is gone");

  // SAME layout signature: the exact offset carries zero error and wins.
  assert.equal(ctx._restoreFeedAnchor("local_gallery", { consume: true }), true);
  assert.deepEqual(state.scrolls, [638]);
  assert.equal(ctx._feedAnchor, null, "consumed");

  // CHANGED layout signature (a new key AND a moved content origin): the
  // row math re-derives the place from the CURRENT geometry -- row 2 now
  // starts at 200 + 2*304 = 808, so the landing is 808 + 50 - 120 = 738.
  const p2 = makePage();
  const items2 = rows("a", "b", "c", "d", "e", "f", "g", "h");
  p2.ctx.activeHomeState = { items: items2, loading: false, error: "", hasMore: true };
  p2.ctx.filteredHomeItems = items2;
  p2.ctx.feedVirtualColumns = 2;
  p2.ctx.feedVirtualListOffsetTop = 100;
  p2.ctx._feedVirtualRowEstimate = () => ({ rowHeight: 280, rowGap: 24 });
  p2.state.y = 638;
  p2.env.window.scrollY = 638;
  p2.ctx._feedAnchorEls = new Map();
  p2.ctx._rememberFeedAnchorEl(items2[5], fakeCard(p2.state, () => 758));
  p2.ctx._captureFeedAnchor(items2[5]);
  p2.ctx.feedVirtualLayoutKey = "vm-test-moved";
  p2.ctx.feedVirtualListOffsetTop = 200;
  p2.ctx.registerFeedCard(null, items2[5]);
  assert.equal(p2.ctx._restoreFeedAnchor("local_gallery", { consume: true }), true);
  assert.deepEqual(p2.state.scrolls, [738], "the row math follows the new geometry");

  // An anchor without an index (an old payload, or paged mode) keeps the
  // exact-offset fallback untouched.
  const p3 = makePage();
  p3.ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  p3.ctx.filteredHomeItems = items;
  p3.ctx._feedAnchor = {
    feedKey: "local_gallery", rowKey: "works:a", arcid: "a", scrollY: 900,
    viewportTop: 220, rowIds: items.map((r) => ctx._feedRowId(r)), itemIndex: -1,
    inRowOffset: null, layoutKey: null, capturedAt: 1,
  };
  assert.equal(p3.ctx._restoreFeedAnchor("local_gallery", { consume: true }), true);
  assert.deepEqual(p3.state.scrolls, [900], "no index -> the exact captured offset");

  // Paged mode never enters the row math.
  const p4 = makePage();
  p4.ctx.feedPaged = true;
  p4.ctx._feedAnchor = {
    feedKey: "local_gallery", rowKey: "works:a", arcid: "a", scrollY: 900,
    viewportTop: 220, rowIds: [], itemIndex: 5, inRowOffset: 50, layoutKey: "k", capturedAt: 1,
  };
  assert.equal(p4.ctx._feedVirtualAnchorY(p4.ctx._feedAnchor), null, "paged mode has no virtual window");
});

test("the restore window swallows the landing's own scroll noise", () => {
  const { ctx, state, env } = makePage();
  const items = rows("a", "b");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  state.y = 900;
  env.window.scrollY = 900;
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[0], fakeCard(state, () => 1120));
  ctx._captureFeedAnchor(items[0]);
  ctx._restoreFeedAnchor("local_gallery", { consume: true });
  assert.ok(ctx._feedRestoreUntil > Date.now(), "the window is open after the landing");
  state.written.length = 0;
  ctx.onFeedScroll();
  assert.deepEqual(state.written, [], "the landing's scroll events are our own");
  ctx._feedRestoreUntil = 0;
  ctx.onFeedScroll();
  assert.deepEqual(state.written, [["local_gallery", 900]], "normal writing resumes after the window");
});

test("a newer anchor captured mid-restore is not consumed by the older landing", () => {
  const { ctx, state, env } = makePage();
  const items = rows("a", "b", "c");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  state.y = 3200;
  env.window.scrollY = 3200;
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[1], fakeCard(state, () => 3420));
  ctx._captureFeedAnchor(items[1]);
  const queue = makeDeferredQueue();
  queue.install(ctx, env);

  ctx._restoreFeedAnchor("local_gallery", { consume: true });
  // Before the landing runs, the user opens ANOTHER card: a newer anchor.
  ctx._rememberFeedAnchorEl(items[2], fakeCard(state, () => 3420));
  ctx._captureFeedAnchor(items[2]);
  assert.equal(ctx._feedAnchor.rowKey, "works:c");
  queue.flush();

  assert.deepEqual(state.scrolls, [3200], "the older landing still happened");
  assert.equal(ctx._feedAnchor.rowKey, "works:c", "but the newer anchor survives");
});

test("a clamped first landing gets one bounded retry", () => {
  const { ctx, state, env } = makePage({ maxY: 620 });
  const items = rows("a", "b");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  state.y = 3200;
  env.window.scrollY = 3200;
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[0], fakeCard(state, () => 3420));
  ctx._captureFeedAnchor(items[0]);
  assert.equal(ctx._restoreFeedAnchor("local_gallery", { consume: true }), true);
  assert.deepEqual(state.scrolls, [3200], "the restore asked for 3200");
  assert.equal(state.y, 620, "the short document clamped it");

  // The rows paint: the document grows and the clamp signature disappears.
  state.maxY = 100000;
  ctx._scrollPinnedToDocumentEnd = () => true;
  state.timers.forEach((cb) => cb && cb());
  assert.deepEqual(state.scrolls, [3200, 3200], "one retry re-lands at the anchor");
  assert.equal(state.y, 3200);

  // An expired window is not retried, and a user move is not either.
  const p2 = makePage({ maxY: 620 });
  p2.ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  p2.ctx.filteredHomeItems = items;
  p2.state.y = 3200;
  p2.env.window.scrollY = 3200;
  p2.ctx._feedAnchorEls = new Map();
  p2.ctx._rememberFeedAnchorEl(items[0], fakeCard(p2.state, () => 3420));
  p2.ctx._captureFeedAnchor(items[0]);
  p2.ctx._restoreFeedAnchor("local_gallery", { consume: true });
  p2.ctx._feedRestoreUntil = 0;
  p2.state.timers.forEach((cb) => cb && cb());
  assert.deepEqual(p2.state.scrolls, [3200], "an expired window is not retried");

  const p3 = makePage({ maxY: 620 });
  p3.ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  p3.ctx.filteredHomeItems = items;
  p3.state.y = 3200;
  p3.env.window.scrollY = 3200;
  p3.ctx._feedAnchorEls = new Map();
  p3.ctx._rememberFeedAnchorEl(items[0], fakeCard(p3.state, () => 3420));
  p3.ctx._captureFeedAnchor(items[0]);
  p3.ctx._restoreFeedAnchor("local_gallery", { consume: true });
  p3.ctx._scrollPinnedToDocumentEnd = () => false;
  p3.state.timers.forEach((cb) => cb && cb());
  assert.deepEqual(p3.state.scrolls, [3200], "a user move is not retried");
});

test("ZING-16: a settle-sized drift gets one correction, a user move does not", () => {
  const { ctx, state, env } = makePage();
  const items = rows("a", "b");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  state.y = 3200;
  env.window.scrollY = 3200;
  ctx._feedAnchorEls = new Map();
  const doc = { top: 3420 };
  ctx._rememberFeedAnchorEl(items[0], fakeCard(state, () => doc.top));
  ctx._captureFeedAnchor(items[0]);
  assert.equal(ctx._restoreFeedAnchor("local_gallery", { consume: true }), true);
  assert.deepEqual(state.scrolls, [3200], "the viewport landing happened");

  // The virtual window's fresh rows paint to their real height after the
  // landing: the card sits 71px below its captured point -- a settle drift.
  // The retry timers the landing scheduled (clamp + settle) both run here.
  doc.top = 3491;
  state.timers.forEach((cb) => cb && cb());
  assert.deepEqual(state.scrolls, [3200, 3271], "3200 + (3491 - 3200) - 220 = 3271: one correction re-lands the card");

  // A genuine user move (a drift beyond the settle band) is left alone.
  const p2 = makePage();
  const items2 = rows("a", "b");
  p2.ctx.activeHomeState = { items: items2, loading: false, error: "", hasMore: true };
  p2.ctx.filteredHomeItems = items2;
  p2.state.y = 3200;
  p2.env.window.scrollY = 3200;
  p2.ctx._feedAnchorEls = new Map();
  const doc2 = { top: 3720 }; // a 300px drift: the user moved, not the layout
  p2.ctx._rememberFeedAnchorEl(items2[0], fakeCard(p2.state, () => doc2.top));
  p2.ctx._captureFeedAnchor(items2[0]);
  p2.state.scrolls.length = 0;
  p2.state.timers.length = 0;
  p2.ctx._scheduleFeedAnchorRetry(
    { feedKey: "local_gallery", rowKey: "works:a", arcid: "a", scrollY: 3200, viewportTop: 220, rowIds: ["works:a", "works:b"], itemIndex: 0, inRowOffset: 0, capturedAt: 1 },
    "local_gallery", 3200, true,
  );
  p2.state.timers.forEach((cb) => cb && cb());
  assert.deepEqual(p2.state.scrolls, [], "a large drift is not corrected");

  // An unmeasurable card is not corrected either.
  const p3 = makePage();
  p3.ctx._feedAnchorEls = new Map();
  p3.state.scrolls.length = 0;
  p3.ctx._scheduleFeedAnchorRetry(
    { feedKey: "local_gallery", rowKey: "works:gone", arcid: "gone", scrollY: 900, viewportTop: 220, rowIds: [], itemIndex: -1, inRowOffset: null, capturedAt: 1 },
    "local_gallery", 900, true,
  );
  p3.state.timers.forEach((cb) => cb && cb());
  assert.deepEqual(p3.state.scrolls, []);
});

test("ZING-16: the settle correction yields to user input inside the window", () => {
  const setup = () => {
    const page = makePage();
    const items = rows("a", "b");
    page.ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
    page.ctx.filteredHomeItems = items;
    page.state.y = 3200;
    page.env.window.scrollY = 3200;
    page.ctx._feedAnchorEls = new Map();
    const doc = { top: 3420 };
    page.ctx._rememberFeedAnchorEl(items[0], fakeCard(page.state, () => doc.top));
    page.ctx._captureFeedAnchor(items[0]);
    assert.equal(page.ctx._restoreFeedAnchor("local_gallery", { consume: true }), true);
    assert.deepEqual(page.state.scrolls, [3200], "the viewport landing happened");
    return { ...page, doc };
  };

  // The layout settles (the card drifts 71px low) -- but the user's finger
  // takes over first: a touchstart inside the restore window cancels the
  // correction, so the user's position is never rolled back.
  const { ctx, state, env, doc } = setup();
  doc.top = 3491;
  state.y = 3250; // the user scrolled 50px off the landing
  env.window.scrollY = 3250;
  const touchListeners = state.listeners.filter(([evt]) => evt === "touchstart").map(([, fn]) => fn);
  assert.ok(touchListeners.length >= 1, "the retry scheduled its user-input cancel");
  for (const fn of touchListeners) fn({ type: "touchstart" });
  state.timers.forEach((cb) => cb && cb());
  assert.equal(state.y, 3250, "the user position stays put");
  assert.deepEqual(state.scrolls, [3200], "no rollback scroll");
  assert.equal(readFeedScroll("local_gallery"), 3200, "and the memory is not rewritten");

  // Without user input, the same drift is still corrected.
  const p2 = setup();
  p2.doc.top = 3491;
  p2.state.timers.forEach((cb) => cb && cb());
  assert.deepEqual(p2.state.scrolls, [3200, 3271], "3200 + (3491 - 3200) - 220 = 3271");

  // Wheel / pointer / key input cancels too.
  const p3 = setup();
  p3.doc.top = 3491;
  for (const evt of ["wheel", "pointerdown", "keydown"]) {
    for (const [, fn] of p3.state.listeners.filter(([e]) => e === evt)) fn({ type: evt });
  }
  p3.state.timers.forEach((cb) => cb && cb());
  assert.deepEqual(p3.state.scrolls, [3200], "any user input cancels the correction");
});

test("ZING-16: the settle window leaves no listeners and no stale timers", () => {
  // The AB arbitration's residual blocker: the cancel listeners registered
  // with `capture: true` must be removed with the MATCHING flag -- a bare
  // removeEventListener never matches them, and every anchor restore would
  // leak four closures holding the component. The fake window above now
  // matches on the (type, callback, capture) triple, so these assertions
  // hold exactly what real Blink does.
  const landing = () => {
    const page = makePage();
    const items = rows("a", "b");
    page.ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
    page.ctx.filteredHomeItems = items;
    page.state.y = 3200;
    page.env.window.scrollY = 3200;
    page.ctx._feedAnchorEls = new Map();
    const doc = { top: 3420 };
    page.ctx._rememberFeedAnchorEl(items[0], fakeCard(page.state, () => doc.top));
    page.ctx._captureFeedAnchor(items[0]);
    assert.equal(page.ctx._restoreFeedAnchor("local_gallery", { consume: true }), true);
    return { ...page, doc };
  };

  // (1) The 300ms settle expiry removes all four capture listeners; a wheel
  // dispatched afterwards finds nobody to call, so the flag stays false.
  const p1 = landing();
  assert.equal(p1.state.listeners.length, 4, "the retry registered its four listeners");
  assert.ok(p1.state.listeners.every(([, , capture]) => capture === true),
    "all four are capture listeners -- the removal must match the flag");
  p1.state.timers.forEach((cb) => cb && cb());
  assert.equal(p1.state.listeners.length, 0, "no listener survives the settle window");
  p1.ctx._feedAnchorSettleCancelled = false;
  for (const [, fn] of p1.state.listeners) fn({ type: "wheel" });
  assert.equal(p1.ctx._feedAnchorSettleCancelled, false, "a later wheel has nobody to flip it");

  // (2) A user input inside the window removes the four listeners at once
  // and cancels the settle timer -- a pending drift is never corrected.
  const p2 = landing();
  p2.doc.top = 3491; // a settle drift that WOULD be corrected without input
  for (const [, fn] of [...p2.state.listeners]) fn({ type: "touchstart" });
  assert.equal(p2.state.listeners.length, 0, "the cancel unbinds all four immediately");
  assert.equal(p2.ctx._feedAnchorSettleCancelled, true);
  p2.state.scrolls.length = 0;
  p2.state.timers.forEach((cb) => cb && cb());
  assert.deepEqual(p2.state.scrolls, [], "the cancelled settle timer never runs");

  // (3) Two schedules in a row keep exactly four active listeners: the new
  // window replaces the old one, and the old timers are dead.
  const p3 = landing();
  const anchor2 = {
    feedKey: "local_gallery", rowKey: "works:a", arcid: "a", scrollY: 3200,
    viewportTop: 220, rowIds: ["works:a", "works:b"], itemIndex: 0,
    inRowOffset: 0, layoutKey: null, capturedAt: 1,
  };
  p3.ctx._scheduleFeedAnchorRetry(anchor2, "local_gallery", 3200, true);
  assert.equal(p3.state.listeners.length, 4, "a re-schedule replaces, it does not stack");
  assert.equal(p3.state.timers.filter(Boolean).length, 2, "only the new window's timers survive");
  p3.state.timers.forEach((cb) => cb && cb());
  assert.equal(p3.state.listeners.length, 0, "the new window tears down too");

  // (4) deactivated()/beforeUnmount() inside the window: timers cleared and
  // all four listeners removed -- KeepAlive exits and unmounts leak nothing.
  const p4 = landing();
  p4.ctx.deactivated.call(p4.ctx);
  assert.equal(p4.state.listeners.length, 0, "deactivated clears the listeners");
  assert.equal(p4.state.timers.filter(Boolean).length, 0, "deactivated clears the timers");
  const p5 = landing();
  p5.ctx._clearFeedAnchorRetry.call(p5.ctx);
  assert.equal(p5.state.listeners.length, 0);
  assert.equal(p5.state.timers.filter(Boolean).length, 0);
  p5.state.scrolls.length = 0;
  p5.state.timers.forEach((cb) => cb && cb());
  assert.deepEqual(p5.state.scrolls, [], "a cleared window never fires");
});

// --- 3. the close paths: watcher, early exit, deep link -----------------------

test("the preview-close watcher only restores on the live dashboard", () => {
  const { ctx, watchers } = makePage();
  const calls = [];
  ctx._restoreFeedAnchor = (...args) => { calls.push(args); return false; };
  ctx.showMobilePreview = true;

  // A live dashboard close: restore + consume.
  watchers.showMobilePreview.call(ctx, false);
  assert.equal(json(calls), json([["local_gallery", { consume: true }]]));

  // A deactivated page (the route change to the reader) must not consume.
  calls.length = 0;
  ctx._pageActive = false;
  watchers.showMobilePreview.call(ctx, false);
  assert.equal(calls.length, 0, "deactivated: the page is coming back");

  // A route away from the dashboard must not consume.
  ctx._pageActive = true;
  ctx.$route = { name: "reader", query: {} };
  watchers.showMobilePreview.call(ctx, false);
  assert.equal(calls.length, 0, "the reader route keeps the anchor");

  // Opening never restores.
  ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  calls.length = 0;
  watchers.showMobilePreview.call(ctx, true);
  assert.equal(calls.length, 0);
});

test("closing the preview consumes the anchor -- with or without a URL to fix", () => {
  const { ctx, state, env, watchers } = makePage();
  const items = rows("a", "b");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  state.y = 900;
  env.window.scrollY = 900;
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[0], fakeCard(state, () => 1120));
  ctx._captureFeedAnchor(items[0]);

  // With a pv: the close tears the pane down and fixes the URL; the watcher
  // (simulated below) consumes the anchor afterwards.
  ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  ctx.closeMobilePreview();
  assert.equal(state.routerCalls.at(-1)[0], "replace", "the URL is fixed");
  assert.ok(ctx._feedAnchor, "the watcher will consume it");
  watchers.showMobilePreview.call(ctx, false);
  assert.equal(ctx._feedAnchor, null, "the close consumed it");

  // Without a pv: the early exit consumes the standing anchor directly.
  const p2 = makePage();
  const items2 = rows("a", "b");
  p2.ctx.activeHomeState = { items: items2, loading: false, error: "", hasMore: true };
  p2.ctx.filteredHomeItems = items2;
  p2.state.y = 900;
  p2.env.window.scrollY = 900;
  p2.ctx._feedAnchorEls = new Map();
  p2.ctx._rememberFeedAnchorEl(items2[0], fakeCard(p2.state, () => 1120));
  p2.ctx._captureFeedAnchor(items2[0]);
  p2.ctx.$route = { name: "dashboard", query: {} };
  p2.ctx.closeMobilePreview();
  assert.equal(p2.ctx._feedAnchor, null, "no URL to fix: consumed right here");
  assert.deepEqual(p2.state.scrolls, [900], "and the position came back");

  // No anchor standing: the close is a no-op for the feed.
  const p3 = makePage();
  p3.ctx.$route = { name: "dashboard", query: {} };
  p3.ctx.closeMobilePreview();
  assert.equal(p3.state.scrolls.length, 0);
});

test("a deep-linked preview captures a best-effort anchor", () => {
  const { ctx, state, env } = makePage();
  const items = rows("a");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  state.y = 1500;
  env.window.scrollY = 1500;
  const doc = { top: 1720 };
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[0], fakeCard(state, () => doc.top));

  ctx.syncMobilePreviewFromRoute();
  assert.ok(ctx._feedAnchor, "the deep link captures an anchor");
  assert.equal(ctx._feedAnchor.rowKey, "works:a");
  assert.equal(ctx._feedAnchor.scrollY, 1500);
  assert.equal(ctx._feedAnchor.viewportTop, 220);
  assert.equal(readFeedScroll("local_gallery"), 1500);
  // ZING-17 (review, non-blocking #4): the deep-link capture is a
  // preview-flow anchor -- the close lands through the virtual O(1) branch.
  assert.equal(ctx._feedAnchor.previewFlow, true);
  assert.ok(ctx._feedAnchor.previewLayoutKey != null, "and carries the preview geometry");

  // A second sync must not re-capture over the standing anchor.
  state.y = 2000;
  env.window.scrollY = 2000;
  ctx.syncMobilePreviewFromRoute();
  assert.equal(ctx._feedAnchor.scrollY, 1500, "the standing anchor is kept");

  // Off-dashboard routes do not capture.
  const p2 = makePage();
  p2.ctx.$route = { name: "reader", query: { pv: "works:a" } };
  p2.ctx.filteredHomeItems = items;
  p2.ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  p2.ctx.syncMobilePreviewFromRoute();
  assert.equal(p2.ctx._feedAnchor, null, "the reader route does not capture");
});

// --- 4. the reader origin ------------------------------------------------------

test("startReader writes the pre-detour anchor into the origin payload", () => {
  const { ctx, state, env } = makePage();
  const items = rows("a", "b");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  state.y = 3200;
  env.window.scrollY = 3200;
  const doc = { top: 3420 };
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[0], fakeCard(state, () => doc.top));
  ctx._captureFeedAnchor(items[0]);

  // The preview pane re-lays the feed: the live scroll is no longer the place.
  doc.top = 3800;
  state.y = 3600;
  env.window.scrollY = 3600;
  ctx.$route = { name: "dashboard", query: { pv: "works:a", detail: "1" } };
  ctx.startReader(items[0], 1);

  const payload = JSON.parse(state.storage.get("zgl_reader_origin"));
  assert.equal(payload.anchor.scrollY, 3200, "the pre-detour offset, not the relaid-out 3600");
  assert.equal(payload.scrollY, 3200);
  assert.equal(payload.anchor.rowKey, "works:a");
  assert.equal(payload.anchor.arcid, "a");
  assert.equal(payload.anchor.viewportTop, 220);
  assert.deepEqual(payload.anchor.rowIds, ["works:a", "works:b"]);
  assert.equal(payload.pv, "works:a");
  assert.equal(payload.tab, "local_gallery");
  assert.equal(state.queueCalls.length, 1, "the end-screen queue handover is untouched");
  assert.equal(json(state.routerCalls.at(-1)), json([
    "push",
    { name: "reader", params: { arcid: "a" }, query: { page: "1", origin: "dashboard" } },
  ]));

  // A direct list launch (no preview first): startReader captures itself.
  const p2 = makePage();
  const items2 = rows("a");
  p2.ctx.activeHomeState = { items: items2, loading: false, error: "", hasMore: true };
  p2.ctx.filteredHomeItems = items2;
  p2.state.y = 1500;
  p2.env.window.scrollY = 1500;
  p2.ctx._feedAnchorEls = new Map();
  p2.ctx._rememberFeedAnchorEl(items2[0], fakeCard(p2.state, () => 1720));
  p2.ctx.startReader(items2[0], 3);
  const payload2 = JSON.parse(p2.state.storage.get("zgl_reader_origin"));
  assert.equal(payload2.anchor.scrollY, 1500);
  assert.equal(payload2.anchor.rowKey, "works:a");
  assert.equal(json(p2.state.routerCalls.at(-1)[1].query), json({ page: "3", origin: "dashboard" }));

  // An anchor belonging to another feed is re-captured for the current one.
  const p3 = makePage();
  p3.ctx.filteredHomeItems = items;
  p3.ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  p3.ctx._feedAnchor = { feedKey: "local_history", rowKey: "works:z", arcid: "z", scrollY: 10, viewportTop: null, rowIds: [], capturedAt: 1 };
  p3.ctx.startReader(items[0], 1);
  const payload3 = JSON.parse(p3.state.storage.get("zgl_reader_origin"));
  assert.equal(payload3.anchor.feedKey, "local_gallery", "the anchor follows the current feed");
});

test("activated folds the reader origin in and restores behind an open preview", () => {
  const { ctx, state, env, methods, watchers } = makePage();
  const items = rows("a");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  ctx.showMobilePreview = true;
  ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  ctx._feedCoverWindow = { resume() {}, pause() {}, dispose() {} };
  state.y = 0;
  env.window.scrollY = 0;
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[0], fakeCard(state, () => 3420));
  state.storage.set("zgl_reader_origin", json({
    tab: "local_gallery",
    viewMode: "wide",
    scrollY: 3200,
    anchor: { feedKey: "local_gallery", rowKey: "works:a", arcid: "a", scrollY: 3200, viewportTop: 220, rowIds: ["works:a"] },
    tagExploreOpen: false,
    tagExploreSeedTag: "",
    pv: "works:a",
    at: 123,
  }));

  methods.activated.call(ctx);

  assert.equal(state.storage.has("zgl_reader_origin"), false, "the origin is consumed once");
  assert.ok(ctx._feedAnchor, "the payload anchor is installed");
  assert.equal(ctx._feedAnchor.rowKey, "works:a");
  // The restore runs behind the still-open pane: y 0 + (3420 - 0) - 220 = 3200.
  assert.deepEqual(state.scrolls, [3200]);
  assert.ok(ctx._feedAnchor, "the preview is open: the anchor waits for the close");
  assert.equal(state.refreshCalls.length, 0, "no whole-table refresh on return");
  assert.equal(state.intervals.length, 1, "the refresh timer restarts");

  // Closing the pane consumes the anchor at the restored place.
  watchers.showMobilePreview.call(ctx, false);
  assert.equal(ctx._feedAnchor, null, "the close consumes it");
  assert.deepEqual(state.scrolls, [3200, 3200], "the card is already where it should be");

  // A pending rebuild still wins over everything.
  const p2 = makePage();
  p2.ctx._feedPendingTop = true;
  p2.ctx._feedCoverWindow = { resume() {}, pause() {}, dispose() {} };
  methods.activated.call(p2.ctx);
  assert.equal(p2.ctx._feedPendingTop, false);
  assert.deepEqual(p2.state.scrolls, [0], "the rebuilt feed starts at the top");
  assert.equal(state.refreshCalls.length, 0);
});

test("mounted restores an origin anchor on a fresh mount and keeps it for a re-opened preview", () => {
  const { ctx, state, env, methods } = makePage();
  const items = rows("a");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  ctx._feedCoverWindow = null;
  const doc = { top: 3420 };
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[0], fakeCard(state, () => doc.top));

  const payload = {
    tab: "local_gallery",
    viewMode: "wide",
    scrollY: 3200,
    anchor: { feedKey: "local_gallery", rowKey: "works:a", arcid: "a", scrollY: 3200, viewportTop: 220, rowIds: ["works:a"] },
    tagExploreOpen: false,
    tagExploreSeedTag: "",
    pv: "works:a",
    at: 1,
  };

  // (a) The origin re-opens the preview: the anchor is kept for its close.
  const qa = makeDeferredQueue();
  qa.install(ctx, env);
  state.storage.set("zgl_reader_origin", json(payload));
  state.y = 0;
  env.window.scrollY = 0;
  methods.mounted.call(ctx);
  assert.equal(state.intervals.length, 1, "mounted starts the refresh timer");
  qa.flush();
  assert.ok(state.routerCalls.some(([kind, to]) => kind === "replace" && to?.query?.pv === "works:a"), "the preview is re-opened");
  assert.deepEqual(state.scrolls, [3200], "the restore ran behind the re-opened preview");
  assert.ok(ctx._feedAnchor, "the anchor waits for the preview close");

  // (b) The origin carries no pv: a clean dashboard consumes it immediately.
  const pb = makePage();
  pb.ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  pb.ctx.filteredHomeItems = items;
  pb.ctx._feedAnchorEls = new Map();
  pb.ctx._rememberFeedAnchorEl(items[0], fakeCard(pb.state, () => 3420));
  const qb = makeDeferredQueue();
  qb.install(pb.ctx, pb.env);
  pb.state.storage.set("zgl_reader_origin", json({ ...payload, pv: "" }));
  methods.mounted.call(pb.ctx);
  qb.flush();
  assert.equal(pb.state.routerCalls.length, 0, "no preview to re-open");
  assert.deepEqual(pb.state.scrolls, [3200], "the origin anchor lands on the fresh mount");
  assert.equal(pb.ctx._feedAnchor, null, "and is consumed -- nothing waits for a close");

  // (c) A legacy payload (scrollY only, no anchor): the pixel memory carries it.
  const pc = makePage();
  pc.ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  pc.ctx.filteredHomeItems = items;
  const qc = makeDeferredQueue();
  qc.install(pc.ctx, pc.env);
  pc.state.storage.set("zgl_reader_origin", json({ tab: "local_gallery", viewMode: "wide", scrollY: 900, pv: "", at: 1 }));
  methods.mounted.call(pc.ctx);
  qc.flush();
  assert.equal(pc.ctx._feedAnchor, null, "a legacy payload installs no anchor");
  assert.equal(readFeedScroll("local_gallery"), 900, "the offset went into the feed memory");
  assert.deepEqual(pc.state.scrolls, [900], "and the existing restore path landed it");

  // (d) A deep link already carrying `pv`: the preview is open on arrival, so
  // the anchor waits for its close instead of being consumed behind it.
  const pd = makePage();
  pd.ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  pd.ctx.filteredHomeItems = items;
  pd.ctx.showMobilePreview = true;
  pd.ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  pd.ctx._feedAnchorEls = new Map();
  pd.ctx._rememberFeedAnchorEl(items[0], fakeCard(pd.state, () => 3420));
  const qd = makeDeferredQueue();
  qd.install(pd.ctx, pd.env);
  pd.state.storage.set("zgl_reader_origin", json(payload));
  methods.mounted.call(pd.ctx);
  qd.flush();
  assert.equal(pd.state.routerCalls.length, 0, "the route already carries the pv");
  assert.deepEqual(pd.state.scrolls, [3200], "the restore ran behind the open preview");
  assert.ok(pd.ctx._feedAnchor, "the anchor waits for the preview close");
});

// --- 5. the memory-killers drop the anchor with everything else ---------------

test("a mode switch and a search submission retire the anchor of their feed", () => {
  const { ctx, state, watchers } = makePage();
  const items = rows("a", "b");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  ctx.$route = { name: "dashboard", query: {} };

  // The presentation switch replaces the whole row set: the anchor goes too.
  ctx._feedAnchor = { feedKey: "local_gallery", rowKey: "works:a", arcid: "a", scrollY: 900, viewportTop: 220, rowIds: ["works:a", "works:b"], capturedAt: 1 };
  writeFeedScroll("local_gallery", 900);
  watchers.feedPaged.call(ctx);
  assert.equal(ctx._feedAnchor, null, "the mode switch drops the anchor");
  assert.equal(readFeedScroll("local_gallery"), 0, "and the offsets with it");

  // A search replaces the result set: the same feed's anchor dies, another
  // feed's anchor (its rows untouched) survives.
  ctx._feedAnchor = { feedKey: "local_gallery", rowKey: "works:a", arcid: "a", scrollY: 900, viewportTop: 220, rowIds: ["works:a"], capturedAt: 1 };
  ctx.onHomeSearchSubmit();
  assert.equal(ctx._feedAnchor, null, "the search retires the same feed's anchor");
  ctx._feedAnchor = { feedKey: "local_history", rowKey: "works:z", arcid: "z", scrollY: 10, viewportTop: null, rowIds: [], capturedAt: 1 };
  ctx.onHomeSearchSubmit();
  assert.equal(ctx._feedAnchor.feedKey, "local_history", "another feed's anchor is kept");

  // Entering or leaving a folder is a different feed: the anchor follows suit.
  ctx._feedAnchor = { feedKey: "local_gallery", rowKey: "works:a", arcid: "a", scrollY: 10, viewportTop: null, rowIds: [], capturedAt: 1 };
  ctx.isLocalFolderMode = () => true;
  ctx.localFolderPath = "/a/b";
  watchers.localGalleryMode.call(ctx, "folder");
  assert.equal(ctx._feedAnchor, null, "the folder feed drops the flat-mode anchor");
  ctx._feedAnchor = { feedKey: "local_gallery|folder:a/b", rowKey: "works:a", arcid: "a", scrollY: 10, viewportTop: null, rowIds: [], capturedAt: 1 };
  watchers.localGalleryMode.call(ctx, "folder");
  assert.ok(ctx._feedAnchor, "the same feed's anchor survives its own mode watcher");
});

// --- 6. source contracts -------------------------------------------------------

test("the lifecycle hooks wire the timer, the origin and the anchor together", () => {
  const between = (from, to) => SRC.slice(SRC.indexOf(from), SRC.indexOf(to));
  const activated = between("activated() {", "deactivated() {");
  const deactivated = between("deactivated() {", "beforeUnmount() {");
  const beforeUnmount = between("beforeUnmount() {", "watch: {");
  const mounted = between("mounted() {", "activated() {");

  assert.match(activated, /this\._pageActive = true;/);
  assert.match(activated, /this\._startAutoRefreshTimer\(\);/, "returning restarts the refresh");
  assert.match(activated, /this\.applyReaderOriginRestore\(\{ reopenPreview: false \}\);/, "the origin folds in without re-opening the preview");
  assert.match(activated, /if \(this\._feedPendingTop\)/);
  assert.match(activated, /this\._restoreFeedAnchor\(this\.homeTab, \{ consume: !this\.showMobilePreview \}\)/, "an open preview keeps the anchor");
  assert.match(activated, /this\._restoreFeedScroll\(this\.homeTab\);/, "the pixel memory is the fallback");
  assert.doesNotMatch(activated, /refreshCurrentHomeFeed/, "returning never resets the feed");
  assert.doesNotMatch(activated, /loadHomeFeed\(true\)/, "nor reloads it wholesale");

  assert.match(deactivated, /this\._pageActive = false;/);
  assert.match(deactivated, /this\._stopAutoRefreshTimer\(\);/, "the feed off screen stops the refresh");
  assert.match(deactivated, /this\._saveFeedScroll\(\);/);
  assert.match(deactivated, /this\.closeLongPressPicker\(true\);/);

  assert.match(beforeUnmount, /this\._stopAutoRefreshTimer\(\);/);
  assert.doesNotMatch(beforeUnmount, /clearInterval\(/, "the stop helper owns the teardown");

  assert.match(mounted, /const originReopenedPreview = this\.applyReaderOriginRestore\(\);/);
  assert.match(mounted, /this\._startAutoRefreshTimer\(\);/);
  assert.doesNotMatch(mounted, /setInterval/, "the inline timer is gone; the helper owns it");
  assert.match(mounted, /this\._restoreFeedAnchor\(this\.homeTab, \{ consume: !originReopenedPreview && !this\.showMobilePreview \}\)/);
});

test("the preview-close paths all funnel through the anchor restore", () => {
  const between = (from, to) => SRC.slice(SRC.indexOf(from), SRC.indexOf(to));
  // The watcher slice: `previewDrawerSide() {` also exists as a computed
  // above the watch block, so the end marker has to be searched from the
  // watcher's own position.
  const watcherStart = SRC.indexOf("showMobilePreview(next) {");
  const watcher = SRC.slice(watcherStart, SRC.indexOf("effectiveHandedness() {", watcherStart));
  assert.match(watcher, /this\._pageActive && String\(this\.\$route\?\.name \|\| ""\) === "dashboard"/, "only the live dashboard consumes");
  assert.match(watcher, /this\._restoreFeedAnchor\(this\.homeTab, \{ consume: true \}\);/);

  const close = between("closeMobilePreview() {", "openHomeItem(item) {");
  assert.match(close, /this\._feedAnchorForCurrentFeed\(\)/, "the early exit checks a standing anchor");
  assert.match(close, /this\._restoreFeedAnchor\(this\.homeTab, \{ consume: true \}\);/, "and consumes it there");
  // ZING-19: both close paths funnel through `_teardownPreviewRoute` -- the
  // entry this page pushed pops with a bounded `back` (fallback timer kept
  // short and sequence-guarded), every other entry is rewritten. The old
  // 320ms close timer stays gone: the watcher/landing still owns the timing.
  assert.match(close, /this\._teardownPreviewRoute\(\);/, "the close funnels through the shared teardown");
  assert.match(close, /PREVIEW_BACK_FALLBACK_MS/, "the back fallback is bounded");
  assert.match(close, /_previewCloseSeq/, "closes are sequenced");

  // The reader origin is built from the locked anchor, never the live scroll.
  assert.match(SRC, /scrollY: anchor\?\.scrollY \?\? this\._currentScrollY\(\),/);
  assert.doesNotMatch(SRC, /scrollY: Number\(window\.scrollY \|\| 0\),/, "the relaid-out window scroll is not the place");

  // The anchor helpers live with the feed-scroll helpers, outside the
  // closeMobilePreview..openHomeItem slice the interactions tests pin down.
  const anchorAt = SRC.indexOf("_restoreFeedAnchor(tabKey, opts = {}) {");
  const pagingAt = SRC.indexOf("// --- paging ---");
  const closeAt = SRC.indexOf("closeMobilePreview() {");
  assert.ok(anchorAt > 0 && anchorAt < pagingAt && pagingAt < closeAt, "the restore helper is placed with the feed-scroll block");
});
// --- 7. ZING-17: the preview open/close virtual landings ---------------------

/**
 * The duo 4->2 preview scenario as the VM sees it: the base layout is a
 * 4-column grid at scrollY 320 (content origin 100, 280+24 rows), the
 * clicked card is item 5 -- 20px into row 1 (rowTop 404, doc top 424,
 * viewportTop 104). `duoPreviewOpen` flips the computed layout to the
 * 2-column preview signature; the recorded `virtualSync` / `nearKeys`
 * arrays capture what the landings sync, scroll and release.
 */
function duoPreviewSetup() {
  const page = makePage();
  const { ctx, state, env } = page;
  const items = rows("a", "b", "c", "d", "e", "f", "g", "h");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  ctx.feedVirtualColumns = 4;
  ctx.feedVirtualLayoutKey = "wide|4|duo|w17";
  ctx.feedVirtualListOffsetTop = 100;
  ctx.feedVirtualViewportHeight = 756;
  state.virtualSync = [];
  state.nearKeys = [];
  ctx._syncFeedVirtualScroll = (y) => { state.virtualSync.push(y); ctx.feedVirtualScrollY = y; };
  ctx._feedCoverWindow = { markNearKeys: (keys) => { state.nearKeys.push(...keys); } };
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[5], fakeCard(state, () => 424));
  state.y = 320;
  env.window.scrollY = 320;
  return { ...page, items };
}

/** Flip the computed layout to the open duo preview (2 columns). */
function duoPreviewOpen(ctx) {
  ctx.showMobilePreview = true;
  ctx.feedVirtualColumns = 2;
  ctx.feedVirtualLayoutKey = "wide|2|duo-pv|w8";
}

test("ZING-17: opening the pane lands the clicked card in the preview layout", () => {
  const { ctx, state, env, items, watchers } = duoPreviewSetup();
  ctx.openDetailCard(items[5]);

  const anchor = ctx._feedAnchor;
  assert.equal(anchor.rowKey, "works:f");
  assert.equal(anchor.previewFlow, true, "the preview capture is flagged");
  assert.equal(anchor.itemIndex, 5);
  assert.equal(anchor.inRowOffset, 20, "rowTop_4col(5) = 404, doc top 424");
  assert.equal(anchor.viewportTop, 104);

  duoPreviewOpen(ctx);
  // The window the template would mount at the target (2-column rows 1..3).
  ctx.feedVirtualCards = items.slice(4, 8).map((item, i) => ({ item, itemIndex: 4 + i }));
  watchers.showMobilePreview.call(ctx, true);

  // rowTop_2col(5) = 100 + 2*304 = 708; target = 708 + 20 - 104 = 624.
  assert.ok(state.virtualSync.includes(624), "the window syncs to the preview target");
  assert.ok(state.scrolls.includes(624), "the scrollTo lands on the target");
  assert.equal(ctx._feedAnchor.previewLayoutKey, "wide|2|duo-pv|w8");
  assert.equal(ctx._feedAnchor.previewLandingY, 624);
  assert.equal(ctx.feedVirtualScrollY, 624);
  assert.ok(state.nearKeys.includes("works:f"), "the clicked card's cover releases");
  // No retry window: no capture listeners, bounded scrolls.
  assert.equal(state.listeners.length, 0, "no clamp/settle listeners");
  assert.ok(state.scrolls.length <= 2, `at most two scrolls, got ${state.scrolls.length}`);
});

test("ZING-17: the open landing corrects ONCE when the measured rows differ", () => {
  const { ctx, state, env, items, watchers } = duoPreviewSetup();
  ctx._feedCoverWindow = { markNearKeys: () => {} };
  ctx.openDetailCard(items[5]);
  duoPreviewOpen(ctx);
  // The first frame lands on the ESTIMATE (304 stride -> 624). The post-paint
  // measurement then writes the preview signature's real geometry (300+12 =
  // 312 stride): the correction must re-land ONCE at 724 + 20 - 104 = 640.
  ctx._measureFeedVirtualRowHeight = () => {
    env.FEED_VIRTUAL_ROW_HEIGHT_CACHE.set(ctx.feedVirtualLayoutKey, { rowHeight: 300, rowGap: 12 });
  };
  watchers.showMobilePreview.call(ctx, true);
  assert.deepEqual(state.scrolls, [624, 640], "the estimate lands, one correction re-lands");
  assert.deepEqual(state.virtualSync, [624, 640]);
  assert.equal(ctx._feedAnchor.previewLandingY, 640, "the landing offset follows the correction");
  assert.equal(state.listeners.length, 0, "still no retry-window listeners");
});

test("ZING-17: closing right after opening returns the clicked card's exact place", () => {
  const { ctx, state, env, items, watchers } = duoPreviewSetup();
  ctx.openDetailCard(items[5]);
  duoPreviewOpen(ctx);
  ctx.feedVirtualCards = items.slice(0, 8).map((item, i) => ({ item, itemIndex: i }));
  watchers.showMobilePreview.call(ctx, true);
  assert.equal(state.y, 624, "the pane-open landing happened");

  // Close WITHOUT browsing: the base signature survived the trip.
  ctx.showMobilePreview = false;
  ctx.feedVirtualColumns = 4;
  ctx.feedVirtualLayoutKey = "wide|4|duo|w17";
  state.scrolls.length = 0;
  watchers.showMobilePreview.call(ctx, false);
  // Not browsed + the exact branch: the captured offset IS the answer.
  assert.deepEqual(state.scrolls, [320], "the exact pre-open offset lands");
  assert.equal(ctx._feedAnchor, null, "consumed");
  assert.equal(readFeedScroll("local_gallery"), 320);
  assert.ok(state.nearKeys.includes("works:f"), "the window's covers release again");
});

test("ZING-17: browsing with the pane open, then closing, lands on the CURRENT card", () => {
  const { ctx, state, env, watchers } = makePage();
  const items = Array.from({ length: 48 }, (_, i) => ({ source: "works", arcid: `r${i}`, id: i }));
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  ctx.feedVirtualColumns = 4;
  ctx.feedVirtualLayoutKey = "wide|4|duo|w17";
  ctx.feedVirtualListOffsetTop = 100;
  ctx.feedVirtualViewportHeight = 756;
  state.virtualSync = [];
  ctx._syncFeedVirtualScroll = (y) => { state.virtualSync.push(y); ctx.feedVirtualScrollY = y; };
  // The FIRST card at the very top: rowTop_4col(0) = 100, doc top 100 at
  // scrollY 0 -> viewportTop 100, inRowOffset 0.
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[0], fakeCard(state, () => 100));
  state.y = 0;
  env.window.scrollY = 0;
  ctx.openDetailCard(items[0]);
  ctx.showMobilePreview = true;
  ctx.feedVirtualColumns = 2;
  ctx.feedVirtualLayoutKey = "wide|2|duo-pv|w8";
  ctx.feedVirtualCards = [];
  watchers.showMobilePreview.call(ctx, true);
  // rowTop_2col(0) = 100 -> the landing offset is 0.
  assert.equal(ctx._feedAnchor.previewLandingY, 0);

  // The user browses deep in the preview layout, then closes -- without
  // clicking another card.
  state.y = 5000;
  env.window.scrollY = 5000;
  ctx.showMobilePreview = false;
  ctx.feedVirtualColumns = 4;
  ctx.feedVirtualLayoutKey = "wide|4|duo|w17";
  state.scrolls.length = 0;
  watchers.showMobilePreview.call(ctx, false);

  // The browse anchor: preview contentTop = 5000 - 100 = 4900 -> row 16 ->
  // itemIndex 32; its viewportTop = rowTop_2col(32) - 5000 = 4964 - 5000 = -36.
  // Base target = rowTop_4col(32) + 0 - (-36) = (100 + 8*304) + 36 = 2568.
  assert.ok(state.scrolls.includes(2568), "the landing follows the CURRENT card");
  assert.ok(!state.scrolls.includes(0), "not the original click's position");
  assert.equal(ctx._feedAnchor, null, "consumed");
  assert.equal(readFeedScroll("local_gallery"), 2568);
});

test("ZING-17: the phone overlay does not reflow -- open marks, close consumes exactly", () => {
  const { ctx, state, env, watchers } = makePage();
  const items = rows("a", "b", "c");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  // The phone: one column, fixed overlay -- the layout signature does NOT
  // move when the pane opens.
  ctx.feedVirtualColumns = 1;
  ctx.feedVirtualLayoutKey = "wide|1|single|w5";
  ctx.feedVirtualListOffsetTop = 100;
  state.virtualSync = [];
  ctx._syncFeedVirtualScroll = (y) => { state.virtualSync.push(y); ctx.feedVirtualScrollY = y; };
  // item 2's row: rowTop_1col(2) = 100 + 2*304 = 708. Doc top 708 at
  // scrollY 500 -> viewportTop 208, inRowOffset 0.
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[2], fakeCard(state, () => 708));
  state.y = 500;
  env.window.scrollY = 500;
  ctx.openDetailCard(items[2]);
  assert.equal(ctx._feedAnchor.previewFlow, true);

  ctx.showMobilePreview = true;
  watchers.showMobilePreview.call(ctx, true);
  // No reflow: nothing syncs, nothing scrolls -- the capture is only marked.
  assert.equal(state.virtualSync.length, 0, "no window sync on a no-reflow open");
  assert.equal(state.scrolls.length, 0, "no scrollTo on a no-reflow open");
  assert.equal(ctx._feedAnchor.previewLandingY, 500, "the live scroll is the landing");
  assert.equal(ctx._feedAnchor.previewLayoutKey, "wide|1|single|w5");

  // Close: the exact offset comes back, no timers, no DOM measurement.
  ctx.showMobilePreview = false;
  watchers.showMobilePreview.call(ctx, false);
  assert.deepEqual(state.scrolls, [500]);
  assert.equal(ctx._feedAnchor, null, "consumed");
  assert.equal(readFeedScroll("local_gallery"), 500);
});

test("ZING-17: switching cards inside the open pane re-captures at the current place", () => {
  const { ctx, state, env, items, watchers } = duoPreviewSetup();
  ctx.openDetailCard(items[5]);
  duoPreviewOpen(ctx);
  watchers.showMobilePreview.call(ctx, true);
  assert.deepEqual(state.scrolls, [624]);

  // (a) A different card while the pane is open: re-captured, stamped with
  // the live geometry -- no reflow, no new landing scroll.
  state.y = 700;
  env.window.scrollY = 700;
  ctx._rememberFeedAnchorEl(items[6], fakeCard(state, () => 924));
  ctx.openDetailCard(items[6]);
  assert.equal(ctx._feedAnchor.rowKey, "works:g");
  assert.equal(ctx._feedAnchor.previewFlow, true);
  assert.equal(ctx._feedAnchor.previewLandingY, 700, "the live scroll is the landing");
  assert.equal(ctx._feedAnchor.previewLayoutKey, "wide|2|duo-pv|w8");
  assert.deepEqual(state.scrolls, [624], "the card switch does not scroll");

  // (b) The SAME card after browsing away: re-captured at the current place
  // instead of forcing the old position back.
  state.y = 900;
  env.window.scrollY = 900;
  ctx.openDetailCard(items[6]);
  assert.equal(ctx._feedAnchor.rowKey, "works:g");
  assert.equal(ctx._feedAnchor.scrollY, 900, "the capture moved with the user");
  assert.equal(ctx._feedAnchor.previewLandingY, 900);
});

test("ZING-17: the reader origin carries the browsed preview place", () => {
  const { ctx, state, env, items, watchers } = duoPreviewSetup();
  ctx.openDetailCard(items[5]);
  duoPreviewOpen(ctx);
  watchers.showMobilePreview.call(ctx, true);
  // The user browses deep, then opens the reader from the pane. The feed has
  // grown (appended pages), so row 16 of the preview grid exists.
  const grown = items.concat(Array.from({ length: 40 }, (_, i) => ({ source: "works", arcid: `x${i}`, id: 8 + i })));
  ctx.filteredHomeItems = grown;
  ctx.activeHomeState = { items: grown, loading: false, error: "", hasMore: true };
  state.y = 5000;
  env.window.scrollY = 5000;
  ctx.startReader(items[5], 1);
  const payload = JSON.parse(state.storage.get("zgl_reader_origin"));
  assert.equal(payload.anchor.previewFlow, true);
  assert.equal(payload.anchor.itemIndex, 32, "the viewport-top card's index, not the clicked one");
  assert.equal(payload.anchor.previewLandingY, 624);
  assert.equal(payload.anchor.previewColumns, 2);
  assert.equal(payload.anchor.previewLayoutKey, "wide|2|duo-pv|w8");
});

test("ZING-17: the watcher and the close path keep their source contracts", () => {
  const watcherStart = SRC.indexOf("showMobilePreview(next) {");
  const watcher = SRC.slice(watcherStart, SRC.indexOf("effectiveHandedness() {", watcherStart));
  assert.match(watcher, /this\._landPreviewOpenAnchor\(\);/, "the open branch lands the anchor");
  assert.match(watcher, /this\._restoreFeedAnchor\(this\.homeTab, \{ consume: true \}\);/, "the close branch still restores");
  // The preview landing helpers sit with the anchor block, before paging.
  const landingAt = SRC.indexOf("_restorePreviewVirtualAnchor(key, anchor, consume) {");
  const pagingAt = SRC.indexOf("// --- paging ---");
  assert.ok(landingAt > 0 && landingAt < pagingAt, "the close landing is placed with the anchor helpers");
  // The close landing funnels through _restoreFeedAnchor's previewFlow branch.
  const restore = SRC.slice(
    SRC.indexOf("_restoreFeedAnchor(tabKey, opts = {}) {"),
    SRC.indexOf("_forgetFeedAnchor(key) {"),
  );
  assert.match(restore, /anchor\.previewFlow === true/, "the virtual branch gates on previewFlow");
  assert.match(restore, /this\._restorePreviewVirtualAnchor\(key, anchor, consume\)/);
});

test("ZING-17 review #2: the reader origin round-trip keeps the browsed place", () => {
  const { ctx, state, env, methods, watchers } = makePage();
  const items = Array.from({ length: 48 }, (_, i) => ({ source: "works", arcid: `r${i}`, id: i }));
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  ctx.feedVirtualColumns = 4;
  ctx.feedVirtualLayoutKey = "wide|4|duo|w17";
  ctx.feedVirtualListOffsetTop = 100;
  ctx.feedVirtualViewportHeight = 756;
  state.virtualSync = [];
  ctx._syncFeedVirtualScroll = (y) => { state.virtualSync.push(y); ctx.feedVirtualScrollY = y; };
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[0], fakeCard(state, () => 100));
  state.y = 0;
  env.window.scrollY = 0;
  ctx.openDetailCard(items[0]);
  ctx.showMobilePreview = true;
  ctx.feedVirtualColumns = 2;
  ctx.feedVirtualLayoutKey = "wide|2|duo-pv|w8";
  watchers.showMobilePreview.call(ctx, true);
  assert.equal(ctx._feedAnchor.previewBrowseY, 0, "the landing stamps the browse place");

  // Browse deep, then start the reader from the open pane.
  state.y = 5000;
  env.window.scrollY = 5000;
  ctx.startReader(items[0], 1);
  const payload = JSON.parse(state.storage.get("zgl_reader_origin"));
  assert.equal(payload.anchor.previewBrowseY, 5000, "the origin snapshots the live browse scroll");
  assert.equal(payload.anchor.itemIndex, 32, "and the browsed card's row math");

  // The detour: the feed comes back on a reader-scroll window (0) while
  // KeepAlive holds the stale live anchor -- the payload must win. The pane
  // is STILL open (route keeps `pv`), so the feed is in the preview layout:
  // the return lands at the browsed place in preview coordinates (5000),
  // not the top and not the destination page's 0.
  state.y = 0;
  env.window.scrollY = 0;
  methods.activated.call(ctx);
  assert.equal(ctx._feedAnchor.previewBrowseY, 5000, "the payload anchor replaced the stale one");
  assert.deepEqual(state.scrolls, [0, 5000], "the return restores the browsed place in the open preview layout");

  // Closing the pane maps the same saved place through the base layout.
  ctx.showMobilePreview = false;
  ctx.feedVirtualColumns = 4;
  ctx.feedVirtualLayoutKey = "wide|4|duo|w17";
  state.scrolls.length = 0;
  watchers.showMobilePreview.call(ctx, false);
  assert.deepEqual(state.scrolls, [2568], "the close maps the browsed place to the base layout");
  assert.equal(ctx._feedAnchor, null, "consumed");
});

test("ZING-17 review #1: a stale landing rAF never touches the new landing", () => {
  const { ctx, state, env, items, watchers } = duoPreviewSetup();
  const queue = makeDeferredQueue();
  queue.install(ctx, env);
  ctx.openDetailCard(items[5]);
  duoPreviewOpen(ctx);
  watchers.showMobilePreview.call(ctx, true);
  const staleToken = ctx._feedPreviewLandToken;
  ctx._feedPreviewLandingActive = true;
  // A newer landing takes the token before the stale rAF runs.
  ctx._feedPreviewLandToken += 1;
  ctx._refineFeedVirtualPreviewLanding(staleToken, 624, ctx._feedAnchor, () => {
    state.scrolls.push("stale-onCorrect");
  });
  assert.equal(ctx._feedPreviewLandingActive, true, "the stale refine leaves the new flag alone");
  queue.flush();
  assert.equal(ctx._feedPreviewLandingActive, true, "and so does every queued stale callback");
  assert.deepEqual(state.scrolls, [], "the stale landing wrote nothing");
});

test("ZING-17 review #2: the rect continuity check closes the model drift", () => {
  const { ctx, state, env, watchers } = makePage();
  const items = Array.from({ length: 48 }, (_, i) => ({ source: "works", arcid: `r${i}`, id: i }));
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  ctx.feedVirtualColumns = 4;
  ctx.feedVirtualLayoutKey = "wide|4|duo|w17";
  ctx.feedVirtualListOffsetTop = 100;
  ctx.feedVirtualViewportHeight = 756;
  state.virtualSync = [];
  ctx._syncFeedVirtualScroll = (y) => { state.virtualSync.push(y); ctx.feedVirtualScrollY = y; };
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[0], fakeCard(state, () => 100));
  state.y = 0;
  env.window.scrollY = 0;
  ctx.openDetailCard(items[0]);
  ctx.showMobilePreview = true;
  ctx.feedVirtualColumns = 2;
  ctx.feedVirtualLayoutKey = "wide|2|duo-pv|w8";
  watchers.showMobilePreview.call(ctx, true);
  state.y = 5000;
  env.window.scrollY = 5000;
  // The browse target's painted card drifts 52px below the row math.
  ctx._rememberFeedAnchorEl(items[32], fakeCard(state, () => 2584));
  // The browse window's mounted rows (preview row 16 = items 32-33): the
  // grounding reads the row's painted card through them.
  ctx.feedVirtualCards = items.slice(32, 34).map((item, i) => ({ item, itemIndex: 32 + i }));
  ctx.showMobilePreview = false;
  ctx.feedVirtualColumns = 4;
  ctx.feedVirtualLayoutKey = "wide|4|duo|w17";
  state.scrolls.length = 0;
  watchers.showMobilePreview.call(ctx, false);
  // Grounding reads the painted card (2584 - 5000 = -2416) as the browse
  // viewport place: the model landing follows it (2532 + 2416 = 4948), then
  // the rect check closes the residual drift in ONE bounded step (5000).
  assert.deepEqual(state.scrolls, [4948, 5000], "grounding + one rect correction");
  assert.equal(readFeedScroll("local_gallery"), 5000, "and the memory follows the correction");
  assert.equal(ctx._feedAnchor, null, "consumed");
});

test("ZING-17 round 3: an unscrolled reader detour returns to the CLICKED card", () => {
  const { ctx, state, env, methods, watchers } = makePage();
  const items = Array.from({ length: 48 }, (_, i) => ({ source: "works", arcid: `r${i}`, id: i }));
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  ctx.feedVirtualColumns = 4;
  ctx.feedVirtualLayoutKey = "wide|4|duo|w17";
  ctx.feedVirtualListOffsetTop = 100;
  ctx.feedVirtualViewportHeight = 756;
  state.virtualSync = [];
  ctx._syncFeedVirtualScroll = (y) => { state.virtualSync.push(y); ctx.feedVirtualScrollY = y; };
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[20], fakeCard(state, () => 1640));
  state.y = 1540;
  env.window.scrollY = 1540;
  ctx.openDetailCard(items[20]);
  ctx.showMobilePreview = true;
  ctx.feedVirtualColumns = 2;
  ctx.feedVirtualLayoutKey = "wide|2|duo-pv|w8";
  watchers.showMobilePreview.call(ctx, true);
  const landing = ctx._feedAnchor.previewLandingY;
  assert.equal(landing, 3060, "rowTop_2col(20) 3140 + inRow 20 - viewportTop 100");
  assert.equal(ctx._feedAnchor.previewBrowseY, landing, "no scroll: the browse place IS the landing");

  // Start Reader WITHOUT scrolling: the stamp happens while the pane is open
  // at the landing; the reader page's window scroll only matters afterwards.
  ctx.startReader(items[20], 1);
  const payload = JSON.parse(state.storage.get("zgl_reader_origin"));
  assert.equal(payload.anchor.previewBrowseY, landing);
  state.y = 0;
  env.window.scrollY = 0;
  ctx.showMobilePreview = true;
  ctx.feedVirtualColumns = 2;
  ctx.feedVirtualLayoutKey = "wide|2|duo-pv|w8";
  state.scrolls.length = 0;
  methods.activated.call(ctx);
  // The frozen origin reads saved (== landing): browsed FALSE -> the clicked
  // card, not the destination page's top-of-list (review round 3, #2).
  assert.deepEqual(state.scrolls, [landing], "the unscrolled detour returns to the clicked card");
  assert.equal(ctx._feedAnchor.previewOriginFrozen, false, "the landing consumed the frozen origin");
  const el = ctx._feedAnchorEls.get("works:r20");
  assert.ok(el && el.isConnected);

  // Close: the live scroll equals the landing -> exact captured offset.
  ctx.showMobilePreview = false;
  ctx.feedVirtualColumns = 4;
  ctx.feedVirtualLayoutKey = "wide|4|duo|w17";
  state.scrolls.length = 0;
  watchers.showMobilePreview.call(ctx, false);
  assert.deepEqual(state.scrolls, [1540], "the close returns to the base-layout original place");
  assert.equal(ctx._feedAnchor, null, "consumed");
});

test("ZING-17 round 3: a scrolled detour that scrolls back lands the original on close", () => {
  const { ctx, state, env, methods, watchers } = makePage();
  const items = Array.from({ length: 48 }, (_, i) => ({ source: "works", arcid: `r${i}`, id: i }));
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  ctx.feedVirtualColumns = 4;
  ctx.feedVirtualLayoutKey = "wide|4|duo|w17";
  ctx.feedVirtualListOffsetTop = 100;
  ctx.feedVirtualViewportHeight = 756;
  state.virtualSync = [];
  ctx._syncFeedVirtualScroll = (y) => { state.virtualSync.push(y); ctx.feedVirtualScrollY = y; };
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[20], fakeCard(state, () => 1640));
  state.y = 1540;
  env.window.scrollY = 1540;
  ctx.openDetailCard(items[20]);
  ctx.showMobilePreview = true;
  ctx.feedVirtualColumns = 2;
  ctx.feedVirtualLayoutKey = "wide|2|duo-pv|w8";
  watchers.showMobilePreview.call(ctx, true);
  const landing = ctx._feedAnchor.previewLandingY;

  // Browse deep, then reader; the return lands on the browsed row.
  state.y = 5000;
  env.window.scrollY = 5000;
  ctx.startReader(items[20], 1);
  state.y = 0;
  env.window.scrollY = 0;
  methods.activated.call(ctx);
  assert.equal(ctx._feedAnchor.previewOriginFrozen, false, "the landing consumed the frozen origin");
  assert.ok(state.scrolls.includes(5000), "the return lands on the browsed row");

  // Scroll back to the landing, then close: live == landing -> exact offset.
  state.y = landing;
  env.window.scrollY = landing;
  ctx.showMobilePreview = false;
  ctx.feedVirtualColumns = 4;
  ctx.feedVirtualLayoutKey = "wide|4|duo|w17";
  state.scrolls.length = 0;
  watchers.showMobilePreview.call(ctx, false);
  assert.deepEqual(state.scrolls, [1540], "scrolling back un-browses: the close returns to the original");
  assert.equal(ctx._feedAnchor, null, "consumed");
});

test("ZING-17 round 3: the duo overscan buffer is stateless across every exit", () => {
  const { ctx, state, env, methods, watchers } = makePage();
  const items = rows("a", "b", "c", "d", "e", "f", "g", "h");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  ctx.feedVirtualColumns = 4;
  ctx.feedVirtualLayoutKey = "wide|4|duo|w17";
  ctx.feedVirtualListOffsetTop = 100;
  ctx.feedVirtualViewportHeight = 756;
  ctx.dualScreenActive = true;
  ctx._feedAnchorEls = new Map();
  ctx._rememberFeedAnchorEl(items[5], fakeCard(state, () => 424));
  state.y = 320;
  env.window.scrollY = 320;
  assert.equal(ctx._feedVirtualOverscanRows(), 1, "duo steady state keeps one buffer row");
  ctx.openDetailCard(items[5]);
  ctx.feedVirtualColumns = 2;
  ctx.feedVirtualLayoutKey = "wide|2|duo-pv|w8";
  watchers.showMobilePreview.call(ctx, true);
  assert.equal(ctx._feedVirtualOverscanRows(), 1, "duo open keeps the buffer");
  // Immediate close (the refine=false exact branch): the old boolean leaked.
  ctx.showMobilePreview = false;
  ctx.feedVirtualColumns = 4;
  ctx.feedVirtualLayoutKey = "wide|4|duo|w17";
  watchers.showMobilePreview.call(ctx, false);
  assert.equal(ctx._feedVirtualOverscanRows(), 1, "immediate close keeps the buffer");
  // Browse close.
  ctx.openDetailCard(items[5]);
  ctx.feedVirtualColumns = 2;
  ctx.feedVirtualLayoutKey = "wide|2|duo-pv|w8";
  watchers.showMobilePreview.call(ctx, true);
  state.y = 900;
  env.window.scrollY = 900;
  ctx.showMobilePreview = false;
  ctx.feedVirtualColumns = 4;
  ctx.feedVirtualLayoutKey = "wide|4|duo|w17";
  watchers.showMobilePreview.call(ctx, false);
  assert.equal(ctx._feedVirtualOverscanRows(), 1, "browse close keeps the buffer");
  // Deactivation must not disturb the stateless constant.
  methods.deactivated.call(ctx);
  assert.equal(ctx._feedVirtualOverscanRows(), 1, "deactivated keeps the buffer");
  // Non-duo keeps the default two rows.
  ctx.dualScreenActive = false;
  assert.equal(ctx._feedVirtualOverscanRows(), 2, "non-duo keeps the default buffer");
  assert.ok(ctx._feedPreviewOverscanPending === undefined, "the transition boolean is gone");
});

// --- ZING-19: the preview return stack ---------------------------------------

/** Router calls as plain JSON (the VM realm's objects fail deepStrictEqual's
 *  prototype check against this realm's literals). */
const plainCalls = (calls) => calls.map(([kind, to]) => (to === undefined ? [kind] : [kind, JSON.parse(JSON.stringify(to))]));

test("ZING-19: the first open pushes, panel-internal switches replace", () => {
  const { ctx, state } = makePage();
  const items = rows("a", "b", "c");
  ctx.activeHomeState = { items, loading: false, error: "", hasMore: true };
  ctx.filteredHomeItems = items;
  ctx.$route = { name: "dashboard", query: {} };

  ctx.openDetailCard(items[0]);
  assert.equal(ctx._previewHistoryPushed, true, "the first open owns a pushed entry");
  assert.deepEqual(plainCalls(state.routerCalls), [["push", { query: { pv: "works:a" } }]]);

  // A -> B -> C inside the open pane: ONE history entry, replaced each time.
  ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  ctx.openDetailCard(items[1]);
  ctx.$route = { name: "dashboard", query: { pv: "works:b" } };
  ctx.openDetailCard(items[2]);
  const calls = plainCalls(state.routerCalls);
  assert.equal(calls.filter(([kind]) => kind === "push").length, 1, "only the first open pushed");
  assert.deepEqual(calls.slice(1), [
    ["replace", { query: { pv: "works:b" } }],
    ["replace", { query: { pv: "works:c" } }],
  ], "switches replace the single preview entry");

  // Re-opening the same card navigates nothing.
  const before = state.routerCalls.length;
  ctx.$route = { name: "dashboard", query: { pv: "works:c" } };
  ctx.openDetailCard(items[2]);
  assert.equal(state.routerCalls.length, before);
});

test("ZING-19: closing pops the owned entry -- once, with a bounded fallback", () => {
  // (a) The back lands: no rewrite follows, ownership is consumed.
  const a = makePage();
  a.ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  a.ctx._previewHistoryPushed = true;
  a.ctx.closeMobilePreview();
  assert.deepEqual(plainCalls(a.state.routerCalls), [["back"]], "one Back pops the single preview entry");
  assert.equal(a.ctx._previewHistoryPushed, false, "ownership is consumed by the close");
  assert.equal(a.ctx._previewCloseSeq, 1);
  // The back DID land: simulate the route settling on the clean entry, then
  // run the bounded fallback -- it must not rewrite anything.
  a.ctx.$route = { name: "dashboard", query: {} };
  for (const cb of a.state.timers) if (cb) cb();
  assert.deepEqual(plainCalls(a.state.routerCalls), [["back"]], "a landed back needs no replace");

  // (b) The back does NOT land (no entry below / concurrent navigation): the
  // bounded fallback rewrites the query instead of leaving the pane visible.
  const b = makePage();
  b.ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  b.ctx._previewHistoryPushed = true;
  b.ctx.closeMobilePreview();
  assert.deepEqual(plainCalls(b.state.routerCalls), [["back"]]);
  for (const cb of b.state.timers) if (cb) cb();
  assert.deepEqual(plainCalls(b.state.routerCalls), [
    ["back"],
    ["replace", { query: {} }],
  ], "the fallback rewrites the stale pv entry");

  // (c) A newer close retires the older close's fallback.
  const c = makePage();
  c.ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  c.ctx._previewHistoryPushed = true;
  c.ctx.closeMobilePreview();
  c.ctx._previewCloseSeq += 1; // a newer close took over
  for (const cb of c.state.timers) if (cb) cb();
  assert.deepEqual(plainCalls(c.state.routerCalls), [["back"]], "the stale fallback stands down");
});

test("ZING-19: a close without ownership rewrites, and closeAllOverlayPanels shares the teardown", () => {
  // Deep link / reload / origin-reopen entries were never pushed: replace.
  const { ctx, state } = makePage();
  ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  ctx._previewHistoryPushed = false;
  ctx.closeMobilePreview();
  assert.deepEqual(plainCalls(state.routerCalls), [["replace", { query: {} }]]);

  // The overlay-close button funnels through the SAME teardown: an owned
  // entry pops, an unowned one rewrites -- no duplicate history record.
  const owned = makePage();
  owned.ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  owned.ctx._previewHistoryPushed = true;
  owned.ctx.closeAllOverlayPanels();
  assert.deepEqual(plainCalls(owned.state.routerCalls), [["back"]]);

  const unowned = makePage();
  unowned.ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  unowned.ctx.closeAllOverlayPanels();
  assert.equal(unowned.state.routerCalls.length, 1);
  assert.equal(unowned.state.routerCalls[0][0], "replace");
  assert.ok(!("pv" in unowned.state.routerCalls[0][1].query), "the rewrite drops pv");
});

test("ZING-19: a card-switch re-capture still refines on close (and the phone does not)", () => {
  const { ctx } = makePage();
  ctx.feedVirtualLayoutKey = "wide|4|single|w17"; // the BASE signature after close
  const previewKey = "wide|4|single-pv|w17";      // the pane-open signature
  let refined = null;
  ctx._landPreviewVirtualTarget = (key, anchor, eff, consume, targetY, refine) => {
    refined = refine;
    return true;
  };
  ctx._feedVirtualGridAt = () => ({ rowStride: 304, columns: 4, rowTopForIndex: () => 400 });
  ctx._feedVirtualPredictedOffsetTop = () => 100;

  const landing = 1200;
  ctx._feedPreviewLastEff = null;
  // The switch INSIDE the pane re-captured: layoutKey itself carries the
  // preview signature. The close reflows back to the base signature, so the
  // landing MUST run its post-paint refine + rect check.
  const switchAnchor = {
    feedKey: "local_gallery",
    rowKey: "works:a",
    previewFlow: true,
    layoutKey: previewKey,
    previewLayoutKey: previewKey,
    previewColumns: 4,
    previewListOffsetTop: 100,
    previewLandingY: landing,
    previewBrowseY: landing,
    itemIndex: 2,
    inRowOffset: 0,
    viewportTop: 100,
    scrollY: landing,
  };
  ctx._restorePreviewVirtualAnchor("local_gallery", switchAnchor, true);
  assert.equal(refined, true, "switch-then-close refines against the live base key");

  // The phone overlay: preview signature == base signature -- no reflow, no
  // extra rAF. (layoutKey differs so the exact-offset branch is not taken.)
  refined = null;
  const phoneAnchor = { ...switchAnchor, layoutKey: "wide|4|single-old|w9", previewLayoutKey: "wide|4|single|w17" };
  ctx._restorePreviewVirtualAnchor("local_gallery", phoneAnchor, true);
  assert.equal(refined, false, "the no-reflow overlay skips the correction");
});

test("ZING-19: the route watcher drops ownership when the dashboard loses its pv", () => {
  const { ctx } = makePage();
  ctx.$route = { name: "dashboard", query: {} };
  ctx._previewHistoryPushed = true;
  ctx.syncMobilePreviewFromRoute();
  assert.equal(ctx._previewHistoryPushed, false, "an Android Back onto the clean entry releases ownership");

  // A trip through the reader is NOT the dashboard: ownership survives, so a
  // Back onto `?pv=` can still pop the entry this page pushed.
  const reader = makePage();
  reader.ctx.$route = { name: "reader", query: {} };
  reader.ctx._previewHistoryPushed = true;
  reader.ctx.syncMobilePreviewFromRoute();
  assert.equal(reader.ctx._previewHistoryPushed, true, "the reader detour keeps ownership");
});

// --- ZING-19 review B1: the void-return `back()` path ------------------------

const popstateListeners = (state) => state.listeners.filter(([evt]) => evt === "popstate").map(([, fn]) => fn);

test("B1: an owned close survives a void-returning back() and arms BOTH the landing watcher and the bounded fallback", () => {
  const { ctx, state } = makePage();
  ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  ctx._previewHistoryPushed = true;
  // The mock's back() returns undefined (vue-router 5): the old
  // `.catch(() => null)` chain threw a TypeError right here and skipped the
  // fallback registration. No exception may escape, and BOTH guards must be
  // armed: the one-shot popstate listener AND the bounded 120ms timer.
  ctx.closeMobilePreview();
  assert.deepEqual(plainCalls(state.routerCalls), [["back"]], "the pop is queued exactly once");
  assert.equal(state.timers.length, 1, "the bounded fallback timer is registered");
  assert.equal(popstateListeners(state).length, 1, "the popstate landing watcher is registered");
  assert.equal(ctx._previewHistoryPushed, false, "ownership is consumed by the close");
});

test("B1: a landed pop consumes the fallback -- no extra replace, no duplicate cleanup", () => {
  const { ctx, state } = makePage();
  ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  ctx._previewHistoryPushed = true;
  ctx.closeMobilePreview();
  // The back lands: the router has already updated the route when the
  // one-shot popstate listener runs (the router's own handler is registered
  // first at router init).
  ctx.$route = { name: "dashboard", query: {} };
  for (const fn of popstateListeners(state)) fn();
  assert.deepEqual(plainCalls(state.routerCalls), [["back"]], "a landed pop needs no replace");
  // The timer fires afterwards: `settled` retires it -- no second cleanup.
  for (const cb of state.timers) if (cb) cb();
  assert.deepEqual(plainCalls(state.routerCalls), [["back"]], "the stale fallback stands down");
});

test("B1: a pop that never lands gets the bounded replace instead", () => {
  const { ctx, state } = makePage();
  ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  ctx._previewHistoryPushed = true;
  ctx.closeMobilePreview();
  // No popstate ever arrives (no entry below / concurrent navigation): the
  // 120ms fallback must rewrite the stale pv entry.
  for (const cb of state.timers) if (cb) cb();
  assert.deepEqual(plainCalls(state.routerCalls), [
    ["back"],
    ["replace", { query: {} }],
  ], "the fallback rewrites the stale pv entry");
});

test("B1: closeAllOverlayPanels runs its own cleanup after the teardown (no skipped tail)", () => {
  const { ctx, state } = makePage();
  ctx.$route = { name: "dashboard", query: { pv: "works:a" } };
  ctx._previewHistoryPushed = true;
  // The TypeError used to propagate out of closeAllOverlayPanels BEFORE its
  // trailing `restoreLeftTabletPreviewRailMode(true)`. The harness stub is a
  // recorder; assert the teardown path itself no longer throws and the
  // close-all branch reaches its tail.
  let threw = null;
  try {
    ctx.closeAllOverlayPanels();
  } catch (e) {
    threw = e;
  }
  assert.equal(threw, null, `closeAllOverlayPanels must not throw: ${threw}`);
  assert.deepEqual(plainCalls(state.routerCalls), [["back"]]);
  assert.equal(state.timers.length, 1, "the bounded fallback is armed");
});
