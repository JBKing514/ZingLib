// ZING-27: the desktop hover preview must SCROLL and stay inside the viewport.
//
// The contract these tests pin:
//   * PreviewCard's surface mode comes from the EMBEDDER's prop ONLY -- a
//     viewport width never guesses it, so a 950/960px desktop window keeps
//     the popover contract (bounded height, fills the ghost's content width,
//     the card is the only vertical scroller) while the phone sheet / tablet
//     drawer / duo pane keep the panel contract (fill the pane, no cap,
//     square corners) and embedders without a mode keep the historic
//     <=960px override (the reader long-press dialog);
//   * the ghost's placement and the card's height budget come from ONE pure
//     function (`resolveDesktopHoverPosition`): the same clamp that positions
//     the ghost caps the card, so the card's bottom edge (plus the ghost's
//     2px border) never leaves the viewport's safe margin -- the historic
//     82vh placement vs 85vh cap overflowed ~20px at 1440x900, and the
//     <=960px media query once removed the cap entirely at 950x720;
//   * the budget is an inline max-height -- a LIMIT, never a forced height --
//     so short content keeps its natural height and shows no scrollbar;
//   * x / y placement is bit-identical to the historic algorithm (the fix
//     adds the budget, it does not move the ghost);
//   * every hover reposition funnels through ONE helper (open, mouse-enter,
//     mouse-move), the close resets the budget, and a window resize closes
//     the ghost (the inline budget needs no post-resize recompute);
//   * the phone sheet, tablet drawer, duo, tag-explore and reader-dialog
//     style contracts do not regress.
//
// The resolver is sliced out of the SFC and run directly -- the real function,
// not a replica -- across the 950 / 960 / 961 / 1440px x 720 / 900 matrix.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const CARD = read("./src/components/dashboard/PreviewCard.vue");
const DASH = read("./src/views/DashboardScopePage.vue");
const TAG_OVERLAY = read("./src/components/dashboard/TagExploreOverlay.vue");
const LONG_PRESS = read("./src/components/reader/ReaderLongPressSearch.vue");
const APP_CSS = read("./src/styles/app.css");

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

// Run the REAL resolvers from the components.
const resolveDesktopHoverPosition = new Function(
  `${sliceFn(DASH, "resolveDesktopHoverPosition")}; return resolveDesktopHoverPosition;`,
)();
const resolvePreviewSurfaceMode = new Function(
  `${sliceFn(CARD, "resolvePreviewSurfaceMode")}; return resolvePreviewSurfaceMode;`,
)();

const MARGIN = 8;
const PANEL_W = 480; // the ghost's outer card width (its template width prop)
const GHOST_CHROME = 2; // the outer card's 1px border, top and bottom

// The historic placement algorithm, verbatim -- the fix must not move x / y.
function legacyPosition(rect, vw, vh) {
  const panelW = 480;
  const panelH = Math.round(vh * 0.82);
  const gap = 6;
  const rightX = rect.right + gap;
  const leftX = rect.left - panelW - gap;
  let x = rightX;
  if (x + panelW > vw - 8) x = Math.max(8, leftX);
  let y = rect.top;
  if (y + panelH > vh - 8) y = Math.max(8, vh - panelH - 8);
  return { x: Math.round(Math.max(8, x)), y: Math.round(Math.max(8, y)) };
}

// Hovered-card rects across the matrix: top row, middle, bottom row, right
// edge (forces the left-side fallback), left edge.
function rectsFor(vw, vh) {
  return [
    { name: "top row", left: 120, right: 300, top: 40 },
    { name: "middle", left: 200, right: 380, top: Math.round(vh / 2) },
    { name: "bottom row", left: 160, right: 340, top: vh - 120 },
    { name: "right edge", left: vw - 320, right: vw - 140, top: 200 },
    { name: "left edge", left: 8, right: 188, top: vh - 60 },
  ];
}

test("the surface mode comes from the embedder prop, never the viewport", () => {
  assert.equal(resolvePreviewSurfaceMode("desktop-popover"), "desktop-popover");
  assert.equal(resolvePreviewSurfaceMode("mobile-panel"), "mobile-panel");
  assert.equal(resolvePreviewSurfaceMode(" Desktop-Popover "), "desktop-popover", "whitespace / case normalize");
  assert.equal(resolvePreviewSurfaceMode("desktop"), "", "a bare 'desktop' is not a surface mode");
  assert.equal(resolvePreviewSurfaceMode(""), "");
  assert.equal(resolvePreviewSurfaceMode(null), "");
  assert.equal(resolvePreviewSurfaceMode(undefined), "");
  assert.equal(resolvePreviewSurfaceMode("bogus"), "");
  // The component wires the classes from the prop ONLY: no innerWidth, no
  // matchMedia and no 960px read inside the surface wiring.
  assert.match(
    CARD,
    /const previewSurfaceMode = computed\(\(\) => resolvePreviewSurfaceMode\(props\.presentationMode\)\);/,
  );
  const wiringAt = CARD.indexOf("function resolvePreviewSurfaceMode");
  assert.ok(wiringAt > 0, "the resolver must exist in the component");
  const wiring = CARD.slice(wiringAt, CARD.indexOf("function onEditClick", wiringAt))
    .split("\n").filter((line) => !line.trimStart().startsWith("//")).join("\n");
  assert.doesNotMatch(wiring, /innerWidth|innerHeight|matchMedia|960/, "no viewport inference in the surface wiring");
});

test("placement and the card budget share ONE source at every target size", () => {
  for (const vw of [950, 960, 961, 1440]) {
    for (const vh of [720, 900]) {
      const panelH = Math.round(vh * 0.82);
      for (const rect of rectsFor(vw, vh)) {
        const where = `${vw}x${vh} ${rect.name}`;
        const pos = resolveDesktopHoverPosition(rect, { width: vw, height: vh });
        // x / y stay bit-identical to the historic placement.
        const legacy = legacyPosition(rect, vw, vh);
        assert.equal(pos.x, legacy.x, `${where}: x unchanged`);
        assert.equal(pos.y, legacy.y, `${where}: y unchanged`);
        // The ghost fits horizontally inside the safe margin.
        assert.ok(pos.x >= MARGIN, `${where}: x >= margin`);
        assert.ok(pos.x + PANEL_W <= vw - MARGIN, `${where}: ghost fits horizontally`);
        // The placement clamp holds: the ghost's placement height fits under y
        // (or the viewport is too short and y sits at the margin).
        assert.ok(pos.y >= MARGIN, `${where}: y >= margin`);
        assert.ok(pos.y + panelH <= vh - MARGIN || pos.y === MARGIN, `${where}: y clamp`);
        // SAME SOURCE: the budget is the placement height -- or the real space
        // below the ghost when that is smaller -- minus the ghost border.
        const spaceBelow = vh - MARGIN - pos.y;
        assert.equal(
          pos.maxHeightPx,
          Math.max(0, Math.min(panelH, spaceBelow) - GHOST_CHROME),
          `${where}: budget = min(placement height, space below) - border`,
        );
        assert.ok(pos.maxHeightPx <= panelH - GHOST_CHROME, `${where}: budget <= placement height - border`);
        // The card's BOTTOM edge (plus the ghost border) stays inside the
        // viewport's safe margin -- the historic 82vh/85vh mismatch overflowed
        // ~20px at 1440x900.
        assert.ok(
          pos.y + GHOST_CHROME + pos.maxHeightPx <= vh - MARGIN + 0.001,
          `${where}: card bottom inside viewport`,
        );
      }
    }
  }
});

test("the two repro sizes keep a bounded, scrollable card", () => {
  // 950x720: the historic <=960px media query removed the cap -- the card grew
  // to content height (~1550px in the repro) and scrollTop stayed 0. The
  // budget must now be a positive, bounded limit the card can scroll within.
  const small = resolveDesktopHoverPosition({ left: 120, right: 300, top: 40 }, { width: 950, height: 720 });
  assert.ok(small.maxHeightPx > 0, "950x720: the popover card keeps a bounded height");
  assert.ok(small.maxHeightPx <= Math.round(720 * 0.82) - GHOST_CHROME, "950x720: within the placement height");
  // 1440x900: placement from 82vh (738) vs the old 85vh cap (765) overflowed
  // the bottom ~20px; the budget now equals the placement height minus the
  // ghost border (rect.top=100 leaves enough space, so the cap binds).
  const wide = resolveDesktopHoverPosition({ left: 200, right: 380, top: 100 }, { width: 1440, height: 900 });
  assert.equal(wide.maxHeightPx, Math.round(900 * 0.82) - GHOST_CHROME, "1440x900: budget = 82vh - border");
  assert.ok(wide.y + GHOST_CHROME + wide.maxHeightPx <= 900 - MARGIN, "1440x900: bottom inside the safe margin");
});

test("the popover budget is a max-height LIMIT, never a forced height", () => {
  // Inline style on the card root: short content keeps its natural height
  // (no stray scrollbar); max-height only limits long content.
  assert.match(CARD, /const popoverSurfaceStyle = computed\(\(\) => \{/);
  assert.match(CARD, /\{ maxHeight: `\$\{h\}px` \}/, "the budget binds as maxHeight");
  assert.match(CARD, /:style="popoverSurfaceStyle"/, "the card root carries the inline style");
  assert.match(CARD, /:class="previewSurfaceClass"/, "the card root carries the surface classes");
  assert.match(
    CARD,
    /"preview-surface-popover": isDesktopPopoverSurface\.value,\s*\n\s*"preview-surface-panel": isMobilePanelSurface\.value,/,
  );
  // The panel mode never receives an inline height -- it fills its pane.
  const styleBlock = CARD.slice(CARD.indexOf("const popoverSurfaceStyle"), CARD.indexOf("function onEditClick"));
  assert.doesNotMatch(styleBlock, /(?<!max)Height: `/i, "the only inline dimension is maxHeight");
});

test("the surface CSS keeps one scroller and exempts declared modes", () => {
  // popover: fills the ghost's content width -- the ~20px dead strip beside
  // the historic 460px card was a scroll-through zone.
  assert.match(CARD, /\.preview-card\.preview-surface-popover \{\s*\n\s*width: 100%;\s*\n\}/);
  // panel: fills the pane, no self cap, square corners.
  assert.match(
    CARD,
    /\.preview-card\.preview-surface-panel \{\s*\n\s*width: 100%;\s*\n\s*max-height: none;\s*\n\s*height: 100%;\s*\n\s*border-radius: 0;\s*\n\}/,
  );
  // The <=960px legacy override excludes both declared surfaces, so a
  // 950/960px desktop window keeps its popover contract.
  assert.match(
    CARD,
    /@media \(max-width: 960px\) \{[\s\S]*?\.preview-card:not\(\.preview-surface-popover\):not\(\.preview-surface-panel\) \{/,
  );
  // The base rule keeps the single-scroller contract (own scroll + contain).
  assert.match(CARD, /\.preview-card \{[\s\S]*?overflow-y: auto;[\s\S]*?overscroll-behavior: contain;/);
  // The props exist with safe defaults (embedders without a mode are legacy).
  assert.match(CARD, /presentationMode: \{ type: String, default: "" \}/);
  assert.match(CARD, /popoverMaxHeightPx: \{ type: Number, default: 0 \}/);
});

test("embedders declare their surface mode", () => {
  // Desktop hover ghost: popover + the budget from the same positioning call.
  assert.match(
    DASH,
    /presentation-mode="desktop-popover"\s*\n\s*:popover-max-height-px="desktopHoverPreviewMaxHeightPx"/,
  );
  // Phone sheet / tablet drawer / duo pane: panel.
  assert.match(DASH, /presentation-mode="mobile-panel"/);
  // Tag explore: the matching mode per its OWN presentation mode.
  assert.match(
    TAG_OVERLAY,
    /:presentation-mode="presentationMode === 'desktop' \? 'desktop-popover' : 'mobile-panel'"/,
  );
  // Reader long-press dialog: no declared mode -- the historic <=960px
  // override (single-layer dialog scroll) stays.
  assert.doesNotMatch(LONG_PRESS, /presentation-mode/);
});

test("every ghost reposition funnels through ONE helper", () => {
  assert.match(
    DASH,
    /_applyDesktopHoverPosition\(pos\) \{[\s\S]*?this\.desktopHoverPreviewMaxHeightPx = Math\.max\(0, Number\(pos\?\.maxHeightPx \|\| 0\)\);/,
  );
  // Open + both hover-move paths use the helper; no stray X/Y-only writes.
  assert.match(DASH, /_openDesktopHoverPreview\(item, pos\) \{[\s\S]*?this\._applyDesktopHoverPosition\(p\);/);
  assert.ok(
    (DASH.match(/this\._applyDesktopHoverPosition\(/g) || []).length >= 3,
    "open, mouse-enter and mouse-move all route through the helper",
  );
  // The positioning method delegates to the pure function.
  assert.match(
    DASH,
    /positionDesktopHoverPreview\(event = null\) \{[\s\S]*?return resolveDesktopHoverPosition\(rect, \{/,
  );
  // The close resets the budget with the rest of the hover state.
  assert.match(DASH, /closeDesktopHoverPreview\(\) \{[\s\S]*?desktopHoverPreviewMaxHeightPx = 0;/);
  // A window resize closes the ghost -- the inline budget needs no recompute.
  assert.match(DASH, /window\.addEventListener\("resize", this\.closeDesktopHoverPreview/);
  // The ghost's outer card width matches the positioning constant.
  assert.match(DASH, /class="rounded-lg overflow-hidden border bg-surface" width="480"/);
});

test("phone sheet, tablet drawer, duo, tag explore and reader keep their contracts", () => {
  // Phone sheet / duo pane: the embedder override stays authoritative.
  assert.match(
    DASH,
    /\.mobile-preview-body :deep\(\.preview-card\) \{[\s\S]*?width: 100%;[\s\S]*?max-height: none;[\s\S]*?height: 100%;/,
  );
  assert.match(DASH, /\.mobile-preview-body > \.v-card \{\s*\n\s*flex: 1;\s*\n\s*overflow-y: auto;\s*\n\}/);
  // Tablet drawer pane width (both tiers).
  assert.match(DASH, /--tablet-preview-pane-width: min\(460px, 92vw\);/);
  assert.match(DASH, /--tablet-preview-pane-width: 440px;/);
  // Tag explore keeps its own container overrides + single-layer scroll.
  assert.match(
    TAG_OVERLAY,
    /\.tag-explore-preview-body :deep\(\.preview-card\) \{[\s\S]*?width: 100%;[\s\S]*?max-height: none;[\s\S]*?height: 100%;/,
  );
  assert.match(TAG_OVERLAY, /\.tag-explore-preview-body\.preview-body-phone :deep\(\.preview-card\) \{\s*\n\s*width: 100vw;\s*\n\}/);
  // Reader dialog: scrollable dialog wrapping the undeclared-mode card.
  assert.match(LONG_PRESS, /<v-dialog v-model="previewDialogOpen" max-width="560" scrollable/);
  // The global hover-preview-card width constraint is untouched.
  assert.match(APP_CSS, /\.hover-preview-card \{[\s\S]*?width: min\(460px, 92vw\);/);
});