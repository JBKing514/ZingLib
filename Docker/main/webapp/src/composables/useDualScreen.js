/**
 * Dual-pane geometry and the decision whether to use it (ZING-47).
 *
 * The decision itself -- Surface Duo detection, unfolded-foldable geometry,
 * the manual dual-pane choice, the historic `zinglib.duoMode` compatibility --
 * lives in the PURE module `utils/dualPaneLayout.js`, so the settings page,
 * the dashboard and the Node contract tests all read ONE answer instead of
 * keeping two opinions in sync. This composable is the browser half: it
 * gathers the live inputs (layout viewport, posture, touch, coarse pointer,
 * measured segments, the model lookup), feeds them to the resolver, publishes
 * the result as reactive state, and paints the `--duo-*` custom properties and
 * the `html.duo-active` class the layout CSS reads.
 *
 * Measured on a Duo 2 / Android 12 / Chrome 156, 2026-11-03:
 *
 *   served over http://<lan-ip>   (the normal deployment)
 *     navigator.userAgentData     undefined      -> no model, no client hints
 *     navigator.devicePosture     undefined
 *     screen / innerWidth         2754x1892 @ dpr 2.5, one continuous display
 *
 *   served over https:// or localhost (a secure context)
 *     userAgentData.getHighEntropyValues(['model']) -> "Surface Duo 2"
 *     devicePosture.type                            -> "continuous"
 *
 *   window.getWindowSegments()    absent in both
 *   env(viewport-segment-*)       0px in both
 *
 * Consequences that still drive this module:
 *
 * 1. The hinge cannot be measured -- the OS presents one continuous surface --
 *    so the Duo hinge width is the calibrated constant (27 CSS px).
 * 2. The model only exists in a secure context; a LAN deployment over plain
 *    HTTP is the fallback one. ZING-47 added the geometry trigger (an unfolded
 *    foldable's near-square screen + touch) so a foldable reaches the layout
 *    without a model; posture only suppresses, it never gates HTTPS or UA.
 */

import { computed, reactive, readonly } from "vue";
import {
  DEFAULT_HINGE_CSS,
  MIN_DUAL_WIDTH_DUO,
  MIN_DUAL_WIDTH_FOLDABLE,
  dualPanelWidths,
  resolveDualPaneLayout,
} from "../utils/dualPaneLayout.js";

// Re-exported so the contract tests (and any other pure consumer) keep one
// import site for the geometry helpers.
export { DEFAULT_HINGE_CSS, MIN_DUAL_WIDTH_DUO, MIN_DUAL_WIDTH_FOLDABLE, dualPanelWidths };

const STORAGE_KEY = "zinglib.duoMode";
const DEBUG_KEY = "zinglib.duoDebug";
const DUO_MODEL = /surface\s*duo/i;

const state = reactive({
  /** The layout is on. */
  active: false,
  /** The dual pane is reachable: a Duo / foldable was recognised, or chosen. */
  available: false,
  /** "auto" | "on" | "off" -- the LEGACY `zinglib.duoMode` preference. */
  mode: "auto",
  /** Why the result is what it is; shown by the calibration marker. */
  reason: "",
  /** "Surface Duo 2" when the browser exposed it, else "". */
  model: "",
  posture: "",
  secure: true,
  /** Debug mode: force the layout on and show the geometry readout. */
  debug: false,
  /** The resolved effective UI template: phone / tablet / desktop / duo. */
  effectiveUiMode: "",
  /** A dual-pane candidate existed but the viewport is below its minimum. */
  tooNarrow: false,
  gap: DEFAULT_HINGE_CSS,
  leftWidth: 0,
  rightWidth: 0,
  /** Layout content viewport width (`documentElement.clientWidth`), the basis
   *  of the split -- NOT `window.innerWidth`, which carries a classic desktop
   *  scrollbar the content does not. */
  viewport: 0,
  /** False when the numbers came from the constant instead of an API. */
  measured: false,
  /** ZING-48: the current window really crosses a non-zero hinge band.
   *  Independent of `active`: a manual tablet pick on a Duo still crosses,
   *  a foldable's gap-0 seam never does. */
  occluded: false,
  /** The band width in viewport coordinates when `occluded`, else 0. */
  occlusionGap: 0,
  /** The real usable width of each screen under the band (0 when not). */
  occlusionLeftWidth: 0,
  occlusionRightWidth: 0,
});

let started = false;
let modelLookup = null;
/** The shell registers the live `REC_PREVIEW_UI_MODE` reader; until then the
 *  resolver sees "auto", which is the stored default anyway. */
let uiModeProvider = null;

export function setPreviewUiModeProvider(fn) {
  uiModeProvider = typeof fn === "function" ? fn : null;
}

function readMode() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === "on" || raw === "off" ? raw : "auto";
  } catch (_e) {
    return "auto";
  }
}

function writeMode(mode) {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch (_e) {
    /* private mode / disabled storage: the preference simply does not persist */
  }
}

function readDebug() {
  try {
    return localStorage.getItem(DEBUG_KEY) === "1";
  } catch (_e) {
    return false;
  }
}

/**
 * Turn the debug overlay on, and make the address say so.
 *
 * The readout is driven by `?duo=1`, which is also what forces the layout on, so
 * the switch writes that parameter into the address rather than inventing a
 * second path through the code. `replaceState` keeps it out of the history.
 */
export function setDualScreenDebug(on) {
  state.debug = Boolean(on);
  try {
    if (state.debug) localStorage.setItem(DEBUG_KEY, "1");
    else localStorage.removeItem(DEBUG_KEY);
  } catch (_e) {
    /* storage refused; the flag still applies for this page */
  }
  if (typeof window !== "undefined" && window.history && window.history.replaceState) {
    try {
      const url = new URL(window.location.href);
      if (state.debug) url.searchParams.set("duo", "1");
      else url.searchParams.delete("duo");
      window.history.replaceState(null, "", url.toString());
    } catch (_e) {
      /* a malformed address is not worth breaking the toggle over */
    }
  }
  apply();
}

export function setDualScreenMode(mode) {
  state.mode = mode === "on" || mode === "off" ? mode : "auto";
  writeMode(state.mode);
  apply();
}

/**
 * ZING-47 review #4: the release path for the legacy `zinglib.duoMode` key.
 * The old LocalLib switch is gone, so without this an explicit pick could
 * never override a stored `off` veto (or a stored `on` force): the settings
 * page calls it on EVERY UI-template selection, and the shell's one-time
 * migration calls it after promoting a legacy `on` into the manual choice.
 */
export function clearLegacyDuoMode() {
  state.mode = "auto";
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (_e) {
    /* storage refused: the in-memory preference still clears */
  }
  apply();
}

function readSegments() {
  if (typeof window === "undefined" || typeof window.getWindowSegments !== "function") return [];
  try {
    const rects = window.getWindowSegments();
    return rects ? Array.prototype.slice.call(rects) : [];
  } catch (_e) {
    return [];
  }
}

function queryFlag(name) {
  if (typeof window === "undefined") return false;
  try {
    return new URLSearchParams(window.location.search).get(name) === "1";
  } catch (_e) {
    return false;
  }
}

function hingeOverride() {
  if (typeof window === "undefined") return null;
  try {
    const raw = new URLSearchParams(window.location.search).get("duo_hinge");
    // `Number(null)` is 0, which would read as "no hinge" and collapse the
    // split; an absent parameter has to be distinguishable from an explicit 0.
    if (raw === null || raw.trim() === "") return null;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 && value <= 120 ? value : null;
  } catch (_e) {
    return null;
  }
}

/** Cached: the high-entropy lookup is async and only needs to happen once. */
function detectModel() {
  if (modelLookup) return modelLookup;
  modelLookup = (async () => {
    const data = navigator.userAgentData;
    if (!data || typeof data.getHighEntropyValues !== "function") return "";
    try {
      const values = await data.getHighEntropyValues(["model"]);
      return String(values.model || "");
    } catch (_e) {
      return "";
    }
  })();
  return modelLookup;
}

function apply() {
  if (typeof window === "undefined") return;

  const segments = readSegments();
  const innerWidth = window.innerWidth || 0;
  // Layout viewport, not window viewport: a classic desktop scrollbar sits
  // inside `innerWidth` but outside the content area, so measuring the split
  // against it drifts the panels (and the card grid built on them) off the
  // physical hinge by half the scrollbar. Overlay scrollbars (Android /
  // Surface Duo) make the two equal, so the Duo numbers do not move.
  const viewport = document.documentElement?.clientWidth || innerWidth;
  const posture = navigator.devicePosture ? String(navigator.devicePosture.type || "") : "";
  const secure = window.isSecureContext !== false;
  const touch = Number(navigator.maxTouchPoints || 0) > 0;
  let coarsePointer = false;
  try {
    coarsePointer = Boolean(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
  } catch (_e) {
    /* no matchMedia: the touch points carry the signal on their own */
  }
  const forced = queryFlag("duo") || state.debug;
  const override = hingeOverride();

  // `userAgentData` is the precise source, but it is absent on some browsers
  // (and on older Android builds). Fall back to the UA string so a Surface Duo
  // still reaches the automatic layout on a secure Tailscale/HTTPS page instead
  // of silently degrading to the single-panel mobile arrangement.
  const ua = String(navigator.userAgent || "");
  const isDuo = DUO_MODEL.test(state.model) || DUO_MODEL.test(ua);

  // The foldable geometry reads the PHYSICAL screen edges; the viewport is the
  // fallback when a browser hides them (a desktop window has no "screen" of
  // its own to speak of, and there the touch/coarse gate decides anyway).
  const screenWidth = Number(screen?.width || 0) || viewport;
  const screenHeight = Number(screen?.height || 0) || viewport;

  const result = resolveDualPaneLayout({
    uiMode: uiModeProvider ? String(uiModeProvider() ?? "") : "auto",
    legacyDuoMode: state.mode,
    viewport,
    touch,
    coarsePointer,
    isDuoModel: isDuo,
    posture,
    secure,
    forced,
    hingeOverride: override,
    segments,
    screenWidth,
    screenHeight,
  });

  Object.assign(state, {
    active: result.active,
    available: result.available,
    reason: result.reason,
    effectiveUiMode: result.effectiveUiMode,
    tooNarrow: result.tooNarrow,
    posture,
    secure,
    gap: result.gap,
    leftWidth: result.leftWidth,
    rightWidth: result.rightWidth,
    viewport,
    measured: result.measured,
    occluded: result.occluded,
    occlusionGap: result.occlusionGap,
    occlusionLeftWidth: result.occlusionLeftWidth,
    occlusionRightWidth: result.occlusionRightWidth,
  });

  const root = document.documentElement;
  root.classList.toggle("duo-active", result.active);
  root.classList.toggle("duo-spanned", result.measured);
  if (result.active) {
    root.style.setProperty("--duo-hinge", `${result.gap}px`);
    root.style.setProperty("--duo-left-width", `${result.leftWidth}px`);
    root.style.setProperty("--duo-right-width", `${result.rightWidth}px`);
  } else {
    root.style.removeProperty("--duo-hinge");
    root.style.removeProperty("--duo-left-width");
    root.style.removeProperty("--duo-right-width");
  }
  // ZING-48: the occlusion band gets its OWN class and variables -- the band
  // exists (and must be avoided) even while the dual pane paints off, and the
  // dual pane paints even with no band at all.
  root.classList.toggle("duo-occluded", result.occluded);
  if (result.occluded) {
    root.style.setProperty("--hinge-gap", `${result.occlusionGap}px`);
    root.style.setProperty("--hinge-left-width", `${result.occlusionLeftWidth}px`);
    root.style.setProperty("--hinge-right-width", `${result.occlusionRightWidth}px`);
  } else {
    root.style.removeProperty("--hinge-gap");
    root.style.removeProperty("--hinge-left-width");
    root.style.removeProperty("--hinge-right-width");
  }
}

export function useDualScreen() {
  if (!started && typeof window !== "undefined") {
    started = true;
    state.mode = readMode();
    state.debug = readDebug();
    apply();

    window.addEventListener("resize", apply);
    window.addEventListener("orientationchange", apply);
    if (navigator.devicePosture && typeof navigator.devicePosture.addEventListener === "function") {
      navigator.devicePosture.addEventListener("change", apply);
    }

    // A classic scrollbar appearing or disappearing does NOT fire window
    // resize: a page that grows a vertical scrollbar (history -> library, a
    // filter applied, a slow first fetch) would otherwise leave the split on
    // the old clientWidth and push the feed ~15px past the hinge. Observe the
    // element the split is measured against, and only re-run when it moved.
    // Guarded for Node/SSR: no window, no ResizeObserver, nothing observed.
    if (typeof ResizeObserver === "function" && document.documentElement) {
      const ro = new ResizeObserver(() => {
        const next = document.documentElement?.clientWidth || window.innerWidth || 0;
        if (next !== state.viewport) apply();
      });
      ro.observe(document.documentElement);
    }

    // The model arrives asynchronously; re-run once it does so a device that is
    // genuinely a Duo does not need a reload to be recognised.
    detectModel().then((model) => {
      state.model = model;
      apply();
    });
    setTimeout(apply, 1200);
  }

  return {
    state: readonly(state),
    isActive: computed(() => state.active),
    isAvailable: computed(() => state.available),
    hingeGap: computed(() => state.gap),
    leftWidth: computed(() => state.leftWidth),
    rightWidth: computed(() => state.rightWidth),
    isMeasured: computed(() => state.measured),
    effectiveUiMode: computed(() => state.effectiveUiMode),
    // ZING-48: the occlusion reads for settings, menus and popups.
    isOccluded: computed(() => state.occluded),
    occlusionGap: computed(() => state.occlusionGap),
    occlusionLeftWidth: computed(() => state.occlusionLeftWidth),
    occlusionRightWidth: computed(() => state.occlusionRightWidth),
    setMode: setDualScreenMode,
    setDebug: setDualScreenDebug,
    clearLegacyMode: clearLegacyDuoMode,
    refresh: apply,
  };
}
