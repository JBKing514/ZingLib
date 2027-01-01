// ZING-32: the gallery toolbar contract -- ONE space-between row carrying the
// folder/privacy switches and the view-settings + upload actions, the upload
// button reusing the app-wide picker through `useUploadDialogStore`, the
// view-settings entry stepping back tonally, and sort / filter / view settings
// / upload sharing ONE geometry contract (height, 8px radius, 18px glyph).
//
// AB round 1 adds three contracts: the icon-only upload key centres its glyph
// through a default-slot face (no residual `prepend-icon` margins) and stays
// a true square via the shared `--home-tool-btn-size` variable (40px, 44px in
// duo); the switch labels are NEVER hidden on narrow surfaces (the row's
// `wrap` is the allowed last-resort fallback instead); and the narrow tiers
// key off the row's own width.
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
  // `wrap` is the plan's last-resort fallback: a phone row physically cannot
  // carry labelled switches AND the action group on ONE line, so the action
  // group drops below instead of the switch labels being hidden.
  assert.match(dash, /\.home-toolbar-row \{[\s\S]*?flex-wrap: wrap/);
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
  assert.match(dash, /class="home-tool-btn home-upload-btn flex-shrink-0"[\s\S]{0,400}?color="primary"[\s\S]{0,200}?variant="flat"/);
  assert.match(dash, /<span class="home-upload-label">\{\{ t\('home\.toolbar\.upload'\) \}\}<\/span>/);
  // The localized tooltip and accessible name live on the button itself, so
  // they survive the narrow-screen label drop.
  const upload = dash.slice(
    dash.indexOf('class="home-tool-btn home-upload-btn'),
    dash.indexOf("</v-btn>", dash.indexOf("home-upload-btn")),
  ).replace(/<!--[\s\S]*?-->/g, "");
  assert.match(upload, /:title="t\('home\.toolbar\.upload'\)"/);
  assert.match(upload, /:aria-label="t\('home\.toolbar\.upload'\)"/);
  assert.match(upload, /@click="openHomeUploadDialog"/);
  // AB round 1: the glyph lives in the DEFAULT slot inside a centring face --
  // a residual `prepend-icon` keeps Vuetify's asymmetric margins and pushes
  // the icon off-centre once the label drops.
  assert.doesNotMatch(upload, /prepend-icon/, "no prepend-icon margin survives the icon-only state");
  assert.match(
    upload,
    /<span class="home-upload-btn-face">\s*<v-icon aria-hidden="true">mdi-upload<\/v-icon>\s*<span class="home-upload-label">/,
  );
  assert.match(
    dash,
    /\.home-upload-btn-face \{[\s\S]*?display: inline-flex;[\s\S]*?justify-content: center;/,
    "the face centres its children, so a lone icon auto-centres",
  );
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
  // ZING-48: the phone branch's buttons ALSO carry the duo grid placement
  // classes, so the 900-959px window (mobile branch + active band) puts them
  // in the left-screen tracks instead of pushing them onto the seam.
  assert.equal(
    dash.split('class="home-tool-btn mobile-action-btn home-sort-btn"').length - 1,
    1,
    "the phone sort button carries the contract and the duo placement",
  );
  assert.equal(
    dash.split('class="home-tool-btn mobile-action-btn home-filter-btn"').length - 1,
    1,
    "the phone filter button carries the contract and the duo placement",
  );
  // One height, 8px small-radius rectangle, 18px primary glyph ...
  // ... carried by ONE size variable so the icon-only upload key stays a true
  // square on every surface (40x40, and 44x44 inside the duo grid).
  assert.match(dash, /\.home-tool-btn \{[\s\S]*?--home-tool-btn-size: 40px;[\s\S]*?height: var\(--home-tool-btn-size\);[\s\S]*?border-radius: 8px;/);
  assert.match(dash, /\.home-tool-btn :deep\(\.v-icon\) \{[\s\S]*?font-size: 18px/);
  // ... while the view-settings chevron stays a 14px accessory.
  assert.match(dash, /\.home-tool-btn :deep\(\.v-icon\.home-display-btn-chevron\) \{[\s\S]*?font-size: 14px/);
  // The duo grid grows all four together instead of drifting sort/filter apart.
  assert.match(dash, /\.duo-header \.home-tool-btn \{[\s\S]*?--home-tool-btn-size: 44px;/);
  const duoSortFilter = dash.indexOf(".duo-header .home-sort-btn,");
  const duoRule = dash.slice(duoSortFilter, dash.indexOf("}", duoSortFilter));
  assert.doesNotMatch(duoRule, /height/, "the duo height lives on the shared contract only");
  const duoToolRule = dash.indexOf(".duo-header .home-tool-btn {");
  assert.doesNotMatch(
    dash.slice(duoToolRule, dash.indexOf("}", duoToolRule)),
    /height:/,
    "the duo rule only re-sizes the shared variable, never a bare height",
  );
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
  assert.match(dash, /@container \(max-width: 520px\) \{[\s\S]*?\.home-upload-btn \{[\s\S]*?width: var\(--home-tool-btn-size\)[\s\S]*?justify-content: center/);
  // AB round 1: the switch labels are NEVER hidden on narrow surfaces -- the
  // 400px tier only tightens them; hiding them was the round-1 blocker.
  const tier400 = dash.slice(dash.indexOf("@container (max-width: 400px) {"), dash.indexOf("@container (max-width: 400px) {") + 500);
  assert.match(tier400, /\.home-switch-slot \{[\s\S]*?gap: 4px 10px/, "the narrow tier tightens the switch gap");
  assert.match(tier400, /\.home-switch-slot :deep\(\.v-label\) \{[\s\S]*?font-size: 0\.8125rem/, "the narrow tier keeps the labels, only tightening");
  assert.doesNotMatch(tier400, /clip: rect\(0 0 0 0\)/, "no visually-hidden clip on the switch labels");
  assert.doesNotMatch(tier400, /position: absolute/, "no out-of-flow hiding of the switch labels");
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
