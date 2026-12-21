import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { WHEEL_DRAG_THRESHOLD_PX, pageForWheelDrag } from "./src/utils/readerWheelDrag.js";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

test("reader wheel tracks total pointer travel until release", () => {
  const base = { startPage: 20, startX: 200, startY: 300, totalPages: 100, position: "bottom", rtl: false };
  assert.equal(pageForWheelDrag({ ...base, currentX: 182, currentY: 300 }), 21);
  assert.equal(pageForWheelDrag({ ...base, currentX: 110, currentY: 300 }), 25);
  assert.equal(pageForWheelDrag({ ...base, currentX: 20, currentY: 300 }), 30);
  assert.equal(pageForWheelDrag({ ...base, currentX: 380, currentY: 300 }), 10);
  assert.equal(pageForWheelDrag({ ...base, position: "left", currentX: 200, currentY: 210 }), 25);
});

test("reader wheel captures one pointer and uses absolute drag state", () => {
  const wheel = read("./src/components/reader/ReaderNavWheel.vue");
  assert.match(wheel, /@pointerdown="onWheelPointerDown"/);
  assert.match(wheel, /setPointerCapture/);
  assert.match(wheel, /pageForWheelDrag\(\{/);
  assert.doesNotMatch(wheel, /touchAnchor|onWheelTouchMove/);
  assert.match(wheel, /touch-action: none/);
});

test("a wheel tap resolves on pointerup without waiting for a synthetic click", () => {
  const wheel = read("./src/components/reader/ReaderNavWheel.vue");
  const drag = read("./src/utils/readerWheelDrag.js");

  // Capturing on `pointerdown` retargets the following `pointerup`, and the
  // browser derives the `click` target from that -- the thumbnail's own handler
  // then never fires and a mouse click on the strip does nothing. Capture has to
  // wait for real travel.
  const down = wheel.slice(
    wheel.indexOf("function onWheelPointerDown"),
    wheel.indexOf("function onWheelPointerMove"),
  );
  assert.ok(down.length > 0, "pointerdown handler must exist");
  assert.doesNotMatch(
    down,
    /setPointerCapture/,
    "pointerdown must not capture: it would swallow the click",
  );

  // And the move handler must gate the capture behind the drag threshold.
  const move = wheel.slice(
    wheel.indexOf("function onWheelPointerMove"),
    wheel.indexOf("function onWheelPointerEnd"),
  );
  assert.match(move, /WHEEL_DRAG_THRESHOLD_PX/);
  assert.match(move, /if \(travel < WHEEL_DRAG_THRESHOLD_PX\) return;/);
  assert.match(move, /setPointerCapture/);
  assert.ok(
    move.indexOf("WHEEL_DRAG_THRESHOLD_PX") < move.indexOf("setPointerCapture"),
    "the threshold must be checked before capturing",
  );

  // The threshold constant has to be a small, non-zero distance.
  const declared = Number(/WHEEL_DRAG_THRESHOLD_PX\s*=\s*(\d+)/.exec(drag)?.[1] || 0);
  assert.ok(declared > 0 && declared <= 12, `threshold must be a small tap tolerance, got ${declared}`);

  // Pointerup resolves touch taps immediately, while the compatibility click
  // is retained only as a fallback and suppressed after direct resolution.
  const end = wheel.slice(
    wheel.indexOf("function onWheelPointerEnd"),
    wheel.indexOf("function onThumbClick"),
  );
  assert.match(end, /emit\("jump-to-page", state\.tapPage\)/);
  assert.match(end, /suppressNextClick = true/);
  assert.match(wheel, /@click="onThumbClick\(entry, \$event\)"/);
  assert.match(wheel, /if \(suppressNextClick\)/);
  assert.match(wheel, /if \(draggedThisGesture\)/);
});

test("dashboard display settings keeps rectangular controls and equal-width segments", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  assert.doesNotMatch(dash, /<v-btn-toggle[\s\S]*?\bdivided\b[\s\S]*?<\/v-btn-toggle>/);
  // ZING-28: the pills are gone -- small rounded rectangles on equal-width
  // grid tracks, theme-tinted selected states, visible focus outlines.
  assert.doesNotMatch(dash, /border-radius: 999px/);
  assert.match(dash, /\.feed-display-view-cards \{\s*display: grid;\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(dash, /\.feed-display-seg-row \{\s*display: grid;\s*grid-template-columns: repeat\(5, minmax\(0, 1fr\)\)/);
  assert.match(dash, /\.feed-display-seg-row-six \{\s*grid-template-columns: repeat\(6, minmax\(0, 1fr\)\)/);
  assert.match(dash, /\.feed-display-view-card \{[\s\S]*?border-radius: 10px/);
  assert.match(dash, /\.feed-display-seg \{[\s\S]*?border-radius: 8px/);
  assert.match(dash, /\.feed-display-view-card\.is-selected \{[\s\S]*?--v-theme-primary/);
  assert.match(dash, /\.feed-display-seg\.is-selected \{[\s\S]*?--v-theme-primary/);
  assert.match(dash, /:focus-visible \{[\s\S]*?outline: 2px solid rgb\(var\(--v-theme-primary\)\)/);
  // ZING-34: the five preset segments became POCKET visual option cards -- the
  // shared primitive, shrunk for the popover -- still writing the shared
  // record through `setFeedGridPreset` inside a radiogroup container.
  assert.match(dash, /class="vo-card-row vo-card-row--pocket" role="radiogroup"/);
  assert.match(dash, /variant="pocket"/);
  assert.match(dash, /:selected="feedGridPresetValue === opt\.value"/);
  assert.match(dash, /@select="setFeedGridPreset\(opt\.value\)"/);
  // The custom fine-tune area keeps its session-gated segments unchanged.
  assert.match(dash, /v-if="feedGridCustomOpen" class="feed-display-custom"/);
});

test("the top bar language entry is the monochrome MDI globe with localized labels", () => {
  // ZING-31: the user confirmed the language entry shows a globe -- first as
  // a colour emoji, then (AB arbitration) as the monochrome MDI mdi-web so the
  // icon inherits the button's currentColor like the neighbouring theme /
  // notice / account buttons. The gear is gone either way.
  const topBar = read("./src/layouts/AppTopBar.vue");
  assert.doesNotMatch(topBar, /mdi-cog-outline/);
  assert.match(topBar, /icon="mdi-web"/);
  assert.match(topBar, /class="topbar-lang-btn"/);
  // No colour-emoji residue: the glyph span, the emoji font stack and the
  // manual box override that existed while the emoji was the glyph.
  assert.doesNotMatch(topBar, /topbar-lang-glyph/);
  assert.doesNotMatch(topBar, /Apple Color Emoji/);
  assert.doesNotMatch(topBar, /🌐/);
  // The localized tooltip and accessible name live on the button.
  assert.match(topBar, /:title="t\('topbar\.language\.switch'\)"/);
  assert.match(topBar, /:aria-label="t\('topbar\.language\.switch'\)"/);
  // Theme / notice buttons and the current-language highlight stay untouched.
  assert.match(topBar, /:icon="themeModeIcon"/);
  assert.match(topBar, /icon="mdi-bell-outline"/);
  assert.match(topBar, /:active="lang === opt\.value"/);
  for (const locale of ["zh", "en"]) {
    const dict = JSON.parse(read(`./src/i18n/${locale}.json`));
    assert.ok(
      String(dict["topbar.language.switch"] || "").trim(),
      `${locale} carries the switch-language label`,
    );
  }
});

test("main UI action controls stay small-radius rectangles while tags and badges keep their pill form", () => {
  // The unlayered global rule outranks Vuetify's layered 4px base AND the
  // 50% circle it gives icon-only buttons: every action button stays a small
  // rounded rectangle, so no control is a forced pill.
  const css = read("./src/styles/app.css");
  assert.match(css, /\.v-btn \{[\s\S]*?border-radius: 8px/);
  // Reader quick-settings segmented toggles are equal-width options.
  const rqs = read("./src/components/reader/ReaderQuickSettings.vue");
  assert.match(rqs, /\.v-btn-toggle \.v-btn\) \{[\s\S]*?flex: 1 1 0/);
  // The library display-mode and Xp chart toggles carry no pill radius of
  // their own (the global 8px rule covers them).
  for (const file of ["./src/views/settings/LocalLibSettingsPage.vue", "./src/views/XpPage.vue"]) {
    assert.doesNotMatch(read(file), /border-radius: 999px/);
  }
  // Clickable tag pills and info badges intentionally KEEP the capsule form
  // -- the audit must not have swept them into the rectangle rule.
  const preview = read("./src/components/dashboard/PreviewCard.vue");
  assert.match(preview, /\.tag-namespace-pill \{[\s\S]*?border-radius: 999px/);
  assert.match(preview, /\.preview-thumb-label \{[\s\S]*?border-radius: 999px/);
});

test("mobile PreviewCard follows the scaled preview pane instead of raw viewport units", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  assert.match(dash, /\.mobile-preview-fullscreen \{[\s\S]*?width: 100%;[\s\S]*?max-width: 100%;[\s\S]*?min-width: 0/);
  assert.match(dash, /\.mobile-preview-body :deep\(\.preview-card\) \{[\s\S]*?width: 100%;[\s\S]*?max-width: 100%;[\s\S]*?min-width: 0/);
  assert.doesNotMatch(dash, /\.mobile-preview-body :deep\(\.preview-card\) \{[\s\S]*?width: 100vw/);
});

test("sidebar exposes the real GitHub issues feedback link", () => {
  const sidebar = read("./src/layouts/AppSidebar.vue");
  assert.match(sidebar, /href="https:\/\/github\.com\/JBKing514\/ZingLib\/issues"/);
  assert.match(sidebar, /rel="noopener noreferrer"/);
  for (const locale of ["zh", "en"]) {
    const dict = JSON.parse(read(`./src/i18n/${locale}.json`));
    assert.ok(String(dict["nav.feedback"] || "").trim(), `${locale} carries the feedback label`);
  }
});

test("the app shell reserves horizontal touch travel for the sidebar", () => {
  const css = read("./src/styles/app.css");
  assert.match(css, /\.v-main \{[\s\S]*?touch-action: pan-y/);
});

test("dashboard quick actions stay below drawers and preview side panes", () => {
  const css = read("./src/styles/app.css");
  assert.match(css, /\.quick-fab-wrap \{[\s\S]*?z-index: 1000;/);
});

// --- the tablet side pane -------------------------------------------------

test("a left-docked preview pane pushes the feed aside like the right one does", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  const shell = dash.slice(dash.indexOf("dashboardPageShellClass() {"), dash.indexOf("longPressPickerStyle() {"));

  // Both sides have to be declared, because the CSS keys itself off these names.
  assert.match(shell, /"tablet-preview-open-right":/, "the right side is still declared");
  assert.match(shell, /"tablet-preview-open-left":/, "and so is the left");

  // The shell gives up the pane width on whichever side the drawer docked.
  // Before this, only the right side padded: the left drawer floated *over* the
  // first column of cards while the right one moved them out of the way.
  assert.match(dash, /\.dashboard-page-shell\.tablet-preview-open-right \{\s*\n\s*padding-right: var\(--tablet-preview-pane-width\);/);
  assert.match(dash, /\.dashboard-page-shell\.tablet-preview-open-left \{\s*\n\s*padding-left: var\(--tablet-preview-pane-width\);/);

  // ZING-47 AB round 3: the left drawer is docked against the sidebar's ACTUAL
  // occupied width (`--v-layout-left`), not a fixed rail origin -- it must not
  // claim width twice over nor overlap the gallery when the sidebar occupies
  // nothing.
  assert.match(dash, /\.mobile-preview-fullscreen\.tablet-preview-drawer\.drawer-left \{[\s\S]*?left: var\(--v-layout-left, 0px\);/);
  assert.match(dash, /\.mobile-preview-fullscreen\.tablet-preview-drawer\.drawer-left \{[\s\S]*?right: auto;/);

  // The two sides are mutually exclusive: a side cannot pad both ways.
  // ZING-47: the side-pane test covers the tablet drawer AND the dual-pane
  // panel, so the shell classes key off `isSidePanePreview`.
  assert.match(shell, /"tablet-preview-open-right": this\.isSidePanePreview && this\.showMobilePreview && this\.effectiveHandedness !== "left"/);
  assert.match(shell, /"tablet-preview-open-left": this\.isSidePanePreview && this\.showMobilePreview && this\.effectiveHandedness === "left"/);
});

test("closing the preview pane never resurrects the previous gallery's card", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  const close = dash.slice(dash.indexOf("closeMobilePreview() {"), dash.indexOf("openHomeItem(item) {"));

  // The pane is torn down from local state first, then the URL is corrected. The
  // other order (`router.back()` and hope) let the route watcher re-resolve a
  // `pv` that was still present, sliding the previous gallery's card back in.
  const clearAt = close.indexOf("this.mobilePreviewItem = null;");
  const routeAt = close.indexOf("this.$router.replace(");
  assert.ok(clearAt > -1 && routeAt > -1, "both steps must exist");
  assert.ok(clearAt < routeAt, "clear the pane before touching the route");

  // ZING-19: the close funnels through `_teardownPreviewRoute`. The entry
  // THIS page pushed on first open is POPPED (one Back closes the pane
  // without replaying every preview card); entries nobody pushed (reload,
  // deep link, origin-reopen) are REWRITTEN -- back then would land on a
  // route that still carries a `pv`.
  assert.match(close, /this\._teardownPreviewRoute\(\);/, "the close funnels through the shared teardown");
  assert.match(close, /this\._previewHistoryPushed === true/, "back pops only the page-owned entry");
  assert.match(close, /\$router\.back\(\)/, "the owned entry is popped, not replayed card by card");
  assert.match(close, /this\._previewHistoryPushed = false;/, "ownership is consumed by the close");
  // The bounded back fallback stays short and sequence-guarded; the historic
  // 320ms pane timer is gone.
  assert.match(close, /PREVIEW_BACK_FALLBACK_MS/);

  // A slower earlier close must not cancel a later one's cleanup.
  assert.match(close, /_previewCloseSeq/, "closes are sequenced");
});

// --- metadata edits have to reach the open pane ---------------------------

test("a hydrated row is folded into the open preview instead of calling a ghost", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  const store = read("./src/stores/dashboardStore.js");

  // `onPreviewHydrated` used to open with `this.applyHydratedEhItem(item)` -- a
  // method that exists nowhere in the tree. The call threw on every hydration, so
  // the merge right after it never ran and an edited card kept its old tags. The
  // dead call is the bug; assert it is gone, not merely unused.
  assert.doesNotMatch(dash, /applyHydratedEhItem/, "the phantom EH-era call must not come back");

  // `applyReaderOriginRestore(` (not `applyReaderOriginRestore() {`): the
  // method grew an options parameter, and the marker must keep finding the
  // definition rather than the call in mounted() above it.
  const handlerStart = dash.indexOf("onPreviewHydrated(item) {");
  const handler = dash.slice(handlerStart, dash.indexOf("applyReaderOriginRestore(", handlerStart));
  assert.match(handler, /this\.patchHomeItem\(item\)/, "the rows are patched by identity");
  assert.match(handler, /_mergeHydratedItem\(this\.mobilePreviewItem, item\)/, "and the open pane is refreshed");
  assert.match(handler, /_mergeHydratedItem\(this\.tempMobileItem, item\)/, "including the snapshot that shadows the feed");
  assert.match(handler, /_mergeHydratedItem\(this\.desktopHoverPreviewItem, item\)/, "and the desktop hover pane");

  // The store owns the patch, and it must be in the public surface the page's
  // `setup()` returns -- otherwise the call is another silent undefined.
  assert.match(store, /function patchHomeItem\(item\) \{/);
  assert.match(store, /^\s*patchHomeItem,$/m, "patchHomeItem must be exported from the store");

  // `Array.prototype.map` mutates nothing; a patch that assigned into the old
  // array would leave the reactive rows untouched.
  assert.match(store, /items: \(stateRef\.value\?\.items \|\| \[\]\)\.map\(/, "patch by rebuilding the rows");
});

test("an edit-mode save re-points the open pane at the new row", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  const apply = dash.slice(dash.indexOf("async onPreviewMetaUpdated(payload) {"), dash.indexOf("findMetaTargetItem(arcid) {"));

  // The pane holds `tempMobileItem`, which shadows the feed. Both the patched
  // row and the pane must follow the edit, or the card keeps showing what the
  // user just changed.
  assert.match(apply, /this\.refreshOpenPreviewFromArcids\(arcid\);/, "the happy path re-points the pane at the patched row");
  assert.match(apply, /await this\.resetHomeFeed\(\)/, "the fallback branch reloads the feed");
  assert.match(apply, /this\.refreshOpenPreviewFromFeed\(\)/, "and the open pane is re-resolved");

  const refresh = dash.slice(dash.indexOf("refreshOpenPreviewFromFeed() {"), dash.indexOf("async onPreviewApplyTagFilter(payload) {"));
  assert.match(refresh, /findPreviewItemByKey\(pv\)/, "it looks the row up by identity");
  assert.match(refresh, /this\.tempMobileItem = hit;/, "the shadowing snapshot is replaced, not left stale");
  assert.match(refresh, /return;/, "with no open pane it is a no-op");
});

// --- ZING-17: the zero-black-screen preview pane ---------------------------

test("the preview pane's first frame is opaque, composited and docked", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  // Opaque surfaces: the old 0.98 alpha blended the page underneath into the
  // pane's first frame, which on OLED read as a black flash behind the card.
  assert.match(dash, /\.mobile-preview-fullscreen \{[\s\S]*?background: rgb\(var\(--v-theme-background\)\);/);
  assert.match(dash, /\.mobile-preview-fullscreen \{[\s\S]*?transform: translateZ\(0\);/);
  assert.match(dash, /\.mobile-preview-fullscreen \{[\s\S]*?will-change: transform;/);
  assert.match(dash, /\.mobile-preview-fullscreen \{[\s\S]*?isolation: isolate;/);
  assert.match(dash, /\.mobile-preview-fullscreen\.tablet-preview-drawer \{[\s\S]*?background: rgb\(var\(--v-theme-surface\)\);/);
  assert.match(dash, /\.mobile-preview-toolbar \{[\s\S]*?background: rgb\(var\(--v-theme-surface\)\);/);
  assert.match(dash, /\.mobile-preview-body \{[\s\S]*?background: rgb\(var\(--v-theme-background\)\);/);
  // The ENTER states sit docked and opaque -- an off-screen / transparent
  // first frame is the black flash the zero-black open removes.
  assert.match(dash, /\.preview-slide-up-enter-from \{\s*transform: translateY\(8px\);\s*opacity: 1;\s*\}/);
  assert.match(dash, /\.preview-slide-side-enter-from\.mobile-preview-fullscreen\.tablet-preview-drawer\.drawer-right \{\s*transform: translate3d\(8px, 0, 0\);\s*opacity: 1;\s*\}/);
  assert.match(dash, /\.preview-slide-side-enter-from\.mobile-preview-fullscreen\.tablet-preview-drawer\.drawer-left \{\s*transform: translate3d\(-8px, 0, 0\);\s*opacity: 1;\s*\}/);
  // The leave keeps the full exit slide.
  assert.match(dash, /\.preview-slide-side-leave-to\.mobile-preview-fullscreen\.tablet-preview-drawer\.drawer-right \{\s*transform: translate3d\(100%, 0, 0\);/);
  assert.match(dash, /\.preview-slide-up-leave-to \{\s*transform: translateY\(24px\);\s*opacity: 0;\s*\}/);
});
