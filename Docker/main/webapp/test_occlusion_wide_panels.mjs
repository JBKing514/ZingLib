// ZING-49: source / style contract for the occlusion-safe reader, toolbox,
// XP map and global surfaces. The pure dock-side rule is tested in
// test_dual_pane_layout.mjs; these pin the shared wiring so a later refactor
// cannot quietly drop a surface back onto the hinge.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const CSS = read("./src/styles/app.css");
const DOCK = read("./src/composables/useOcclusionDock.js");

function cssRule(source, selectorFragment) {
  const at = source.indexOf(selectorFragment);
  if (at < 0) return "";
  const start = source.lastIndexOf("}", at);
  const open = source.indexOf("{", at);
  const close = source.indexOf("}", open);
  return source.slice(at, close + 1);
}

test("ZING-49: the shared dock composable reads the existing probe and hand preference only", () => {
  assert.match(DOCK, /import \{ useDualScreen \} from "\.\/useDualScreen"/);
  assert.match(DOCK, /occludedDockSide/);
  assert.match(DOCK, /screenBounds/);
  assert.match(DOCK, /REC_PREVIEW_DRAWER_SIDE/);
  assert.match(DOCK, /occludedDockSide\(pref, defaultSide\)/);
  assert.match(DOCK, /occ-dock-\$\{side\.value\}/);
  // No second device detection or geometry resolver exists here.
  assert.doesNotMatch(DOCK, /getWindowSegments|devicePosture|userAgentData|resolveDualPaneLayout|isFoldableGeometry/);
});

test("ZING-49: pre-login full-screen layers dock deterministically and span the window", () => {
  const auth = read("./src/components/AuthGate.vue");
  assert.match(auth, /content-class="global-fullscreen-layer"/);
  assert.match(auth, /:class="dockClass"/);
  assert.match(auth, /useOcclusionDock\(\{ defaultSide: "left" \}\)/);

  const wizard = read("./src/components/SetupWizard.vue");
  assert.match(wizard, /content-class="global-fullscreen-layer"/);
  assert.match(wizard, /class="setup-wizard-safe" :class="dockClass"/);
  assert.match(wizard, /useOcclusionDock\(\{ defaultSide: "left" \}\)/);

  // The overlay content wrapper is explicitly restored to the full viewport
  // so the login / recovery / wizard background + scrim still span both sides.
  assert.match(CSS, /\.v-dialog > \.v-overlay__content\.global-fullscreen-layer\s*\{[^}]*left:\s*0 !important/);
  assert.match(CSS, /\.v-dialog > \.v-overlay__content\.global-fullscreen-layer\s*\{[^}]*width:\s*100% !important/);

  // The auth layout axis in Vuetify is column: horizontal docking overrides
  // align-items (not justify-content), and the tall card scrolls inside the
  // viewport instead of clipping the submit button.
  const authLeft = cssRule(CSS, ".auth-gate-wrap.occ-dock-left");
  assert.match(authLeft, /align-items:\s*flex-start !important/);
  assert.match(CSS, /\.auth-gate-wrap\.occ-dock-right\s*\{[^}]*align-items:\s*flex-end !important/s);
  assert.match(CSS, /\.auth-gate-wrap\.occ-dock-left,\s*\nhtml\.duo-occluded \.auth-gate-wrap\.occ-dock-right\s*\{[^}]*overflow-y:\s*auto/s);
  assert.match(CSS, /\.auth-gate-wrap\.occ-dock-left \.auth-gate-card\s*\{[^}]*width:\s*min\(460px, calc\(var\(--hinge-left-width, 50%\) - 48px\)\)/);
  assert.match(CSS, /\.auth-gate-wrap\.occ-dock-right \.auth-gate-card\s*\{[^}]*width:\s*min\(460px, calc\(var\(--hinge-right-width, 50%\) - 48px\)\)/);

  assert.match(CSS, /\.setup-wizard-safe\.occ-dock-left\s*\{[^}]*width:\s*calc\(var\(--hinge-left-width, 50%\) - 32px\)/);
  assert.match(CSS, /\.setup-wizard-safe\.occ-dock-right\s*\{[^}]*width:\s*calc\(var\(--hinge-right-width, 50%\) - 32px\)/);
  assert.match(CSS, /\.setup-wizard-safe\.occ-dock-right\s*\{[^}]*margin-left:\s*calc\(var\(--hinge-left-width, 50%\) \+ var\(--hinge-gap, 27px\)\)/);
});

test("ZING-49: toolbox and XP pages dock as one column, subtracting permanent sidebar occupancy", () => {
  const tools = read("./src/views/ToolsPage.vue");
  assert.match(tools, /class="tools-page occ-safe" :class="dockClass"/);
  assert.match(tools, /useOcclusionDock\(\{ defaultSide: "right" \}\)/);

  const xp = read("./src/views/XpPage.vue");
  assert.match(xp, /class="xp-page occ-safe" :class="dockClass"/);
  assert.match(xp, /useOcclusionDock\(\{ defaultSide: "right" \}\)/);

  // The page anchors for CDP / style rules exist and are not ambiguous.
  assert.match(read("./src/views/tools/FileManagerPage.vue"), /class="pa-4 file-manager-page"/);
  assert.match(read("./src/views/tools/MetadataEditorPage.vue"), /class="pa-4 metadata-editor"/);
  assert.match(read("./src/views/AuditPage.vue"), /<v-row class="audit-page">/);
  assert.match(read("./src/views/ControlPage.vue"), /<div class="control-page">/);

  // Left screen subtracts the permanent sidebar; right screen is translated
  // past the hinge and the content container's left inset is neutralised.
  assert.match(CSS, /\.occ-safe\.occ-dock-left\s*\{[^}]*max-width:\s*calc\(var\(--hinge-left-width, 50%\) - var\(--v-layout-left, 0px\) - 48px\)/);
  assert.match(CSS, /\.occ-safe\.occ-dock-right\s*\{[^}]*max-width:\s*calc\(var\(--hinge-right-width, 50%\) - 48px\)/);
  assert.match(CSS, /\.occ-safe\.occ-dock-right\s*\{[^}]*margin-left:\s*calc\(var\(--hinge-left-width, 50%\) \+ var\(--hinge-gap, 27px\) - var\(--v-layout-left, 0px\)\)/);

  // Grid columns stack full width under a band; tables scroll inside the side.
  assert.match(CSS, /\.occ-safe \.v-row > \.v-col\s*\{[^}]*flex:\s*0 0 100% !important/);
  assert.match(CSS, /\.occ-safe \.v-table__wrapper\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(CSS, /\.occ-safe \.v-list-item-title,\s*\nhtml\.duo-occluded \.occ-safe \.v-list-item-subtitle/);

  // ZING-49 AB: metadata row-inline teleported menus reuse the shared geometry
  // on the clipped trigger rect, pick the trigger screen, avoid the seam via
  // bottom start / bottom end, cap to the space available on that side, and
  // wrap option text inside it.
  const meta = read("./src/views/tools/MetadataEditorPage.vue");
  assert.match(meta, /import \{ useOcclusionDock \} from "\.\.\/\.\.\/composables\/useOcclusionDock"/);
  assert.match(meta, /import \{ screenBounds, screenForRect \} from "\.\.\/\.\.\/utils\/dualPaneLayout"/);
  assert.match(meta, /const \{ occluded: dockOccluded, geometry: dockGeometry \} = useOcclusionDock/);
  assert.match(meta, /const clip = root\?\.closest\?\.\("\.v-table__wrapper"\)/);
  assert.match(meta, /const side = screenForRect\(rect, geo\)/);
  assert.match(meta, /const bounds = screenBounds\(geo, side\)/);
  assert.match(meta, /location: alignEnd \? "bottom end" : "bottom start"/);
  assert.match(meta, /maxWidth: `\$\{Math\.max\(80, available\)\}px`/);
  assert.match(meta, /contentClass: `inline-row-menu inline-row-menu--\$\{m\.side\}`/);
  assert.match(meta, /menu-props="inlineMenuProps\('category', item\.arcid\)"/);
  assert.match(meta, /menu-props="inlineMenuProps\('ns', item\.arcid\)"/);
  assert.match(CSS, /\.inline-row-menu--left\s*\{[^}]*left:\s*auto !important[^}]*right:\s*calc\(var\(--hinge-right-width, 50%\) \+ var\(--hinge-gap, 27px\) \+ 12px\) !important[^}]*max-width:\s*calc\(var\(--hinge-left-width, 50%\) - 24px\) !important/s);
  assert.match(CSS, /\.inline-row-menu--right\s*\{[^}]*left:\s*calc\(var\(--hinge-left-width, 50%\) \+ var\(--hinge-gap, 27px\) \+ 12px\) !important[^}]*right:\s*auto !important[^}]*max-width:\s*calc\(var\(--hinge-right-width, 50%\) - 24px\) !important/s);
  assert.match(CSS, /\.inline-row-menu \.v-list\s*\{[^}]*padding-right:\s*16px/);
  assert.match(CSS, /\.inline-row-menu \.v-list-item-title,\s*\nhtml\.duo-occluded \.inline-row-menu \.v-list-item-subtitle\s*\{[^}]*white-space:\s*normal/s);
});

test("ZING-49: tool dialogs and global dialogs dock to the chosen side explicitly", () => {
  const file = read("./src/views/tools/FileManagerPage.vue");
  assert.match(file, /useOcclusionDock\(\{ defaultSide: "right" \}\)/);
  assert.match(file, /occ-modal--\$\{dockSide\.value\}/);
  assert.equal((file.match(/:content-class="modalClass"/g) || []).length, 6, "all six file-manager dialogs dock explicitly");

  const upload = read("./src/components/tools/LocalUploadDialog.vue");
  assert.match(upload, /useOcclusionDock\(\{ defaultSide: "right" \}\)/);
  assert.match(upload, /:content-class="modalClass"/);

  const changelog = read("./src/components/ChangelogDialog.vue");
  assert.match(changelog, /useOcclusionDock\(\{ defaultSide: "right" \}\)/);
  assert.match(changelog, /:content-class="modalClass"/);

  assert.match(CSS, /\.v-dialog > \.v-overlay__content\.occ-modal--left\s*\{[^}]*left:\s*16px[^}]*width:\s*calc\(var\(--hinge-left-width, 50%\) - 32px\)/s);
  assert.match(CSS, /\.v-dialog > \.v-overlay__content\.occ-modal--right\s*\{[^}]*left:\s*calc\(var\(--hinge-left-width, 50%\) \+ var\(--hinge-gap, 27px\) \+ 16px\)/s);
  assert.match(CSS, /\.v-dialog > \.v-overlay__content\.occ-modal--right\s*\{[^}]*width:\s*calc\(var\(--hinge-right-width, 50%\) - 32px\)/s);
});

test("ZING-49: reader surfaces follow the dock side; double spreads use real segment widths", () => {
  const reader = read("./src/views/ReaderPage.vue");
  assert.match(reader, /<div class="reader-root" :class="dockClass">/);
  assert.match(reader, /useOcclusionDock\(\{ defaultSide: "right" \}\)/);
  // Single / continuous default scaling is untouched: no width/zoom override
  // on the plain .paged-spread or .continuous-image.
  assert.doesNotMatch(CSS, /html\.duo-occluded \.paged-spread\s*\{/);

  assert.match(CSS, /\.paged-spread\.double > \.reader-image:first-child\s*\{[^}]*width:\s*var\(--hinge-left-width, 50%\)/);
  assert.match(CSS, /\.paged-spread\.double > \.reader-image:nth-child\(2\)\s*\{[^}]*width:\s*var\(--hinge-right-width, 50%\)/);
  assert.match(CSS, /\.paged-spread\.double\s*\{[^}]*gap:\s*var\(--hinge-gap, 27px\)/);

  assert.match(CSS, /\.reader-root\.occ-dock-left \.reader-topbar\s*\{[^}]*width:\s*var\(--hinge-left-width, 50%\)/);
  assert.match(CSS, /\.reader-root\.occ-dock-right \.reader-topbar\s*\{[^}]*left:\s*calc\(var\(--hinge-left-width, 50%\) \+ var\(--hinge-gap, 27px\)\)/);

  assert.match(CSS, /\.reader-root\.occ-dock-left \.wheel-bottom\s*\{[^}]*width:\s*var\(--hinge-left-width, 50%\)/);
  assert.match(CSS, /\.reader-root\.occ-dock-right \.wheel-bottom\s*\{[^}]*left:\s*calc\(var\(--hinge-left-width, 50%\) \+ var\(--hinge-gap, 27px\)\)/);
  assert.match(CSS, /\.wheel-bottom \.wheel-slider-bottom\s*\{[^}]*width:\s*100%/);
  assert.match(CSS, /\.wheel-left\s*\{[^}]*max-width:\s*var\(--hinge-left-width, 50%\)/);
  assert.match(CSS, /\.wheel-right\s*\{[^}]*max-width:\s*var\(--hinge-right-width, 50%\)/);
  // ZING-49 review: the quick-settings panel + teleported select menus follow
  // the hand / header trigger side, with each side's REAL width cap.
  const quick = read("./src/components/reader/ReaderQuickSettings.vue");
  assert.match(quick, /<div class="reader-quick-settings" :class="dockClass"/);
  assert.match(quick, /useOcclusionDock\(\{ defaultSide: "right" \}\)/);
  assert.match(quick, /contentClass: dockOccluded\.value\s*\n\s*\? `reader-quick-settings-menu reader-quick-settings-menu--\$\{dockSide\.value\}`/);
  assert.match(CSS, /\.reader-quick-settings\.occ-dock-left\s*\{[^}]*left:\s*max\(10px, env\(safe-area-inset-left\)\)/s);
  assert.match(CSS, /\.reader-quick-settings\.occ-dock-left\s*\{[^}]*width:\s*min\(420px, calc\(var\(--hinge-left-width, 50%\) - 20px\)\)/s);
  assert.match(CSS, /\.reader-quick-settings\.occ-dock-left\s*\{[^}]*right:\s*auto/s);
  assert.match(CSS, /\.reader-quick-settings\.occ-dock-right\s*\{[^}]*right:\s*max\(10px, env\(safe-area-inset-right\)\)/s);
  assert.match(CSS, /\.reader-quick-settings\.occ-dock-right\s*\{[^}]*width:\s*min\(420px, calc\(var\(--hinge-right-width, 50%\) - 20px\)\)/s);
  assert.match(CSS, /\.reader-quick-settings-menu--left\s*\{[^}]*left:\s*16px !important[^}]*max-width:\s*calc\(var\(--hinge-left-width, 50%\) - 32px\) !important/s);
  assert.match(CSS, /\.reader-quick-settings-menu--right\s*\{[^}]*right:\s*16px !important[^}]*max-width:\s*calc\(var\(--hinge-right-width, 50%\) - 32px\) !important/s);

  assert.match(CSS, /\.reader-root\.occ-dock-left \.reader-load-overlay,\s*\nhtml\.duo-occluded \.reader-root\.occ-dock-left \.continuous-overlay\s*\{[^}]*justify-content:\s*flex-start/s);
  assert.match(CSS, /\.reader-root\.occ-dock-right \.reader-load-overlay,\s*\nhtml\.duo-occluded \.reader-root\.occ-dock-right \.continuous-overlay\s*\{[^}]*justify-content:\s*flex-end/s);
  assert.match(CSS, /\.reader-root\.occ-dock-left \.reader-end:not\(\.reader-end-inline\) \.reader-end-hint\s*\{[^}]*max-width:\s*calc\(var\(--hinge-left-width, 50%\) - 32px\)/);
  assert.match(CSS, /\.reader-root\.occ-dock-left \.reader-end-inline\s*\{[^}]*width:\s*calc\(var\(--hinge-left-width, 50%\) - 16px\)/);

  const longpress = read("./src/components/reader/ReaderLongPressSearch.vue");
  assert.match(longpress, /content-class="global-fullscreen-layer"/);
  assert.match(longpress, /:class="\[\{ 'overlay-open': modelValue \}, dockClass\]"/);
  assert.match(longpress, /useOcclusionDock\(\{ defaultSide: "right" \}\)/);
  assert.match(longpress, /:content-class="previewModalClass"/);
  assert.match(CSS, /\.longpress-overlay\.occ-dock-left \.search-sheet\s*\{[^}]*width:\s*var\(--hinge-left-width, 50%\)/);
  assert.match(CSS, /\.longpress-overlay\.occ-dock-right \.search-sheet\s*\{[^}]*width:\s*var\(--hinge-right-width, 50%\)/);
});

test("ZING-49: global top-bar menus stay pinned right; long toast wraps inside its docked side", () => {
  const topbar = read("./src/layouts/AppTopBar.vue");
  assert.equal((topbar.match(/content-class="topbar-menu topbar-menu--right /g) || []).length, 3, "all three top-bar menus carry the right dock class");
  assert.match(CSS, /\.topbar-menu--right\s*\{[^}]*left:\s*auto !important[^}]*right:\s*16px !important[^}]*max-width:\s*calc\(var\(--hinge-right-width, 50%\) - 32px\) !important/s);

  const app = read("./src/App.vue");
  assert.match(app, /:content-class="toastContentClass"/);
  assert.match(app, /app-toast-snackbar \$\{toastDockClass\.value\}/);
  assert.match(CSS, /\.v-overlay__content\.app-toast-snackbar\.occ-dock-left\s*\{[^}]*left:\s*16px !important/);
  assert.match(CSS, /\.v-overlay__content\.app-toast-snackbar\.occ-dock-right\s*\{[^}]*right:\s*16px !important/);
  assert.match(CSS, /\.app-toast-snackbar \.v-snackbar__content\s*\{[^}]*white-space:\s*normal/);
});

test("ZING-49: no new device detection and no behaviour change outside the occluded band", () => {
  // Every target surface uses the shared composable rather than inventing a
  // second device / hinge probe.
  for (const path of [
    "./src/components/AuthGate.vue",
    "./src/components/SetupWizard.vue",
    "./src/views/ToolsPage.vue",
    "./src/views/XpPage.vue",
    "./src/views/tools/FileManagerPage.vue",
    "./src/views/tools/MetadataEditorPage.vue",
    "./src/components/tools/LocalUploadDialog.vue",
    "./src/components/ChangelogDialog.vue",
    "./src/views/ReaderPage.vue",
    "./src/components/reader/ReaderQuickSettings.vue",
    "./src/components/reader/ReaderLongPressSearch.vue",
  ]) {
    const src = read(path);
    assert.match(src, /useOcclusionDock/, `${path} must use the shared dock helper`);
    assert.doesNotMatch(src, /getWindowSegments|devicePosture|userAgentData|resolveDualPaneLayout|isFoldableGeometry/, `${path} must not add device detection`);
  }
  // CSS rules are gated on the real occlusion class; zero-gap foldables and
  // ordinary viewports take the untouched layout paths.
  const at = CSS.indexOf("ZING-49: hinge avoidance");
  assert.ok(at > 0, "the ZING-49 CSS block exists");
  const blockStart = CSS.lastIndexOf("/*", at);
  const block = CSS.slice(blockStart < 0 ? at : blockStart);
  assert.match(block, /html\.duo-occluded /);
  // No selector in the ZING-49 block may start with a bare `.occ-safe` etc
  // without an `html.duo-occluded` ancestor group (comments removed).
  const cssNoComments = block.replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors = cssNoComments.split("}").map((x) => x.split("{")[0]).filter((s) => s.includes(".") || s.includes(":"));
  for (const selectorGroup of selectors) {
    for (const selector of selectorGroup.split(",").map((x) => x.trim()).filter(Boolean)) {
      if (selector.startsWith("@")) continue;
      assert.ok(selector.startsWith("html.duo-occluded"), `ZING-49 CSS selector leaked outside the band gate: ${selector.slice(0, 80)}`);
    }
  }
});
