// Round 54: the sidebar is opened and closed by one gesture, owned by the shell.
//
// The dashboard used to spend a horizontal drag on its own library/favorites/
// history switch. That switch lives in the rail now, so the axis was re-purposed:
// pull the drawer out from the screen edge, push it away to put it back -- on the
// feed, in the toolbox, on the XP map and in the settings alike.
//
// Two things have to hold, and they fail in different ways:
//   1. the decision itself (edge zone, travel, direction, who owns the pointer),
//      which is why it is a pure function with no DOM in it;
//   2. the wiring -- one owner, and no leftover tab swipe in the page that used
//      to have one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createRenderer, ref, shallowRef } from "vue";
import {
  resolveSidebarSwipe,
  sidebarSwipeEdge,
  SIDEBAR_SWIPE_EDGE_RATIO,
  SIDEBAR_SWIPE_TRAVEL,
  useSidebarSwipe,
} from "./src/composables/useSidebarSwipe.js";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

// A plain rightward pull from the screen edge, with everything else neutral.
const pull = (extra = {}) => ({
  enabled: true,
  blocked: false,
  drawerOpen: false,
  railOn: false,
  overlay: false,
  drawerRight: 280,
  onCard: false,
  startX: 4,
  viewportWidth: 360,
  dx: 90,
  dy: 6,
  ...extra,
});

test("a rightward pull never opens the drawer", () => {
  assert.equal(resolveSidebarSwipe(pull({ startX: 120 })), "");
  assert.equal(resolveSidebarSwipe(pull({ startX: 4 })), "");
  assert.equal(sidebarSwipeEdge(360), 120);
  assert.equal(sidebarSwipeEdge(900), 300);
  assert.equal(SIDEBAR_SWIPE_EDGE_RATIO, 1 / 3);
  assert.ok(SIDEBAR_SWIPE_TRAVEL >= 40, `the travel threshold still rejects jitter (${SIDEBAR_SWIPE_TRAVEL}px)`);
});

test("a rightward pull cannot expand either rail or drawer", () => {
  assert.equal(resolveSidebarSwipe(pull({ drawerOpen: true, railOn: true })), "");
  assert.equal(resolveSidebarSwipe(pull({ drawerOpen: true, railOn: false })), "");
});

test("dashboard cards cannot trigger drawer opening", () => {
  assert.equal(resolveSidebarSwipe(pull({ onCard: true })), "");
  assert.equal(resolveSidebarSwipe(pull({ onCard: true, startX: 121 })), "");
});

test("a leftward drag pushes the drawer away when it is showing", () => {
  assert.equal(resolveSidebarSwipe(pull({ drawerOpen: true, dx: -90 })), "close");
  // Nothing to push when it is hidden.
  assert.equal(resolveSidebarSwipe(pull({ drawerOpen: false, dx: -90 })), "");
});

test("a push-style drawer is only pushed away from the drawer itself", () => {
  // No scrim: the page next to the drawer keeps its own leftward drags.
  assert.equal(resolveSidebarSwipe(pull({ drawerOpen: true, dx: -90, startX: 200 })), "close");
  assert.equal(resolveSidebarSwipe(pull({ drawerOpen: true, dx: -90, startX: 900 })), "");
  // With a scrim (a temporary drawer) the page underneath is not reachable, so
  // the whole screen belongs to the gesture.
  assert.equal(resolveSidebarSwipe(pull({ drawerOpen: true, dx: -90, startX: 900, overlay: true })), "close");
});

test("a scroll, a tap and a disabled shell are all left alone", () => {
  assert.equal(resolveSidebarSwipe(pull({ dy: 200 })), "", "vertical scroll");
  // Literals again: 40px is a jitter, 56px is a drag, and neither number may
  // follow the constant it is meant to pin.
  assert.equal(resolveSidebarSwipe(pull({ dx: 40 })), "", "too short");
  assert.equal(resolveSidebarSwipe(pull({ dx: 56 })), "", "opening swipe removed");
  assert.equal(resolveSidebarSwipe(pull({ dx: -90, drawerOpen: true, dy: 200 })), "", "vertical push");
  assert.equal(resolveSidebarSwipe(pull({ enabled: false })), "", "reader / recovery mode");
  assert.equal(resolveSidebarSwipe(pull({ blocked: true })), "", "inside an overlay");
  assert.equal(resolveSidebarSwipe({}), "", "no input at all");
});

test("the shell owns the gesture, and the dashboard owns none of it", () => {
  const layout = read("./src/layouts/MainLayout.vue");
  assert.match(layout, /useSidebarSwipe\(\{/);
  assert.match(layout, /target: mainGestureSurface/);
  assert.match(layout, /drawer: toRef\(ui, "drawer"\)/);
  assert.match(layout, /const sidebarSwipeEnabled = computed\(\(\) => !appStore\.isRecoveryMode && !hideReaderChrome\.value\)/);

  const dash = read("./src/views/DashboardScopePage.vue");
  assert.doesNotMatch(dash, /v-touch/, "the tab swipe is gone, not just unbound");
  assert.doesNotMatch(dash, /swipeLeft|swipeRight|onItemsSwipe|_swipeTabsInScope|_swipeSuppressUntil|home-items-swipe-zone/);
  assert.doesNotMatch(dash, /useSidebarSwipe/, "one owner: the shell");

  const swipe = read("./src/composables/useSidebarSwipe.js");
  assert.match(swipe, /surface\?\.addEventListener\?\.\("touchmove", onTouchMove/);
  assert.doesNotMatch(swipe, /window\.addEventListener\("pointer/);
  assert.doesNotMatch(swipe, /action === "open"/);
  assert.match(swipe, /if \(!\(drawer && drawer\.value\)\) return;/);
});

test("the shell yields while a page-owned long-press picker holds the pointer", () => {
  // The dashboard's long-press row picker is scrubbed by the same horizontal drag
  // the shell reads as "pull the drawer out", and its backdrop only covers the
  // page *after* it opens -- so the shell has to be told, not guess.
  assert.equal(resolveSidebarSwipe(pull({ longPressActive: true })), "", "pull suppressed");
  assert.equal(resolveSidebarSwipe(pull({ longPressActive: true, drawerOpen: true, dx: -90 })), "", "push suppressed");
  assert.equal(resolveSidebarSwipe(pull({ longPressActive: false })), "", "opening remains disabled");
  assert.equal(resolveSidebarSwipe(pull({ longPressActive: true, startX: 900 })), "", "no edge, still suppressed");

  const swipe = read("./src/composables/useSidebarSwipe.js");
  assert.match(swipe, /if \(input\.longPressActive\) return "";/);
  assert.match(swipe, /export function useSidebarSwipe\(\{ target, drawer, enabled, longPressActive \}\)/);
  assert.match(swipe, /longPressActive: !!\(longPressActive && longPressActive\.value\)/);
  assert.match(swipe, /longPressActive: !!\(longPressActive && longPressActive\.value\)/);

  // One flag, raised where the picker is opened and cleared where it closes.
  const store = read("./src/stores/dashboardStore.js");
  assert.match(store, /const longPressPickerActive = ref\(false\)/);
  assert.match(store, /\n    longPressPickerActive,/);
  const layout = read("./src/layouts/MainLayout.vue");
  assert.match(layout, /longPressActive: toRef\(dashboardStore, "longPressPickerActive"\)/);
  const dash = read("./src/views/DashboardScopePage.vue");
  assert.match(dash, /longPressPickerOpen\(open\) \{[\s\S]*?this\.longPressPickerActive = !!open;/);
  // <KeepAlive> keeps the view mounted, so a route change has to lower the flag.
  assert.match(dash, /deactivated\(\) \{[\s\S]*?this\.closeLongPressPicker\(true\);[\s\S]*?\n  \},\n  beforeUnmount/);
});

test("one tap on a sidebar item both navigates and closes the drawer", () => {
  const sidebar = read("./src/layouts/AppSidebar.vue");
  // A bare `emit("go-home", ...)` left the closing to the model round-trip; on a
  // phone the overlay drawer turns `inert` for a frame while it transitions, so
  // that first tap only ever hovered. Collapsing it explicitly is half the fix.
  assert.doesNotMatch(sidebar, /@click="emit\('go-home', item\.homeTab\)"/);
  assert.doesNotMatch(sidebar, /@click="emit\('go-tab', item\.key\)"/);
  assert.match(sidebar, /@click="onNavClick\('go-home', item\.homeTab\)"/);
  assert.match(sidebar, /@click="onNavClick\('go-tab', item\.key\)"/);
  assert.match(sidebar, /function onNavClick\(event, value\) \{[\s\S]*?emit\(event, value\);[\s\S]*?if \(mobile\.value \|\| duoActive\.value\) emit\("update:modelValue", false\);[\s\S]*?\n\}/);
  // The other half: an explicit mode, so `isTemporary` cannot flip underneath the
  // user when the breakpoint resolves after the first paint. Duo forces the
  // overlay too (ZING-11): the duo geometry vocabulary is viewport-relative, so
  // a space-taking drawer would shift every track off the physical hinge.
  assert.match(sidebar, /:temporary="mobile \|\| duoActive"/);
  // An overlay drawer that stays open after a nav tap hides the destination, so
  // the close condition above must cover duo as well -- and the rail UI must
  // read the EFFECTIVE rail state: under duo the drawer is full-width always,
  // so a toggle bound to the raw prop would be a control that changes nothing,
  // and a stored `rail=true` would hide the brand behind a rail that is not
  // there.
  assert.match(sidebar, /const effectiveRail = computed\(\(\) => !mobile\.value && !duoActive\.value && Boolean\(props\.rail\)\);/);
  assert.match(sidebar, /:rail="effectiveRail"/, "the drawer itself binds the effective state");
  assert.match(sidebar, /v-if="!effectiveRail" class="text-subtitle-1/, "the brand follows the effective rail");
  assert.match(sidebar, /v-if="mobile \|\| !effectiveRail"/, "the feedback label follows the effective rail");
  assert.match(sidebar, /v-if="!mobile && !duoActive"[\s\S]{0,220}@click="emit\('update:rail', !rail\)"[\s\S]{0,120}effectiveRail \? 'mdi-chevron-right'/, "the toggle is duo-hidden and reads the effective rail");
});

test("a blank tap in the tablet pane puts the preview away", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  assert.match(dash, /class="dashboard-page-shell" :class="dashboardPageShellClass" @click="onPageShellClick"/);
  // ZING-47 review #2: the blank-tap close covers every side-docked pane.
  assert.match(dash, /onPageShellClick\(event\) \{[\s\S]*?if \(!this\.isSidePanePreview\) return;[\s\S]*?if \(!this\.showMobilePreview\) return;/);
  assert.match(dash, /el\.closest\(SHELL_CLICK_KEEPS_PREVIEW\)/);
  assert.match(dash, /this\.closeMobilePreview\(\);/);
  // The galleries and the controls have to survive the handler, or tapping a
  // gallery would dismiss the pane instead of showing the gallery.
  for (const keep of ['".home-card"', '".v-btn"', '".v-field"', '".longpress-picker-host"', '".mobile-preview-fullscreen"']) {
    assert.ok(dash.includes(keep), `SHELL_CLICK_KEEPS_PREVIEW keeps ${keep}`);
  }
});

test("a rebuilt preview card starts at the top of the new gallery", () => {
  const card = read("./src/components/dashboard/PreviewCard.vue");
  assert.match(card, /ref="cardEl"/);
  assert.match(card, /function resetCardScroll\(\) \{[\s\S]*?el\.scrollTop = 0;/);
  assert.match(card, /() => `\$\{props\.item\?\.source \|\| ""\}:\$\{props\.item\?\.arcid \|\| ""\}`,[\s\S]*?cancelThumbLoad\(\);[\s\S]*?armThumbLoad\(\);[\s\S]*?resetCardScroll\(\);/);
});

test("both filter panels can be dismissed, not only by tapping the scrim", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  const explore = read("./src/components/dashboard/TagExploreOverlay.vue");
  const store = read("./src/stores/dashboardStore.js");
  // Esc and a scrim tap write the dialog's open flag to false without calling any
  // handler (`v-dialog` is not persistent), so the rollback has to hang off the
  // close edge of that flag -- and Apply has to drop the snapshot first, which is
  // the only thing that distinguishes "keep my edit" from "put it back".
  assert.match(dash, /@click="cancelHomeFilters">{{ t\('home\.filter\.cancel'\) }}/);
  assert.doesNotMatch(dash, /_homeFiltersDraft/, "the rollback is on the store's close edge, not in the view");
  assert.match(store, /homeFiltersDraft = ref\(null\)/);
  assert.match(store, /JSON\.parse\(JSON\.stringify\(homeFilters\.value/);
  assert.match(store, /watch\(homeFiltersOpen, \(open\) => \{[\s\S]*?homeFilters\.value = homeFiltersDraft\.value;/);
  assert.match(store, /async function applyHomeFilters\(\) \{[\s\S]*?homeFiltersDraft\.value = null;/);
  assert.match(explore, /@click="cancelFilters">{{ t\('home\.filter\.cancel'\) }}/);
  assert.match(explore, /filtersDraft = ref\(null\)/);
  assert.match(explore, /watch\(filtersOpen, \(openNow\) => \{[\s\S]*?filters\.value = filtersDraft\.value;/);
  assert.match(explore, /function applyFilters\(\) \{[\s\S]*?filtersDraft\.value = null;/);

  for (const locale of ["zh", "en"]) {
    const dict = JSON.parse(read(`./src/i18n/${locale}.json`));
    assert.equal(typeof dict["home.filter.cancel"], "string", `${locale} carries the cancel label`);
    assert.ok(String(dict["home.filter.cancel"]).trim().length > 0);
    assert.ok(dict["home.filter.apply"], `${locale} still has the apply label`);
  }
});

test("mounted touch handlers close the drawer in client coordinates and yield to long press", (t) => {
  const originalDocument = globalThis.document;
  const listeners = new Map();
  const surface = {
    addEventListener: (type, handler) => listeners.set(type, handler),
    removeEventListener: (type) => listeners.delete(type),
  };
  globalThis.document = {
    querySelector: () => ({
      getBoundingClientRect: () => ({ right: 280 }),
      querySelector: () => null,
    }),
  };
  const drawer = ref(true);
  const longPressActive = ref(false);
  const renderer = createRenderer({
    createComment: () => ({}), insert() {}, remove() {},
    parentNode: () => null, nextSibling: () => null,
  });
  const app = renderer.createApp({
    setup() {
      useSidebarSwipe({ target: shallowRef(surface), drawer, enabled: ref(true), longPressActive });
      return () => null;
    },
  });
  t.after(() => {
    app.unmount();
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    assert.equal(listeners.size, 0, "all touch listeners are removed on unmount");
  });
  app.mount({});
  const eventAt = (x) => ({
    touches: [{ identifier: 1, clientX: x, clientY: 100 }],
    target: { closest: () => null },
  });
  listeners.get("touchstart")(eventAt(220));
  listeners.get("touchmove")(eventAt(130));
  assert.equal(drawer.value, false, "a 90px leftward drag closes the drawer");
  drawer.value = true;
  longPressActive.value = true;
  listeners.get("touchstart")(eventAt(220));
  listeners.get("touchmove")(eventAt(130));
  assert.equal(drawer.value, true, "the same travel cannot interrupt a gallery picker");
});

// --- the long-press picker and the drawer must not fight -------------------
//
// A touch on a gallery arms a 430ms timer that opens the row picker; the picker
// is then scrubbed by the same horizontal drag the shell reads as "pull the
// sidebar out". The two were indistinguishable, so at a zoom that widened the
// edge zone the shell opened the drawer out from under the finger (130%), and at
// a zoom that narrowed it the browser's own long-press started a text selection
// and answered with `touchcancel`, which the card read as "released" -- closing
// the picker the instant it appeared (90%).

test("a card swipe is observed locally but yields while long press owns it", () => {
  const src = read("./src/composables/useSidebarSwipe.js");
  assert.doesNotMatch(src, /if \(onCard\) return;/,
    "the local surface may observe a card swipe after its long-press arm cancels");
  assert.match(src, /longPressActive: !!\(longPressActive && longPressActive\.value\)/,
    "an armed or open long-press still owns the gesture");
});

test("the long-press arming window owns the gesture and browser cancellation cannot flash it closed", () => {
  const page = read("./src/views/DashboardScopePage.vue");
  assert.match(page, /onCardTouchStart[\s\S]*?this\.closeLongPressPicker\(\);[\s\S]*?this\.longPressPickerActive = true;/,
    "ownership is published before the 430ms timer fires");
  assert.match(page, /onCardTouchCancel\(\) \{[\s\S]*?if \(this\.longPressPickerOpen\) \{[\s\S]*?return;[\s\S]*?\}/,
    "a browser cancellation after opening leaves the picker visible");
  assert.doesNotMatch(page, /body\.style\.touchAction = "none"/,
    "opening the picker must not change touch-action in the middle of a gesture");
  assert.match(page, /class="longpress-picker-backdrop"[\s\S]*?@click="closeLongPressPicker\(true\)"/,
    "a preserved picker still has an explicit dismissal path");
});

test("a long-press in progress owns the pointer, whether or not the picker is up", () => {
  // The flag has to cover the *arming* window too: the drag that opens the picker
  // is tracked from pointerdown, so gating only on "picker open" let the shell
  // fire 'open' mid-hold.
  assert.equal(resolveSidebarSwipe(pull({ longPressActive: true })), "",
    "while a gallery long-press owns the pointer the shell stays out");
  const src = read("./src/composables/useSidebarSwipe.js");
  assert.match(src, /if \(input\.longPressActive\) return "";/,
    "checked before any distance rule");

  // And the dashboard must raise it from the moment the press starts, not when
  // the picker opens.
  const dash = read("./src/views/DashboardScopePage.vue");
  assert.match(dash, /_pressedCardEl: null/, "state for the pressed card");
  assert.match(dash, /this\._pressedCardEl = event\?\.currentTarget \|\| null;/,
    "raised on touchstart, before the 430ms timer");
  assert.match(dash, /this\._pressedCardEl\?\.classList\?\.add\("card-pressing"\)/,
    "the pressed mark is applied to the card element, not a rendered binding");
  assert.match(dash, /this\._pressedCardEl\.classList\?\.remove\("card-pressing"\)/,
    "and cleared when the press ends");
});

test("the pressed card preserves native vertical scrolling until the picker opens", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  // ZING-15: the card's scoped CSS moved to FeedCard.vue together with the
  // card markup; the gesture bookkeeping stays on the page.
  const card = read("./src/components/dashboard/FeedCard.vue");
  // `.card-pressing` remains useful for suppressing selection and callouts.
  assert.match(dash, /this\._pressedCardEl\?\.classList\?\.add\("card-pressing"\)/,
    "the class is applied to the pressed card element");
  assert.doesNotMatch(dash, /'card-pressing': cardPressingKey === previewItemKey\(item\)/,
    "the class is not a reactive binding that would rebuild the whole feed");
  assert.match(card, /\.home-card \{\s*touch-action: pan-y pinch-zoom;/,
    "cards allow native vertical panning from touchstart");
  assert.doesNotMatch(card, /\.home-card\.card-pressing\s*\{[^}]*touch-action:\s*none;/,
    "waiting for a long press must not revoke native scrolling mid-gesture");
  assert.match(card, /\.home-card\.card-pressing,[\s\S]{0,120}user-select: none !important;/,
    "and nothing inside it may be selected");
  // The callout is what a sustained press over text raises on mobile.
  assert.match(card, /-webkit-touch-callout: none !important;/, "the long-press callout is suppressed");
  // The picker's own scrub axis needs the same protection.
  const host = dash.slice(dash.indexOf(".longpress-picker-host {"), dash.indexOf(".longpress-picker-card {"));
  assert.match(host, /touch-action: none;/, "the picker host does not let the browser claim the drag");
});

test("a vertical pan cancels the hold once and leaves the body scrolling", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  assert.match(dash, /const LONG_PRESS_VERTICAL_SLOP = 8;/,
    "vertical travel cancels before the picker opens");
  assert.match(dash, /_longPressCancelled: false/, "the cancel flag is reset per gesture");
  assert.match(dash, /if \(this\._longPressCancelled\) return;/,
    "the abort path does not run on every touchmove");
  assert.match(dash, /this\._longPressCancelled = true;[\s\S]{0,80}this\.closeLongPressPicker\(\);/,
    "vertical travel closes the arming window");
  assert.match(dash, /setTimeout\([\s\S]*?dy > LONG_PRESS_VERTICAL_SLOP[\s\S]*?openLongPressPicker/,
    "the timer checks the latest position before opening");
  assert.match(dash, /if \(this\._longPressBodyLocked\) return;/, "the body lock is idempotent");
});

test("a cancel cannot close a picker that is already open", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  const start = dash.indexOf("onCardTouchCancel() {");
  const body = dash.slice(start, dash.indexOf("async onManualLoadMoreClick()", start));
  // A `touchcancel` never means "the user chose something", so this path only
  // dismisses before opening. Once visible, keeping it alive is safer than
  // treating a browser/system cancellation as a completed selection.
  assert.match(body, /if \(this\.longPressPickerOpen\)/, "an open picker is recognised");
  assert.match(body, /return;/, "and the cancel is swallowed");
  assert.doesNotMatch(body, /openHomeItem/, "a cancel must never navigate");
});
