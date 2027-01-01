// ZING-47: the dual-pane layout resolution contract. The pure resolver in
// `src/utils/dualPaneLayout.js` is the ONE decision source shared by the shell
// probe, the dashboard preview path and the settings Auto hint, so its matrix
// is pinned here: Surface Duo keeps the historic 900px / 27px hinge, the
// unfolded-foldable geometry and the manual dual-pane choice get 700px /
// gap 0, legacy `zinglib.duoMode` stays compatible under Auto, a zero or
// too-narrow viewport falls back safely without ever going active with 0+0
// widths, and the effective UI template (the settings hint's subject) is
// resolved from the same call.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_HINGE_CSS,
  FOLDABLE_ASPECT_MIN,
  FOLDABLE_MIN_LONG_EDGE,
  MIN_DUAL_WIDTH_DUO,
  MIN_DUAL_WIDTH_FOLDABLE,
  EFFECTIVE_UI_MODES,
  UI_TEMPLATE_MODES,
  dualPanelWidths,
  handednessSide,
  occludedDockSide,
  isFoldableGeometry,
  normalizeUiMode,
  placeSidePane,
  resolveDualPaneLayout,
  screenBounds,
  screenGeometryFor,
  screenForRect,
} from "./src/utils/dualPaneLayout.js";

/** The foldable the acceptance run simulates: 2076 x 2152, touch. */
const FOLDABLE_SCREEN = { screenWidth: 2076, screenHeight: 2152 };

const base = (over = {}) => ({
  uiMode: "auto",
  legacyDuoMode: "auto",
  viewport: 2076,
  touch: true,
  coarsePointer: true,
  isDuoModel: false,
  posture: "",
  secure: true,
  forced: false,
  hingeOverride: null,
  segments: [],
  ...FOLDABLE_SCREEN,
  ...over,
});

// ---------------------------------------------------------------------------
// 1. Constants and normalisers
// ---------------------------------------------------------------------------

test("the thresholds are the ones the task names", () => {
  assert.equal(DEFAULT_HINGE_CSS, 27);
  assert.equal(MIN_DUAL_WIDTH_DUO, 900);
  assert.equal(MIN_DUAL_WIDTH_FOLDABLE, 700);
  assert.equal(FOLDABLE_ASPECT_MIN, 0.8);
  assert.equal(FOLDABLE_MIN_LONG_EDGE, 700);
  assert.deepEqual([...UI_TEMPLATE_MODES], ["auto", "phone", "tablet", "desktop", "duo"]);
  assert.deepEqual([...EFFECTIVE_UI_MODES], ["phone", "tablet", "desktop", "duo"]);
  assert.equal(normalizeUiMode(" DUO "), "duo");
  assert.equal(normalizeUiMode("bananas"), "auto");
  assert.equal(normalizeUiMode(null), "auto");
});

// ---------------------------------------------------------------------------
// 2. Surface Duo: the historic trigger, geometry untouched
// ---------------------------------------------------------------------------

test("a Surface Duo auto-activates at the historic 900px / 27px geometry", () => {
  const duo = (over) => resolveDualPaneLayout(base({ isDuoModel: true, viewport: 1101, ...over }));
  const on = duo();
  assert.equal(on.active, true);
  assert.equal(on.effectiveUiMode, "duo");
  assert.equal(on.reason, "duo-model");
  assert.equal(on.gap, 27);
  assert.deepEqual([on.leftWidth, on.rightWidth], [537, 537]);
  // Below the historic minimum the split refuses -- the window is one screen.
  const narrow = duo({ viewport: 899 });
  assert.equal(narrow.active, false);
  assert.equal(narrow.tooNarrow, true);
  assert.equal(narrow.reason, "too-narrow");
  assert.deepEqual([narrow.leftWidth, narrow.rightWidth], [0, 0]);
  // The effective template falls back to the width+touch ladder, never "duo".
  assert.equal(narrow.effectiveUiMode, "tablet");
  // A folded Duo is a phone, not two panels.
  const folded = duo({ posture: "folded" });
  assert.equal(folded.active, false);
  assert.equal(folded.reason, "duo-but-folded");
});

test("?duo=1 keeps the Duo geometry, including its minimum", () => {
  const forced = resolveDualPaneLayout(base({ forced: true, viewport: 1101 }));
  assert.equal(forced.active, true);
  assert.equal(forced.reason, "dev-query");
  assert.equal(forced.gap, 27);
  const narrow = resolveDualPaneLayout(base({ forced: true, viewport: 850 }));
  assert.equal(narrow.active, false, "the dev query obeys the 900px minimum");
  assert.equal(narrow.reason, "dev-query-too-narrow");
});

// ---------------------------------------------------------------------------
// 3. Unfolded foldables: geometry detection at 700px / gap 0
// ---------------------------------------------------------------------------

test("an unfolded foldable auto-activates with gap 0 and the 700px floor", () => {
  const on = resolveDualPaneLayout(base());
  assert.equal(on.active, true);
  assert.equal(on.effectiveUiMode, "duo");
  assert.equal(on.reason, "foldable-geometry");
  assert.equal(on.gap, 0);
  // 2076 / 2 -> two 1038px panels, no hinge band.
  assert.deepEqual([on.leftWidth, on.rightWidth], [1038, 1038]);
  const narrow = resolveDualPaneLayout(base({ viewport: 699 }));
  assert.equal(narrow.active, false);
  assert.equal(narrow.tooNarrow, true);
  assert.equal(narrow.effectiveUiMode, "phone", "sub-700 collapses to the phone sheet");
  assert.deepEqual([narrow.leftWidth, narrow.rightWidth], [0, 0]);
  // A folded posture suppresses even a genuine foldable.
  const folded = resolveDualPaneLayout(base({ posture: "folded" }));
  assert.equal(folded.active, false);
  assert.equal(folded.reason, "folded");
});

test("the foldable geometry gate: ratio, long edge, touch / coarse pointer", () => {
  // The acceptance device: 2076 x 2152 -> ratio 0.9647, long edge 2152.
  assert.equal(isFoldableGeometry({ ...FOLDABLE_SCREEN, touch: true }), true);
  assert.equal(isFoldableGeometry({ ...FOLDABLE_SCREEN, coarsePointer: true, touch: false }), true);
  // No touch and no coarse pointer: a desktop window, however square.
  assert.equal(isFoldableGeometry({ ...FOLDABLE_SCREEN, touch: false, coarsePointer: false }), false);
  // The ratio boundary: exactly 0.80 passes, one step below fails.
  assert.equal(isFoldableGeometry({ screenWidth: 800, screenHeight: 1000, touch: true }), true);
  assert.equal(isFoldableGeometry({ screenWidth: 799, screenHeight: 1000, touch: true }), false);
  assert.equal(FOLDABLE_ASPECT_MIN, 0.8);
  // The long-edge floor: a small square screen is a phone, not a foldable.
  assert.equal(isFoldableGeometry({ screenWidth: 699, screenHeight: 700, touch: true }), true);
  assert.equal(isFoldableGeometry({ screenWidth: 600, screenHeight: 620, touch: true }), false);
  // A plain 16:9 tablet fails the ratio.
  assert.equal(isFoldableGeometry({ screenWidth: 1280, screenHeight: 720, touch: true }), false);
});

// ---------------------------------------------------------------------------
// 4. The manual dual-pane choice: device-agnostic, safe fallback
// ---------------------------------------------------------------------------

test("a manual dual-pane choice paints on any device at 700px / gap 0", () => {
  // A desktop with a mouse: no touch, no model -- the choice still wins.
  const desktop = resolveDualPaneLayout(base({ uiMode: "duo", touch: false, coarsePointer: false, viewport: 1200 }));
  assert.equal(desktop.active, true);
  assert.equal(desktop.effectiveUiMode, "duo");
  assert.equal(desktop.reason, "user-duo");
  assert.equal(desktop.gap, 0);
  // A narrow window falls back safely -- and the preference is untouched
  // (the resolver is pure: nothing in the result rewrites the stored mode).
  const narrow = resolveDualPaneLayout(base({ uiMode: "duo", touch: true, viewport: 650 }));
  assert.equal(narrow.active, false);
  assert.equal(narrow.tooNarrow, true);
  assert.equal(narrow.effectiveUiMode, "phone");
  // The 700px boundary itself activates.
  assert.equal(resolveDualPaneLayout(base({ uiMode: "duo", viewport: 700 })).active, true);
});

// ---------------------------------------------------------------------------
// 5. Legacy `zinglib.duoMode` compatibility under Auto
// ---------------------------------------------------------------------------

test("legacy on keeps the manual dual-pane effect; legacy off vetoes Auto", () => {
  const legacyOn = resolveDualPaneLayout(base({ legacyDuoMode: "on", isDuoModel: false, touch: false, coarsePointer: false }));
  assert.equal(legacyOn.active, true, "legacy on paints the dual pane on any device");
  assert.equal(legacyOn.reason, "legacy-on");
  assert.equal(legacyOn.gap, 0);
  // Legacy off: an explicit exit Auto must not overturn -- not even on a Duo.
  const legacyOff = resolveDualPaneLayout(base({ legacyDuoMode: "off", isDuoModel: true, viewport: 1101 }));
  assert.equal(legacyOff.active, false);
  assert.equal(legacyOff.reason, "legacy-off");
  assert.equal(legacyOff.effectiveUiMode, "tablet");
  // An explicit template pick outranks the legacy key entirely.
  const explicit = resolveDualPaneLayout(base({ uiMode: "phone", legacyDuoMode: "on" }));
  assert.equal(explicit.active, false);
  assert.equal(explicit.effectiveUiMode, "phone");
});

// ---------------------------------------------------------------------------
// 6. Zero / invalid viewports and the effective-template ladder
// ---------------------------------------------------------------------------

test("a zero or invalid viewport never goes active with 0+0 widths", () => {
  for (const viewport of [0, -5, Number.NaN]) {
    const r = resolveDualPaneLayout(base({ viewport, isDuoModel: true }));
    assert.equal(r.active, false);
    assert.equal(r.reason, "no-viewport");
    assert.deepEqual([r.leftWidth, r.rightWidth], [0, 0]);
  }
});

test("the effective template ladder is the historic width+touch rule", () => {
  // A plain 16:9 screen: no foldable candidate, the ladder owns the answer.
  const plain = { screenWidth: 1920, screenHeight: 1080 };
  assert.equal(resolveDualPaneLayout(base({ ...plain, uiMode: "auto", touch: false, coarsePointer: false, viewport: 1440 })).effectiveUiMode, "desktop");
  assert.equal(resolveDualPaneLayout(base({ ...plain, uiMode: "auto", touch: true, viewport: 900 })).effectiveUiMode, "tablet");
  assert.equal(resolveDualPaneLayout(base({ ...plain, uiMode: "auto", touch: true, viewport: 500 })).effectiveUiMode, "phone");
  // An explicit pick survives the ladder (only sub-700 collapses).
  assert.equal(resolveDualPaneLayout(base({ uiMode: "tablet", touch: false, coarsePointer: false, viewport: 750 })).effectiveUiMode, "tablet");
  assert.equal(resolveDualPaneLayout(base({ uiMode: "desktop", touch: true, viewport: 800 })).effectiveUiMode, "desktop");
});

// ---------------------------------------------------------------------------
// 7. Geometry helpers and the hinge override
// ---------------------------------------------------------------------------

test("dualPanelWidths keeps the measured-segments and degenerate contracts", () => {
  assert.deepEqual(dualPanelWidths({ viewport: 1009, gap: 27 }), { gap: 27, leftWidth: 491, rightWidth: 491, measured: false });
  assert.deepEqual(dualPanelWidths({ viewport: 0 }), { gap: 27, leftWidth: 0, rightWidth: 0, measured: false });
  const seg = dualPanelWidths({
    viewport: 1101,
    gap: 27,
    segments: [{ left: 0, right: 490, width: 490 }, { left: 520, right: 1130, width: 610 }],
  });
  assert.deepEqual(seg, { gap: 30, leftWidth: 490, rightWidth: 610, measured: true });
});

test("the hinge override rides every path and is validated", () => {
  const over = resolveDualPaneLayout(base({ hingeOverride: 12, viewport: 1101, isDuoModel: true }));
  assert.equal(over.gap, 12);
  // Out-of-range and negative overrides are ignored (the constant stands).
  assert.equal(resolveDualPaneLayout(base({ hingeOverride: 500, viewport: 1101, isDuoModel: true })).gap, 27);
  assert.equal(resolveDualPaneLayout(base({ hingeOverride: -3, viewport: 1101, isDuoModel: true })).gap, 27);
  // Measured segments restate the hinge even over the override.
  const seg = resolveDualPaneLayout(base({
    viewport: 1101,
    isDuoModel: true,
    segments: [{ left: 0, right: 490, width: 490 }, { left: 520, right: 1130, width: 610 }],
  }));
  assert.equal(seg.gap, 30);
  assert.equal(seg.measured, true);
});

test("available says the dual pane is reachable on this device / chosen", () => {
  assert.equal(resolveDualPaneLayout(base()).available, true, "foldable geometry");
  assert.equal(resolveDualPaneLayout(base({ isDuoModel: true })).available, true);
  assert.equal(resolveDualPaneLayout(base({ uiMode: "duo", touch: false, coarsePointer: false })).available, true);
  assert.equal(resolveDualPaneLayout(base({ legacyDuoMode: "off" })).available, true, "a stored choice is available");
  // A plain touch desktop at a wide window: the historic heuristic still
  // offers the switch.
  assert.equal(resolveDualPaneLayout(base({ touch: true, coarsePointer: false, screenWidth: 1920, screenHeight: 1080 })).available, true);
  assert.equal(resolveDualPaneLayout(base({ touch: false, coarsePointer: false, screenWidth: 1920, screenHeight: 1080, viewport: 600 })).available, false);
});

// ---------------------------------------------------------------------------
// 8. ZING-47 review #1: the geometry follows the DEVICE, not the choice path
// ---------------------------------------------------------------------------

test("a Surface Duo keeps 900px / 27px under the manual pick and legacy on", () => {
  const manual = resolveDualPaneLayout(base({ uiMode: "duo", isDuoModel: true, viewport: 1101 }));
  assert.equal(manual.active, true);
  assert.equal(manual.reason, "user-duo");
  assert.equal(manual.gap, 27, "the calibrated hinge survives the manual choice");
  assert.deepEqual([manual.leftWidth, manual.rightWidth], [537, 537]);
  const legacy = resolveDualPaneLayout(base({ legacyDuoMode: "on", isDuoModel: true, viewport: 1101 }));
  assert.equal(legacy.active, true);
  assert.equal(legacy.reason, "legacy-on");
  assert.equal(legacy.gap, 27);
  assert.deepEqual([legacy.leftWidth, legacy.rightWidth], [537, 537]);
  // The Duo minimum is 900, not 700: 699/700/899 refuse, 900 activates.
  for (const viewport of [699, 700, 899]) {
    const r = resolveDualPaneLayout(base({ uiMode: "duo", isDuoModel: true, viewport }));
    assert.equal(r.active, false, `${viewport} must stay below the duo minimum`);
    assert.equal(r.tooNarrow, true);
    assert.equal(r.gap, 27, "the hinge constant survives the refusal");
  }
  const at = resolveDualPaneLayout(base({ uiMode: "duo", isDuoModel: true, viewport: 900 }));
  assert.equal(at.active, true);
  assert.equal(at.gap, 27);
  // A non-Duo manual pick keeps the foldable geometry (700 / gap 0).
  const fold = resolveDualPaneLayout(base({ uiMode: "duo", viewport: 900 }));
  assert.equal(fold.active, true);
  assert.equal(fold.gap, 0);
  assert.deepEqual([fold.leftWidth, fold.rightWidth], [450, 450]);
});

test("legacy off vetoes Auto only -- an explicit pick is never blocked", () => {
  // The veto lives in the AUTO branch: with an explicit mode the candidate is
  // built regardless of the legacy key (the settings pick also clears it).
  const offManual = resolveDualPaneLayout(base({ legacyDuoMode: "off", uiMode: "duo", viewport: 900 }));
  assert.equal(offManual.active, true);
  const offAuto = resolveDualPaneLayout(base({ legacyDuoMode: "off", viewport: 900 }));
  assert.equal(offAuto.active, false);
  assert.equal(offAuto.reason, "legacy-off");
});

test("AB #1: an explicit template wins over the legacy key -- no rewrite", () => {
  // The legacy key is only consulted under Auto: a shared `desktop` pick stays
  // desktop even with a browser-local `on`, and nothing in the resolution
  // hands the shell a config write (the resolver is pure).
  const desktopOn = resolveDualPaneLayout(base({ uiMode: "desktop", legacyDuoMode: "on", viewport: 1440, touch: false, coarsePointer: false }));
  assert.equal(desktopOn.active, false);
  assert.equal(desktopOn.effectiveUiMode, "desktop");
  const phoneOn = resolveDualPaneLayout(base({ uiMode: "phone", legacyDuoMode: "on" }));
  assert.equal(phoneOn.active, false);
  assert.equal(phoneOn.effectiveUiMode, "phone");
  const tabletOn = resolveDualPaneLayout(base({ uiMode: "tablet", legacyDuoMode: "on" }));
  assert.equal(tabletOn.active, false);
  assert.equal(tabletOn.effectiveUiMode, "tablet");
  // Under Auto the key keeps the manual dual-pane effect (browser-local).
  const autoOn = resolveDualPaneLayout(base({ uiMode: "auto", legacyDuoMode: "on" }));
  assert.equal(autoOn.active, true);
  assert.equal(autoOn.effectiveUiMode, "duo");
  assert.equal(autoOn.reason, "legacy-on");
});

// ---------------------------------------------------------------------------
// 9. ZING-48: occlusion -- the physical band is its OWN question
// ---------------------------------------------------------------------------

test("a recognised Duo occludes even with the dual pane OFF", () => {
  // The manual tablet pick on a Duo: the layout refuses to paint, the hinge
  // is still there -- settings, menus and sheets must avoid it anyway.
  const tablet = resolveDualPaneLayout(base({ uiMode: "tablet", isDuoModel: true, viewport: 1101 }));
  assert.equal(tablet.active, false);
  assert.equal(tablet.effectiveUiMode, "tablet");
  assert.equal(tablet.occluded, true);
  assert.equal(tablet.occlusionGap, 27);
  assert.deepEqual([tablet.occlusionLeftWidth, tablet.occlusionRightWidth], [537, 537]);
  // Below the duo minimum the window counts as one screen: no phantom band.
  const narrow = resolveDualPaneLayout(base({ uiMode: "tablet", isDuoModel: true, viewport: 899 }));
  assert.equal(narrow.occluded, false);
  // A folded Duo is a single screen.
  const folded = resolveDualPaneLayout(base({ isDuoModel: true, viewport: 1101, posture: "folded" }));
  assert.equal(folded.occluded, false);
});

test("a foldable's gap-0 seam never occludes; the override does, zero closes it", () => {
  const fold = resolveDualPaneLayout(base());
  assert.equal(fold.active, true);
  assert.equal(fold.occluded, false, "the foldable seam is not a hinge band");
  const overridden = resolveDualPaneLayout(base({ hingeOverride: 54 }));
  assert.equal(overridden.occluded, true);
  assert.equal(overridden.occlusionGap, 54);
  assert.deepEqual([overridden.occlusionLeftWidth, overridden.occlusionRightWidth], [1011, 1011]);
  const zeroed = resolveDualPaneLayout(base({ isDuoModel: true, viewport: 1101, hingeOverride: 0 }));
  assert.equal(zeroed.occluded, false, "?duo_hinge=0 closes the band");
  assert.equal(zeroed.gap, 0);
});

test("measured segments own the band -- unequal widths included", () => {
  // The 450 + 27 + 624 stress test: the layout is OFF (tablet pick) and the
  // band geometry still comes from the measured segments, not the constant.
  const seg = resolveDualPaneLayout(base({
    uiMode: "tablet",
    segments: [{ left: 0, right: 450, width: 450 }, { left: 477, right: 1101, width: 624 }],
  }));
  assert.equal(seg.active, false);
  assert.equal(seg.occluded, true);
  assert.equal(seg.occlusionGap, 27);
  assert.deepEqual([seg.occlusionLeftWidth, seg.occlusionRightWidth], [450, 624]);
  // Two flush segments are one continuous surface: no band.
  const flush = resolveDualPaneLayout(base({
    segments: [{ left: 0, right: 550, width: 550 }, { left: 550, right: 1100, width: 550 }],
  }));
  assert.equal(flush.occluded, false);
  assert.equal(flush.occlusionGap, 0);
});

test("the fallback 27px without confirmed geometry is not a band", () => {
  // A plain desktop window: no model, no segments, no override -- the
  // resolver still ships the constant, but nothing avoids a seam.
  const desk = resolveDualPaneLayout(base({
    uiMode: "desktop", touch: false, coarsePointer: false,
    screenWidth: 1920, screenHeight: 1080, viewport: 1440,
  }));
  assert.equal(desk.gap, 27, "the fallback constant still ships");
  assert.equal(desk.occluded, false);
});

test("the screen helpers tile the viewport and clamp popovers per screen", () => {
  const geo = { gap: 27, leftWidth: 450, rightWidth: 624, viewport: 1101 };
  assert.deepEqual(screenBounds(geo, "left"), { side: "left", left: 0, right: 450, width: 450 });
  const right = screenBounds(geo, "right");
  assert.equal(right.left, 477);
  assert.equal(right.right, 1101);
  assert.equal(right.width, 624);
  assert.equal(screenForRect({ left: 100, width: 80 }, geo), "left");
  assert.equal(screenForRect({ left: 600, width: 80 }, geo), "right");
  // A trigger straddling the seam resolves by its centre, deterministically.
  assert.equal(screenForRect({ left: 440, width: 80 }, geo), "right", "centre 480 sits past the seam");
  // The popover clamps into the trigger's screen, margins included.
  const placedRight = placeSidePane({ triggerRect: { left: 900, width: 40 }, size: { width: 420 }, geometry: geo, margin: 16 });
  assert.equal(placedRight.side, "right");
  assert.ok(placedRight.left >= 477 + 16);
  assert.ok(placedRight.left + placedRight.width <= 1101 - 16);
  const placedLeft = placeSidePane({ triggerRect: { left: 20, width: 40 }, size: { width: 420 }, geometry: geo, margin: 16 });
  assert.equal(placedLeft.side, "left");
  assert.ok(placedLeft.left >= 16);
  assert.ok(placedLeft.left + placedLeft.width <= 450 - 16);
  // Handedness: the left hand works the left screen, unknown falls right.
  assert.equal(handednessSide("left"), "left");
  assert.equal(handednessSide("right"), "right");
  assert.equal(handednessSide(""), "right");
});

test("screen helpers consume resolver output directly (occlusion fields; preview split kept at zero gap)", () => {
  // A manual tablet pick on a Duo: the resolver's split preview fields are
  // 0-wide, but occlusionLeftWidth/RightWidth are the real measured 537 each.
  const tablet = resolveDualPaneLayout(base({ uiMode: "tablet", isDuoModel: true, viewport: 1101 }));
  assert.equal(tablet.active, false);
  assert.equal(tablet.occluded, true);
  assert.deepEqual([tablet.gap, tablet.leftWidth, tablet.rightWidth], [27, 0, 0], "preview split stays off");
  assert.deepEqual(screenGeometryFor(tablet), { gap: 27, leftWidth: 537, rightWidth: 537, viewport: 1101 });
  assert.deepEqual(screenBounds(tablet, "left"), { side: "left", left: 0, right: 537, width: 537 });
  assert.deepEqual(screenBounds(tablet, "right"), { side: "right", left: 564, right: 1101, width: 537 });
  const placed = placeSidePane({ triggerRect: { left: 300, width: 40 }, size: { width: 420 }, geometry: tablet, margin: 16 });
  assert.equal(placed.side, "left");
  assert.equal(placed.left, 101);
  assert.equal(placed.width, 420);
  assert.equal(placed.left + placed.width, 521);
  assert.equal(screenForRect({ left: 300, width: 40 }, tablet), "left");

  // Measured unequal segments resolve straight into screenBounds/placeSidePane.
  const wide = resolveDualPaneLayout(base({
    uiMode: "tablet", viewport: 1101,
    segments: [{ left: 0, right: 450, width: 450 }, { left: 477, right: 1101, width: 624 }],
  }));
  assert.equal(wide.occluded, true);
  assert.deepEqual(screenBounds(wide, "left"), { side: "left", left: 0, right: 450, width: 450 });
  assert.deepEqual(screenBounds(wide, "right"), { side: "right", left: 477, right: 1101, width: 624 });
  const paneRight = placeSidePane({ triggerRect: { left: 900, width: 40 }, size: { width: 420 }, geometry: wide, margin: 16 });
  assert.equal(paneRight.side, "right");
  assert.equal(paneRight.left, 665);
  assert.equal(paneRight.left + paneRight.width, 1085);
  assert.equal(screenForRect({ left: 430, width: 100 }, wide), "right", "centre 480 sits right of the 463.5 seam");
});

test("zero-gap foldable resolver keeps the split preview semantics (not zero-wide screens)", () => {
  const fold = resolveDualPaneLayout(base());
  assert.equal(fold.active, true);
  assert.equal(fold.occluded, false);
  assert.equal(fold.gap, 0);
  assert.equal(fold.occlusionGap, 0);
  assert.deepEqual(screenGeometryFor(fold), { gap: 0, leftWidth: fold.leftWidth, rightWidth: fold.rightWidth, viewport: fold.viewport });
  const left = screenBounds(fold, "left");
  const right = screenBounds(fold, "right");
  assert.equal(left.width, fold.leftWidth);
  assert.ok(left.width > 0, "zero-gap left screen keeps its preview split width");
  assert.equal(right.left, fold.leftWidth);
  assert.equal(right.right, fold.viewport);
  assert.equal(right.width, fold.rightWidth);
  assert.equal(screenForRect({ left: 100, width: 40 }, fold), "left");
  assert.equal(screenForRect({ left: fold.leftWidth + 40, width: 40 }, fold), "right");
});

test("ZING-49 occluded dock side: explicit preference wins, fallback serves pre-login layers", () => {
  // A stored preference always wins for both values.
  assert.equal(occludedDockSide("left", "right"), "left");
  assert.equal(occludedDockSide("right", "left"), "right");
  assert.equal(occludedDockSide(" LEFT ", "right"), "left");
  // Before config loads (pre-login gate / first-run wizard), a missing or
  // unknown value uses the caller's deterministic fallback instead of the
  // generic gallery right default.
  assert.equal(occludedDockSide("", "left"), "left");
  assert.equal(occludedDockSide(undefined, "left"), "left");
  assert.equal(occludedDockSide("auto", "left"), "left");
  assert.equal(occludedDockSide(null, "right"), "right");
  assert.equal(occludedDockSide("", undefined), "left", "default fallback is left");
});
