// ZING-21 / ZING-37: the PreviewCard action row mirrors with the handedness
// setting (REC_PREVIEW_DRAWER_SIDE) and docks by layout context:
// - edge-docked contexts (phone sheet, tablet drawer, duo right panel):
//   right hands get the mirrored right-aligned row (开始阅读 closest to the
//   right thumb, 删除 kept inboard), left hands the plain left-aligned one.
//   ZING-37 moved the phone sheet onto this rule so its action row matches
//   the tablet drawer's handedness alignment;
// - full-width contexts (desktop hover ghost): the standard left-aligned row
//   -- the layout layer pins desktop handedness to RIGHT upstream, so the
//   ghost never mirrors.
// The mirror is ONE pure rule shared by every layout, so feat 5/7's edit
// button (inserted between favorite and delete in the DOM order) adapts
// automatically. Embedders that pass neither prop keep the current look.
//
// The resolver is sliced out of the SFC and run directly -- the real function,
// not a replica -- across the full handedness x layout matrix, and the
// template/style contract is asserted against the SFC sources.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const CARD = read("./src/components/dashboard/PreviewCard.vue");
const DASH = read("./src/views/DashboardScopePage.vue");
const TAG_OVERLAY = read("./src/components/dashboard/TagExploreOverlay.vue");
const LONG_PRESS = read("./src/components/reader/ReaderLongPressSearch.vue");

/** Slice a top-level `function name(...) {...}` out of the SFC (verbatim). */
function sliceFn(source, name) {
  const at = new RegExp(`^(?:async\\s+)?function ${name}\\(`, "m").exec(source);
  if (!at) throw new Error(`function not found: ${name}`);
  let depth = 0;
  for (let i = at.index; i < source.length; i += 1) {
    const c = source[i];
    if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(at.index, i + 1);
    }
  }
  throw new Error(`unbalanced: ${name}`);
}

// Run the REAL resolver from the component.
const resolveActionsRowMirror = new Function(
  `${sliceFn(CARD, "resolveActionsRowMirror")}; return resolveActionsRowMirror;`,
)();

const FULL_WIDTH_CONTEXTS = ["desktop", "", null, undefined, "bogus-context"];
const EDGE_ALIGNED_CONTEXTS = ["phone", "tablet-drawer", "duo"];

test("the resolver mirrors the full-width row for left hands only", () => {
  for (const ctx of FULL_WIDTH_CONTEXTS) {
    assert.equal(resolveActionsRowMirror("right", ctx), false, `right hand stays plain in ${String(ctx)}`);
    assert.equal(resolveActionsRowMirror("left", ctx), true, `left hand mirrors in ${String(ctx)}`);
  }
});

test("the edge-aligned layouts dock the mirrored row for right hands", () => {
  for (const ctx of EDGE_ALIGNED_CONTEXTS) {
    assert.equal(resolveActionsRowMirror("right", ctx), true, `right hand mirrors (docks right) in ${ctx}`);
    assert.equal(resolveActionsRowMirror("left", ctx), false, `left hand stays plain (docks left) in ${ctx}`);
  }
});

test("ZING-37: the phone / tablet / duo / desktop matrix resolves through the layout layer", async () => {
  // The FULL chain the layout layer runs: the user's saved preference enters
  // `resolveEffectiveHandedness` together with the ALREADY resolved UI mode,
  // and the resolved handedness + the layout context feed the mirror rule.
  // [mode, layoutContext, expectedMirror with a RIGHT preference, expectedMirror with a LEFT preference]
  const MATRIX = [
    // ZING-37: the phone sheet now follows the tablet edge-docking rule.
    ["phone", "phone", true, false],
    ["tablet", "tablet-drawer", true, false],
    ["duo", "duo", true, false],
    // Desktop: the layout layer pins the handedness to RIGHT, so BOTH
    // preferences render the standard (non-mirrored) row -- the ZING-36 fix.
    ["desktop", "desktop", false, false],
  ];
  const { resolveEffectiveHandedness } = await import("./src/utils/previewHandedness.js");
  for (const [mode, ctx, rightMirror, leftMirror] of MATRIX) {
    assert.equal(
      resolveActionsRowMirror(resolveEffectiveHandedness(mode, "right"), ctx),
      rightMirror,
      `${mode} layout + right preference`,
    );
    assert.equal(
      resolveActionsRowMirror(resolveEffectiveHandedness(mode, "left"), ctx),
      leftMirror,
      `${mode} layout + left preference`,
    );
  }
  // `auto` never reaches the resolver (effectivePreviewUiMode resolves it
  // upstream); a width-driven phone resolution keeps the edge-docking rule.
  assert.equal(resolveEffectiveHandedness("phone", "left"), "left");
  assert.equal(resolveActionsRowMirror(resolveEffectiveHandedness("phone", "left"), "phone"), false);
  // The mirror flips ONLY the visual order: the DOM / tab order lives in the
  // template, and the phone embedder passes the SAME two props as the tablet
  // one (one PreviewCard embed for every non-desktop pane).
  const phoneBinds = DASH.match(/:action-handedness="effectiveHandedness"/g) || [];
  assert.ok(phoneBinds.length >= 1, "the phone pane consumes the resolved handedness");
});

test("missing / invalid handedness reads as right everywhere", () => {
  for (const hand of ["", null, undefined, "bogus", "LEFT ", " left"]) {
    // " left" / "LEFT " normalize to left; the truly invalid ones read right.
    const normalized = String(hand || "").trim().toLowerCase();
    const expectLeft = normalized === "left";
    for (const ctx of FULL_WIDTH_CONTEXTS) {
      assert.equal(resolveActionsRowMirror(hand, ctx), expectLeft, `full-width hand=${JSON.stringify(hand)}`);
    }
    for (const ctx of EDGE_ALIGNED_CONTEXTS) {
      assert.equal(resolveActionsRowMirror(hand, ctx), !expectLeft, `edge hand=${JSON.stringify(hand)}`);
    }
  }
  // Unspecified embedder contract: no props at all -> the historic row.
  assert.equal(resolveActionsRowMirror("", ""), false);
  assert.equal(resolveActionsRowMirror(undefined, undefined), false);
});

test("the component wires the resolver into the action-row class", () => {
  assert.match(CARD, /const actionsRowMirror = computed\(\(\) => resolveActionsRowMirror\(props\.actionHandedness, props\.actionLayoutContext\)\);/);
  assert.match(CARD, /actionHandedness: \{ type: String, default: "" \}/);
  assert.match(CARD, /actionLayoutContext: \{ type: String, default: "" \}/);
  // The row carries the contract class and the mirror binding; the Vuetify
  // utilities (d-flex / ga-2 / mb-2 / flex-wrap) stay untouched.
  assert.match(
    CARD,
    /ref="actionsRowEl"\s*\n\s*class="preview-actions-row d-flex ga-2 mb-2 flex-wrap"\s*\n\s*:class="\{ 'preview-actions-mirror': actionsRowMirror, 'preview-actions-compact': actionsCompact \}"/,
  );
});

test("the row keeps ONE DOM order and the edit slot is filled (feat 5/7)", () => {
  // 开始阅读 -> 继续 -> 收藏 -> 编辑 -> 删除: every mirror branch is a visual
  // flip, so ZING-22's edit button sits between favorite and delete -- the
  // only ordering work the reserved slot ever needed.
  const rowAt = CARD.indexOf('class="preview-actions-row');
  assert.ok(rowAt > 0, "action row must exist");
  const row = CARD.slice(rowAt, CARD.indexOf("</div>", CARD.indexOf("mdi-delete-outline", rowAt)));
  const order = ["reader.start", "reader.resume_at", "home.favorite.", "home.preview.edit", "common.delete"].map((key) => {
    const at = row.indexOf(`t('${key}`);
    assert.ok(at >= 0, `button for ${key} must stay in the action row`);
    return at;
  });
  for (let i = 1; i < order.length; i += 1) {
    assert.ok(order[i] > order[i - 1], "DOM order must stay start -> resume -> favorite -> delete");
  }
  assert.match(CARD, /feat 5\/7/, "the reserved edit slot must stay documented at the row");
});

test("the mirror CSS docks the row right without touching sizing", () => {
  assert.match(
    CARD,
    /\.preview-actions-row \{\s*\n\s*justify-content: flex-start;\s*\n\}/,
    "the plain row packs at its start edge",
  );
  assert.match(
    CARD,
    /\.preview-actions-row\.preview-actions-mirror \{\s*\n\s*flex-direction: row-reverse;\s*\n\s*justify-content: flex-start;\s*\n\}/,
    "the mirrored row flips direction only (row-reverse + flex-start = docks right)",
  );
  // Mirror vs compaction must not collide: the mirror rule carries no sizing,
  // and the compaction block carries no direction.
  const mirrorRule = CARD.slice(CARD.indexOf(".preview-actions-row.preview-actions-mirror"));
  assert.doesNotMatch(mirrorRule.slice(0, mirrorRule.indexOf("}")), /padding|font-size/);
});

test("narrow phones compact the row instead of clipping it", () => {
  const mediaAt = CARD.indexOf("@media (max-width: 480px)");
  assert.ok(mediaAt > 0, "the narrow-screen compaction media query must exist");
  const block = CARD.slice(mediaAt, CARD.indexOf("\n}", CARD.indexOf("min-width: 0;", mediaAt)) + 2);
  assert.match(block, /\.preview-card \.preview-actions-row \{\s*\n\s*gap: 4px;/, "tighter gap");
  assert.match(block, /:deep\(\.v-btn\) \{\s*\n\s*padding-inline: 8px;\s*\n\s*font-size: 0\.72rem;\s*\n\s*min-width: 0;/, "compact buttons that may shrink");
  // Last-resort wrap stays: a long resume label drops a line, never clips.
  assert.match(CARD, /class="preview-actions-row d-flex ga-2 mb-2 flex-wrap"/);
  assert.doesNotMatch(block, /flex-direction/, "compaction must not fight the mirror direction");
  assert.doesNotMatch(block, /height/, "the touch height must not shrink");
});

test("DashboardScopePage passes handedness + layout context to both panes", () => {
  // Desktop hover ghost AND the mobile pane (phone sheet / tablet drawer /
  // duo right panel) -- exactly two PreviewCard embeds on this page.
  // ZING-36 AB closing: both embeds consume the RESOLVED layout-level
  // handedness (desktop fixed right; phone/tablet follow the preference).
  const handednessBinds = DASH.match(/:action-handedness="effectiveHandedness"/g) || [];
  const contextBinds = DASH.match(/:action-layout-context="previewActionLayoutContext"/g) || [];
  assert.equal(handednessBinds.length, 2, "both PreviewCard embeds pass the handedness");
  assert.equal(contextBinds.length, 2, "both PreviewCard embeds pass the layout context");
  assert.match(
    DASH,
    /previewActionLayoutContext\(\) \{\s*\n\s*if \(this\.dualScreenActive\) return "duo";\s*\n\s*if \(this\.isTabletDrawerPreview\) return "tablet-drawer";\s*\n\s*if \(this\.effectivePreviewUiMode === "desktop"\) return "desktop";\s*\n\s*return "phone";\s*\n\s*\}/,
    "duo wins over the drawer, the drawer over the phone sheet",
  );
  // The handedness source stays the existing setting -- no new config item.
  assert.match(DASH, /previewDrawerSide\(\) \{\s*\n\s*const side = String\(this\.config\?\.REC_PREVIEW_DRAWER_SIDE \|\| "right"\)/);
});

test("effectiveHandedness resolves desktop fixed and phone/tablet by preference", async () => {
  const { resolveEffectiveHandedness, normalizeHandedness } = await import("./src/utils/previewHandedness.js");
  // Desktop: ALWAYS the standard right layout, whatever the preference says.
  assert.equal(resolveEffectiveHandedness("desktop", "left"), "right");
  assert.equal(resolveEffectiveHandedness("desktop", "right"), "right");
  assert.equal(resolveEffectiveHandedness("DESKTOP ", "left"), "right");
  // Phone / tablet: the normalized preference (only "left" survives).
  assert.equal(resolveEffectiveHandedness("phone", "left"), "left");
  assert.equal(resolveEffectiveHandedness("phone", "right"), "right");
  assert.equal(resolveEffectiveHandedness("tablet", "LEFT"), "left");
  assert.equal(resolveEffectiveHandedness("tablet", ""), "right");
  assert.equal(resolveEffectiveHandedness("tablet", null), "right");
  assert.equal(resolveEffectiveHandedness("tablet", "bananas"), "right");
  // `auto` is resolved upstream by effectivePreviewUiMode and never reaches
  // the resolver; an unknown mode falls back to the preference path.
  assert.equal(resolveEffectiveHandedness("", "left"), "left");
  assert.equal(normalizeHandedness(" Left "), "left");
  assert.equal(normalizeHandedness(undefined), "right");
  // The layout layer consumes it through ONE computed; the raw preference is
  // read exactly twice (its own computed + the resolver call) -- every other
  // layout site reads the resolved value.
  assert.match(DASH, /import \{ resolveEffectiveHandedness \} from "\.\.\/utils\/previewHandedness";/);
  assert.match(
    DASH,
    /effectiveHandedness\(\) \{\s*\n\s*return resolveEffectiveHandedness\(this\.effectivePreviewUiMode, this\.previewDrawerSide\);\s*\n\s*\}/,
  );
  assert.equal((DASH.match(/previewDrawerSide/g) || []).length, 2, "only the computed + the resolver read the raw preference");
  // ZING-47: the side-docked pane test spans the tablet drawer AND the
  // dual-pane panel -- both key off `isSidePanePreview`.
  assert.match(DASH, /"drawer-left": this\.isSidePanePreview && this\.effectiveHandedness === "left"/);
  assert.match(DASH, /"tablet-preview-open-left": this\.isSidePanePreview && this\.showMobilePreview && this\.effectiveHandedness === "left"/);
  assert.match(DASH, /const side = drawerPreview \? \(this\.effectiveHandedness === "left" \? "L" : "R"\) : ""/);
  assert.match(DASH, /const closeBySwipe = \(this\.effectiveHandedness === "left" && dx <= -64\)/);
  // The rail-sync watcher follows the resolved handedness, not the raw one.
  // ZING-47: the handedness change also re-docks the quick-action stack.
  assert.match(
    DASH,
    /effectiveHandedness\(\) \{\s*\n\s*this\.ensureLeftTabletPreviewRailMode\(\);\s*\n\s*this\.restoreLeftTabletPreviewRailMode\(\);\s*\n\s*this\._syncQuickFabDock\(\);\s*\n\s*\}/,
  );
  // The settings caption explains the scope, both locales.
  const general = read("./src/views/settings/GeneralSettingsPage.vue");
  assert.match(general, /t\('settings\.interaction\.preview_drawer_side\.hint'\)/);
  const zh = JSON.parse(read("./src/i18n/zh.json"));
  const en = JSON.parse(read("./src/i18n/en.json"));
  // ZING-47: the caption covers the dual-pane layout too.
  assert.equal(zh["settings.interaction.preview_drawer_side.hint"], "影响手机、平板及双面板布局的贴靠方向；桌面模式使用标准布局。");
  assert.ok(String(en["settings.interaction.preview_drawer_side.hint"] || "").trim());
});

test("the preview toolbar mirrors its control group for left hands", () => {
  assert.match(
    DASH,
    /class="mobile-preview-toolbar" :class="\{ 'mobile-preview-toolbar-mirror': effectiveHandedness === 'left' \}"/,
  );
  assert.match(
    DASH,
    /\.mobile-preview-toolbar\.mobile-preview-toolbar-mirror \{\s*\n\s*flex-direction: row-reverse;\s*\n\}/,
  );
  // The historic toolbar contract survives: space-between + surface background.
  assert.match(DASH, /\.mobile-preview-toolbar \{[\s\S]*?justify-content: space-between;[\s\S]*?background: rgb\(var\(--v-theme-surface\)\);/);
  assert.match(DASH, /:global\(html\.zgl-theme-oled \.mobile-preview-fullscreen \.mobile-preview-toolbar\)\s*\{[^}]*background:\s*#000000/);
  // The [←][⌂] group keeps its buttons and handlers.
  assert.match(DASH, /icon="mdi-arrow-left"[^>]*@click="closeMobilePreview"/);
  assert.match(DASH, /icon="mdi-home-variant-outline"[^>]*@click="closeAllOverlayPanels"/);
});

test("duo left-handed split overrides dock pane and shell to their own screens", () => {
  // The pane: left screen edge + left-panel width. Under html.duo-active the
  // sidebar is a temporary overlay, so the tablet `.drawer-left` 56px rail
  // offset must NOT reach it (AB arbitration round 1).
  assert.match(
    DASH,
    /\.mobile-preview-fullscreen\.tablet-preview-drawer\.drawer-left\.duo-detail-right \{\s*\n\s*left: 0;\s*\n\s*--tablet-preview-pane-width: var\(--duo-left-width, 50%\);\s*\n\}/,
  );
  // The shell gives up the whole left screen + hinge -- inside :global(...)
  // because the scoped compiler drops selectors outside the parens.
  assert.match(
    DASH,
    /:global\(html\.duo-active \.dashboard-page-shell\.tablet-preview-open-left\) \{\s*\n\s*padding-left: calc\(var\(--duo-left-width, 50%\) \+ var\(--duo-hinge, 27px\)\);\s*\n\}/,
  );
  assert.doesNotMatch(DASH, /:global\(html\.duo-active\) \.dashboard-page-shell/, "no selector outside the :global parens");
  // The feed row / load-more band narrow to the RIGHT panel in left-handed duo.
  assert.match(
    DASH,
    /:global\(html\.duo-active \.dashboard-page-shell\.tablet-preview-open-left \.duo-feed-left\),\s*\n:global\(html\.duo-active \.dashboard-page-shell\.tablet-preview-open-left \.duo-left-band\) \{\s*\n\s*max-width: calc\(var\(--duo-right-width, 100%\) - 48px\);\s*\n\}/,
  );
  // The pre-existing duo-right rules stay byte-identical; the plain tablet
  // left drawer follows the sidebar's ACTUAL occupied width (AB round 3), so
  // it never overlaps the gallery or the stack when the sidebar occupies
  // nothing.
  assert.match(DASH, /\.mobile-preview-fullscreen\.tablet-preview-drawer\.drawer-left \{[\s\S]{0,700}?left: var\(--v-layout-left, 0px\);/);
  assert.match(DASH, /\.duo-detail-right \{\s*\n\s*--tablet-preview-pane-width: var\(--duo-right-width, 50%\);\s*\n\}/);
  assert.match(DASH, /\.dashboard-page-shell\.tablet-preview-open-left \{\s*\n\s*padding-left: var\(--tablet-preview-pane-width\);\s*\n\s*\}/);
});

test("the virtual-grid content width follows the feed's screen in duo", () => {
  // Left-handed duo: the pane takes the LEFT screen, so the feed's row-height
  // bucket follows the RIGHT panel; right-handed keeps the left panel.
  assert.match(
    DASH,
    /const sideWidth = this\.effectiveHandedness === "left"\s*\n\s*\? Number\(dualScreen\.state\.rightWidth \|\| dualScreen\.state\.leftWidth \|\| vw\)\s*\n\s*: Number\(dualScreen\.state\.leftWidth \|\| vw\);/,
  );
});

test("embedders that pass neither prop keep the current appearance", () => {
  for (const [name, src] of [["TagExploreOverlay", TAG_OVERLAY], ["ReaderLongPressSearch", LONG_PRESS]]) {
    assert.doesNotMatch(src, /action-handedness|action-layout-context/, `${name} must not pass the new props`);
  }
  // No new dependency, no new size listener: the mirror is pure CSS + props.
  // The mirror stays pure CSS + props; the only size listener is the ZING-47
  // review #3 fit measurement on the row (pinned in the compact-row test).
  assert.doesNotMatch(CARD, /addEventListener\("resize"/);
});

test("ZING-47: the compact action row keeps icons centred and a11y intact", () => {
  // LESSON-27: the glyph and the label share ONE centring face inside the
  // default slot -- a surviving `prepend-icon` margin would push the icon off
  // the centre of the icon-only button.
  // ZING-47 review #3: the compact state is MEASURED against the row's real
  // available width (two label languages do not share one fixed threshold);
  // the compacted label leaves the flow but stays measurable, so the
  // single-line requirement is identical in both states.
  assert.match(
    CARD,
    /ref="actionsRowEl"[\s\S]{0,240}preview-actions-compact': actionsCompact/,
    "the row carries the measured compact class",
  );
  assert.match(
    CARD,
    /function measureActionsFit\(\) \{[\s\S]{0,1200}?actionsCompact\.value = required > available;/,
    "the fit is measured, not keyed off a fixed width",
  );
  assert.match(CARD, /actionsFitRo\.observe\(el\);/, "the row's own width re-measures");
  assert.match(CARD, /onUpdated\(\(\) => measureActionsFit\(\)\);/, "item / favourite / language changes re-measure");
  // ZING-47 AB #2: the required width sums the PARTS (state-independent -- a
  // compacted button's offsetWidth carries the 40px minimum and would
  // overestimate), and the v-if'd row's observer re-binds on the ref swap.
  assert.match(
    CARD,
    /function buttonFullWidth\(button\) \{[\s\S]{0,700}?return padX \+ borderX \+ iconW \+ faceGap \+ label\.offsetWidth;/,
    "the full width is summed from parts, not the painted button",
  );
  assert.match(
    CARD,
    /watch\(actionsRowEl, \(\) => \{\s*\n\s*observeActionsRow\(\);\s*\n\s*measureActionsFit\(\);\s*\n\}\);/,
    "edit mode replacing the row re-binds the observer and re-measures",
  );
  assert.match(CARD, /actionsFitRo\.disconnect\(\);/, "the observer re-binds instead of stacking");
  assert.match(
    CARD,
    /\.preview-actions-face \{\s*\n\s*display: inline-flex;\s*\n\s*align-items: center;\s*\n\s*justify-content: center;\s*\n\s*gap: 6px;\s*\n\}/,
    "one centring face for glyph + label",
  );
  const rowAt = CARD.indexOf('class="preview-actions-row');
  const row = CARD.slice(rowAt, CARD.indexOf("</div>", CARD.indexOf("mdi-delete-outline", rowAt)));
  // The two FULL-text buttons keep their prepend icon; the three that compact
  // ride the face instead, so no asymmetric margin survives the icon-only
  // state where it matters.
  assert.equal((row.match(/prepend-icon/g) || []).length, 2, "start / resume keep prepend-icon, the compacting three do not");
  assert.equal((row.match(/class="preview-actions-face"/g) || []).length, 3, "edit / favorite / delete carry the face");
  assert.match(row, /:title="isFavorited \? t\('home\.favorite\.on'\) : t\('home\.favorite\.off'\)"/);
  assert.match(row, /:aria-label="t\('home\.preview\.edit'\)"/);
  assert.match(row, /:aria-label="t\('common\.delete'\)"/);
  // The compact tier: labels leave the flow (still measurable, still
  // hidden), the icon buttons keep a sane touch width.
  assert.match(
    CARD,
    /\.preview-actions-compact \.preview-actions-secondary \.preview-actions-label \{\s*\n\s*position: absolute;\s*\n\s*visibility: hidden;/,
  );
  assert.match(CARD, /\.preview-actions-compact \.preview-actions-secondary \{\s*\n\s*min-width: 40px;/);
  assert.doesNotMatch(CARD, /@container \(max-width: 460px\)/, "the fixed threshold is gone");
  // Start / resume keep their full text at every width: no face on them.
  assert.equal((row.match(/preview-actions-face/g) || []).length, 3, "only the secondary buttons compact");
});

test("ZING-47 review #2: the side-pane interactions cover the dual pane", () => {
  // Every side-docked interaction (outside-tap close, swipe close, the
  // left-handed rail sync, the row-height key's side dimension) keys off
  // `isSidePanePreview`, so a manual / foldable / Duo dual pane keeps the
  // protections the old `tablet` resolution gave it for free.
  assert.match(
    DASH,
    /onPageShellClick\(event\) \{[\s\S]{0,220}?if \(!this\.isSidePanePreview\) return;/,
    "outside-tap close covers the dual pane",
  );
  assert.match(
    DASH,
    /if \(!this\.isSidePanePreview \|\| absDx < 64 \|\| absDx < absDy \* 1\.2\) return;/,
    "swipe close covers the dual pane",
  );
  assert.match(
    DASH,
    /ensureLeftTabletPreviewRailMode\(\) \{[\s\S]{0,260}?if \(!this\.isSidePanePreview \|\| !this\.showMobilePreview \|\| this\.effectiveHandedness !== "left"\) return;/,
    "the left-handed rail sync covers the dual pane",
  );
  assert.match(
    DASH,
    /if \(!force && this\.isSidePanePreview && this\.showMobilePreview && this\.effectiveHandedness === "left"\) return;/,
    "the rail restore guard matches the ensure guard",
  );
  assert.match(
    DASH,
    /const drawerPreview = this\.isSidePanePreview && this\.showMobilePreview;/,
    "the row-height key's side dimension covers the dual pane",
  );
  // The tag-explore overlay docks like the tablet drawer under a dual pane.
  assert.match(TAG_OVERLAY, /if \(raw === "tablet" \|\| raw === "duo"\) return "tablet";/);
});
