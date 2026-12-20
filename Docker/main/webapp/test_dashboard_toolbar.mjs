// ZING-32: the gallery toolbar contract -- ONE space-between row carrying the
// folder/privacy switches and the view-settings + upload actions, the upload
// button reusing the app-wide picker through `useUploadDialogStore`, the
// view-settings entry stepping back tonally, and sort / filter / view settings
// / upload sharing ONE geometry contract (height, 8px radius, 18px glyph).
//
// Source-text contracts in the house style: the view is a 5.5k-line SFC, so
// these assertions pin the markup / handler / CSS shapes the CDP run measures
// on desktop, phone and duo -- a regression that splits the row back into two
// lines, re-implements the picker or drifts the button geometry apart fails
// here before a browser is involved.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

test("ZING-32: the switches and the view/upload actions share ONE space-between row", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  assert.match(dash, /<div class="home-toolbar-row">/);
  assert.match(dash, /\.home-toolbar-row \{[\s\S]*?justify-content: space-between/);
  assert.match(dash, /\.home-toolbar-row \{[\s\S]*?flex-wrap: nowrap/);
  // The switch slot only exists on the local gallery tab ...
  assert.match(dash, /<div v-if="homeTab === 'local_gallery'" class="home-switch-slot">/);
  // ... and tabs without it keep the action group right-aligned through the
  // slot's own margin-left:auto, so no blank row is left behind.
  assert.match(dash, /<div class="home-action-slot">/);
  assert.match(dash, /\.home-action-slot \{[\s\S]*?margin-left: auto/);
  // The old two-row arrangement (right-aligned display row above a separate
  // switch row) is gone entirely.
  assert.doesNotMatch(dash, /home-tab-row/);
  assert.doesNotMatch(dash, /duo-switch-row/);
  // The switches keep their existing bindings inside the slot.
  assert.match(dash, /class="home-switch-slot">[\s\S]{0,900}?@update:model-value="localGalleryMode = \$event \? 'folder' : 'flat'"/);
  assert.match(dash, /class="home-switch-slot">[\s\S]{0,1600}?@update:model-value="setPrivateMode\(\$event\)"/);
});

test("ZING-32: the upload button reuses the app-wide dialog, never a second picker", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  // Solid primary flat button, icon + localized label.
  assert.match(dash, /class="home-tool-btn home-upload-btn flex-shrink-0"[\s\S]{0,400}?color="primary"[\s\S]{0,200}?variant="flat"[\s\S]{0,200}?prepend-icon="mdi-upload"/);
  assert.match(dash, /<span class="home-upload-label">\{\{ t\('home\.toolbar\.upload'\) \}\}<\/span>/);
  // The localized tooltip and accessible name live on the button itself, so
  // they survive the narrow-screen label drop.
  const upload = dash.slice(
    dash.indexOf('class="home-tool-btn home-upload-btn'),
    dash.indexOf("</v-btn>", dash.indexOf("home-upload-btn")),
  );
  assert.match(upload, /:title="t\('home\.toolbar\.upload'\)"/);
  assert.match(upload, /:aria-label="t\('home\.toolbar\.upload'\)"/);
  assert.match(upload, /@click="openHomeUploadDialog"/);
  // The handler funnels through the shared store: folder mode aims at the
  // directory being browsed (normalized exactly like the folder scroll key),
  // every other tab at the library root; a successful import refreshes the feed.
  const handler = dash.slice(dash.indexOf("openHomeUploadDialog() {"), dash.indexOf("onCardClick(item) {"));
  assert.match(handler, /homeTab === "local_gallery" && this\.isLocalFolderMode\(\)/);
  assert.ok(
    handler.includes('replace(/\\\\/g, "/").replace(/^\\/+|\\/+$/g, "");'),
    "the folder path is normalized the same way as the folder scroll key",
  );
  assert.match(handler, /useUploadDialogStore\(\)\.openDialog\(target, \(\) => \{/);
  assert.match(handler, /resetHomeFeed\(\)\.catch\(\(\) => null\)/);
  // No second dialog mount and no re-implemented upload logic in this view.
  assert.doesNotMatch(dash, /<LocalUploadDialog/);
});

test("ZING-32: view settings steps back tonal while upload stays the solid primary", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  const display = dash.slice(
    dash.indexOf('class="home-tool-btn home-display-btn'),
    dash.indexOf("</v-btn>", dash.indexOf("home-display-btn")),
  );
  assert.match(display, /variant="tonal"/, "the entry is a low-saturation tonal button");
  assert.doesNotMatch(display, /variant="flat"/, "the entry no longer competes as solid primary");
  assert.doesNotMatch(display, /rounded="lg"/, "the radius comes from the shared contract");
  assert.match(display, /color="primary"/);
  // The chevron and the panel behaviour stay exactly as they were.
  assert.match(display, /class="home-display-btn-chevron"/);
  assert.match(dash, /v-model="displaySettingsOpen"[\s\S]{0,200}:close-on-content-click="false"/);
});

test("ZING-32: the four toolbar buttons share ONE geometry contract", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  // Every toolbar action (desktop and phone branches) carries the contract.
  assert.match(dash, /class="home-tool-btn home-sort-btn"/);
  assert.match(dash, /class="home-tool-btn home-filter-btn"/);
  assert.match(dash, /class="home-tool-btn home-display-btn flex-shrink-0"/);
  assert.match(dash, /class="home-tool-btn home-upload-btn flex-shrink-0"/);
  assert.equal(
    dash.split('class="home-tool-btn mobile-action-btn"').length - 1,
    2,
    "the phone sort / filter buttons carry the contract too",
  );
  // One height, 8px small-radius rectangle, 18px primary glyph ...
  assert.match(dash, /\.home-tool-btn \{[\s\S]*?height: 40px;[\s\S]*?border-radius: 8px;/);
  assert.match(dash, /\.home-tool-btn :deep\(\.v-icon\) \{[\s\S]*?font-size: 18px/);
  // ... while the view-settings chevron stays a 14px accessory.
  assert.match(dash, /\.home-tool-btn :deep\(\.v-icon\.home-display-btn-chevron\) \{[\s\S]*?font-size: 14px/);
  // The duo grid grows all four together instead of drifting sort/filter apart.
  assert.match(dash, /\.duo-header \.home-tool-btn \{[\s\S]*?height: 44px !important;/);
  const duoSortFilter = dash.indexOf(".duo-header .home-sort-btn,");
  const duoRule = dash.slice(duoSortFilter, dash.indexOf("}", duoSortFilter));
  assert.doesNotMatch(duoRule, /height/, "the duo height lives on the shared contract only");
});

test("ZING-32: narrow surfaces drop the upload label, keeping a11y and square icon geometry", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  // The row is a size container: the drop keys off the row's OWN width, so a
  // duo half-panel or a narrow window behaves like phone portrait instead of
  // trusting the device type.
  assert.match(dash, /\.home-toolbar-row \{[\s\S]*?container-type: inline-size;/);
  assert.match(dash, /@container \(max-width: 520px\) \{[\s\S]*?\.home-upload-label \{\s*display: none;\s*\}/);
  // The icon-only button stays square and centered, matching the icon-only
  // sort / filter keys; the localized title / aria-label stay on the button.
  assert.match(dash, /@container \(max-width: 520px\) \{[\s\S]*?\.home-upload-btn \{[\s\S]*?width: 40px[\s\S]*?justify-content: center/);
});

test("ZING-32: the duo grid tracks the merged row as ONE item in the right half", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  assert.match(dash, /\.duo-header \.home-toolbar-row \{[\s\S]*?grid-column: 4 \/ 6;[\s\S]*?grid-row: 2;/);
  assert.match(dash, /\.duo-header \.home-toolbar-row \{[\s\S]*?margin-top: 0 !important;/);
  // The five-track hinge geometry itself is untouched (test_duo_feed_grid pins it).
  assert.match(dash, /\.duo-header \{[\s\S]*?grid-template-columns: 1fr 1fr var\(--duo-hinge, 27px\) 1fr 1fr;/);
});

test("ZING-32: zh/en carry the toolbar upload label", () => {
  for (const locale of ["zh", "en"]) {
    const dict = JSON.parse(read(`./src/i18n/${locale}.json`));
    assert.ok(String(dict["home.toolbar.upload"] || "").trim(), `${locale} carries home.toolbar.upload`);
  }
  assert.equal(JSON.parse(read("./src/i18n/zh.json"))["home.toolbar.upload"], "上传");
  assert.equal(JSON.parse(read("./src/i18n/en.json"))["home.toolbar.upload"], "Upload");
});
