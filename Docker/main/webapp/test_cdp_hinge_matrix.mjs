// ZING-48 review rounds: the CDP hinge matrix -- the acceptance run as a
// committed, reproducible regression. Node's native fetch + WebSocket drive the
// remote Chrome (runbook: zero deps), one isolated browser context, and every
// scenario MEASURES real DOM rects: text lines (Range.getClientRects, per line),
// control rectangles and images against the hinge band, button centres + inner
// edges for hit testing, the five-card row shape, slider tracks and thumbs, and
// the sheet sides per template x handedness.
//
// Run:  node --test test_cdp_hinge_matrix.mjs      (or npm run test:cdp-hinge)
// Env (lesson #17 -- no private addresses or credentials in the repo):
//       ZINGLIB_CDP_URL      the CDP browser
//       ZINGLIB_CDP_BASE     the dev container (LAN address, never loopback)
//       ZINGLIB_CDP_USER     login user
//       ZINGLIB_CDP_PASSWORD login password
//       Without them -- or with an unreachable browser -- every test SKIPS
//       instead of failing, so `node --test test_*.mjs` stays green anywhere.
//       ZINGLIB_CDP_ALLOWED_ORIGIN   independent trusted dev origin from local config
//       ZINGLIB_CDP_SHOTS            external directory for screenshots
//
// Writes: PUT /api/config is intercepted at the Fetch stage and fulfilled
// locally, so a run never touches the persistent zinglib-db; the visible
// language, the resolved template and the band position are asserted before
// every measurement (lesson #6).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const CDP_HOST = process.env.ZINGLIB_CDP_URL || "";
const BASE = process.env.ZINGLIB_CDP_BASE || "";
const CDP_USER = process.env.ZINGLIB_CDP_USER || "";
const CDP_PASSWORD = process.env.ZINGLIB_CDP_PASSWORD || "";
import { isIPv4 } from "node:net";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const allowed = process.env.ZINGLIB_CDP_ALLOWED_ORIGIN || "";
const artifacts = process.env.ZINGLIB_CDP_SHOTS || "";
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const SHOTS = artifacts ? resolve(artifacts) + sep : "";
function validTarget() {
  try {
    if (!CDP_HOST || !BASE || !allowed || !SHOTS || SHOTS.startsWith(repo)) return false;
    const target = new URL(BASE);
    const browser = new URL(CDP_HOST);
    const allowedOrigin = new URL(allowed);
    return target.origin === allowed && allowedOrigin.origin === allowed &&
      target.protocol === "http:" &&
      BASE === target.origin && isIPv4(target.hostname) && isIPv4(browser.hostname) &&
      !target.hostname.startsWith("127.") && target.hostname !== browser.hostname;
  } catch (_e) {
    return false;
  }
}
const configured = Boolean(CDP_USER && CDP_PASSWORD) && validTarget();

let reachable = false;
if (configured) {
  try {
    const r = await fetch(`${CDP_HOST}/json/version`, { signal: AbortSignal.timeout(4000) });
    reachable = r.ok;
  } catch (_e) {
    reachable = false;
  }
}
// ZING-50 review: only MISSING/INVALID configuration skips without connecting
// (`configured === false`). A configured but unreachable/timed-out CDP target
// must FAIL in the test body instead of silently skipping.
const SKIP = configured
  ? false
  : "Missing CDP environment or invalid target/output directory";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let msgId = 0;
const pending = new Map();
let ws;
let pausedHandler = null;
// Every request/redirect is checked against the ONE allowed origin; a foreign
// URL is blocked at the Fetch stage and recorded so the scenario fails loudly.
const foreignRequests = new Set();
// Any non-GET request other than the config autosave (and the session
// bootstrap login) is fulfilled locally and recorded: a scenario that
// accidentally writes through the UI fails instead of touching the database.
const unexpectedWrites = [];
let authPostCount = 0;
let configNetId = null;
let loadResolvers = [];
// The autosave PUT is intercepted, so the server never stores a run's config;
// the first GET /api/config is captured and later GETs are served from it with
// the scenario's language forced in -- otherwise every config reload (route
// change, template pick) would snap the interface back to the stored zh.
let configValues = null;
let configGetPending = null;
let langOverride = "zh";

function send(method, params = {}, sessionId) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}

const PROBE = `
window.__z48 = {
  geom() {
    const de = document.documentElement;
    const cs = getComputedStyle(de);
    const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
    return {
      vw: de.clientWidth,
      vh: de.clientHeight,
      iw: window.innerWidth,
      gap: num(cs.getPropertyValue("--hinge-gap")),
      L: num(cs.getPropertyValue("--hinge-left-width")),
      R: num(cs.getPropertyValue("--hinge-right-width")),
      occluded: de.classList.contains("duo-occluded"),
      active: de.classList.contains("duo-active"),
      scrollW: de.scrollWidth,
      bodyScrollW: document.body.scrollWidth,
      scrollX: Math.round((window.scrollX || 0) * 10) / 10,
      layoutLeft: num(getComputedStyle(document.querySelector(".v-main") || de).getPropertyValue("--v-layout-left")),
    };
  },
  rects(sel) {
    return Array.from(document.querySelectorAll(sel)).map((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const row = el.closest ? el.closest(".vo-card-row--five") : null;
      return {
        txt: (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 16),
        l: +r.left.toFixed(1), r: +r.right.toFixed(1),
        t: +r.top.toFixed(1), b: +r.bottom.toFixed(1),
        // ZING-51 AB: group + visibility metadata for the five-card rows so a
        // hidden option or a missing group cannot silently pass a measurement.
        rowGroup: row ? (row.classList.contains("vo-card-row--template") ? "template" : "density") : "",
        hidden: cs.display === "none" || cs.visibility === "hidden",
      };
    }).filter((r) => r.r > r.l || r.b > r.t);
  },
  // One entry per rendered TEXT LINE (lesson #23): Range rects split multi-line
  // blocks so a wrapped line is judged on its own, not on the element box.
  // ZING-50 review: also check clipping by overflow ancestors / ellipsis. A
  // visible line is clipped when it leaves a clipping ancestor's box or its
  // own box hides text (scrollWidth > clientWidth); explicit .text-truncate
  // is carried on the entry so only that declared control is allowed ellipsis.
  textLines(sel) {
    const out = [];
    const clipAncestors = (el) => {
      const list = [];
      let p = el.parentElement;
      while (p && p !== document.body) {
        const cs = getComputedStyle(p);
        if (/hidden|clip|auto|scroll/.test(cs.overflowX)) {
          const r = p.getBoundingClientRect();
          list.push({ cls: String(p.className || p.tagName).slice(0, 40), l: r.left, r: r.right });
        }
        p = p.parentElement;
      }
      return list;
    };
    for (const el of document.querySelectorAll(sel)) {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const text = (el.textContent || "").trim();
      if (!text) continue;
      const truncate = el.classList.contains("text-truncate");
      const selfClip = el.scrollWidth > el.clientWidth + 1 && /hidden|clip/.test(cs.overflowX);
      const anc = clipAncestors(el);
      const range = document.createRange();
      range.selectNodeContents(el);
      for (const r of range.getClientRects()) {
        if (r.width < 1 || r.height < 1) continue;
        let clipped = selfClip && text.length > 0;
        let clipBy = "";
        for (const a of anc) {
          if (r.right > a.r + 0.6 || r.left < a.l - 0.6) {
            clipped = true;
            clipBy = a.cls;
            break;
          }
        }
        out.push({
          txt: text.replace(/\\s+/g, " ").slice(0, 24),
          l: +r.left.toFixed(1), r: +r.right.toFixed(1), t: +r.top.toFixed(1),
          inFive: !!el.closest(".vo-card-row--five"),
          truncate,
          clipped,
          clipBy,
          scrollW: el.scrollWidth,
          clientW: el.clientWidth,
        });
      }
    }
    return out;
  },
  // ZING-50 review: visible input values plus their visible label rect so a
  // wrapped label never overlaps the value and a narrow input cannot silently
  // scroll its filled value out of view.
  fieldValues() {
    const out = [];
    for (const field of document.querySelectorAll(".settings-body .v-field")) {
      const input = field.querySelector('input:not([type=file]):not([type=color]):not([type=checkbox]):not([type=radio]), textarea');
      if (!input) continue;
      const ir = input.getBoundingClientRect();
      if (ir.width < 1 || ir.height < 1) continue;
      const label = [...field.querySelectorAll(".v-field-label")]
        .find((el) => getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none");
      const lr = label ? label.getBoundingClientRect() : null;
      out.push({
        val: (input.value || "").slice(0, 60),
        l: +ir.left.toFixed(1), r: +ir.right.toFixed(1), t: +ir.top.toFixed(1), b: +ir.bottom.toFixed(1),
        scrollW: input.scrollWidth, clientW: input.clientWidth,
        labelBottom: lr ? +lr.bottom.toFixed(1) : null,
        labelText: label ? (label.textContent || "").trim().slice(0, 50) : "",
      });
    }
    return out;
  },
  sliders() {
    return Array.from(document.querySelectorAll(".settings-body .v-slider")).map((s, index) => {
      const track = s.querySelector(".v-slider-track__background") || s.querySelector(".v-slider-track");
      const thumb = s.querySelector(".v-slider-thumb");
      const label = s.querySelector(".v-slider__label");
      const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right), Math.round(r.top)]; };
      return {
        index,
        label: label ? (label.textContent || "").trim().slice(0, 40) : "",
        labelRect: box(label),
        track: box(track),
        thumb: box(thumb),
      };
    });
  },
  hit(sel) {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const pts = [
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.left + 4, r.top + r.height / 2],
      [r.right - 4, r.top + r.height / 2],
    ];
    return pts.map(([x, y]) => {
      const at = document.elementFromPoint(x, y);
      return !!(at && (at === el || el.contains(at)));
    });
  },
  // ZING-49 review: per-element hit checks for lists of controls / menu items
  // (flat boolean array; the existing hit_ assertion treats any false as a
  // miss).
  hitAll(sel) {
    const out = [];
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      for (const [x, y] of [
        [r.left + r.width / 2, r.top + r.height / 2],
        [r.left + 4, r.top + r.height / 2],
        [r.right - 4, r.top + r.height / 2],
      ]) {
        const at = document.elementFromPoint(x, y);
        out.push(!!(at && (at === el || el.contains(at))));
      }
    }
    return out;
  },
  // ZING-49 AB: long teleported option menus scroll internally; bring each
  // item into view before judging centre / inner-edge hit so a scrolled item
  // is not mistaken for a miss.
  hitAllScrolled(sel) {
    const out = [];
    for (const el of document.querySelectorAll(sel)) {
      el.scrollIntoView({ block: "nearest" });
      const r = el.getBoundingClientRect();
      for (const [x, y] of [
        [r.left + r.width / 2, r.top + r.height / 2],
        [r.left + 4, r.top + r.height / 2],
        [r.right - 4, r.top + r.height / 2],
      ]) {
        const at = document.elementFromPoint(x, y);
        out.push(!!(at && (at === el || el.contains(at))));
      }
    }
    return out;
  },
  // ZING-50 AB: only REAL overlays count for open/close assertions; a Vuetify
  // snackbar toast (.v-snackbar) also carries .v-overlay--active but is not a
  // dialog/menu. Its text is still reported for diagnostics.
  overlayState() {
    const active = [...document.querySelectorAll(".v-overlay--active")];
    return {
      real: active
        .filter((el) => !el.classList.contains("v-snackbar"))
        .map((el) => String(el.className || "").split(" ").slice(0, 3).join(" ")),
      snack: [...document.querySelectorAll(".v-snackbar")]
        .map((el) => (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 140))
        .filter(Boolean),
    };
  },
  // ZING-51: measured gallery grid geometry -- grid box + computed gaps plus
  // every cell rect so the centre-card edge gap can be checked against the
  // ordinary gap plus the effective hinge.
  feedGrid() {
    const grid = document.querySelector(".feed-grid");
    if (!grid) return null;
    const cs = getComputedStyle(grid);
    const gr = grid.getBoundingClientRect();
    // ZING-51 AB: a hidden or zero-size grid is a missing measurement, never a
    // silent skip (display none / visibility hidden / collapsed box).
    if (grid.hidden || cs.display === "none" || cs.visibility === "hidden" || gr.width < 1 || gr.height < 1) return null;
    const cells = [];
    for (const el of grid.querySelectorAll(".feed-grid-cell")) {
      const r = el.getBoundingClientRect();
      if (r.width < 0.5 || r.height < 0.5) continue;
      cells.push({
        txt: (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 16),
        l: +r.left.toFixed(1), r: +r.right.toFixed(1), t: +r.top.toFixed(1), b: +r.bottom.toFixed(1),
        col: el.style.gridColumn || "", row: el.style.gridRow || "",
      });
    }
    return {
      grid: {
        l: +gr.left.toFixed(1), r: +gr.right.toFixed(1), w: +gr.width.toFixed(1),
        clientW: grid.clientWidth, scrollW: grid.scrollWidth,
        columnGap: cs.columnGap, rowGap: cs.rowGap, template: cs.gridTemplateColumns,
      },
      cells,
    };
  },
};
`;

const CLOSE_SHEET = `
  [...document.querySelectorAll(".v-overlay--active:not(.v-snackbar) .v-btn")]
    .find((b) => /取消|Cancel/.test(b.textContent || ""))?.click();
`;

// Template card names per language, for the resolved-template assertion.
const TEMPLATE_WORDS = {
  zh: ["自动", "手机", "平板", "桌面", "双面板"],
  en: ["Auto", "Phone", "Tablet", "Desktop", "Dual-pane"],
};

const READER_WHEEL_LABELS = {
  zh: { position: "轮盘位置", right: "右侧", left: "左侧" },
  en: { position: "Wheel Position", right: "Right", left: "Left" },
};

// ZING-49: the reader wheel-tuning page is the shared sample-page surface for
// wheel / side-wheel / quick-settings regressions at every width and language.
function readerWheelCase(name, { vw = 1101, vh = 588, gap = 27, lang = "zh", hand = "right", shot = false, segments = null } = {}) {
  const labels = READER_WHEEL_LABELS[lang];
  const fieldPoint = `(() => {
    const cell = [...document.querySelectorAll(".reader-quick-settings .qs-cell")]
      .find((c) => (c.querySelector(".qs-label")?.textContent || "") === ${JSON.stringify(labels.position)});
    const el = cell?.querySelector(".v-select .v-field");
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return [b.left + b.width / 2, b.top + b.height / 2];
  })()`;
  const optionPoint = (text) => `(() => {
    const el = [...document.querySelectorAll(".reader-quick-settings-menu .v-list-item")]
      .find((node) => (node.textContent || "").trim() === ${JSON.stringify(text)});
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return [b.left + b.width / 2, b.top + b.height / 2];
  })()`;
  const toggleQuickSettings = `document.querySelector(".reader-topbar .v-btn:last-child")?.click(); void 0;`;
  const sideWheelMeasure = {
    wheel: ".wheel-shell",
    wheelActive: ".wheel-item.active",
    wheelSlider: ".wheel-slider-row",
    wheelTrack: ".wheel-slider-row .v-slider-track",
    wheelThumb: ".wheel-slider-row .v-slider-thumb",
  };
  return {
    name, vw, vh, dpr: 2.5, touch: true, query: segments ? "" : `?duo_hinge=${gap}`,
    route: "/#/reader-wheel-setup", lang, hideAppChrome: true,
    segments,
    steps: [
      { waitFor: ".wheel-shell", label: "wheel-shell" },
      { patchConfig: {
          REC_PREVIEW_DRAWER_SIDE: hand, READER_WHEEL_POSITION: "bottom",
          DATA_UI_LANG: lang,
        }, patchLang: lang, label: "config-bottom" },
      { eval: toggleQuickSettings, settle: 800 },
      {
        measure: {
          topbar: ".reader-topbar",
          title: ".reader-title-wrap",
          wheel: ".wheel-shell",
          wheelClip: ".wheel-track-clip",
          wheelCurrent: ".wheel-item.current",
          wheelProgress: ".wheel-progress-text",
          wheelSlider: ".wheel-slider-bottom",
          wheelTrack: ".wheel-slider-bottom .v-slider-track",
          wheelThumb: ".wheel-slider-bottom .v-slider-thumb",
          qsTrigger: ".reader-topbar .v-btn:last-child",
        },
        hit: {
          wheelCurrentHit: ".wheel-item.current",
          wheelThumbHit: ".wheel-slider-bottom .v-slider-thumb",
          qsTriggerHit: ".reader-topbar .v-btn:last-child",
        },
        label: "bottom-wheel",
        side: hand,
      },
      { wheelSliderDrag: true, label: "slider-drag", side: hand },
      { eval: toggleQuickSettings, settle: 500 },
      {
        measure: {
          qsPanel: ".reader-quick-settings",
          qsLabels: ".reader-quick-settings .qs-label",
          qsFields: ".reader-quick-settings .v-field",
        },
        hit: {
          qsFieldHit: ".reader-quick-settings .v-field",
          qsButtonHit: ".reader-quick-settings .v-btn",
        },
        label: "quick-settings",
        side: hand,
      },
      { mouseJS: fieldPoint, settle: 550 },
      { waitFor: ".reader-quick-settings-menu", label: "qs-menu" },
      { eval: "void 0;", settle: 700 },
      {
        measure: {
          qsMenu: ".reader-quick-settings-menu",
          qsMenuItems: ".reader-quick-settings-menu .v-list-item",
        },
        hitAll: {
          qsMenuItemsHit: ".reader-quick-settings-menu .v-list-item",
        },
        label: "qs-menu",
        side: hand,
      },
      { mouseJS: optionPoint(labels.right), settle: 800 },
      { measure: sideWheelMeasure, label: "right-side-wheel", side: "right" },
      { mouseJS: fieldPoint, settle: 550 },
      { waitFor: ".reader-quick-settings-menu", label: "qs-menu-2" },
      { eval: "void 0;", settle: 700 },
      { mouseJS: optionPoint(labels.left), settle: 800 },
      { measure: sideWheelMeasure, label: "left-side-wheel", side: "left" },
      ...(shot ? [{ shot: "reader-wheel" }] : []),
    ],
  };
}

// ZING-49 AB: teleported row-inline metadata menus (category + tag namespace).
// Bring the trigger fully into view at the right edge of its horizontally
// scrolled table, open the menu, and verify every menu item/text line plus its
// centre/inner-edge hit after scrolling the item into view.
const META_CAT_FIELD = ".metadata-editor .meta-table tbody tr:first-child .v-select .v-field";
const META_NS_FIELD = ".inline-ns-select .v-field";
const metaFieldCentre = (selector) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height / 2];
})()`;
const metaScrollFieldNearRight = (selector, exactScroll = null) => `(async () => {
  const w = document.querySelector(".metadata-editor .v-table__wrapper");
  const field = document.querySelector(${JSON.stringify(selector)});
  if (!w || !field) return false;
  w.scrollLeft = 0;
  await new Promise((r) => setTimeout(r, 60));
  if (${exactScroll !== null}) {
    w.scrollLeft = ${exactScroll};
  } else {
    const fr = field.getBoundingClientRect();
    const wr = w.getBoundingClientRect();
    w.scrollLeft += Math.ceil(fr.right - (wr.right - 2));
  }
  await new Promise((r) => setTimeout(r, 120));
  const fr = field.getBoundingClientRect();
  const y = Math.max(0, fr.top + window.scrollY - 120);
  window.scrollTo({ left: 0, top: y, behavior: "instant" });
  await new Promise((r) => setTimeout(r, 350));
  return w.scrollLeft;
})()`;

function metaInlineMenuSteps(prefix, side, { categoryScroll = null, zeroGap = false, shots = false } = {}) {
  const sideOpt = side ? { side } : {};
  const openSteps = (label) => [
    { waitFor: ".inline-row-menu", label: `${prefix}-${label}-menu` },
    { eval: "void 0;", settle: 800 },
    ...(zeroGap
      ? [{ assertEval: `(() => { const m = document.querySelector(".inline-row-menu"); return !!m && !/inline-row-menu--left|inline-row-menu--right/.test(m.className); })()`, label: `${prefix}-${label}-no-side-class` }]
      : []),
  ];
  const measureSteps = (label, withShot = false) => [
    {
      measure: {
        inlineMenu: ".inline-row-menu",
        inlineMenuItems: ".inline-row-menu .v-list-item",
        inlineMenuText: ".inline-row-menu .v-list-item-title",
      },
      hitScrollAll: { inlineMenuItemsHit: ".inline-row-menu .v-list-item" },
      label: `${prefix}-${label}`,
      ...sideOpt,
    },
    ...(shots && withShot ? [{ shot: `${prefix}-${label}` }] : []),
  ];
  const closeSteps = (label) => [
    { keyPress: "Escape", settle: 450 },
    { eval: `(async () => { for (let i = 0; i < 20; i += 1) { const m = document.querySelector(".inline-row-menu"); if (!m || m.getBoundingClientRect().width === 0) break; await new Promise((r) => setTimeout(r, 100)); } })()`, settle: 100 },
    { assertEval: `(() => { const m = document.querySelector(".inline-row-menu"); return !m || m.getBoundingClientRect().width === 0; })()`, label: `${prefix}-${label}-closed` },
  ];
  return [
    { eval: metaScrollFieldNearRight(META_CAT_FIELD, categoryScroll), settle: 200 },
    { mouseJS: metaFieldCentre(META_CAT_FIELD), settle: 650 },
    ...openSteps("cat"),
    ...measureSteps("cat", true),
    ...closeSteps("cat"),
    { eval: `document.querySelector(".metadata-editor .meta-tag-cell")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); void 0;`, settle: 500 },
    { waitFor: ".inline-ns-select", label: `${prefix}-ns-composer` },
    { eval: metaScrollFieldNearRight(META_NS_FIELD, null), settle: 200 },
    { mouseJS: metaFieldCentre(META_NS_FIELD), settle: 650 },
    ...openSteps("ns"),
    ...measureSteps("ns", true),
    // ZING-49 AB review: while the menu is open, scroll the table outside the
    // menu; Vuetify's connected scroll strategy repositions from the full
    // trigger rect, so the final screen-bound pin must keep it in-side.
    { eval: `(() => {
      const w = document.querySelector(".metadata-editor .v-table__wrapper");
      if (!w) return;
      w.scrollLeft = Math.max(0, w.scrollLeft - 80);
      w.dispatchEvent(new Event("scroll", { bubbles: true }));
    })(); void 0;`, settle: 650 },
    ...measureSteps("ns-scrolled", false),
    // Reviewer sample scrolls again (335 -> 255 -> 207): keep the menu bound to
    // the trigger side on every scroll-strategy relocation.
    { eval: `(() => {
      const w = document.querySelector(".metadata-editor .v-table__wrapper");
      if (!w) return;
      w.scrollLeft = Math.max(0, w.scrollLeft - 48);
      w.dispatchEvent(new Event("scroll", { bubbles: true }));
    })(); void 0;`, settle: 650 },
    ...measureSteps("ns-scrolled2", false),
    ...closeSteps("ns"),
    // Re-open by clicking the still-visible part of a now partially clipped
    // trigger (focusin may not fire again because the field is already focused).
    { mouseJS: `(() => {
      const w = document.querySelector(".metadata-editor .v-table__wrapper");
      const field = document.querySelector(".inline-ns-select .v-field");
      if (!w || !field) return null;
      const wr = w.getBoundingClientRect();
      const fr = field.getBoundingClientRect();
      const l = Math.max(fr.left, wr.left);
      const r = Math.min(fr.right, wr.right);
      if (!(r - l > 8)) return null;
      return [r - 12, fr.top + fr.height / 2];
    })()`, settle: 650 },
    ...openSteps("ns-reopen"),
    ...measureSteps("ns-reopen", true),
    ...closeSteps("ns-reopen"),
  ];
}

function metaInlineScenario(name, { vw = 1101, vh = 588, gap = 27, lang = "zh", hand = "right", segments = null, categoryScroll = null, zeroGapMode = null, shots = false } = {}) {
  const zeroGap = Boolean(zeroGapMode);
  const query = segments || zeroGapMode === "foldable700"
    ? ""
    : (zeroGapMode === "duo" ? "?duo=1&duo_hinge=0" : `?duo_hinge=${gap}`);
  const steps = [
    { patchConfig: { REC_PREVIEW_DRAWER_SIDE: hand, DATA_UI_LANG: lang }, patchLang: lang, label: "meta-inline-config" },
    { nav: "/#/tools?tab=metadata_editor", settle: 700 },
    { waitFor: ".metadata-editor .meta-table tbody tr", label: "meta-inline-rows" },
    ...metaInlineMenuSteps("meta-inline", zeroGap ? null : hand, { categoryScroll, zeroGap, shots }),
  ];
  return {
    name, vw, vh, dpr: 2.5, touch: true, query, route: "/#/dashboard", lang, segments,
    rootOverflowCheck: true,
    ...(zeroGapMode === "foldable700" ? { tmpl: 0, expectActive: true } : {}),
    ...(zeroGapMode === "duo" ? { expectActive: true } : {}),
    steps,
  };
}

// ---------------------------------------------------------------------------
// Scenario definitions. `tmpl` / `hand` set the UI-template card and the
// handedness card before the steps; `lang` switches the interface language
// AFTER every reloading nav and is asserted before each measurement;
// `segments` injects window.getWindowSegments (the unequal-width band).
// ---------------------------------------------------------------------------
const SETTINGS_PAGES = ["general", "local-lib", "reader", "data-clean", "search", "api-keys", "other"];

const pagesFor = (name, query, lang, opts = {}) => ({
  name,
  vw: opts.vw || 1101, vh: opts.vh || 588, dpr: 2.5, touch: true,
  query, lang, segments: opts.segments || null,
  steps: [
    ...SETTINGS_PAGES.flatMap((p) => {
    const steps = [
      { nav: `/#/settings/${p}`, settle: 400 },
      {
        measure: {
          textLines: ".settings-body .text-caption, .settings-body .text-body-2, .settings-body .v-messages__message, .settings-body .v-slider__label, .settings-body .v-chip, .settings-body .v-tab, .settings-body .v-label, .settings-body .v-field-label, .settings-body .v-field__input, .settings-body .v-select__selection-text, .settings-body .v-card-title, .settings-body .vo-card-title, .settings-body .vo-card-sub",
          controls: ".settings-body .v-field, .settings-body button, .settings-body .v-slider, .settings-body .v-switch",
          fieldValues: "__values__",
          tabs: ".settings-tabs .v-tab",
          tabsWrapper: ".settings-tabs",
          ...(p === "general" ? { five: ".vo-card-row--five .vo-card" } : {}),
        },
        label: p,
      },
    ];
    if (p === "search") {
      // The search page ships locked: unlock BEFORE measuring the 19 slider
      // tracks, then drive every track at both endpoints and with the keyboard.
      steps.push({ unlockSearch: true, label: "search-unlock" });
      steps.push({ measure: { sliders: "__sliders__" }, label: "search-sliders" });
      steps.push({ sliderSuite: true, label: "search-slider-suite", deep: Boolean(opts.deepSearch) });
    }
    if (opts.shot && p === "general") steps.push({ shot: "general" });
    return steps;
    }),
    ...(opts.fiveHits ? fiveHitSteps(name, true, Boolean(opts.fiveShots)) : []),
  ],
});

// ZING-50 AB round: desktop (>Vuetify mobile breakpoint) with a PERMANENT
// sidebar shifts v-main's content start by `--v-layout-left` while the
// occlusion band stays viewport-coordinate. Scroll only vertically and force
// scrollX back to 0 so a horizontal `scrollIntoView` cannot hide overflow.
const SIDEBAR_SCROLL_TO = (sel, offset = 120) => `(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return;
  const y = Math.max(0, el.getBoundingClientRect().top + window.scrollY - ${offset});
  window.scrollTo({ left: 0, top: y, behavior: "instant" });
})(); void 0;`;
const SIDEBAR_TOGGLE_RAIL = `(() => {
  const btn = [...document.querySelectorAll(".app-sidebar-drawer .v-btn")]
    .find((b) => b.querySelector(".mdi-chevron-left, .mdi-chevron-right"));
  btn?.click();
})(); void 0;`;
// ZING-51: change the hinge calibration override in the SAME window and let the
// existing resize listener re-run the shared probe (0 -> 27 -> 54 -> 0).
const SET_HINGE = (value) => `(() => {
  const u = new URL(location.href);
  u.searchParams.set("duo_hinge", ${JSON.stringify(String(value))});
  history.replaceState(null, "", u.toString());
  window.dispatchEvent(new Event("resize"));
})(); void 0;`;
// ZING-51: hit-check the first and last option card of both five-card rows.
const fiveHitSteps = (label, navGeneral = false, shots = false) => [
  ...(navGeneral ? [{ nav: "/#/settings/general", settle: 400 }] : []),
  { eval: SIDEBAR_SCROLL_TO(".vo-card-row--template"), settle: 250 },
  { measure: { five: ".vo-card-row--template .vo-card" },
    hit: {
      firstTemplate: ".vo-card-row--template .vo-card:first-child",
      lastTemplate: ".vo-card-row--template .vo-card:last-child",
    }, label: `${label}-template` },
  ...(shots ? [{ shot: "five-template-row" }] : []),
  { eval: SIDEBAR_SCROLL_TO(".vo-card-row--five:not(.vo-card-row--template)"), settle: 250 },
  { measure: { five: ".vo-card-row--five:not(.vo-card-row--template) .vo-card" },
    hit: {
      firstDensity: ".vo-card-row--five:not(.vo-card-row--template) .vo-card:first-child",
      lastDensity: ".vo-card-row--five:not(.vo-card-row--template) .vo-card:last-child",
    }, label: `${label}-density` },
  ...(shots ? [{ shot: "five-density-row" }] : []),
];
const SIDEBAR_HOME_SELECT = (text) => `(() => {
  const item = [...document.querySelectorAll(".app-sidebar-drawer .v-list-item")]
    .find((el) => (el.textContent || "").includes(${JSON.stringify(text)}));
  item?.click();
})(); void 0;`;
const sidebarMeasureSteps = (label, layoutLeft, shotTemplate = null, shotDensity = null) => {
  const steps = [
    { measure: {
        tabs: ".settings-tabs .v-tab",
        tabsWrapper: ".settings-tabs",
        fields: ".settings-safe .v-field",
        fieldValues: "__values__",
      }, label: `${label}-chrome`, expectLayoutLeft: layoutLeft },
    { eval: SIDEBAR_SCROLL_TO(".vo-card-row--template"), settle: 250 },
    { measure: { five: ".vo-card-row--template .vo-card" },
      hit: {
        firstTemplate: ".vo-card-row--template .vo-card:first-child",
        lastTemplate: ".vo-card-row--template .vo-card:last-child",
      }, label: `${label}-template`, expectLayoutLeft: layoutLeft },
  ];
  if (shotTemplate) steps.push({ shot: shotTemplate });
  steps.push(
    { eval: SIDEBAR_SCROLL_TO(".vo-card-row--five:not(.vo-card-row--template)"), settle: 250 },
    { measure: { five: ".vo-card-row--five:not(.vo-card-row--template) .vo-card" },
      hit: {
        firstDensity: ".vo-card-row--five:not(.vo-card-row--template) .vo-card:first-child",
        lastDensity: ".vo-card-row--five:not(.vo-card-row--template) .vo-card:last-child",
      }, label: `${label}-density`, expectLayoutLeft: layoutLeft },
  );
  if (shotDensity) steps.push({ shot: shotDensity });
  return steps;
};

const SCENARIOS = [
  {
    // The probe starts at the APP root: the login gate sees the band geometry
    // too (its own layout stays untouched for the next ticket).
    name: "login-probe-1101-27",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/", skipLogin: true, crossingAllowed: true,
    steps: [
      { waitFor: "input[autocomplete=\"username\"]", label: "login-gate" },
      { measure: { loginFields: ".auth-gate-card .v-field, .auth-gate-card button" }, label: "login-probe" },
    ],
  },
  {
    name: "matrix-1101-27",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    // AB round: the four templates verify avoidance with the hinge override
    // alone -- `duo=1` forces the dual pane and would mask the inactive
    // templates' layout.
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "zh",
    combos: [[1, "left"], [2, "left"], [3, "left"], [4, "left"], [1, "right"], [2, "right"], [3, "right"], [4, "right"]],
    steps: [],
  },
  pagesFor("pages-1101-27-zh", "?duo_hinge=27", "zh", { shot: true, deepSearch: true, fiveHits: true, fiveShots: true }),
  pagesFor("pages-1101-27-en", "?duo_hinge=27", "en", { deepSearch: true }),
  pagesFor("pages-1101-54-zh", "?duo_hinge=54", "zh"),
  pagesFor("pages-1101-54-en", "?duo_hinge=54", "en"),
  pagesFor("pages-900-27-zh", "?duo_hinge=27", "zh", { vw: 900, vh: 588, fiveHits: true }),
  pagesFor("pages-900-27-en", "?duo_hinge=27", "en", { vw: 900, vh: 588 }),
  pagesFor("pages-asym-zh", "", "zh", { segments: [{ left: 0, right: 450, width: 450 }, { left: 477, right: 1101, width: 624 }], shot: true, deepSearch: true, fiveHits: true, fiveShots: true }),
  pagesFor("pages-asym-en", "", "en", { segments: [{ left: 0, right: 450, width: 450 }, { left: 477, right: 1101, width: 624 }] }),
  pagesFor("pages-900-54-zh", "?duo_hinge=54", "zh", { vw: 900, vh: 588, fiveHits: true }),
  pagesFor("pages-normal-tablet-1101-zh", "", "zh"),
  {
    // AB round: desktop above Vuetify's mobile breakpoint with a permanent
    // sidebar (expanded 280 / rail 56 / closed 0 / restore expanded) and
    // inactive dual pane. The band is [619,646] in the 1265px content
    // viewport; the page must never overflow horizontally and nothing may
    // cross the band when the sidebar shifts v-main's content start.
    name: "pages-desktop-wide-1280-27-sidebar",
    vw: 1280, vh: 800, dpr: 1, touch: false,
    query: "?duo_hinge=27", route: "/#/settings/general", lang: "zh", tmpl: 3,
    expectActive: false, rootOverflowCheck: true,
    steps: [
      ...sidebarMeasureSteps("expanded", 280, "wide1280-expanded-template", "wide1280-expanded-density"),
      { eval: SIDEBAR_TOGGLE_RAIL, settle: 500 },
      ...sidebarMeasureSteps("rail", 56, "wide1280-rail-template"),
      { eval: SIDEBAR_TOGGLE_RAIL, settle: 500 },
      ...sidebarMeasureSteps("expanded-restored", 280),
      { click: ".v-app-bar-nav-icon", settle: 500 },
      ...sidebarMeasureSteps("closed", 0, "wide1280-closed-template"),
      { click: ".v-app-bar-nav-icon", settle: 500 },
      ...sidebarMeasureSteps("reopened", 280),
    ],
  },
  {
    // AB round: 2076x2152 with 27px band reproduces the same 256/32/0px
    // overflow; verify expanded/rail/closed and restore.
    name: "pages-desktop-wide-2076-27-sidebar",
    vw: 2076, vh: 2152, dpr: 1, touch: false,
    query: "?duo_hinge=27", route: "/#/settings/general", lang: "zh", tmpl: 3,
    expectActive: false, rootOverflowCheck: true,
    steps: [
      ...sidebarMeasureSteps("expanded", 280, "wide2076-expanded-template", "wide2076-expanded-density"),
      { eval: SIDEBAR_TOGGLE_RAIL, settle: 500 },
      ...sidebarMeasureSteps("rail", 56, "wide2076-rail-template"),
      { eval: SIDEBAR_TOGGLE_RAIL, settle: 500 },
      { click: ".v-app-bar-nav-icon", settle: 500 },
      ...sidebarMeasureSteps("closed", 0, "wide2076-closed-template"),
      { click: ".v-app-bar-nav-icon", settle: 500 },
      ...sidebarMeasureSteps("reopened", 280),
    ],
  },
  {
    // AB round: injected measured segments for the tablet template reproduce
    // the same non-zero band + permanent-sidebar offset (1280x800, client
    // viewport 1265) without relying on the hinge override.
    name: "pages-desktop-wide-segments-27-sidebar",
    vw: 1280, vh: 800, dpr: 1, touch: false,
    route: "/#/settings/general", lang: "zh", tmpl: 2,
    segments: [{ left: 0, right: 619, width: 619 }, { left: 646, right: 1265, width: 619 }],
    expectActive: false, rootOverflowCheck: true,
    steps: [
      ...sidebarMeasureSteps("expanded", 280, "wide-segments-expanded-template"),
      { eval: SIDEBAR_TOGGLE_RAIL, settle: 500 },
      ...sidebarMeasureSteps("rail", 56),
      { click: ".v-app-bar-nav-icon", settle: 500 },
      ...sidebarMeasureSteps("closed", 0, "wide-segments-closed-template"),
    ],
  },
  {
    name: "settings-1101-27",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/settings/general", lang: "zh", tmpl: 2, hand: "left",
    steps: [
      { measure: { tabs: ".settings-tabs .v-tab", tabsWrapper: ".settings-tabs", five: ".vo-card-row--five .vo-card", palette: ".palette-card", controls: ".settings-body .v-field, .settings-body button, .settings-body .v-slider" }, label: "general" },
      ...fiveHitSteps("settings-1101-27", false, true),
    ],
  },
  // ZING-51: long-press card picker geometry stays on the pressed card's panel
  // at the non-zero hinge (pressed left card opens on left screen, pressed right
  // card on right screen; the picker row still covers the same four cards).
  {
    name: "dashboard-longpress-hinge",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo=1&duo_hinge=27", route: "/#/dashboard", lang: "zh", mockFeed: 16,
    expectActive: true, rootOverflowCheck: true,
    steps: [
      { waitFor: ".feed-grid-cell", label: "feed" },
      { touchHold: ".feed-grid-cell:nth-child(2) .home-card", holdMs: 635 },
      { waitFor: ".longpress-picker-host", label: "longpress-picker-left" },
      { measure: { lpCard: ".longpress-picker-card", lpItems: ".longpress-picker-item" },
        hitAll: { lpItemsHit: ".longpress-picker-item" }, label: "longpress-picker-left", side: "left" },
      { shot: "longpress-picker-left" },
      { touchCancel: true, settle: 200 },
      { click: ".longpress-picker-backdrop", settle: 550 },
      { assertEval: `!document.querySelector(".longpress-picker-host")`, label: "longpress-left-closed" },
      { touchHold: ".feed-grid-cell:nth-child(4) .home-card", holdMs: 635 },
      { waitFor: ".longpress-picker-host", label: "longpress-picker-right" },
      { measure: { lpCard: ".longpress-picker-card", lpItems: ".longpress-picker-item" },
        hitAll: { lpItemsHit: ".longpress-picker-item" }, label: "longpress-picker-right", side: "right" },
      { touchCancel: true, settle: 200 },
      { click: ".longpress-picker-backdrop", settle: 550 },
      { assertEval: `!document.querySelector(".longpress-picker-host")`, label: "longpress-right-closed" },
      { measure: { feedGrid: "__feedGrid__" }, label: "after-longpress" },
    ],
  },
  // ZING-51: gallery grid centre spacing in ONE window across dynamic hinge
  // changes 0 -> 27 -> 54 -> 0, a density switch (compact gap 8), and the
  // preview-open/close ordinary gap. Deterministic mock fixtures sized for
  // multiple full rows; PUT config intercepted, GET only.
  {
    name: "dashboard-feed-hinge-dynamic",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo=1&duo_hinge=0", route: "/#/dashboard", lang: "zh", mockFeed: 16,
    expectActive: true, dynamicHinge: true, rootOverflowCheck: true,
    steps: [
      { waitFor: ".feed-grid-cell", label: "feed" },
      { measure: { feedGrid: "__feedGrid__" }, label: "hinge-0" },
      { shot: "feed-h0" },
      { eval: SET_HINGE(27), settle: 550 },
      { measure: { feedGrid: "__feedGrid__" }, label: "hinge-27" },
      { shot: "feed-h27" },
      { eval: SET_HINGE(54), settle: 550 },
      { measure: { feedGrid: "__feedGrid__" }, label: "hinge-54" },
      { shot: "feed-h54" },
      { eval: SET_HINGE(0), settle: 550 },
      { measure: { feedGrid: "__feedGrid__" }, label: "hinge-0-return" },
      { eval: SET_HINGE(27), settle: 550 },
      { mouse: ".home-card", settle: 950 },
      { waitFor: ".mobile-preview-fullscreen", label: "preview-open-default" },
      { waitFor: ".feed-grid.duo-feed-left", label: "preview-grid-single-panel-default" },
      { measure: { feedGrid: "__feedGrid__" }, label: "preview-h27-default" },
      { shot: "feed-preview-h27-default" },
      { click: ".mobile-preview-toolbar .v-btn", settle: 1100 },
      { assertEval: `!document.querySelector(".mobile-preview-fullscreen")`, label: "preview-default-closed" },
      { click: ".home-display-btn", settle: 700 },
      { click: ".vo-card-row--pocket .vo-card:nth-child(4)", settle: 700 },
      { click: ".home-display-btn", settle: 600 },
      { checkOverlays: 0, label: "display-closed" },
      { measure: { feedGrid: "__feedGrid__" }, label: "hinge-27-compact" },
      { shot: "feed-h27-compact" },
      { mouse: ".home-card", settle: 950 },
      { waitFor: ".mobile-preview-fullscreen", label: "preview-open" },
      { waitFor: ".feed-grid.duo-feed-left", label: "preview-grid-single-panel" },
      { measure: { feedGrid: "__feedGrid__" }, label: "preview-h27-compact" },
      { shot: "feed-preview-h27-compact" },
      { click: ".mobile-preview-toolbar .v-btn", settle: 1100 },
      { assertEval: `!document.querySelector(".mobile-preview-fullscreen")`, label: "preview-closed" },
      { eval: SET_HINGE(0), settle: 550 },
      { measure: { feedGrid: "__feedGrid__" }, label: "closed-h0" },
    ],
  },
  // ZING-51 AB: the virtual-grid one-card-per-panel positive case (explicit
  // columns=2 folds to 1 card per panel: tracks 507 / 39 / 507 at hinge 27;
  // the ordinary baseline is the resolved gap 12, never the centre gap). Two
  // cards per row against the active virtual branch, then hinge 54 and 0 stay
  // exact without any extra centre gutter.
  {
    name: "dashboard-feed-one-per-panel",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo=1&duo_hinge=27", route: "/#/dashboard", lang: "zh", mockFeed: 16,
    expectActive: true, dynamicHinge: true, rootOverflowCheck: true,
    steps: [
      { waitFor: ".feed-grid-cell", label: "feed" },
      { assertEval: `!!document.querySelector(".feed-virtual-window") && !!document.querySelector(".feed-grid .feed-grid-cell")`, label: "virtual-branch-active" },
      { click: ".home-display-btn", settle: 700 },
      { click: ".vo-card-row--pocket .vo-card:nth-child(5)", settle: 650 },
      { click: ".feed-display-seg-row-six .feed-display-seg:nth-child(3)", settle: 650 },
      { click: ".home-display-btn", settle: 500 },
      { checkOverlays: 0, label: "display-closed" },
      { waitFor: ".feed-grid-cell", label: "one-per-panel-feed" },
      { measure: { feedGrid: "__feedGrid__" }, feedRowCards: 2, label: "one-per-panel-h27" },
      { shot: "one-per-panel-h27" },
      { eval: SET_HINGE(54), settle: 550 },
      { measure: { feedGrid: "__feedGrid__" }, feedRowCards: 2, label: "one-per-panel-h54" },
      { eval: SET_HINGE(0), settle: 550 },
      { measure: { feedGrid: "__feedGrid__" }, feedRowCards: 2, label: "one-per-panel-h0" },
      { assertEval: `!!document.querySelector(".feed-virtual-window") && !!document.querySelector(".feed-grid .feed-grid-cell")`, label: "virtual-branch-still-active" },
    ],
  },
  // ZING-51: the paged feed branch uses the same inline grid geometry and has
  // no hinge residue across 27 -> 0 -> 54 (non-virtual window).
  {
    name: "dashboard-feed-paged-hinge",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo=1&duo_hinge=27", route: "/#/dashboard", lang: "zh", mockFeed: 16,
    expectActive: true, dynamicHinge: true, rootOverflowCheck: true,
    steps: [
      { patchConfig: { LOCAL_LIB_FEED_MODE: "paged" }, settle: 900 },
      { nav: "/#/dashboard", settle: 800 },
      { waitFor: ".feed-grid-cell", label: "paged-feed" },
      { assertEval: `!document.querySelector(".feed-virtual-window")`, label: "paged-branch" },
      { measure: { feedGrid: "__feedGrid__" }, label: "paged-h27" },
      { shot: "paged-h27" },
      { eval: SET_HINGE(0), settle: 550 },
      { measure: { feedGrid: "__feedGrid__" }, label: "paged-h0" },
      { eval: SET_HINGE(54), settle: 550 },
      { measure: { feedGrid: "__feedGrid__" }, label: "paged-h54" },
    ],
  },
  // ZING-51: local favourite / history scopes reuse the same gallery grid --
  // both keep every option card on track with the centre gap = gap + hinge.
  {
    name: "dashboard-scope-feed-hinge",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo=1&duo_hinge=27", route: "/#/dashboard", lang: "zh", mockFeed: 16,
    expectActive: true, rootOverflowCheck: true,
    steps: [
      { waitFor: ".feed-grid-cell", label: "feed" },
      { click: ".v-app-bar-nav-icon", settle: 500 },
      { eval: SIDEBAR_HOME_SELECT("收藏"), settle: 950 },
      { waitFor: ".feed-grid-cell", label: "favorite-feed" },
      { assertEval: `[...document.querySelectorAll(".feed-grid-cell")].some((el) => (el.textContent || "").includes("Mock Favorite Gallery"))`, label: "favorite-tab" },
      { measure: { feedGrid: "__feedGrid__" }, label: "favorite-h27" },
      { click: ".v-app-bar-nav-icon", settle: 500 },
      { eval: SIDEBAR_HOME_SELECT("历史"), settle: 950 },
      { waitFor: ".feed-grid-cell", label: "history-feed" },
      { assertEval: `[...document.querySelectorAll(".feed-grid-cell")].some((el) => (el.textContent || "").includes("Mock History Gallery"))`, label: "history-tab" },
      { measure: { feedGrid: "__feedGrid__" }, label: "history-h27" },
    ],
  },
  // ZING-51: unequal measured panels (450 / 624, 27 band) keep each panel's
  // card tracks and the centre gap = ordinary + measured band.
  {
    name: "dashboard-feed-asym-hinge",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo=1", route: "/#/dashboard", lang: "zh", mockFeed: 16,
    segments: [{ left: 0, right: 450, width: 450 }, { left: 477, right: 1101, width: 624 }],
    expectActive: true, rootOverflowCheck: true,
    steps: [
      { waitFor: ".feed-grid-cell", label: "feed" },
      { measure: { feedGrid: "__feedGrid__" }, label: "asym-h27" },
      { eval: SET_HINGE(0), settle: 550 },
      { measure: { feedGrid: "__feedGrid__" }, label: "asym-measured-wins" },
    ],
  },
  {
    name: "dashboard-900-27",
    vw: 900, vh: 588, dpr: 2.5, touch: true,
    query: "?duo=1&duo_hinge=27", route: "/#/dashboard", lang: "zh",
    steps: [
      // Explicit left handedness so this scenario is deterministic on a clean
      // config baseline (the fab filter/sort sheets below assert side left).
      { patchConfig: { REC_PREVIEW_DRAWER_SIDE: "left" }, label: "hand-left" },
      { measure: { mobileBtns: ".mobile-action-row .v-btn, .home-search-row .home-sort-btn, .home-search-row .home-filter-btn", toolbar: ".home-toolbar-row" }, hit: { sort: ".home-sort-btn", filter: ".home-filter-btn" }, label: "header" },
      { shot: "header" },
      { click: ".home-display-btn", settle: 800 },
      // The trigger lives on the right toolbar: the menu follows the trigger's
      // screen rather than the hand preference.
      { measure: { displayMenu: ".feed-display-menu" }, label: "display-menu", side: "right" },
      { shot: "display-menu" },
      { click: ".home-display-btn", settle: 700 },
      { checkOverlays: 0, label: "display-closed" },
      // The floating entry only mounts once the feed scrolls (quick actions);
      // scroll, then open the filter through the fab and check the side.
      { waitFor: ".home-card", label: "dashboard-cards" },
      { injectSnackbar: true, label: "notice-injected" },
      { eval: `document.body.click(); window.scrollTo(0, 480); void 0;`, settle: 800 },
      { measure: { fab: ".quick-fab-wrap button" }, hit: { fabFilter: ".quick-fab-wrap button:nth-child(2)" }, label: "fab-hittable-under-notice" },
      { shot: "fab-under-notice" },
      { mouse: ".quick-fab-wrap button:nth-child(2)", settle: 800 },
      { checkOverlays: 1, label: "filter-and-notice-coexist" },
      { checkSnackbar: true, label: "notice-during-filter" },
      { measure: { filterContent: ".home-filter-content" }, label: "filter-fab", side: "left" },
      { shot: "filter-fab" },
      { closeSheet: true },
      { checkOverlays: 0, label: "fab-closed-notice-remains" },
      { checkSnackbar: true, label: "notice-after-filter" },
    ],
  },
  {
    name: "dashboard-959-27",
    vw: 959, vh: 588, dpr: 2, touch: true,
    query: "?duo=1&duo_hinge=27", route: "/#/dashboard", lang: "zh",
    steps: [
      { measure: { mobileBtns: ".mobile-action-row .v-btn, .home-search-row .home-sort-btn, .home-search-row .home-filter-btn" }, label: "header" },
    ],
  },
  {
    name: "dashboard-960-27",
    vw: 960, vh: 588, dpr: 2, touch: true,
    query: "?duo=1&duo_hinge=27", route: "/#/dashboard", lang: "zh",
    steps: [
      { measure: { mobileBtns: ".mobile-action-row .v-btn, .home-search-row .home-sort-btn, .home-search-row .home-filter-btn" }, label: "header" },
    ],
  },
  {
    name: "zero-gap-1101",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo=1&duo_hinge=0", route: "/#/settings/general", lang: "zh",
    expectActive: true,
    steps: [
      { measure: { five: ".vo-card-row--five .vo-card", palette: ".palette-card" }, label: "settings" },
      { eval: `document.querySelector(".vo-card-row--five")?.scrollIntoView({ block: "center" }); void 0;`, settle: 500 },
      { shot: "settings" },
    ],
  },
  {
    name: "zero-gap-700",
    vw: 700, vh: 588, dpr: 2.5, touch: true,
    // Real zero-gap foldable auto geometry at 700px (not a forced Duo window,
    // which has its own 900px minimum).
    query: "", route: "/#/settings/general", lang: "zh", tmpl: 0, expectActive: true,
    steps: [
      { measure: { five: ".vo-card-row--five .vo-card" }, label: "settings" },
      { eval: `document.querySelector(".vo-card-row--five")?.scrollIntoView({ block: "center" }); void 0;`, settle: 500 },
      { shot: "settings" },
    ],
  },
  {
    name: "foldable-2076",
    vw: 2076, vh: 2152, dpr: 1, touch: true,
    query: "", route: "/#/settings/general", lang: "zh", tmpl: 0, expectActive: true,
    steps: [
      { measure: { five: ".vo-card-row--five .vo-card" }, label: "settings" },
      { eval: `document.querySelector(".vo-card-row--five")?.scrollIntoView({ block: "center" }); void 0;`, settle: 500 },
      { shot: "settings" },
    ],
  },
  {
    name: "tablet-occluded-1101",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/settings/general", lang: "zh", tmpl: 2, hand: "left",
    steps: [
      { measure: { tabs: ".settings-tabs .v-tab", tabsWrapper: ".settings-tabs", five: ".vo-card-row--five .vo-card" }, label: "settings" },
      { eval: `document.querySelector(".vo-card-row--five")?.scrollIntoView({ block: "center" }); void 0;`, settle: 500 },
      { shot: "settings" },
      // The filter sheet lives on the dashboard; the occluded-with-the-layout-
      // OFF case still has to park it on the hand's screen.
      { nav: "/#/dashboard" },
      { click: ".home-filter-btn", settle: 800 },
      { measure: { filterContent: ".home-filter-content" }, label: "filter", side: "left" },
      { shot: "filter" },
    ],
  },
  {
    name: "tag-explore-1101-27",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo=1&duo_hinge=27", route: "/#/dashboard", lang: "zh", tmpl: 2, hand: "left",
    steps: [
      { waitFor: ".home-card", label: "dashboard-cards" },
      { mouse: ".home-card" },
      { waitFor: ".mobile-preview-fullscreen .hover-tag" },
      { mouse: ".mobile-preview-fullscreen .hover-tag" },
      { waitFor: ".tag-explore-shell" },
      { measure: { drawer: ".tag-explore-shell" }, label: "drawer", side: "left" },
      { shot: "drawer" },
      { mouse: ".tag-explore-shell .mdi-filter-variant" },
      { waitFor: ".tag-explore-filter-content" },
      { measure: { secondary: ".tag-explore-filter-content" }, label: "secondary", side: "left" },
      { shot: "secondary" },
    ],
  },
  {
    name: "phone-390",
    vw: 390, vh: 844, dpr: 2.5, touch: true,
    query: "", route: "/#/settings/general", lang: "zh",
    steps: [
      { measure: { five: ".vo-card-row--five .vo-card" }, label: "settings" },
      { shot: "settings" },
      { nav: "/#/dashboard" },
      { measure: { cards: ".feed-grid-cell" }, label: "dashboard" },
      { shot: "dashboard" },
    ],
  },
  {
    name: "desktop-1440",
    vw: 1440, vh: 900, dpr: 1, touch: false,
    query: "", route: "/#/settings/general", lang: "zh",
    steps: [
      { measure: { tabs: ".settings-tabs .v-tab", five: ".vo-card-row--five .vo-card" }, label: "settings" },
      { shot: "settings" },
    ],
  },
  {
    name: "settings-1101-27-en",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/settings/general", lang: "en", tmpl: 2, hand: "left",
    steps: [
      { measure: { tabs: ".settings-tabs .v-tab", tabsWrapper: ".settings-tabs", five: ".vo-card-row--five .vo-card", palette: ".palette-card" }, label: "settings-en" },
      { shot: "settings-en" },
      { nav: "/#/settings/search" },
      { waitFor: ".settings-body .v-slider", label: "search-en-sliders" },
      { unlockSearch: true, label: "search-en-unlock" },
      { measure: { sliderLabels: ".settings-body .v-slider__label", sliders: "__sliders__" }, label: "search-en" },
      { shot: "search-en" },
    ],
  },
  {
    // The floating quick-action entry opens the SAME overlays as the top
    // toolbar: left and right hand each park the whole group on their screen.
    name: "dashboard-fab-left",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "zh", tmpl: 2, hand: "left",
    steps: [
      { waitFor: ".home-card", label: "dashboard-cards" },
      { injectSnackbar: true, label: "notice-injected" },
      { checkOverlays: 0, label: "notice-is-not-a-real-overlay" },
      { checkSnackbar: true, label: "notice-present" },
      { eval: `document.body.click(); window.scrollTo(0, 480); void 0;`, settle: 900 },
      { measure: { fab: ".quick-fab-wrap button" }, hit: { fabFilter: ".quick-fab-wrap button:nth-child(2)", fabSort: ".quick-fab-wrap button:nth-child(3)" }, label: "fab-hittable-under-notice" },
      { shot: "fab-under-notice" },
      { mouse: ".quick-fab-wrap button:nth-child(2)", settle: 800 },
      { checkOverlays: 1, label: "filter-and-notice-coexist" },
      { checkSnackbar: true, label: "notice-during-filter" },
      { measure: {
          filterContent: ".home-filter-content",
          filterKids: ".home-filter-content .v-field, .home-filter-content .v-btn, .home-filter-content .v-slider, .home-filter-content .v-chip, .home-filter-content .text-body-2, .home-filter-content .text-caption",
        }, label: "fab-filter", side: "left" },
      { shot: "fab-filter" },
      { closeSheet: true },
      { checkOverlays: 0, label: "filter-closed-notice-remains" },
      { checkSnackbar: true, label: "notice-after-filter" },
      { mouse: ".quick-fab-wrap button:nth-child(3)", settle: 800 },
      { checkOverlays: 1, label: "sort-and-notice-coexist" },
      { checkSnackbar: true, label: "notice-during-sort" },
      { measure: {
          sortContent: ".home-sort-content",
          sortKids: ".home-sort-content .v-radio, .home-sort-content .v-switch, .home-sort-content .v-btn",
        }, label: "fab-sort", side: "left" },
      { shot: "fab-sort" },
      { closeSheet: true },
      { checkOverlays: 0, label: "sort-closed-notice-remains" },
      { checkSnackbar: true, label: "notice-after-sort" },
      { prefCheck: "left", label: "fab-pref" },
    ],
  },
  {
    name: "dashboard-fab-right",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "zh", tmpl: 2, hand: "right",
    steps: [
      { waitFor: ".home-card", label: "dashboard-cards" },
      { injectSnackbar: true, label: "notice-injected" },
      { checkOverlays: 0, label: "notice-is-not-a-real-overlay" },
      { checkSnackbar: true, label: "notice-present" },
      { eval: `document.body.click(); window.scrollTo(0, 480); void 0;`, settle: 900 },
      { measure: { fab: ".quick-fab-wrap button" }, hit: { fabFilter: ".quick-fab-wrap button:nth-child(2)", fabSort: ".quick-fab-wrap button:nth-child(3)" }, label: "fab-hittable-under-notice" },
      { shot: "fab-under-notice" },
      { mouse: ".quick-fab-wrap button:nth-child(2)", settle: 800 },
      { checkOverlays: 1, label: "filter-and-notice-coexist" },
      { checkSnackbar: true, label: "notice-during-filter" },
      { measure: {
          filterContent: ".home-filter-content",
          filterKids: ".home-filter-content .v-field, .home-filter-content .v-btn, .home-filter-content .v-slider, .home-filter-content .v-chip, .home-filter-content .text-body-2, .home-filter-content .text-caption",
        }, label: "fab-filter", side: "right" },
      { shot: "fab-filter" },
      { closeSheet: true },
      { checkOverlays: 0, label: "filter-closed-notice-remains" },
      { checkSnackbar: true, label: "notice-after-filter" },
      { mouse: ".quick-fab-wrap button:nth-child(3)", settle: 800 },
      { checkOverlays: 1, label: "sort-and-notice-coexist" },
      { checkSnackbar: true, label: "notice-during-sort" },
      { measure: {
          sortContent: ".home-sort-content",
          sortKids: ".home-sort-content .v-radio, .home-sort-content .v-switch, .home-sort-content .v-btn",
        }, label: "fab-sort", side: "right" },
      { shot: "fab-sort" },
      { closeSheet: true },
      { checkOverlays: 0, label: "sort-closed-notice-remains" },
      { checkSnackbar: true, label: "notice-after-sort" },
      { prefCheck: "right", label: "fab-pref" },
    ],
  },
  {
    // ZING-50 review suggestion: quick search and image search dialogs also
    // follow the raw handedness side under an occluding band.
    name: "dashboard-dialogs-1101-27",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "zh", tmpl: 2, hand: "right",
    steps: [
      { waitFor: ".home-card", label: "dashboard-cards" },
      { eval: `document.body.click(); window.scrollTo(0, 480); void 0;`, settle: 900 },
      { click: ".quick-fab-wrap button:nth-child(1)", settle: 800 },
      { waitFor: ".home-quick-search-content", label: "quick-search-open", tries: 20 },
      { measure: {
          quickSearchContent: ".home-quick-search-content",
          quickKids: ".home-quick-search-content .v-field, .home-quick-search-content .v-btn",
        }, label: "quick-search", side: "right" },
      { shot: "quick-search" },
      { closeSheet: true },
      { click: ".home-search-input .mdi-camera-outline", settle: 800 },
      { waitFor: ".home-image-search-content", label: "image-search-open", tries: 20 },
      { measure: {
          imageSearchContent: ".home-image-search-content",
          imageKids: ".home-image-search-content .v-field, .home-image-search-content .v-btn, .home-image-search-content .text-caption, .home-image-search-content .text-body-2",
        }, label: "image-search", side: "right" },
      { shot: "image-search" },
      { closeSheet: true },
      { checkOverlays: 0, label: "dialogs-closed" },
    ],
  },
  {
    // Fold -> unfold must clear and restore the band without rewriting the
    // preference: the five-card row returns to one continuous line and the
    // occluded settings/3+2 grid respectively.
    name: "refresh-fold-1101",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/settings/general", lang: "zh", fakePosture: true,
    steps: [
      { measure: {
          five: ".vo-card-row--five .vo-card",
          textLines: ".settings-body .text-body-2, .settings-body .v-messages__message",
        }, label: "continuous" },
      { posture: "folded", settle: 500 },
      { measure: {
          five: ".vo-card-row--five .vo-card",
          textLines: ".settings-body .text-body-2, .settings-body .v-messages__message",
        }, label: "folded" },
      { posture: "continuous", settle: 500 },
      { measure: {
          five: ".vo-card-row--five .vo-card",
          textLines: ".settings-body .text-body-2, .settings-body .v-messages__message",
        }, label: "unfolded" },
    ],
  },
  {
    // An in-place viewport resize must re-resolve the split immediately (same
    // seam variables and containers, no reload).
    name: "refresh-resize-1101",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/settings/general", lang: "zh",
    steps: [
      { measure: { five: ".vo-card-row--five .vo-card" }, label: "at-1101" },
      { resize: { vw: 900, vh: 588, dpr: 2, touch: true }, settle: 500 },
      { measure: { five: ".vo-card-row--five .vo-card", controls: ".settings-body .v-field, .settings-body button" }, label: "at-900" },
      { shot: "resized-900" },
      { resize: { vw: 1101, vh: 588, dpr: 2.5, touch: true }, settle: 500 },
      { measure: { five: ".vo-card-row--five .vo-card" }, label: "back-1101" },
    ],
  },
  {
    // A classic desktop scrollbar appearing shrinks clientWidth without a
    // window.resize: the ResizeObserver must re-run the probe and move the band.
    name: "refresh-scrollbar-1101",
    vw: 1101, vh: 900, dpr: 1, touch: false,
    query: "?duo_hinge=27", route: "/#/settings/other", lang: "zh",
    steps: [
      { eval: `document.documentElement.style.overflowY = "hidden"; void 0;`, settle: 500 },
      { measure: {
          textLines: ".settings-body .text-caption, .settings-body .v-messages__message",
          controls: ".settings-body .v-field, .settings-body button, .settings-body .v-switch",
        }, label: "no-scrollbar" },
      { eval: `document.documentElement.style.overflowY = "scroll"; document.documentElement.style.minHeight = "2000px"; void 0;`, settle: 600 },
      { measure: {
          textLines: ".settings-body .text-caption, .settings-body .v-messages__message",
          controls: ".settings-body .v-field, .settings-body button, .settings-body .v-switch",
        }, label: "with-scrollbar", expectVwChange: true },
    ],
  },
  // -------------------------------------------------------------------------
  // ZING-49: reader runtime + wheel tuning, toolbox, XP map and global chrome.
  // -------------------------------------------------------------------------
  readerWheelCase("reader-wheel-1101-27", { shot: true }),
  readerWheelCase("reader-wheel-900-27-left", { vw: 900, hand: "left" }),
  readerWheelCase("reader-wheel-1101-54-en", { gap: 54, lang: "en" }),
  readerWheelCase("reader-wheel-1101-27-left", { hand: "left", shot: true }),
  readerWheelCase("reader-wheel-asym-left", {
    hand: "left",
    segments: [{ left: 0, right: 450, width: 450 }, { left: 477, right: 1101, width: 624 }],
  }),
  readerWheelCase("reader-wheel-asym-right", {
    hand: "right",
    segments: [{ left: 0, right: 450, width: 450 }, { left: 477, right: 1101, width: 624 }],
  }),
  {
    name: "reader-real-1101-27",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "zh", hideAppChrome: true, mockSearch: true,
    steps: [
      { patchConfig: {
          REC_PREVIEW_DRAWER_SIDE: "right", READER_MODE: "paged",
          READER_SPREAD_MODE: "double", READER_WHEEL_POSITION: "bottom",
          DATA_UI_LANG: "zh",
        }, label: "reader-config" },
      { eval: `(async () => {
        const r = await fetch("/api/home/local?limit=3");
        const d = await r.json();
        const a = (d.items || [])[0]?.arcid;
        if (a) location.hash = "#/reader/" + a;
        return !!a;
      })()`, settle: 1600 },
      { waitFor: ".paged-spread.double .reader-image", label: "reader-double" },
      { measure: { leftDoublePage: ".paged-spread.double > .reader-image:first-child" }, label: "double-left", side: "left" },
      { measure: { rightDoublePage: ".paged-spread.double > .reader-image:nth-child(2)" }, label: "double-right", side: "right" },
      { eval: `document.querySelector(".reader-stage")?.click(); void 0;`, settle: 700 },
      { waitFor: ".wheel-shell", label: "reader-wheel" },
      { eval: `window.__z49Progress = document.querySelector(".wheel-progress-text")?.textContent || ""; void 0;`, settle: 100 },
      { measure: {
          topbar: ".reader-topbar",
          title: ".reader-title-wrap",
          wheel: ".wheel-shell",
          wheelClip: ".wheel-track-clip",
          wheelCurrent: ".wheel-item.current",
          wheelProgress: ".wheel-progress-text",
          wheelSlider: ".wheel-slider-bottom",
          wheelTrack: ".wheel-slider-bottom .v-slider-track",
          wheelThumb: ".wheel-slider-bottom .v-slider-thumb",
        }, hit: {
          wheelCurrentHit: ".wheel-item.current",
          wheelThumbHit: ".wheel-slider-bottom .v-slider-thumb",
        }, label: "reader-controls", side: "right" },
      { eval: `document.querySelector(".reader-topbar .v-btn:last-child")?.click(); void 0;`, settle: 700 },
      { waitFor: ".reader-quick-settings", label: "reader-quick-settings" },
      { measure: {
          qsPanel: ".reader-quick-settings",
          qsLabels: ".reader-quick-settings .qs-label",
          qsFields: ".reader-quick-settings .v-field",
        }, label: "reader-quick-settings", side: "right" },
      { eval: `document.querySelector(".reader-topbar .v-btn:last-child")?.click(); void 0;`, settle: 700 },
      // Long-press search sheet + mocked result preview dialog.
      { eval: `(() => {
        const st = document.querySelector(".reader-stage");
        st?.dispatchEvent(new PointerEvent("pointerdown", {
          bubbles: true, pointerId: 11, pointerType: "touch", clientX: 250, clientY: 250,
        }));
      })(); void 0;`, settle: 900 },
      { waitFor: ".longpress-overlay", label: "longpress" },
      { measure: {
          lpSheet: ".search-sheet",
          lpReturn: ".return-zone",
          lpField: ".search-sheet .v-field",
          lpButtons: ".search-sheet .v-btn",
        }, hit: {
          lpReturnHit: ".return-zone",
          lpCloseHit: ".search-sheet .v-btn:first-child",
        }, label: "longpress", side: "right" },
      { waitFor: ".search-sheet .result-card", label: "search-results" },
      { eval: `document.querySelector(".search-sheet .result-card")?.click(); void 0;`, settle: 900 },
      { waitFor: ".preview-card", label: "result-preview" },
      { measure: {
          previewModal: ".v-overlay__content.occ-modal--right",
          previewCard: ".occ-modal--right .preview-card",
          previewActions: ".occ-modal--right .preview-actions-row",
          previewButtons: ".occ-modal--right .preview-card .v-btn",
        }, label: "preview", side: "right" },
      { eval: `(async () => {
        document.querySelector(".occ-modal--right .v-card > .d-flex.justify-end .v-btn")?.click();
        for (let i = 0; i < 20; i += 1) {
          if (!document.querySelector(".occ-modal--right")) break;
          await new Promise((r) => setTimeout(r, 100));
        }
      })()`, settle: 200 },
      { eval: `(async () => {
        document.querySelector(".return-zone")?.click();
        for (let i = 0; i < 25; i += 1) {
          if (!document.querySelector(".longpress-overlay")) break;
          await new Promise((r) => setTimeout(r, 100));
        }
      })()`, settle: 200 },
      { assertEval: `!document.querySelector(".longpress-overlay")`, label: "longpress-closed" },
      { assertEval: `(document.querySelector(".wheel-progress-text")?.textContent || "") === window.__z49Progress`, label: "progress-preserved" },
      { checkOverlays: 0, label: "reader-overlays-closed" },
      // Loading-error retry card.
      { eval: `document.querySelector(".paged-spread .reader-image")?.dispatchEvent(new Event("error")); void 0;`, settle: 500 },
      { waitFor: ".reader-load-card", label: "load-error" },
      { measure: {
          loadCard: ".reader-load-card",
          loadBtn: ".reader-load-card .v-btn",
          loadText: ".reader-load-title, .reader-load-hint, .reader-load-percent",
        }, hit: { loadRetryHit: ".reader-load-card .v-btn" }, label: "load-error", side: "right" },
      // End-of-gallery screen: tap through every page until the end panel shows.
      { eval: `document.querySelector(".reader-stage")?.click(); void 0;`, settle: 500 },
      { eval: `document.querySelector(".reader-stage")?.click(); void 0;`, settle: 500 },
      { eval: `(async () => {
        for (let i = 0; i < 20; i += 1) {
          if (document.querySelector(".reader-end-hint")) break;
          document.querySelector(".tap-zone.right")?.click();
          await new Promise((r) => setTimeout(r, 260));
        }
      })()`, settle: 500 },
      { waitFor: ".reader-end-inline, .reader-end-hint", label: "reader-end" },
      { eval: `document.querySelector(".reader-end-hint")?.scrollIntoView({ block: "center" }); void 0;`, settle: 350 },
      { measure: {
          endHint: ".reader-end-hint",
          endBtn: ".reader-end-hint .v-btn",
          endRecs: ".reader-end-recs",
          endRail: ".reader-end-recs-rail",
          endTitle: ".reader-end-title",
        }, hit: {
          endBackHit: ".reader-end-hint .v-btn",
          endRecFirstHit: ".reader-end-rec-card",
        }, label: "reader-end", side: "right" },
      { shot: "reader-end" },
    ],
  },
  {
    name: "reader-real-qs-left-1101-27",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "zh", hideAppChrome: true,
    steps: [
      { patchConfig: {
          REC_PREVIEW_DRAWER_SIDE: "left", READER_MODE: "paged",
          READER_SPREAD_MODE: "single", READER_WHEEL_POSITION: "bottom",
          DATA_UI_LANG: "zh",
        }, patchLang: "zh", label: "qs-left-config" },
      { eval: `(async () => {
        const r = await fetch("/api/home/local?limit=3");
        const d = await r.json();
        const a = (d.items || [])[0]?.arcid;
        if (a) location.hash = "#/reader/" + a;
        return !!a;
      })()`, settle: 1600 },
      { waitFor: ".paged-spread .reader-image", label: "reader-page" },
      { eval: `document.querySelector(".reader-stage")?.click(); void 0;`, settle: 650 },
      { waitFor: ".wheel-shell", label: "reader-wheel" },
      { eval: `window.__beforeQs = document.querySelector(".wheel-progress-text")?.textContent || ""; void 0;`, settle: 100 },
      { eval: `document.querySelector(".reader-topbar .v-btn:last-child")?.click(); void 0;`, settle: 700 },
      { waitFor: ".reader-quick-settings", label: "reader-qs" },
      { measure: {
          topbar: ".reader-topbar",
          qsTrigger: ".reader-topbar .v-btn:last-child",
          qsPanel: ".reader-quick-settings",
          qsLabels: ".reader-quick-settings .qs-label",
          qsFields: ".reader-quick-settings .v-field",
        }, hit: {
          qsTriggerHit: ".reader-topbar .v-btn:last-child",
          qsFieldHit: ".reader-quick-settings .v-field",
          qsButtonHit: ".reader-quick-settings .v-btn",
        }, label: "reader-qs-left", side: "left" },
      { mouseJS: `(() => {
        const el = document.querySelector(".reader-quick-settings .v-field");
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      })()`, settle: 600 },
      { waitFor: ".reader-quick-settings-menu", label: "reader-qs-menu" },
      { eval: "void 0;", settle: 700 },
      { measure: {
          qsMenu: ".reader-quick-settings-menu",
          qsMenuItems: ".reader-quick-settings-menu .v-list-item",
        }, hitAll: {
          qsMenuItemsHit: ".reader-quick-settings-menu .v-list-item",
        }, label: "reader-qs-menu-left", side: "left" },
      { mouseJS: `(() => {
        const el = document.querySelector(".reader-quick-settings-menu .v-list-item");
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      })()`, settle: 700 },
      { assertEval: `(document.querySelector(".wheel-progress-text")?.textContent || "") === window.__beforeQs`, label: "qs-progress-preserved" },
      { shot: "reader-qs-left" },
    ],
  },
  {
    name: "reader-continuous-900-27",
    vw: 900, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "zh", hideAppChrome: true,
    steps: [
      { patchConfig: {
          REC_PREVIEW_DRAWER_SIDE: "left", READER_MODE: "continuous",
          READER_SPREAD_MODE: "single", READER_WHEEL_POSITION: "bottom",
          DATA_UI_LANG: "zh",
        }, label: "continuous-config" },
      { eval: `(async () => {
        const r = await fetch("/api/home/local?limit=3");
        const d = await r.json();
        const a = (d.items || [])[0]?.arcid;
        if (a) location.hash = "#/reader/" + a;
        return !!a;
      })()`, settle: 1600 },
      { waitFor: ".continuous-stage", label: "continuous-stage" },
      { eval: `(() => {
        const st = document.querySelector(".continuous-stage");
        if (st) st.scrollTop = st.scrollHeight;
      })(); void 0;`, settle: 1400 },
      { waitFor: ".reader-end-inline", label: "continuous-end" },
      { eval: `(() => {
        const st = document.querySelector(".continuous-stage");
        if (st) st.scrollTop = st.scrollHeight;
        document.querySelector(".reader-end-inline .v-btn")?.scrollIntoView({ block: "center" });
      })(); void 0;`, settle: 450 },
      { measure: {
          endInline: ".reader-end-inline",
          inlineHint: ".reader-end-inline .reader-end-hint",
          inlineRecs: ".reader-end-inline .reader-end-recs",
          inlineBtn: ".reader-end-inline .v-btn",
        }, hit: { inlineBackHit: ".reader-end-inline .v-btn" }, label: "continuous-end", side: "left" },
      { eval: `(() => {
        const imgs = [...document.querySelectorAll(".continuous-page .reader-image")];
        const last = imgs[imgs.length - 1];
        last?.dispatchEvent(new Event("error"));
      })(); void 0;`, settle: 500 },
      { waitFor: ".continuous-overlay .v-btn", label: "continuous-retry" },
      { eval: `document.querySelector(".continuous-overlay .v-btn")?.scrollIntoView({ block: "center" }); void 0;`, settle: 450 },
      { measure: {
          continuousRetry: ".continuous-overlay .v-btn",
        }, hit: { continuousRetryHit: ".continuous-overlay .v-btn" }, label: "continuous-retry", side: "left" },
    ],
  },
  {
    name: "reader-asym-1101-27",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "", route: "/#/dashboard", lang: "zh", hideAppChrome: true,
    segments: [{ left: 0, right: 450, width: 450 }, { left: 477, right: 1101, width: 624 }],
    steps: [
      { patchConfig: {
          REC_PREVIEW_DRAWER_SIDE: "right", READER_MODE: "paged",
          READER_SPREAD_MODE: "double", READER_WHEEL_POSITION: "bottom",
          DATA_UI_LANG: "zh",
        }, label: "asym-patch" },
      { eval: `(async () => {
        const r = await fetch("/api/home/local?limit=3");
        const d = await r.json();
        const a = (d.items || [])[0]?.arcid;
        if (a) location.hash = "#/reader/" + a;
        return !!a;
      })()`, settle: 1600 },
      { waitFor: ".paged-spread.double .reader-image", label: "asym-double" },
      { measure: { leftDoublePage: ".paged-spread.double > .reader-image:first-child" }, label: "asym-double-left", side: "left" },
      { measure: { rightDoublePage: ".paged-spread.double > .reader-image:nth-child(2)" }, label: "asym-double-right", side: "right" },
      { eval: `document.querySelector(".reader-stage")?.click(); void 0;`, settle: 700 },
      { waitFor: ".wheel-shell", label: "asym-wheel" },
      { measure: {
          topbar: ".reader-topbar",
          wheel: ".wheel-shell",
          wheelCurrent: ".wheel-item.current",
          wheelSlider: ".wheel-slider-bottom",
          wheelTrack: ".wheel-slider-bottom .v-slider-track",
          wheelThumb: ".wheel-slider-bottom .v-slider-thumb",
        }, label: "asym-reader-controls", side: "right" },
    ],
  },
  // --- Toolbox / XP map -----------------------------------------------------
  {
    name: "tools-file-900-27",
    vw: 900, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "zh",
    rootOverflowCheck: true,
    steps: [
      { nav: "/#/tools?tab=file_manager", settle: 700 },
      { waitFor: ".file-manager-page", label: "file-manager" },
      { waitFor: ".file-manager-page .v-list-item-title", label: "file-list" },
      { patchConfig: { REC_PREVIEW_DRAWER_SIDE: "right", DATA_UI_LANG: "zh" }, patchLang: "zh", label: "file-config" },
      { measure: {
          toolsPage: ".tools-page",
          toolsCards: ".tools-page .v-card",
          fileControls: ".file-manager-page .v-btn, .file-manager-page .v-field",
          fileButtons: ".file-manager-page .v-btn",
          fileText: ".file-manager-page .text-subtitle-1, .file-manager-page .text-caption, .file-manager-page .v-field-label, .file-manager-page .v-alert, .file-manager-page .v-list-item-title, .file-manager-page .v-list-item-subtitle",
          fileListTitles: ".file-manager-page .v-list-item-title",
          fileListSubs: ".file-manager-page .v-list-item-subtitle",
        }, hit: {
          fileRefreshHit: ".file-manager-page > .d-flex > .d-flex > .v-btn:first-child",
          fileNewFolderHit: ".file-manager-page > .d-flex > .d-flex > .v-btn:nth-child(2)",
        }, label: "file-manager", side: "right" },
      // New-folder dialog.
      { eval: `[...document.querySelectorAll(".file-manager-page .v-btn")]
        .find((b) => /新建文件夹/.test(b.textContent || ""))?.click(); void 0;`, settle: 700 },
      { waitFor: ".occ-modal--right", label: "mkdir-dialog" },
      { measure: {
          toolsModal: ".v-overlay__content.occ-modal--right",
          toolsModalFields: ".occ-modal--right .v-field",
          toolsModalButtons: ".occ-modal--right .v-btn",
          toolsModalTexts: ".occ-modal--right .text-subtitle-1, .occ-modal--right .v-field-label, .occ-modal--right .v-btn__content",
        }, hit: {
          toolsModalCancelHit: ".occ-modal--right .v-card > .d-flex .v-btn:first-child",
          toolsModalCreateHit: ".occ-modal--right .v-card > .d-flex .v-btn:last-child",
        }, label: "mkdir", side: "right" },
      { eval: `document.querySelector(".occ-modal--right .v-card > .d-flex .v-btn:first-child")?.click(); void 0;`, settle: 700 },
      { assertEval: `!document.querySelector(".occ-modal--right")`, label: "mkdir-closed" },
      // Select one gallery and open the move dialog.
      { eval: `document.querySelector(".file-manager-page .v-list:last-of-type .v-list-item input[type='checkbox']")?.click(); void 0;`, settle: 400 },
      { eval: `[...document.querySelectorAll(".file-manager-page .v-btn")]
        .find((b) => /移动/.test(b.textContent || "") && !b.disabled)?.click(); void 0;`, settle: 900 },
      { waitFor: ".occ-modal--right", label: "move-dialog" },
      { measure: {
          toolsModal: ".v-overlay__content.occ-modal--right",
          toolsModalFields: ".occ-modal--right .v-field, .occ-modal--right .v-radio",
          toolsModalButtons: ".occ-modal--right .v-btn",
          toolsModalTexts: ".occ-modal--right .text-subtitle-1, .occ-modal--right .text-caption, .occ-modal--right .v-list-item-title, .occ-modal--right .v-btn__content",
        }, hit: {
          toolsModalCancelHit: ".occ-modal--right .v-card > .d-flex.justify-end .v-btn:first-child",
        }, label: "move", side: "right" },
      { eval: `(async () => {
        document.querySelector(".occ-modal--right .v-card > .d-flex.justify-end .v-btn:first-child")?.click();
        for (let i = 0; i < 20; i += 1) {
          if (!document.querySelector(".occ-modal--right")) break;
          await new Promise((r) => setTimeout(r, 100));
        }
      })()`, settle: 200 },
      // Delete confirmation for a list row.
      { eval: `document.querySelector(".file-manager-page .v-list-item .v-btn")?.click(); void 0;`, settle: 700 },
      { waitFor: ".occ-modal--right", label: "delete-confirm-dialog" },
      { measure: {
          toolsModal: ".v-overlay__content.occ-modal--right",
          toolsModalButtons: ".occ-modal--right .v-btn",
          toolsModalTexts: ".occ-modal--right .text-subtitle-1, .occ-modal--right .text-body-2, .occ-modal--right .v-btn__content",
        }, hit: {
          toolsModalCancelHit: ".occ-modal--right .v-card > .d-flex.justify-end .v-btn:first-child",
        }, label: "delete-confirm", side: "right" },
      { eval: `(async () => {
        document.querySelector(".occ-modal--right .v-card > .d-flex.justify-end .v-btn:first-child")?.click();
        for (let i = 0; i < 20; i += 1) {
          if (!document.querySelector(".occ-modal--right")) break;
          await new Promise((r) => setTimeout(r, 100));
        }
      })()`, settle: 200 },
      // Upload dialog.
      { eval: `[...document.querySelectorAll(".tools-page .v-btn")]
        .find((b) => /上传到当前目录/.test(b.textContent || ""))?.click(); void 0;`, settle: 900 },
      { waitFor: ".local-upload-dialog", label: "upload-dialog" },
      { measure: {
          uploadModal: ".v-overlay__content.occ-modal--right",
          uploadCard: ".local-upload-dialog",
          uploadTable: ".local-upload-dialog .v-table__wrapper",
          uploadButtons: ".local-upload-dialog .v-btn",
          uploadDrop: ".upload-dropzone",
          uploadTexts: ".local-upload-dialog .text-body-2, .local-upload-dialog .text-caption, .local-upload-dialog .v-field-label, .local-upload-dialog .v-btn__content",
        }, hit: {
          uploadPickHit: ".local-upload-dialog .upload-actions .v-btn:first-child",
          uploadCancelHit: ".local-upload-dialog .v-card-actions .v-btn",
        }, label: "upload", side: "right" },
      { eval: `(async () => {
        document.querySelector(".local-upload-dialog .v-card-actions .v-btn")?.click();
        for (let i = 0; i < 25; i += 1) {
          if (!document.querySelector(".local-upload-dialog")) break;
          await new Promise((r) => setTimeout(r, 100));
        }
      })()`, settle: 300 },
      { checkOverlays: 0, label: "file-overlays-closed" },
      { shot: "file-manager" },
    ],
  },
  {
    name: "tools-meta-1101-27",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "zh",
    rootOverflowCheck: true,
    steps: [
      { nav: "/#/tools?tab=metadata_editor", settle: 700 },
      { waitFor: ".metadata-editor", label: "metadata-editor" },
      { waitFor: ".metadata-editor .meta-table", label: "meta-table" },
      { waitFor: ".metadata-editor .meta-table tbody tr", label: "meta-rows" },
      { patchConfig: { REC_PREVIEW_DRAWER_SIDE: "right", DATA_UI_LANG: "zh" }, patchLang: "zh", label: "meta-config" },
      { measure: {
          toolsPage: ".tools-page",
          toolsCards: ".tools-page .v-card",
          metaControls: ".metadata-editor > .d-flex .v-field, .metadata-editor > .v-card .v-field, .metadata-editor > .d-flex .v-btn, .metadata-editor > .v-card .v-btn",
          metaFields: ".metadata-editor > .d-flex .v-field, .metadata-editor > .v-card .v-field",
          metaButtons: ".metadata-editor > .d-flex .v-btn, .metadata-editor > .v-card .v-btn",
          metaTexts: ".metadata-editor > .d-flex .text-caption, .metadata-editor > .v-card .text-body-2, .metadata-editor > .v-card .text-subtitle-2, .metadata-editor > .v-card .v-alert, .metadata-editor > .v-card .v-messages__message",
          metaTableWrap: ".metadata-editor .v-table__wrapper",
          metaTable: ".metadata-editor .v-table",
        }, hit: {
          metaRefreshHit: ".metadata-editor > .d-flex .v-btn",
          metaSearchHit: ".metadata-editor > .d-flex:nth-child(2) .v-btn",
        }, label: "metadata-editor", side: "right" },
      { assertEval: `(() => {
        const w = document.querySelector(".metadata-editor .v-table__wrapper");
        return !!w && w.scrollWidth > w.clientWidth + 1;
      })()`, label: "meta-table-horizontal-scroll" },
      { eval: `(() => {
        const w = document.querySelector(".metadata-editor .v-table__wrapper");
        if (w) w.scrollLeft = 120;
      })(); void 0;`, settle: 350 },
      { assertEval: `(() => {
        const w = document.querySelector(".metadata-editor .v-table__wrapper");
        return !!w && w.scrollLeft > 0;
      })()`, label: "meta-table-scrolled" },
      { eval: `[...document.querySelectorAll(".metadata-editor .v-btn")]
        .find((b) => /全选/.test(b.textContent || ""))?.click(); void 0;`, settle: 450 },
      { eval: SIDEBAR_SCROLL_TO(".metadata-editor > .v-card .v-btn:last-of-type"), settle: 450 },
      { measure: {
          metaBulkControls: ".metadata-editor > .v-card .v-field, .metadata-editor > .v-card .v-btn, .metadata-editor > .v-card .v-switch",
        }, hit: {
          metaPreviewHit: ".metadata-editor > .v-card .v-btn:first-of-type",
          metaApplyHit: ".metadata-editor > .v-card .v-btn:last-of-type",
        }, label: "meta-bulk", side: "right" },
      { shot: "metadata-editor" },
      ...metaInlineMenuSteps("meta-inline-right", "right", { categoryScroll: 153 }),
    ],
  },
  ...[900, 1101].map((vw) => ({
    name: `tools-tasks-${vw}-27`,
    vw, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "zh",
    rootOverflowCheck: true,
    steps: [
      { nav: "/#/tools?tab=tasks", settle: 700 },
      { waitFor: ".audit-page", label: "audit-page" },
      { patchConfig: { REC_PREVIEW_DRAWER_SIDE: "right", DATA_UI_LANG: "zh" }, patchLang: "zh", label: "tasks-config" },
      { measure: {
          toolsPage: ".tools-page",
          taskControls: ".control-page > .v-card .v-field, .control-page > .v-card .v-btn, .control-page .manual-task-btn",
          taskButtons: ".control-page > .v-card .v-btn, .control-page .manual-task-btn",
          taskTexts: ".control-page > .v-card .text-subtitle-1, .control-page > .v-card .text-body-2, .control-page > .v-card .v-field-label, .control-page > .v-card .v-btn__content, .control-page > .v-card .v-messages__message",
        }, hit: {
          taskLocalIngestHit: ".control-page .manual-task-btn:first-child",
        }, label: "tasks-top", side: "right" },
      { eval: SIDEBAR_SCROLL_TO(".audit-page .v-card:has(.log-view) .v-text-field input"), settle: 450 },
      { measure: {
          logInput: ".audit-page .v-card:has(.log-view) .v-text-field .v-field",
          logHeader: ".audit-page .v-card:has(.log-view) .text-caption.text-medium-emphasis",
          logView: ".audit-page .log-view",
        }, hit: {
          logInputHit: ".audit-page .v-card:has(.log-view) .v-text-field input",
        }, label: "log-highlight-input", side: "right" },
      { eval: `(() => {
        const inp = document.querySelector(".audit-page .v-card:has(.log-view) .v-text-field input");
        if (inp) {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
          setter.call(inp, "task");
          inp.dispatchEvent(new Event("input", { bubbles: true }));
        }
      })(); void 0;`, settle: 350 },
      { assertEval: `!!document.querySelector(".audit-page .log-view mark")`, label: "log-highlight-mark" },
      { eval: SIDEBAR_SCROLL_TO(".audit-page .v-pagination"), settle: 450 },
      { measure: {
          auditPager: ".audit-page .v-pagination",
          auditPagerBtns: ".audit-page .v-pagination .v-btn",
          auditButtons: ".audit-page .v-btn",
          logView: ".audit-page .log-view",
        }, hit: {
          auditNextHit: ".audit-page .v-pagination .v-pagination__next .v-btn",
        }, label: "log-pagination", side: "right" },
      { shot: "tasks" },
    ],
  })),
  ...[900, 1101].map((vw) => ({
    name: `xp-${vw}-27`,
    vw, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "zh",
    rootOverflowCheck: true,
    steps: [
      { nav: "/#/xp", settle: 700 },
      { waitFor: ".xp-page", label: "xp-page" },
      { waitFor: ".xp-page .v-card", label: "xp-cards" },
      { patchConfig: { REC_PREVIEW_DRAWER_SIDE: "right", DATA_UI_LANG: "zh" }, patchLang: "zh", label: "xp-config" },
      { measure: {
          xpPage: ".xp-page",
          xpCards: ".xp-page > .v-card",
          xpControls: ".xp-page .v-field, .xp-page .v-btn, .xp-page .v-switch, .xp-page .v-btn-toggle",
          xpFields: ".xp-page .v-field",
          xpButtons: ".xp-page .v-btn",
          xpTexts: ".xp-page .text-subtitle-1, .xp-page .text-body-2, .xp-page .v-field-label, .xp-page .v-btn__content, .xp-page .v-alert, .xp-page .v-messages__message",
          xpChart: ".xp-page .xp-chart-scroll",
          xpTable: ".xp-page .v-table__wrapper",
        }, label: "xp-map", side: "right" },
      { assertEval: `(() => {
        const c = document.querySelector(".xp-page .xp-chart-scroll");
        return !!c && c.scrollWidth >= c.clientWidth;
      })()`, label: "xp-chart-scrollable" },
      { eval: SIDEBAR_SCROLL_TO(".xp-page .v-card:first-child .v-btn"), settle: 450 },
      { measure: {
          xpControls: ".xp-page .v-field, .xp-page .v-btn, .xp-page .v-switch, .xp-page .v-btn-toggle",
        }, hit: {
          xpResetHit: ".xp-page .v-card:first-child .v-btn",
        }, label: "xp-filters", side: "right" },
      { shot: "xp-map" },
    ],
  })),
  // --- Global surfaces ------------------------------------------------------
  {
    name: "global-login-1101-27",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/", skipLogin: true,
    steps: [
      { waitFor: 'input[autocomplete="username"]', label: "login-gate" },
      { measure: {
          loginCard: ".auth-gate-card",
          loginFields: ".auth-gate-card .v-field, .auth-gate-card .v-text-field",
          loginButtons: ".auth-gate-card .v-btn",
          loginLabels: ".auth-gate-card .v-field-label",
          loginAlerts: ".auth-gate-card .v-alert",
          loginText: ".auth-gate-card .text-body-2, .auth-gate-card .text-h6",
        }, label: "login", side: "left" },
      { eval: `document.querySelector(".auth-gate-card .v-btn--block")?.scrollIntoView({ block: "center" }); void 0;`, settle: 400 },
      { measure: { loginButtons: ".auth-gate-card .v-btn" }, hit: { loginSubmitHit: ".auth-gate-card .v-btn--block" }, label: "login-submit-hit", side: "left" },
      { eval: `document.querySelector(".auth-gate-wrap").scrollTop = 0; void 0;`, settle: 350 },
      { measure: { loginAlerts: ".auth-gate-card .v-alert" }, hit: { recoveryToggleHit: ".auth-gate-card .v-alert .v-btn" }, label: "recovery-toggle-hit", side: "left" },
      { eval: `document.querySelector(".auth-gate-card .v-alert .v-btn")?.click(); void 0;`, settle: 500 },
      { measure: {
          loginFields: ".auth-gate-card .v-field, .auth-gate-card .v-text-field",
          loginButtons: ".auth-gate-card .v-btn",
          loginLabels: ".auth-gate-card .v-field-label",
          loginAlerts: ".auth-gate-card .v-alert",
          loginText: ".auth-gate-card .text-body-2, .auth-gate-card .text-h6",
        }, label: "recovery", side: "left" },
      { eval: `document.querySelector(".auth-gate-card .v-btn--block")?.scrollIntoView({ block: "center" }); void 0;`, settle: 400 },
      { measure: { loginButtons: ".auth-gate-card .v-btn" }, hit: { recoverySubmitHit: ".auth-gate-card .v-btn--block" }, label: "recovery-submit-hit", side: "left" },
      { shot: "login" },
    ],
  },
  {
    name: "global-login-900-54",
    vw: 900, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=54", route: "/", skipLogin: true,
    steps: [
      { waitFor: 'input[autocomplete="username"]', label: "login-gate" },
      { measure: {
          loginCard: ".auth-gate-card",
          loginFields: ".auth-gate-card .v-field, .auth-gate-card .v-text-field",
          loginButtons: ".auth-gate-card .v-btn",
          loginLabels: ".auth-gate-card .v-field-label",
          loginAlerts: ".auth-gate-card .v-alert",
          loginText: ".auth-gate-card .text-body-2, .auth-gate-card .text-h6",
        }, label: "login", side: "left" },
      { eval: `document.querySelector(".auth-gate-card .v-btn--block")?.scrollIntoView({ block: "center" }); void 0;`, settle: 400 },
      { measure: { loginButtons: ".auth-gate-card .v-btn" }, hit: { loginSubmitHit: ".auth-gate-card .v-btn--block" }, label: "login-submit-hit", side: "left" },
    ],
  },
  {
    name: "global-topbar-900-54",
    vw: 900, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=54", route: "/#/dashboard", lang: "zh",
    rootOverflowCheck: true,
    steps: [
      { patchConfig: { REC_PREVIEW_DRAWER_SIDE: "right", DATA_UI_LANG: "zh" }, patchLang: "zh", label: "topbar-config" },
      { mouseJS: `(() => {
        const el = document.querySelector(".topbar-lang-btn");
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return [b.left + b.width / 2, b.top + b.height / 2];
      })()`, settle: 800 },
      { waitFor: ".topbar-menu--right", label: "lang-menu" },
      { measure: {
          topbarMenu: ".topbar-menu--right",
          topbarList: ".topbar-menu--right .v-list",
          topbarItems: ".topbar-menu--right .v-list-item",
        }, label: "lang-menu", side: "right" },
      { eval: `(async () => {
        document.querySelector(".topbar-lang-btn")?.click();
        for (let i = 0; i < 20; i += 1) {
          if (!document.querySelector(".topbar-menu--right")) break;
          await new Promise((r) => setTimeout(r, 100));
        }
      })()`, settle: 100 },
      { assertEval: `!document.querySelector(".topbar-menu--right")`, label: "lang-menu-closed" },
      { mouseJS: `(() => {
        const el = [...document.querySelectorAll(".app-header .v-btn")]
          .find((b) => b.querySelector(".mdi-account-circle-outline"));
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return [b.left + b.width / 2, b.top + b.height / 2];
      })()`, settle: 800 },
      { waitFor: ".topbar-account-menu", label: "account-menu" },
      { measure: {
          topbarMenu: ".topbar-account-menu",
          topbarList: ".topbar-account-menu .v-list",
          topbarItems: ".topbar-account-menu .v-list-item",
        }, label: "account-menu", side: "right" },
      { mouseJS: `(() => {
        const el = [...document.querySelectorAll(".app-header .v-btn")]
          .find((b) => b.querySelector(".mdi-account-circle-outline"));
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return [b.left + b.width / 2, b.top + b.height / 2];
      })()`, settle: 900 },
      { eval: `(async () => {
        for (let i = 0; i < 20; i += 1) {
          if (!document.querySelector(".topbar-account-menu")) break;
          await new Promise((r) => setTimeout(r, 100));
        }
      })()`, settle: 50 },
      { assertEval: `!document.querySelector(".topbar-account-menu")`, label: "account-menu-closed" },
      { eval: `(() => {
        const app = document.querySelector("#app").__vue_app__;
        const pinia = app?.config?.globalProperties?.$pinia;
        pinia?._s?.get("layout")?.pushNotice("z49-notice", "长通知标题", "这是一条很长的通知内容用于验证通知菜单在单侧可用区内换行并且不会越过铰链遮挡带");
      })(); void 0;`, settle: 600 },
      { mouseJS: `(() => {
        const el = [...document.querySelectorAll(".app-header .v-btn")]
          .find((b) => b.querySelector(".mdi-bell-outline"));
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return [b.left + b.width / 2, b.top + b.height / 2];
      })()`, settle: 800 },
      { waitFor: ".topbar-notice-menu", label: "notice-menu" },
      { measure: {
          topbarMenu: ".topbar-notice-menu",
          topbarList: ".topbar-notice-menu .v-list",
          topbarItems: ".topbar-notice-menu .v-list-item",
          topbarTitleText: ".topbar-notice-menu .notice-title, .topbar-notice-menu .notice-text",
        }, label: "notice-menu", side: "right" },
      { mouseJS: `(() => {
        const el = [...document.querySelectorAll(".app-header .v-btn")]
          .find((b) => b.querySelector(".mdi-bell-outline"));
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return [b.left + b.width / 2, b.top + b.height / 2];
      })()`, settle: 900 },
      { eval: `(async () => {
        for (let i = 0; i < 20; i += 1) {
          if (!document.querySelector(".topbar-notice-menu")) break;
          await new Promise((r) => setTimeout(r, 100));
        }
      })()`, settle: 50 },
      { assertEval: `!document.querySelector(".topbar-notice-menu")`, label: "notice-menu-closed" },
      { eval: `(() => {
        const app = document.querySelector("#app").__vue_app__;
        const pinia = app?.config?.globalProperties?.$pinia;
        pinia?._s?.get("toast")?.open("这是一条很长的全局提示消息用于检查铰链遮挡边界的换行与定位效果是否安全", "warning");
      })(); void 0;`, settle: 600 },
      { waitFor: ".app-toast-snackbar", label: "toast" },
      { measure: {
          toast: ".app-toast-snackbar",
          toastText: ".app-toast-snackbar .v-snackbar__content",
        }, label: "toast", side: "right" },
      { shot: "topbar-toast" },
    ],
  },
  {
    name: "global-changelog-900-27",
    vw: 900, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "zh",
    rootOverflowCheck: true,
    steps: [
      { patchConfig: { REC_PREVIEW_DRAWER_SIDE: "right", DATA_UI_LANG: "zh" }, patchLang: "zh", label: "changelog-config" },
      { nav: "/#/settings/general", settle: 600 },
      { waitFor: ".changelog-open-btn", label: "changelog-button" },
      { eval: `document.querySelector(".changelog-open-btn")?.click(); void 0;`, settle: 800 },
      { waitFor: ".occ-modal--right", label: "changelog-dialog" },
      { measure: {
          changelogModal: ".v-overlay__content.occ-modal--right",
          changelogTitle: ".changelog-dialog .v-card-title, .changelog-dialog .v-card-subtitle",
          changelogBody: ".changelog-body",
          changelogButtons: ".changelog-dialog .v-btn",
          changelogItems: ".changelog-list li",
        }, hit: {
          changelogCloseHit: ".changelog-dialog .v-card-actions .v-btn",
        }, label: "changelog", side: "right" },
      { eval: `(async () => {
        document.querySelector(".changelog-dialog .v-card-actions .v-btn")?.click();
        for (let i = 0; i < 20; i += 1) {
          if (!document.querySelector(".occ-modal--right")) break;
          await new Promise((r) => setTimeout(r, 100));
        }
      })()`, settle: 200 },
      { shot: "changelog" },
    ],
  },
  {
    name: "global-wizard-1101-27",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/", skipLogin: true, setupWizard: true,
    steps: [
      { waitFor: ".setup-wizard-wrap", label: "wizard" },
      { patchConfig: { REC_PREVIEW_DRAWER_SIDE: "right", DATA_UI_LANG: "zh" }, patchLang: "zh", label: "wizard-config" },
      { measure: {
          wizardSafe: ".setup-wizard-safe",
          wizardWelcome: ".setup-welcome",
          wizardArrow: ".setup-welcome-next",
          wizardTexts: ".setup-wizard-safe .text-h4, .setup-wizard-safe .text-h6, .setup-wizard-safe .text-body-2, .setup-wizard-safe .text-subtitle-1",
          wizardButtons: ".setup-wizard-safe .v-btn",
        }, hit: { wizardArrowHit: ".setup-welcome-next" }, label: "welcome", side: "right" },
      { eval: `document.querySelector(".setup-welcome-next")?.click(); void 0;`, settle: 700 },
      { measure: {
          wizardSafe: ".setup-wizard-safe",
          wizardFields: ".setup-wizard-safe .v-field",
          wizardLabels: ".setup-wizard-safe .v-field-label",
          wizardSwitches: ".setup-wizard-safe .v-switch",
          wizardTexts: ".setup-wizard-safe .text-subtitle-1, .setup-wizard-safe .text-body-2, .setup-wizard-safe .v-messages__message",
          wizardButtons: ".setup-wizard-safe .v-btn",
        }, label: "ui-step", side: "right" },
      { eval: `[...document.querySelectorAll(".setup-wizard-safe .v-btn")]
        .find((b) => /下一步/.test(b.textContent || "") && !b.disabled)?.click(); void 0;`, settle: 700 },
      { eval: `document.querySelector(".setup-wizard-safe .d-flex.ga-2.align-center > .v-btn")?.scrollIntoView({ block: "center" }); void 0;`, settle: 450 },
      { measure: {
          wizardFields: ".setup-wizard-safe .v-field",
          wizardLabels: ".setup-wizard-safe .v-field-label",
          wizardButtons: ".setup-wizard-safe .v-btn",
          wizardTexts: ".setup-wizard-safe .text-subtitle-1, .setup-wizard-safe .text-body-2, .setup-wizard-safe .v-btn__content",
        }, hit: { wizardValidateHit: ".setup-wizard-safe .d-flex.ga-2.align-center > .v-btn" }, label: "db-step", side: "right" },
      { eval: `(() => {
        const btn = [...document.querySelectorAll(".setup-wizard-safe .v-btn")]
          .find((b) => /验证数据库/.test(b.textContent || ""));
        btn?.click();
      })(); void 0;`, settle: 1100 },
      { eval: `[...document.querySelectorAll(".setup-wizard-safe .v-btn")]
        .find((b) => /下一步/.test(b.textContent || "") && !b.disabled)?.click(); void 0;`, settle: 900 },
      { measure: {
          wizardFields: ".setup-wizard-safe .v-field",
          wizardLabels: ".setup-wizard-safe .v-field-label",
          wizardButtons: ".setup-wizard-safe .v-btn",
          wizardTexts: ".setup-wizard-safe .text-subtitle-1, .setup-wizard-safe .text-body-2",
        }, label: "admin-step", side: "right" },
      { eval: `(() => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
        const fields = {
          ADMIN_USERNAME: "setup-admin",
          ADMIN_PASSWORD: "setup-pass-123",
          ADMIN_PASSWORD2: "setup-pass-123",
        };
        const inputs = [...document.querySelectorAll(".setup-wizard-safe .v-field input")]
          .filter((inp) => inp.getBoundingClientRect().width > 0);
        // username / password / confirm are rendered in template order
        const vals = ["setup-admin", "setup-pass-123", "setup-pass-123"];
        inputs.slice(0, 3).forEach((inp, i) => {
          setter.call(inp, vals[i]);
          inp.dispatchEvent(new Event("input", { bubbles: true }));
        });
        document.querySelector(".setup-wizard-safe .v-checkbox input")?.click();
      })(); void 0;`, settle: 500 },
      { eval: `(() => {
        const btn = [...document.querySelectorAll(".setup-wizard-safe .v-btn")]
          .find((b) => /创建管理员/.test(b.textContent || ""));
        btn?.click();
      })(); void 0;`, settle: 1400 },
      { eval: `[...document.querySelectorAll(".setup-wizard-safe .v-btn")]
        .find((b) => /下一步/.test(b.textContent || "") && !b.disabled)?.click(); void 0;`, settle: 900 },
      { eval: SIDEBAR_SCROLL_TO(".setup-wizard-safe .d-flex.justify-space-between > .v-btn"), settle: 450 },
      { measure: {
          wizardButtons: ".setup-wizard-safe .v-btn",
          wizardTexts: ".setup-wizard-safe .text-subtitle-1, .setup-wizard-safe .text-body-2",
        }, hit: { wizardNextHit: ".setup-wizard-safe .d-flex.justify-space-between > .v-btn" }, label: "library-step", side: "right" },
      { eval: `[...document.querySelectorAll(".setup-wizard-safe .v-btn")]
        .find((b) => /下一步/.test(b.textContent || "") && !b.disabled)?.click(); void 0;`, settle: 900 },
      { measure: {
          wizardFields: ".setup-wizard-safe .v-field",
          wizardLabels: ".setup-wizard-safe .v-field-label",
          wizardButtons: ".setup-wizard-safe .v-btn",
          wizardTexts: ".setup-wizard-safe .text-subtitle-1, .setup-wizard-safe .text-body-2",
        }, label: "ingest-step", side: "right" },
      { eval: `[...document.querySelectorAll(".setup-wizard-safe .v-btn")]
        .find((b) => /下一步/.test(b.textContent || "") && !b.disabled)?.click(); void 0;`, settle: 900 },
      { eval: SIDEBAR_SCROLL_TO(".setup-wizard-safe .d-flex.justify-space-between > .v-btn"), settle: 450 },
      { measure: {
          wizardFields: ".setup-wizard-safe .v-field",
          wizardLabels: ".setup-wizard-safe .v-field-label",
          wizardButtons: ".setup-wizard-safe .v-btn",
          wizardTexts: ".setup-wizard-safe .text-subtitle-1, .setup-wizard-safe .text-body-2",
        }, label: "llm-step", side: "right" },
      { eval: `[...document.querySelectorAll(".setup-wizard-safe .v-btn")]
        .find((b) => /下一步/.test(b.textContent || "") && !b.disabled)?.click(); void 0;`, settle: 900 },
      { measure: {
          wizardButtons: ".setup-wizard-safe .v-btn",
          wizardTexts: ".setup-wizard-safe .text-h6, .setup-wizard-safe .text-body-2",
        }, hit: { wizardFinishHit: ".setup-wizard-safe .d-flex.justify-space-between > .v-btn" }, label: "done-step", side: "right" },
      { eval: `[...document.querySelectorAll(".setup-wizard-safe .v-btn")]
        .find((b) => /完成/.test(b.textContent || "") && !b.disabled)?.click(); void 0;`, settle: 900 },
      { waitFor: ".recovery-codes-list", label: "recovery-step" },
      { eval: SIDEBAR_SCROLL_TO(".setup-wizard-safe .d-flex.justify-space-between > .v-btn"), settle: 450 },
      { measure: {
          recoveryCodes: ".recovery-codes-list, .recovery-code-item",
          wizardButtons: ".setup-wizard-safe .v-btn",
          wizardTexts: ".setup-wizard-safe .text-h6, .setup-wizard-safe .v-alert, .setup-wizard-safe .text-caption",
        }, hit: { wizardAckHit: ".setup-wizard-safe .d-flex.justify-space-between > .v-btn" }, label: "recovery-step", side: "right" },
      { shot: "wizard-recovery" },
    ],
  },
  ...[959, 960].map((vw) => ({
    name: `tools-file-${vw}-27`,
    vw, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "zh",
    rootOverflowCheck: true,
    steps: [
      { nav: "/#/tools?tab=file_manager", settle: 700 },
      { waitFor: ".file-manager-page .v-list-item-title", label: "file-list" },
      { patchConfig: { REC_PREVIEW_DRAWER_SIDE: "right", DATA_UI_LANG: "zh" }, patchLang: "zh", label: "file-config" },
      { measure: {
          toolsPage: ".tools-page",
          toolsCards: ".tools-page .v-card",
          fileControls: ".file-manager-page .v-btn, .file-manager-page .v-field",
          fileText: ".file-manager-page .text-subtitle-1, .file-manager-page .text-caption, .file-manager-page .v-list-item-title, .file-manager-page .v-list-item-subtitle",
        }, hit: {
          fileRefreshHit: ".file-manager-page > .d-flex > .d-flex > .v-btn:first-child",
          fileNewFolderHit: ".file-manager-page > .d-flex > .d-flex > .v-btn:nth-child(2)",
        }, label: "file-manager", side: "right" },
      { assertEval: `document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`, label: "no-root-overflow" },
    ],
  })),
  {
    name: "zero-gap-700-tools",
    vw: 700, vh: 588, dpr: 2.5, touch: true,
    query: "", route: "/#/dashboard", lang: "zh", tmpl: 0, expectActive: true,
    rootOverflowCheck: true,
    steps: [
      { nav: "/#/tools?tab=file_manager", settle: 700 },
      { waitFor: ".file-manager-page .v-list-item-title", label: "file-list" },
      { assertEval: `!document.documentElement.classList.contains("duo-occluded")`, label: "zero-gap-not-occluded" },
      { measure: {
          toolsPage: ".tools-page",
          toolsCards: ".tools-page .v-card",
          fileControls: ".file-manager-page .v-btn",
        }, hit: {
          fileRefreshHit: ".file-manager-page > .d-flex > .d-flex > .v-btn:first-child",
        }, label: "zero-gap-700-file", side: undefined },
    ],
  },
  {
    name: "zero-gap-700-reader-wheel",
    vw: 700, vh: 588, dpr: 2.5, touch: true,
    query: "", route: "/#/dashboard", lang: "zh", hideAppChrome: true, tmpl: 0, expectActive: true,
    rootOverflowCheck: true,
    steps: [
      { nav: "/#/reader-wheel-setup", settle: 700 },
      { waitFor: ".wheel-shell", label: "wheel" },
      { assertEval: `!document.documentElement.classList.contains("duo-occluded")`, label: "zero-gap-not-occluded" },
      { assertEval: `(() => { const w = document.querySelector(".wheel-shell"); const root = document.querySelector(".reader-root"); return !!w && !/occ-dock/.test(w.className) && !/occ-dock/.test(root?.className || ""); })()`, label: "zero-gap-wheel-normal" },
      { assertEval: `(() => { const p = document.querySelector(".reader-quick-settings"); return !!p && !/occ-dock/.test(p.className); })()`, label: "zero-gap-qs-normal" },
      { measure: {
          wheel: ".wheel-shell",
          wheelCurrent: ".wheel-item.current",
          topbar: ".reader-topbar",
        }, label: "zero-gap-700-wheel" },
    ],
  },
  {
    name: "zero-gap-1101-reader-wheel",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo=1&duo_hinge=0", route: "/#/dashboard", lang: "zh", hideAppChrome: true, expectActive: true,
    rootOverflowCheck: true,
    steps: [
      { nav: "/#/reader-wheel-setup", settle: 700 },
      { waitFor: ".wheel-shell", label: "wheel" },
      { assertEval: `!document.documentElement.classList.contains("duo-occluded")`, label: "zero-gap-not-occluded" },
      { assertEval: `(() => { const w = document.querySelector(".wheel-shell"); const p = document.querySelector(".reader-quick-settings"); return !!w && !!p && !/occ-dock/.test(w.className) && !/occ-dock/.test(p.className); })()`, label: "zero-gap-wheel-qs-normal" },
      { mouseJS: `(() => {
        const el = document.querySelector(".reader-quick-settings .v-field");
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      })()`, settle: 600 },
      { waitFor: ".reader-quick-settings-menu", label: "zero-gap-qs-menu" },
      { eval: "void 0;", settle: 700 },
      { assertEval: `(() => { const m = document.querySelector(".reader-quick-settings-menu"); return !!m && !/--left|--right/.test(m.className); })()`, label: "zero-gap-qs-menu-side-class-absent" },
      { measure: { qsMenu: ".reader-quick-settings-menu", qsMenuItems: ".reader-quick-settings-menu .v-list-item" }, label: "zero-gap-qs-menu" },
    ],
  },
  {
    name: "foldable-2076-tools",
    vw: 2076, vh: 2152, dpr: 1, touch: true,
    query: "", route: "/#/dashboard", lang: "zh", tmpl: 0, expectActive: true,
    rootOverflowCheck: true,
    steps: [
      { nav: "/#/tools?tab=file_manager", settle: 800 },
      { waitFor: ".file-manager-page .v-list-item-title", label: "file-list" },
      { assertEval: `!document.documentElement.classList.contains("duo-occluded")`, label: "zero-gap-not-occluded" },
      { measure: {
          toolsPage: ".tools-page",
          toolsCards: ".tools-page .v-card",
          fileControls: ".file-manager-page .v-btn, .file-manager-page .v-field",
          fileText: ".file-manager-page .text-subtitle-1, .file-manager-page .text-caption, .file-manager-page .v-list-item-title, .file-manager-page .v-list-item-subtitle",
        }, hit: {
          fileRefreshHit: ".file-manager-page > .d-flex > .d-flex > .v-btn:first-child",
        }, label: "foldable-2076-file", side: undefined },
    ],
  },
  {
    name: "zero-gap-1101-tools",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo=1&duo_hinge=0", route: "/#/dashboard", lang: "zh",
    expectActive: true, rootOverflowCheck: true,
    steps: [
      { nav: "/#/tools?tab=file_manager", settle: 700 },
      { waitFor: ".file-manager-page .v-list-item-title", label: "file-list" },
      { assertEval: `!document.documentElement.classList.contains("duo-occluded")`, label: "zero-gap-not-occluded" },
      { measure: {
          toolsPage: ".tools-page",
          toolsCards: ".tools-page .v-card",
          fileControls: ".file-manager-page .v-btn, .file-manager-page .v-field",
        }, hit: {
          fileRefreshHit: ".file-manager-page > .d-flex > .d-flex > .v-btn:first-child",
        }, label: "zero-gap-1101-file", side: undefined },
    ],
  },
  {
    name: "tools-left-asym-1101",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "", route: "/#/dashboard", lang: "zh",
    segments: [{ left: 0, right: 450, width: 450 }, { left: 477, right: 1101, width: 624 }],
    rootOverflowCheck: true,
    steps: [
      { patchConfig: { REC_PREVIEW_DRAWER_SIDE: "left", DATA_UI_LANG: "zh" }, patchLang: "zh", label: "left-tools-config" },
      { nav: "/#/tools?tab=file_manager", settle: 700 },
      { waitFor: ".file-manager-page .v-list-item-title", label: "file-list" },
      { measure: {
          toolsPage: ".tools-page",
          toolsCards: ".tools-page .v-card",
          fileControls: ".file-manager-page .v-btn, .file-manager-page .v-field",
          fileText: ".file-manager-page .text-subtitle-1, .file-manager-page .text-caption, .file-manager-page .v-list-item-title, .file-manager-page .v-list-item-subtitle",
        }, hit: {
          fileRefreshHit: ".file-manager-page > .d-flex > .d-flex > .v-btn:first-child",
          fileNewFolderHit: ".file-manager-page > .d-flex > .d-flex > .v-btn:nth-child(2)",
        }, label: "left-file-manager", side: "left" },
      { nav: "/#/tools?tab=metadata_editor", settle: 700 },
      { waitFor: ".metadata-editor .meta-table tbody tr", label: "meta-rows" },
      { measure: {
          toolsPage: ".tools-page",
          metaControls: ".metadata-editor > .d-flex .v-field, .metadata-editor > .v-card .v-field",
          metaTableWrap: ".metadata-editor .v-table__wrapper",
          metaTable: ".metadata-editor .v-table",
        }, label: "left-metadata", side: "left" },
      ...metaInlineMenuSteps("left-asym-inline", "left"),
      { eval: `window.scrollTo({ left: 0, top: 0, behavior: "instant" }); void 0;`, settle: 250 },
      { nav: "/#/tools?tab=tasks", settle: 700 },
      { waitFor: ".audit-page", label: "audit-page" },
      { measure: {
          toolsPage: ".tools-page",
          taskControls: ".control-page > .v-card .v-field, .control-page > .v-card .v-btn, .control-page .manual-task-btn",
        }, hit: { taskLocalIngestHit: ".control-page .manual-task-btn:first-child" }, label: "left-tasks", side: "left" },
      { nav: "/#/xp", settle: 700 },
      { waitFor: ".xp-page", label: "xp-page" },
      { measure: {
          xpPage: ".xp-page",
          xpControls: ".xp-page .v-field, .xp-page .v-btn, .xp-page .v-switch, .xp-page .v-btn-toggle",
          xpChart: ".xp-page .xp-chart-scroll",
          xpTable: ".xp-page .v-table__wrapper",
        }, label: "left-xp", side: "left" },
    ],
  },
  {
    name: "tools-upload-1101-27",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "zh",
    rootOverflowCheck: true,
    steps: [
      { patchConfig: { REC_PREVIEW_DRAWER_SIDE: "right", DATA_UI_LANG: "zh" }, patchLang: "zh", label: "upload-config" },
      { nav: "/#/tools?tab=file_manager", settle: 700 },
      { waitFor: ".file-manager-page .v-list-item-title", label: "file-list" },
      { eval: `[...document.querySelectorAll(".tools-page .v-btn")]
        .find((b) => /上传到当前目录/.test(b.textContent || ""))?.click(); void 0;`, settle: 900 },
      { waitFor: ".local-upload-dialog", label: "upload-dialog" },
      { measure: {
          uploadModal: ".v-overlay__content.occ-modal--right",
          uploadCard: ".local-upload-dialog",
          uploadTable: ".local-upload-dialog .v-table__wrapper",
          uploadButtons: ".local-upload-dialog .v-btn",
          uploadDrop: ".upload-dropzone",
          uploadTexts: ".local-upload-dialog .text-body-2, .local-upload-dialog .text-caption, .local-upload-dialog .v-field-label, .local-upload-dialog .v-btn__content",
        }, hit: {
          uploadPickHit: ".local-upload-dialog .upload-actions .v-btn:first-child",
          uploadCancelHit: ".local-upload-dialog .v-card-actions .v-btn",
        }, label: "upload", side: "right" },
      { eval: `(async () => {
        document.querySelector(".local-upload-dialog .v-card-actions .v-btn")?.click();
        for (let i = 0; i < 25; i += 1) {
          if (!document.querySelector(".local-upload-dialog")) break;
          await new Promise((r) => setTimeout(r, 100));
        }
      })()`, settle: 200 },
      { checkOverlays: 0, label: "upload-closed" },
    ],
  },
  {
    name: "tools-xp-en-1101-27",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "en",
    rootOverflowCheck: true,
    steps: [
      { patchConfig: { REC_PREVIEW_DRAWER_SIDE: "right", DATA_UI_LANG: "en" }, patchLang: "en", label: "en-config" },
      { nav: "/#/tools?tab=file_manager", settle: 700 },
      { waitFor: ".file-manager-page .v-list-item-title", label: "file-list" },
      { measure: {
          toolsPage: ".tools-page",
          toolsCards: ".tools-page .v-card",
          fileControls: ".file-manager-page .v-btn, .file-manager-page .v-field",
          fileText: ".file-manager-page .text-subtitle-1, .file-manager-page .text-caption, .file-manager-page .v-list-item-title, .file-manager-page .v-list-item-subtitle, .file-manager-page .v-btn__content",
        }, hit: {
          fileRefreshHit: ".file-manager-page > .d-flex > .d-flex > .v-btn:first-child",
          fileNewFolderHit: ".file-manager-page > .d-flex > .d-flex > .v-btn:nth-child(2)",
        }, label: "en-file", side: "right" },
      { nav: "/#/tools?tab=metadata_editor", settle: 700 },
      { waitFor: ".metadata-editor .meta-table tbody tr", label: "meta-rows" },
      { measure: {
          toolsPage: ".tools-page",
          metaControls: ".metadata-editor > .d-flex .v-field, .metadata-editor > .v-card .v-field",
          metaTexts: ".metadata-editor > .d-flex .text-caption, .metadata-editor > .v-card .text-body-2, .metadata-editor > .v-card .text-subtitle-2, .metadata-editor > .v-card .v-alert, .metadata-editor > .v-card .v-messages__message, .metadata-editor > .v-card .v-btn__content",
          metaTableWrap: ".metadata-editor .v-table__wrapper",
          metaTable: ".metadata-editor .v-table",
        }, hit: {
          metaRefreshHit: ".metadata-editor > .d-flex .v-btn",
        }, label: "en-meta", side: "right" },
      { nav: "/#/tools?tab=tasks", settle: 700 },
      { waitFor: ".audit-page", label: "audit-page" },
      { measure: {
          toolsPage: ".tools-page",
          taskControls: ".control-page > .v-card .v-field, .control-page > .v-card .v-btn, .control-page .manual-task-btn",
          taskTexts: ".control-page > .v-card .text-subtitle-1, .control-page > .v-card .text-body-2, .control-page > .v-card .v-field-label, .control-page > .v-card .v-btn__content, .control-page > .v-card .v-messages__message",
        }, hit: {
          taskLocalIngestHit: ".control-page .manual-task-btn:first-child",
        }, label: "en-tasks", side: "right" },
      { nav: "/#/xp", settle: 700 },
      { waitFor: ".xp-page", label: "xp-page" },
      { measure: {
          xpPage: ".xp-page",
          xpCards: ".xp-page > .v-card",
          xpControls: ".xp-page .v-field, .xp-page .v-btn, .xp-page .v-switch, .xp-page .v-btn-toggle",
          xpFields: ".xp-page .v-field",
          xpTexts: ".xp-page .text-subtitle-1, .xp-page .text-body-2, .xp-page .v-field-label, .xp-page .v-btn__content, .xp-page .v-alert, .xp-page .v-messages__message",
          xpChart: ".xp-page .xp-chart-scroll",
          xpTable: ".xp-page .v-table__wrapper",
        }, label: "en-xp", side: "right" },
      { eval: SIDEBAR_SCROLL_TO(".xp-page .v-card:first-child .v-btn"), settle: 450 },
      { measure: {
          xpControls: ".xp-page .v-field, .xp-page .v-btn, .xp-page .v-switch, .xp-page .v-btn-toggle",
        }, hit: { xpResetHit: ".xp-page .v-card:first-child .v-btn" }, label: "en-xp-hit", side: "right" },
    ],
  },
  {
    name: "tools-fold-1101",
    vw: 1101, vh: 588, dpr: 2.5, touch: true,
    query: "?duo_hinge=27", route: "/#/dashboard", lang: "zh", fakePosture: true,
    rootOverflowCheck: true,
    steps: [
      { patchConfig: { REC_PREVIEW_DRAWER_SIDE: "right", DATA_UI_LANG: "zh" }, patchLang: "zh", label: "fold-config" },
      { nav: "/#/tools?tab=file_manager", settle: 700 },
      { waitFor: ".file-manager-page .v-list-item-title", label: "file-list" },
      { measure: {
          toolsPage: ".tools-page",
          fileControls: ".file-manager-page .v-btn",
        }, hit: {
          fileRefreshHit: ".file-manager-page > .d-flex > .d-flex > .v-btn:first-child",
        }, label: "continuous", side: "right" },
      { posture: "folded", settle: 600 },
      { assertEval: `!document.documentElement.classList.contains("duo-occluded") && !document.querySelector(".occ-dock-left, .occ-dock-right")`, label: "folded-clears-dock" },
      { measure: {
          toolsPage: ".tools-page",
          fileControls: ".file-manager-page .v-btn",
        }, hit: {
          fileRefreshHit: ".file-manager-page > .d-flex > .d-flex > .v-btn:first-child",
        }, label: "folded" },
      { posture: "continuous", settle: 600 },
      { measure: {
          toolsPage: ".tools-page",
          fileControls: ".file-manager-page .v-btn",
        }, hit: {
          fileRefreshHit: ".file-manager-page > .d-flex > .d-flex > .v-btn:first-child",
        }, label: "unfolded", side: "right" },
    ],
  },
  metaInlineScenario("tools-meta-inline-1101-27-left", { hand: "left", categoryScroll: 153, shots: true }),
  metaInlineScenario("tools-meta-inline-1101-27-right", { hand: "right", categoryScroll: 153, shots: true }),
  metaInlineScenario("tools-meta-inline-900-27-left", { vw: 900, hand: "left" }),
  metaInlineScenario("tools-meta-inline-asym-left", {
    hand: "left",
    segments: [{ left: 0, right: 450, width: 450 }, { left: 477, right: 1101, width: 624 }],
    shots: true,
  }),
  metaInlineScenario("tools-meta-inline-asym-right", {
    hand: "right",
    segments: [{ left: 0, right: 450, width: 450 }, { left: 477, right: 1101, width: 624 }],
  }),
  metaInlineScenario("zero-gap-1101-tools-meta-inline", { vw: 1101, zeroGapMode: "duo" }),
  metaInlineScenario("zero-gap-700-tools-meta-inline", { vw: 700, vh: 588, zeroGapMode: "foldable700" }),
];

// ZING-50 AB: validate scenario / combo selections BEFORE the skip gate so an
// empty or out-of-range selector always fails non-zero (`MATRIX_ONLY=unknown`
// and `MATRIX_COMBO_ONLY=99` must never look like a green empty run).
const requestedOnly = process.env.MATRIX_ONLY ? process.env.MATRIX_ONLY.split(",") : null;
const selectedScenarios = requestedOnly
  ? SCENARIOS.filter((s) => requestedOnly.includes(s.name))
  : SCENARIOS;
if (requestedOnly) {
  const unknownOnly = requestedOnly.filter((name) => !SCENARIOS.some((s) => s.name === name));
  if (unknownOnly.length || selectedScenarios.length === 0) {
    throw new Error(`MATRIX_ONLY selects no valid scenarios (requested=${requestedOnly.join(",")}, unknown=${unknownOnly.join(",")})`);
  }
}
if (process.env.MATRIX_COMBO_ONLY !== undefined) {
  const comboOnlyIndex = Number(process.env.MATRIX_COMBO_ONLY);
  const invalid = !Number.isInteger(comboOnlyIndex) || comboOnlyIndex < 0
    || selectedScenarios.some((s) => s.combos && comboOnlyIndex >= s.combos.length)
    || !selectedScenarios.some((s) => s.combos);
  if (invalid) {
    throw new Error(`MATRIX_COMBO_ONLY=${process.env.MATRIX_COMBO_ONLY} is invalid for the selected scenarios`);
  }
}
if (process.env.MATRIX_COMBOS !== undefined) {
  const comboCount = Number(process.env.MATRIX_COMBOS);
  if (!Number.isInteger(comboCount) || comboCount <= 0) {
    throw new Error(`MATRIX_COMBOS=${process.env.MATRIX_COMBOS} selects no combos (must be a positive integer)`);
  }
}

const TEMPLATE_INDEX = { auto: 0, phone: 1, tablet: 2, desktop: 3, duo: 4 };

async function openClient() {
  const version = await (await fetch(`${CDP_HOST}/json/version`, { signal: AbortSignal.timeout(4000) })).json();
  ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    const timer = setTimeout(() => j(new Error(`CDP websocket handshake timed out at ${CDP_HOST}`)), 5000);
    ws.onopen = () => { clearTimeout(timer); r(); };
    ws.onerror = (e) => { clearTimeout(timer); j(e); };
  });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === "Page.loadEventFired") {
      const rs = loadResolvers;
      loadResolvers = [];
      for (const r of rs) r();
    }
    if (msg.method === "Network.requestWillBeSent" && msg.params?.request?.url && /^https?:/i.test(msg.params.request.url)) {
      try {
        if (new URL(msg.params.request.url).origin !== allowed) foreignRequests.add(msg.params.request.url);
      } catch (_e) {
        foreignRequests.add(msg.params.request.url);
      }
      if ((!configValues || configGetPending) && /\/api\/config(?:\?|$)/.test(msg.params.request.url.split("#")[0])) {
        configNetId = msg.params.requestId;
      }
    }
    if (msg.method === "Fetch.requestPaused" && pausedHandler) {
      // A request can pause just as the scenario target closes; the failed
      // reply must not surface as an unhandled rejection after the test ends.
      pausedHandler(msg.params, msg.sessionId).catch(() => {});
      return;
    }
    if (msg.method === "Network.loadingFinished" && configGetPending && configNetId && msg.params.requestId === configNetId) {
      const sid = msg.sessionId;
      const rid = configNetId;
      configGetPending = null;
      configNetId = null;
      send("Network.getResponseBody", { requestId: rid }, sid).then((r) => {
        try {
          const body = JSON.parse(r.base64Encoded ? Buffer.from(r.body, "base64").toString("utf8") : r.body);
          configValues = body.values || {};
        } catch (_e) { /* a malformed config body just stays uncaptured */ }
      }).catch(() => { /* the body stays uncaptured */ });
    }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    }
  };
  return version;
}

async function login(evaluate) {
  const gate = await evaluate(`!!document.querySelector('input[autocomplete="username"]')`);
  if (!gate) return;
  await evaluate(`
    (() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      const u = document.querySelector('input[autocomplete="username"]');
      const p = document.querySelector('input[autocomplete="current-password"]');
      setter.call(u, ${JSON.stringify(CDP_USER)}); u.dispatchEvent(new Event("input", { bubbles: true }));
      setter.call(p, ${JSON.stringify(CDP_PASSWORD)}); p.dispatchEvent(new Event("input", { bubbles: true }));
      p.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    })()`);
  for (let i = 0; i < 60; i += 1) {
    const still = await evaluate(`!!document.querySelector('input[autocomplete="username"]')`);
    if (!still) break;
    await sleep(100);
  }
  if (await evaluate(`!!document.querySelector('input[autocomplete="username"]')`)) {
    throw new Error("login gate did not dismiss (invalid CDP credentials?)");
  }
  await sleep(400);
}

async function setLang(evaluate, lang) {
  await evaluate(`document.querySelector(".topbar-lang-btn")?.click(); void 0;`);
  await sleep(400);
  await evaluate(`[...document.querySelectorAll(".v-list-item")].find((el) => ${lang === "zh" ? "/中文/" : "/English/"}.test(el.textContent || ""))?.click(); void 0;`);
  await sleep(700);
  const title = await evaluate(`(document.querySelector(".topbar-lang-btn") || {}).title || ""`);
  return title === (lang === "zh" ? "切换语言" : "Switch language");
}

function rowsOf(rects) {
  const rows = {};
  for (const r of rects) (rows[Math.round(r.t)] ||= []).push(r);
  return Object.values(rows).map((rs) => [...rs].sort((a, b) => a.l - b.l));
}

// ZING-51: deterministic gallery fixtures for the geometry scenarios (the
// shared DB fixture is never written; only GET responses are fulfilled).
function mockFeedItems(count = 16, scope = "local") {
  const label = scope === "favorite" ? "Favorite" : scope === "history" ? "History" : "Local";
  return Array.from({ length: count }, (_, i) => ({
    id: `work:mock-feed-${scope}-${i + 1}`,
    source: "works",
    source_kind: "local",
    arcid: `mock-feed-${scope}-${i + 1}`,
    title: `Mock ${label} Gallery ${String(i + 1).padStart(2, "0")}`,
    official_title: `Mock ${label} Gallery ${String(i + 1).padStart(2, "0")}`,
    user_title: "",
    subtitle: "",
    tags: ["category:manga"],
    tags_translated: [],
    link_url: "",
    category: "manga",
    thumb_url: "",
    reader_url: "",
    score: 0,
    page_count: 12,
    meta: { read_time: null, eh_posted: null, date_added: null, lastreadtime: null, rating: null },
    raw: { rating: "", bookmark: 0 },
  }));
}

// ---------------------------------------------------------------------------
async function runScenario(sc, ctxId) {
  const log = { name: sc.name, checks: [], shots: [], failures: [] };
  // Per-scenario config capture: without this the previous scenario's
  // intercepted autosave (last combo's handedness, language) leaks into the
  // next scenario's served GET /api/config.
  configValues = null;
  configGetPending = null;
  foreignRequests.clear();
  unexpectedWrites.length = 0;
  authPostCount = 0;
  let foldedState = false;
  let setupWizardPhase = 0;
  let currentVw = sc.vw;
  let currentTouch = Boolean(sc.touch);
  let lastVw = null;
  const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId: ctxId });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p) => send(m, p, sessionId);
  const evaluate = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) throw new Error(`${sc.name}: ${JSON.stringify(r.exceptionDetails).slice(0, 200)}`);
    return r.result?.value;
  };

  try {
  await S("Page.enable");
  await S("Runtime.enable");
  await S("Network.enable");
  await S("Page.bringToFront");
  await S("Emulation.setDeviceMetricsOverride", { width: sc.vw, height: sc.vh, deviceScaleFactor: sc.dpr || 1, mobile: Boolean(sc.touch) });
  await S("Emulation.setTouchEmulationEnabled", sc.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await S("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: sc.touch ? "coarse" : "fine" }] });
  if (sc.segments) {
    await S("Page.addScriptToEvaluateOnNewDocument", { source: `window.getWindowSegments = () => ${JSON.stringify(sc.segments)};` });
  }
  if (sc.fakePosture) {
    // Inject a controllable devicePosture object so fold -> unfold is exercised
    // for real (the composable listens to its `change` event).
    await S("Page.addScriptToEvaluateOnNewDocument", { source: `
      (() => {
        const target = new EventTarget();
        window.__z48Posture = "continuous";
        Object.defineProperty(navigator, "devicePosture", {
          configurable: true,
          get: () => ({
            type: window.__z48Posture,
            addEventListener: (...a) => target.addEventListener(...a),
            removeEventListener: (...a) => target.removeEventListener(...a),
            dispatchEvent: (e) => target.dispatchEvent(e),
          }),
        });
        window.__z48SetPosture = (value) => {
          window.__z48Posture = value;
          target.dispatchEvent(new Event("change"));
        };
      })();
    ` });
  }
  const configRequest = (url) => /\/api\/config(?:\?|$)/.test(String(url).split("#")[0]);
  const jsonHeaders = [{ name: "content-type", value: "application/json" }];
  // Intercept ALL requests: foreign origins are blocked, config GETs are
  // captured / served with the forced language, config PUTs are fulfilled
  // locally (never stored), and any other non-GET write is fulfilled locally
  // and recorded so an accidental UI write fails instead of touching the DB.
  pausedHandler = async (params, sid) => {
    const req = params.request;
    const url = req.url || "";
    let originOk = true;
    try {
      if (/^https?:/i.test(url)) originOk = new URL(url).origin === allowed;
    } catch (_e) {
      originOk = false;
    }
    if (!originOk) {
      foreignRequests.add(url);
      await send("Fetch.failRequest", { requestId: params.requestId, errorReason: "BlockedByClient" }, sid).catch(() => {});
      return;
    }
    const method = String(req.method || "GET").toUpperCase();
    // ZING-51: deterministic read-only gallery fixtures (local / favorite /
    // history all reuse the grid); no write reaches the database.
    if (sc.mockFeed && method === "GET" && /\/api\/home\/(?:local|favorite|history)(?:\?|$)/.test(url.split("#")[0])) {
      const scope = /\/favorite(?:\?|$)/.test(url) ? "favorite" : /\/history(?:\?|$)/.test(url) ? "history" : "local";
      const items = mockFeedItems(Number(sc.mockFeed) || 16, scope);
      await send("Fetch.fulfillRequest", {
        requestId: params.requestId,
        responseCode: 200,
        responseHeaders: jsonHeaders,
        body: Buffer.from(JSON.stringify({ items, total: items.length, has_more: false })).toString("base64"),
      }, sid);
      return;
    }
    if (sc.setupWizard) {
      // ZING-49 wizard regression: simulate a first-run instance and the three
      // setup writes locally (nothing reaches the DB), so every wizard step --
      // including the admin-create and recovery-code steps -- is reachable on a
      // seeded test instance where an admin already exists.
      const isJsonGet = method === "GET" && /\/api\/(?:auth\/bootstrap|auth\/me|auth\/csrf|setup\/status)(?:\?|$)/.test(url);
      const isSetupPost = method === "POST" && /\/api\/(?:setup\/validate-db|auth\/register-admin|setup\/complete)(?:\?|$)/.test(url);
      if (isJsonGet) {
        let body = { ok: true };
        if (/\/api\/auth\/bootstrap(?:\?|$)/.test(url)) {
          body = setupWizardPhase >= 2
            ? { ok: true, db_ready: true, configured: true, initialized: false, user_configured: true, user_count: 1, is_admin_session: true, setup_required: false }
            : { ok: true, db_ready: true, configured: false, initialized: false, user_configured: false, user_count: 0, is_admin_session: false, setup_required: true };
        } else if (/\/api\/auth\/me(?:\?|$)/.test(url)) {
          body = { user: { uid: "u-setup", username: "setup-admin", role: "admin" } };
        } else if (/\/api\/auth\/csrf(?:\?|$)/.test(url)) {
          body = { csrf_token: "test-csrf-token" };
        } else if (/\/api\/setup\/status(?:\?|$)/.test(url)) {
          body = setupWizardPhase >= 2
            ? { initialized: false, user_configured: true }
            : { initialized: true, user_configured: true };
        }
        await send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: jsonHeaders,
          body: Buffer.from(JSON.stringify(body)).toString("base64"),
        }, sid);
        return;
      }
      if (isSetupPost) {
        let body = { ok: true };
        if (/\/api\/setup\/validate-db(?:\?|$)/.test(url)) {
          setupWizardPhase = Math.max(setupWizardPhase, 1);
        } else if (/\/api\/auth\/register-admin(?:\?|$)/.test(url)) {
          setupWizardPhase = 2;
          body = { user: { uid: "u-setup", username: "setup-admin", role: "admin" }, session: { csrf_token: "test-csrf-token" } };
        } else if (/\/api\/setup\/complete(?:\?|$)/.test(url)) {
          body = { ok: true, recovery_codes: ["TEST-CODE-ALPHA", "TEST-CODE-BETA"] };
        }
        await send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: jsonHeaders,
          body: Buffer.from(JSON.stringify(body)).toString("base64"),
        }, sid);
        return;
      }
      if (method === "GET" && /\/api\//.test(url)) {
        // The first-run page has no session yet: serve every supporting GET
        // locally so an anonymous 401 can never fire the auth-required event
        // over the wizard (a real first-run server allows these reads).
        let body = { ok: true };
        if (configRequest(url)) {
          body = {
            values: {
              REC_PREVIEW_UI_MODE: "auto", REC_PREVIEW_DRAWER_SIDE: "right",
              DATA_UI_LANG: langOverride || "zh", DATA_UI_THEME_MODE: "system",
              DATA_UI_THEME_PRESET: "modern", DATA_UI_THEME_OLED: false,
              DATA_UI_TIMEZONE: "UTC", READER_HIDE_APP_UI: true,
              POSTGRES_HOST: "zinglib-db-zing50", POSTGRES_PORT: 5432,
              POSTGRES_DB: "zinglib_library", POSTGRES_USER: "postgres",
              POSTGRES_PASSWORD: "", POSTGRES_SSLMODE: "prefer",
              REC_SHOW_JPN_TITLE: false, REC_USE_TRANSLATED_TAGS: true,
              SEARCH_TAG_SMART_ENABLED: false, SEARCH_TAG_HARD_FILTER: true,
              SEARCH_NL_ENABLED: false, SEARCH_FORCE_LLM: false,
            },
            secret_state: {}, meta: {},
          };
        } else if (/\/api\/config\/schema(?:\?|$)/.test(url)) {
          body = { schema: {} };
        } else if (/\/api\/models\/status(?:\?|$)/.test(url)) {
          body = { model: { siglip: { usable: false }, runtime_deps: { ready: false } }, download: {} };
        } else if (/\/api\/health(?:\?|$)/.test(url)) {
          body = { database: { ok: true } };
        } else if (/\/api\/home\/local(?:\?|$)/.test(url)) {
          body = { items: [], total: 0 };
        } else if (/\/api\/home\/favorite(?:\?|$)/.test(url)) {
          body = { items: [], total: 0 };
        } else if (/\/api\/home\/history(?:\?|$)|auth\/me|\/api\/home\/filter/.test(url)) {
          body = /\/api\/auth\/me(?:\?|$)/.test(url)
            ? { user: { uid: "u-setup", username: "setup-admin", role: "admin" } }
            : { items: [], total: 0 };
        }
        await send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: jsonHeaders,
          body: Buffer.from(JSON.stringify(body)).toString("base64"),
        }, sid);
        return;
      }
    }
    if (method === "PUT" && configRequest(url)) {
      let values = {};
      try {
        const raw = req.postData || "";
        let parsed = null;
        if (raw) {
          try { parsed = JSON.parse(raw); } catch (_e) {
            try { parsed = JSON.parse(Buffer.from(raw, "base64").toString("utf8")); } catch (_e2) { parsed = null; }
          }
        }
        values = parsed?.values || {};
      } catch (_e) {
        values = {};
      }
      configValues = { ...(configValues || {}), ...values };
      await send("Fetch.fulfillRequest", {
        requestId: params.requestId,
        responseCode: 200,
        responseHeaders: jsonHeaders,
        body: Buffer.from(JSON.stringify({ ok: true, saved_db: true })).toString("base64"),
      }, sid);
      return;
    }
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      if (method === "POST" && /\/api\/auth\/login(?:\?|$)/.test(url)) {
        // The UI login establishes a server session; it is the ONE permitted
        // server-side write (session row only, not user/config data).
        authPostCount += 1;
        await send("Fetch.continueRequest", { requestId: params.requestId }, sid);
      } else if (method === "POST" && /\/api\/(?:home\/search\/(?:text|hybrid|image(?:\/upload)?)|local-lib\/meta\/preview)(?:\?|$)/.test(url)) {
        // Known read-only search/preview POST endpoints are not writes.
        if (sc.mockSearch && /\/api\/home\/search\/(?:image(?:\/upload)?|hybrid)(?:\?|$)/.test(url)) {
          const item = {
            id: "work:mock-reader-search-1", source: "works", source_kind: "local",
            arcid: "local-mock-reader-search-1", title: "Mock Reader Search Result Item",
            official_title: "Mock Reader Search Result Item", user_title: "", subtitle: "",
            tags: ["category:manga"], tags_translated: [], link_url: "", category: "manga",
            thumb_url: "", reader_url: "", score: 0.9, page_count: 12,
            meta: { read_time: null, eh_posted: null, date_added: null, lastreadtime: null, rating: null },
            raw: { rating: "", bookmark: 0 },
          };
          await send("Fetch.fulfillRequest", {
            requestId: params.requestId,
            responseCode: 200,
            responseHeaders: jsonHeaders,
            body: Buffer.from(JSON.stringify({ items: [item], total: 1 })).toString("base64"),
          }, sid);
        } else {
          await send("Fetch.continueRequest", { requestId: params.requestId }, sid);
        }
      } else if (
        (method === "POST" && /\/api\/reader\/(?:[^/]+\/session|read-event|bookmark\/set|session\/[^/]+\/cursor)(?:\?|$)/.test(url))
        || (method === "DELETE" && /\/api\/reader\/session\/[^/]+\/?(?:\?|$)/.test(url))
      ) {
        // ZING-49 reader interactions: simulate the session/bookmark writes
        // locally (an empty session id keeps the status poll idle, and no row
        // reaches the shared DB).
        const sessionStart = /\/api\/reader\/[^/]+\/session(?:\?|$)/.test(url);
        await send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: jsonHeaders,
          body: Buffer.from(JSON.stringify(sessionStart ? { session_id: "" } : { ok: true })).toString("base64"),
        }, sid);
      } else {
        unexpectedWrites.push(`${method} ${url}`);
        await send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: jsonHeaders,
          body: Buffer.from(JSON.stringify({ ok: true })).toString("base64"),
        }, sid);
      }
      return;
    }
    if (method === "GET" && configRequest(url) && configValues) {
      // Serve the captured config with the scenario's language forced in, so a
      // route change cannot snap the interface back to the stored language.
      const body = { values: { ...configValues, DATA_UI_LANG: langOverride }, secret_state: {}, meta: {} };
      await send("Fetch.fulfillRequest", {
        requestId: params.requestId,
        responseCode: 200,
        responseHeaders: jsonHeaders,
        body: Buffer.from(JSON.stringify(body)).toString("base64"),
      }, sid);
    } else if (method === "GET" && configRequest(url) && !configGetPending) {
      configGetPending = true;
      await send("Fetch.continueRequest", { requestId: params.requestId }, sid);
    } else {
      await send("Fetch.continueRequest", { requestId: params.requestId }, sid);
    }
  };
  await S("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  langOverride = sc.lang || "zh";

  // Language + resolved-template + band assertions before any measurement.
  const assertState = async (at, tmplIdx) => {
    if (!sc.skipLogin && !sc.hideAppChrome) {
      const wantTitle = (sc.lang || "zh") === "zh" ? "切换语言" : "Switch language";
      const title = await evaluate(`(document.querySelector(".topbar-lang-btn") || {}).title || ""`);
      if (title !== wantTitle) log.failures.push(`${sc.name}/${at}: language not applied (title="${title}")`);
      if (await evaluate(`!document.querySelector(".topbar-lang-btn")`)) log.failures.push(`${sc.name}/${at}: topbar language button missing`);
    }
    if (tmplIdx !== undefined && tmplIdx !== null) {
      const word = TEMPLATE_WORDS[sc.lang || "zh"][tmplIdx];
      const sel = await evaluate(`(document.querySelector(".vo-card-row--five .vo-card.is-selected") || {}).textContent || ""`);
      if (!String(sel).includes(word)) log.failures.push(`${sc.name}/${at}: template not applied (selected="${String(sel).slice(0, 20)}")`);
    }
    const g = await evaluate(`window.__z48.geom()`);
    if (g.iw !== currentVw) log.failures.push(`${sc.name}/${at}: window innerWidth ${g.iw} != ${currentVw}`);
    if (g.vw <= 0 || g.vw > currentVw + 1) log.failures.push(`${sc.name}/${at}: clientWidth ${g.vw} out of range for ${currentVw}`);
    if (sc.expectActive !== undefined && g.active !== Boolean(sc.expectActive)) {
      log.failures.push(`${sc.name}/${at}: active=${g.active} expected=${Boolean(sc.expectActive)}`);
    }
    // ZING-51: the dynamic-hinge scenario rewrites the query in-place, so its
    // expectation follows the live address rather than the initial sc.query.
    const liveQuery = sc.dynamicHinge ? await evaluate(`location.search || ""`) : (sc.query || "");
    const hingeMatch = liveQuery.match(/duo_hinge=(\d+)/);
    const override = hingeMatch ? Number(hingeMatch[1]) : null;
    const seg = sc.segments;
    const expectedOccluded = (seg || (override !== null && override > 0)) && !foldedState;
    if (g.occluded !== expectedOccluded) {
      log.failures.push(`${sc.name}/${at}: occluded=${g.occluded} expected=${expectedOccluded}`);
    }
    if (expectedOccluded) {
      const expGap = seg ? Math.round(seg[1].left - seg[0].right) : override;
      const expL = seg ? Math.round(seg[0].width) : Math.floor((g.vw - expGap) / 2);
      const expR = seg ? Math.round(seg[1].width) : g.vw - expL - expGap;
      if (Math.round(g.gap) !== expGap) log.failures.push(`${sc.name}/${at}: gap ${g.gap} != ${expGap}`);
      if (Math.round(g.L) !== expL) log.failures.push(`${sc.name}/${at}: left width ${g.L} != ${expL}`);
      if (Math.round(g.R) !== expR) log.failures.push(`${sc.name}/${at}: right width ${g.R} != ${expR}`);
    } else if (g.gap !== 0 || g.L !== 0 || g.R !== 0) {
      log.failures.push(`${sc.name}/${at}: band variables leaked while unoccluded (${g.gap}/${g.L}/${g.R})`);
    }
  };

  const nav = async (path) => {
    const target = new URL(path || "/", BASE);
    if (sc.query) target.search = sc.query;
    const loadWait = new Promise((resolve) => loadResolvers.push(resolve));
    const navResult = await S("Page.navigate", { url: target.toString() });
    if (navResult && navResult.loaderId) {
      await Promise.race([loadWait, sleep(3000)]);
    } else {
      // Same-document hash navigation: let Vue's route watcher render.
      await sleep(350);
      for (const r of loadResolvers) r();
    }
    for (let i = 0; i < 50; i += 1) {
      if (await evaluate(`!!(document.querySelector(".topbar-lang-btn") || document.querySelector('input[autocomplete="username"]') || document.querySelector(".setup-wizard-wrap") || document.querySelector(".reader-root"))`)) break;
      await sleep(100);
    }
    if (await evaluate(`!document.querySelector('.topbar-lang-btn, input[autocomplete="username"], .setup-wizard-wrap, .reader-root')`)) {
      const snippet = await evaluate(`(document.body.innerHTML || "").replace(/\\s+/g, " ").slice(0, 600)`);
      throw new Error(`${sc.name}: page did not render nav or login gate after ${target} (${snippet})`);
    }
    const here = await evaluate(`location.origin`);
    if (here !== allowed) throw new Error(`${sc.name}: navigation landed on ${here}, expected ${allowed}`);
    await evaluate(PROBE);
    if (!sc.skipLogin) {
      if (await evaluate(`!!document.querySelector('input[autocomplete="username"]')`)) await login(evaluate);
      for (let i = 0; i < 50; i += 1) {
        if (await evaluate(`!!(document.querySelector(".topbar-lang-btn") || document.querySelector(".reader-root"))`)) break;
        await sleep(100);
      }
      if (await evaluate(`!!document.querySelector('input[autocomplete="username"]')`)) throw new Error(`${sc.name}: login gate did not dismiss`);
      // A cold-loaded tablet/phone page opens the overlay drawer with a scrim
      // over the content; tapping a nav entry dismisses it. Close it so hit
      // tests and trusted drags reach the page itself, as in normal use.
      for (let i = 0; i < 12; i += 1) {
        if (!(await evaluate(`!!document.querySelector(".v-navigation-drawer__scrim")`))) break;
        if (i === 0) await evaluate(`document.querySelector(".v-navigation-drawer__scrim")?.click(); void 0;`);
        await sleep(100);
      }
    }
    await evaluate(PROBE);
  };

  const geom = () => evaluate(`window.__z48.geom()`);
  const overlayState = () => evaluate(`window.__z48.overlayState()`);
  const rects = (sel) => evaluate(`window.__z48.rects(${JSON.stringify(sel)})`);
  const click = async (sel, settle = 600) => {
    await evaluate(`document.querySelector(${JSON.stringify(sel)})?.click()`);
    await sleep(settle);
  };
  // Trusted pointer click: the feed card and the tag chips answer to real
  // mouse events (their gesture bookkeeping ignores synthetic ones).
  const mouseClick = async (sel, settle = 700) => {
    const centre = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return [b.left + b.width / 2, b.top + b.height / 2];
    })()`);
    if (!Array.isArray(centre)) return false;
    await S("Input.dispatchMouseEvent", { type: "mousePressed", x: centre[0], y: centre[1], button: "left", clickCount: 1 });
    await S("Input.dispatchMouseEvent", { type: "mouseReleased", x: centre[0], y: centre[1], button: "left", clickCount: 1 });
    await sleep(settle);
    return true;
  };
  // Trusted hover (desktop template opens its preview ghost on mouseenter).
  const mouseMove = async (sel, settle = 500) => {
    const centre = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return [b.left + b.width / 2, b.top + b.height / 2];
    })()`);
    if (!Array.isArray(centre)) return false;
    await S("Input.dispatchMouseEvent", { type: "mouseMoved", x: centre[0], y: centre[1] });
    await sleep(settle);
    return true;
  };
  const waitFor = async (sel, label, tries = 30, record = true) => {
    for (let i = 0; i < tries; i += 1) {
      if (await evaluate(`!!document.querySelector(${JSON.stringify(sel)})`)) return true;
      await sleep(200);
    }
    if (record) log.failures.push(`${sc.name}/${label || sel}: required node ${sel} never appeared`);
    return false;
  };

  await nav(sc.route);
  if (sc.lang && !sc.hideAppChrome) {
    const ok = await setLang(evaluate, sc.lang);
    if (!ok) log.failures.push(`${sc.name}: setLang(${sc.lang}) did not stick`);
    await evaluate(PROBE);
  }
  if (sc.tmpl !== undefined || sc.hand) {
    await nav("/#/settings/general");
    if (sc.tmpl !== undefined) {
      await evaluate(`document.querySelector(".vo-card-row--five")?.querySelectorAll(".vo-card")[${sc.tmpl}]?.click()`);
      await sleep(700);
      await assertState(`${sc.name}-tmpl-set`, sc.tmpl);
    }
    if (sc.hand) {
      await evaluate(`
        (() => {
          const rows = [...document.querySelectorAll(".vo-card-row")];
          const hand = rows.find((r) => r.querySelectorAll(".vo-card").length === 2 && !r.className.includes("--five"));
          hand?.querySelectorAll(".vo-card")[${sc.hand === "left" ? 0 : 1}]?.click();
        })()`);
      await sleep(700);
    }
    await nav(sc.route);
  }

  const measureStep = async (step) => {
    await assertState(step.label, step.tmplIdx);
    const g = await geom();
    if (step.expectLayoutLeft !== undefined && Math.abs(g.layoutLeft - step.expectLayoutLeft) > 1) {
      log.failures.push(`${sc.name}/${step.label}: v-main layoutLeft ${g.layoutLeft} != expected ${step.expectLayoutLeft}`);
    }
    if (step.expectVwChange) {
      if (lastVw === null || g.vw >= lastVw) log.failures.push(`${sc.name}/${step.label}: clientWidth did not shrink with the scrollbar (${lastVw} -> ${g.vw})`);
    }
    lastVw = g.vw;
    const out = { geom: g, at: step.label, side: step.side || null };
    for (const [key, sel] of Object.entries(step.measure || {})) {
      if (sel === "__sliders__") out[key] = await evaluate(`window.__z48.sliders()`);
      else if (sel === "__values__") out[key] = await evaluate(`window.__z48.fieldValues()`);
      else if (sel === "__feedGrid__") out[key] = await evaluate(`window.__z48.feedGrid()`);
      else {
        out[key] = await rects(sel);
        // ZING-51 AB: declare the expected group shape / row width alongside
        // the measurement so missing/hidden cards cannot pass.
        if (key === "five") out.__fiveSelector = sel;
      }
    }
    if (step.feedRowCards !== undefined) out.__feedRowCards = Number(step.feedRowCards);
    for (const [key, sel] of Object.entries(step.hit || {})) out[`hit_${key}`] = await evaluate(`window.__z48.hit(${JSON.stringify(sel)})`);
    for (const [key, sel] of Object.entries(step.hitAll || {})) out[`hit_${key}`] = await evaluate(`window.__z48.hitAll(${JSON.stringify(sel)})`);
    for (const [key, sel] of Object.entries(step.hitScrollAll || {})) out[`hit_${key}`] = await evaluate(`window.__z48.hitAllScrolled(${JSON.stringify(sel)})`);
    log.checks.push(out);
  };

  const openTagExplore = async (tmpl) => {
    if (tmpl === TEMPLATE_INDEX.desktop) {
      // Desktop opens its preview ghost on hover, not on click.
      if (!(await mouseMove(".home-card", 700))) await waitFor(".home-card", "home-card");
      await waitFor(".desktop-hover-ghost .hover-tag", "desktop-preview-tag");
      await mouseClick(".desktop-hover-ghost .hover-tag", 900);
    } else {
      // The feed loads asynchronously after the route; wait for a card before
      // an actual pointer click at its centre.
      await waitFor(".home-card", "home-card", 50);
      await sleep(150);
      await mouseClick(".home-card", 900);
      if (process.env.MATRIX_DEBUG) {
        console.log("  [dbg] after card click", JSON.stringify(await evaluate(`({
          href: location.href,
          preview: document.querySelectorAll(".mobile-preview-fullscreen").length,
          hoverTag: document.querySelectorAll(".mobile-preview-fullscreen .hover-tag").length,
          desktopGhost: !!document.querySelector(".desktop-hover-ghost"),
          activeClass: document.documentElement.classList.contains("duo-active"),
          occ: document.documentElement.classList.contains("duo-occluded"),
        })`)));
      }
      await waitFor(".mobile-preview-fullscreen .hover-tag", "mobile-preview-tag", 40);
      await mouseClick(".mobile-preview-fullscreen .hover-tag", 900);
    }
    await waitFor(".tag-explore-shell", "tag-explore-shell", 40);
    await sleep(500);
  };

  let combos = sc.combos
    ? sc.combos.slice(0, Number(process.env.MATRIX_COMBOS || sc.combos.length))
    : [];
  if (sc.combos && process.env.MATRIX_COMBO_ONLY !== undefined) {
    const idx = Number(process.env.MATRIX_COMBO_ONLY);
    if (!Number.isInteger(idx) || idx < 0 || idx >= sc.combos.length) {
      throw new Error(`${sc.name}: MATRIX_COMBO_ONLY=${process.env.MATRIX_COMBO_ONLY} outside combos [0,${sc.combos.length - 1}]`);
    }
    combos = sc.combos[idx] ? [sc.combos[idx]] : [];
  }
  if (sc.combos && combos.length === 0) {
    throw new Error(`${sc.name}: no combos selected (MATRIX_COMBOS=${process.env.MATRIX_COMBOS || "all"}, MATRIX_COMBO_ONLY=${process.env.MATRIX_COMBO_ONLY ?? "unset"})`);
  }
  for (let ci = 0; ci < combos.length; ci += 1) {
    const [tmpl, hand] = combos[ci];
    await nav("/#/settings/general");
    if (!(await evaluate(`!!document.querySelector(".vo-card-row--five .vo-card")`))) {
      log.failures.push(`${sc.name}-combo-${tmpl}-${hand}: template row missing`);
    }
    await evaluate(`document.querySelector(".vo-card-row--five")?.querySelectorAll(".vo-card")[${tmpl}]?.click()`);
    await sleep(600);
    await assertState(`${sc.name}-combo-${tmpl}-${hand}`, tmpl);
    await evaluate(`
      (() => {
        const rows = [...document.querySelectorAll(".vo-card-row")];
        const hand = rows.find((r) => r.querySelectorAll(".vo-card").length === 2 && !r.className.includes("--five"));
        hand?.querySelectorAll(".vo-card")[${hand === "left" ? 0 : 1}]?.click();
      })()`);
    await sleep(600);
    await nav(sc.route);
    const tag = `${sc.name}-combo-${tmpl}-${hand}`;
    // TOP entry opens the filter sheet; the whole group (categories, tag
    // candidates, rating, apply/cancel) must sit on the hand's screen.
    await click(".home-filter-btn", 800);
    const filterOpen = await waitFor(".home-filter-content", `${tag}-filter-open`, 15);
    const filterContent = await rects(".home-filter-content");
    const filterKids = await rects(
      ".home-filter-content .v-field, .home-filter-content .v-btn, .home-filter-content .v-slider, .home-filter-content .v-chip, .home-filter-content .text-body-2, .home-filter-content .text-caption",
    );
    if (filterOpen && ci === 3 || filterOpen && ci === 7) {
      const r = await S("Page.captureScreenshot", { format: "png" });
      const file = `${tag}-filter-open.png`;
      writeFileSync(SHOTS + file, Buffer.from(r.data, "base64"));
      log.shots.push(file);
    }
    log.checks.push({ at: `${tag}-filter`, geom: await geom(), side: hand, filterContent, filterKids });
    // ZING-50 review suggestion: prefer a trusted pointer click and poll
    // generously; only fall back to a synthetic focus/click when a lingering
    // desktop hover ghost intercepted the pointer, then one last trusted retry
    // after a settle beat (never sleeps for the toast timeout).
    const openMenuAttempt = async (kind) => {
      await evaluate(`document.querySelector(".home-filter-content .v-autocomplete input")?.blur(); void 0;`);
      await sleep(150);
      if (kind === "trusted") await mouseClick(".home-filter-content .v-autocomplete .v-field", 600);
      else {
        await evaluate(`(() => {
          const input = document.querySelector(".home-filter-content .v-autocomplete input");
          input?.focus();
          input?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        })(); void 0;`);
        await sleep(450);
      }
      return waitFor(".home-filter-tag-menu", `${tag}-tag-menu`, 20, false);
    };
    let tagMenuOpen = await openMenuAttempt("trusted");
    if (!tagMenuOpen) tagMenuOpen = await openMenuAttempt("synthetic");
    if (!tagMenuOpen) tagMenuOpen = await openMenuAttempt("trusted");
    if (!tagMenuOpen) log.failures.push(`${sc.name}/${tag}: required node .home-filter-tag-menu never appeared`);
    log.checks.push({ at: `${tag}-tagmenu`, geom: await geom(), side: hand, tagMenu: await rects(".home-filter-tag-menu") });
    // Trusted Escape dismisses the Vuetify autocomplete menu reliably; a
    // synthetic KeyboardEvent is ignored by the overlay's key handler.
    await S("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await S("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(350);
    await evaluate(CLOSE_SHEET);
    for (let i = 0; i < 15; i += 1) {
      if (!(await overlayState()).real.length) break;
      await sleep(100);
    }
    // Real overlays leave the active class before Vuetify's leave transition finishes;
    // let the scrim/content stop intercepting pointers before the next action.
    await sleep(450);
    // TOP entry opens the sort dialog on the same screen.
    await click(".home-sort-btn", 700);
    const sortOpen = await waitFor(".home-sort-content", `${tag}-sort-open`, 15);
    const sortContent = await rects(".home-sort-content");
    const sortKids = await rects(".home-sort-content .v-radio, .home-sort-content .v-switch, .home-sort-content .v-btn");
    if (sortOpen && (ci === 3 || ci === 7)) {
      const r = await S("Page.captureScreenshot", { format: "png" });
      const file = `${tag}-sort-open.png`;
      writeFileSync(SHOTS + file, Buffer.from(r.data, "base64"));
      log.shots.push(file);
    }
    log.checks.push({ at: `${tag}-sort`, geom: await geom(), side: hand, sortContent, sortKids });
    await evaluate(CLOSE_SHEET);
    for (let i = 0; i < 20; i += 1) {
      if (!(await overlayState()).real.length) break;
      await sleep(100);
    }
    const ovState = await overlayState();
    if (ovState.real.length !== 0) log.failures.push(`${sc.name}/${tag}: ${ovState.real.length} real overlay(s) still active after closing (${JSON.stringify(ovState.real)}; snackbars=${JSON.stringify(ovState.snack)})`);
    await sleep(450);
    const pref = await evaluate(`(async () => {
      const r = await fetch("/api/config");
      const d = await r.json();
      return (d.values || {}).REC_PREVIEW_DRAWER_SIDE || "";
    })()`);
    if (pref !== hand) log.failures.push(`${sc.name}/${tag}: handedness preference ${pref} != ${hand} after closing`);
    // The explore drawer (and, on the phone presentation, its content column)
    // follows the hand's screen too.
    if (tmpl !== TEMPLATE_INDEX.phone) {
      await openTagExplore(tmpl);
      const d = (await rects(".tag-explore-shell"))[0];
      log.checks.push({ at: `${tag}-drawer`, geom: await geom(), side: hand, drawer: d ? [d] : [] });
      await mouseClick(".tag-explore-shell .mdi-filter-variant", 800);
      await waitFor(".tag-explore-filter-content", `${tag}-secondary-open`, 20);
      if (ci === 3 || ci === 7) {
        const r = await S("Page.captureScreenshot", { format: "png" });
        const file = `${tag}-secondary.png`;
        writeFileSync(SHOTS + file, Buffer.from(r.data, "base64"));
        log.shots.push(file);
      }
      await sleep(400);
      const s = (await rects(".tag-explore-filter-content"))[0];
      log.checks.push({ at: `${tag}-secondary`, geom: await geom(), side: hand, secondary: s ? [s] : [] });
      // Close the secondary dialog first so the drawer's close-all button is
      // reachable (the dialog's own scrim sits above the drawer).
      await evaluate(CLOSE_SHEET);
      for (let i = 0; i < 15; i += 1) {
        if (!(await overlayState()).real.length) break;
        await sleep(100);
      }
      const ovCheck = await overlayState();
      if (ovCheck.real.length) {
        log.failures.push(`${sc.name}/${tag}: secondary filter overlay did not close (real=${JSON.stringify(ovCheck.real)}; snackbars=${JSON.stringify(ovCheck.snack)})`);
      }
      await click(".tag-explore-shell .mdi-home-variant-outline", 500);
      for (let i = 0; i < 20; i += 1) {
        if (!(await evaluate(`!!document.querySelector(".tag-explore-shell")`))) break;
        await sleep(100);
      }
    } else {
      await openTagExplore(tmpl);
      const search = (await rects(".tag-explore-shell .tag-explore-search"))[0];
      log.checks.push({ at: `${tag}-phone-search`, geom: await geom(), side: hand, phoneSearch: search ? [search] : [] });
      await mouseClick(".tag-explore-shell .mdi-filter-variant", 800);
      await waitFor(".tag-explore-filter-content", `${tag}-phone-secondary-open`, 20);
      await sleep(400);
      log.checks.push({ at: `${tag}-phone-secondary`, geom: await geom(), side: hand, secondary: await rects(".tag-explore-filter-content") });
      await evaluate(CLOSE_SHEET);
      for (let i = 0; i < 15; i += 1) {
        if (!(await overlayState()).real.length) break;
        await sleep(100);
      }
      await click(".tag-explore-shell .mdi-home-variant-outline", 500);
      for (let i = 0; i < 20; i += 1) {
        if (!(await evaluate(`!!document.querySelector(".tag-explore-shell")`))) break;
        await sleep(100);
      }
    }
    // The closed drawer must be gone, and a full-screen phone sheet must not
    // leave the preview/overlay state behind.
    if (await evaluate(`!!document.querySelector(".tag-explore-shell")`)) {
      log.failures.push(`${sc.name}/${tag}: tag-explore-shell still mounted after home close`);
    }
  }

  for (const step of sc.steps) {
    if (step.nav) { await nav(step.nav); await sleep(step.settle ?? 300); continue; }
    if (step.eval) { await evaluate(step.eval); await sleep(step.settle ?? 350); continue; }
    if (step.click) { await click(step.click, step.settle ?? 600); continue; }
    if (step.mouse) { await mouseClick(step.mouse, step.settle ?? 700); continue; }
    if (step.touchHold) {
      const centre = await evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(step.touchHold)});
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return [b.left + b.width / 2, b.top + b.height / 2];
      })()`);
      if (!Array.isArray(centre)) log.failures.push(`${sc.name}/${step.label || "touchHold"}: target missing`);
      else {
        await S("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: centre[0], y: centre[1], id: 1 }] });
      }
      await sleep(step.holdMs ?? 620);
      continue;
    }
    if (step.touchCancel) {
      await S("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
      await sleep(step.settle ?? 450);
      continue;
    }
    if (step.waitFor) {
      await waitFor(step.waitFor, `${sc.name}/${step.label || "waitFor"}`);
      continue;
    }
    if (step.posture) {
      foldedState = step.posture === "folded";
      await evaluate(`window.__z48SetPosture(${JSON.stringify(step.posture)}); void 0;`);
      await sleep(step.settle ?? 400);
      continue;
    }
    if (step.resize) {
      const size = step.resize;
      currentVw = size.vw;
      currentTouch = Boolean(size.touch ?? sc.touch);
      await S("Emulation.setDeviceMetricsOverride", {
        width: size.vw, height: size.vh,
        deviceScaleFactor: size.dpr || sc.dpr || 1,
        mobile: currentTouch,
      });
      await S("Emulation.setTouchEmulationEnabled", currentTouch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      await S("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: currentTouch ? "coarse" : "fine" }] });
      await evaluate(`window.dispatchEvent(new Event("resize")); void 0;`);
      await sleep(step.settle ?? 500);
      continue;
    }
    if (step.closeSheet) {
      await evaluate(CLOSE_SHEET);
      await sleep(step.settle ?? 500);
      continue;
    }
    if (step.checkOverlays !== undefined) {
      const st = await overlayState();
      if (st.real.length !== step.checkOverlays) {
        log.failures.push(`${sc.name}/${step.label}: ${st.real.length} real overlay(s) active, expected ${step.checkOverlays} (real=${JSON.stringify(st.real)}; snackbars=${JSON.stringify(st.snack)})`);
      }
      continue;
    }
    if (step.checkSnackbar) {
      const present = await evaluate(`!!document.querySelector(".v-snackbar")`);
      if (!present) log.failures.push(`${sc.name}/${step.label}: snackbar toast disappeared before the real overlay closed / while it was open`);
      continue;
    }
    if (step.injectSnackbar) {
      // Deterministic active Vuetify-style snackbar overlay: exact class set
      // observed from the real toast (v-overlay--active + v-snackbar), so the
      // CSS quick-fab rule and overlay counter can be tested under load-free
      // conditions without waiting for an async API error or its 3s timeout.
      await evaluate(`(() => {
        let el = document.getElementById("z48-test-snackbar");
        if (!el) {
          el = document.createElement("div");
          el.id = "z48-test-snackbar";
          el.className = "v-overlay v-overlay--active v-snackbar v-snackbar--active v-snackbar--bottom v-snackbar--center";
          for (const [prop, value] of [
            ["position", "fixed"], ["inset", "auto"], ["left", "50%"], ["right", "auto"], ["top", "auto"], ["bottom", "14px"],
            ["width", "auto"], ["height", "auto"], ["max-width", "220px"], ["margin", "0"], ["transform", "translateX(-50%)"],
            ["z-index", "99999"], ["padding", "6px 10px"], ["background", "#222"], ["color", "#fff"], ["border-radius", "4px"],
            ["font-size", "12px"], ["line-height", "1.4"], ["text-align", "center"], ["pointer-events", "none"],
          ]) el.style.setProperty(prop, value, "important");
          el.textContent = "local thumbnail missing";
          document.body.appendChild(el);
        }
      })(); void 0;`);
      await sleep(120);
      continue;
    }
    if (step.prefCheck !== undefined) {
      const pref = await evaluate(`(async () => {
        const r = await fetch("/api/config");
        const d = await r.json();
        return (d.values || {}).REC_PREVIEW_DRAWER_SIDE || "";
      })()`);
      if (pref !== step.prefCheck) log.failures.push(`${sc.name}/${step.label}: handedness preference ${pref} != ${step.prefCheck}`);
      continue;
    }
    if (step.unlockSearch) {
      // Unlock the tuning sliders and wait until the lock icon leaves the page.
      await evaluate(`document.querySelector(".settings-body .v-btn .mdi-lock")?.closest("button")?.click(); void 0;`);
      for (let i = 0; i < 20; i += 1) {
        if (!(await evaluate(`!!document.querySelector(".settings-body .v-btn .mdi-lock")`))) break;
        await sleep(100);
      }
      if (await evaluate(`!!document.querySelector(".settings-body .v-btn .mdi-lock")`)) {
        log.failures.push(`${sc.name}/${step.label}: search settings did not unlock`);
      }
      await sleep(300);
      continue;
    }
    if (step.sliderKeys || step.sliderSuite) {
      await assertState(`${sc.name}/${step.label}`);
      // The search page ships locked: unlock if a previous step has not done so.
      if (await evaluate(`!!document.querySelector(".settings-body .v-btn .mdi-lock")`)) {
        await evaluate(`document.querySelector(".settings-body .v-btn .mdi-lock")?.closest("button")?.click(); void 0;`);
        await sleep(400);
      }
      const count = await evaluate(`document.querySelectorAll(".settings-body .v-slider").length`);
      if (count !== 19) log.failures.push(`${sc.name}/${step.label}: expected 19 tuning sliders, found ${count}`);
      const indices = step.deep ? Array.from({ length: count }, (_, i) => i) : [0];
      const readSlider = (idx) => evaluate(`(() => {
        const s = [...document.querySelectorAll(".settings-body .v-slider")][${idx}];
        if (!s) return null;
        const track = s.querySelector(".v-slider-track__background") || s.querySelector(".v-slider-track");
        const thumb = s.querySelector(".v-slider-thumb");
        const label = s.querySelector(".v-slider__label");
        const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), cx: Math.round((r.left + r.right) / 2), cy: Math.round(r.top + r.height / 2) }; };
        return {
          label: label ? (label.textContent || "").trim() : "",
          track: rect(track), thumb: rect(thumb),
          value: thumb ? thumb.getAttribute("aria-valuenow") : null,
          min: thumb ? thumb.getAttribute("aria-valuemin") : null,
          max: thumb ? thumb.getAttribute("aria-valuemax") : null,
        };
      })()`);
      // The thumb has a 0.3s CSS transition; a background target can delay the
      // frame, so wait until the rect actually reaches the endpoint instead of
      // sleeping a fixed duration.
      const waitAtEdge = async (idx, side) => {
        for (let i = 0; i < 50; i += 1) {
          const cur = await readSlider(idx);
          if (cur && cur.track && cur.thumb) {
            const edge = side === "min" ? cur.track.l : cur.track.r;
            if (Math.abs(cur.thumb.cx - edge) <= 2.5) return cur;
          }
          await sleep(60);
        }
        return readSlider(idx);
      };
      const key = async (idx, name, code, side) => {
        await S("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name, windowsVirtualKeyCode: code });
        await S("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code });
        return waitAtEdge(idx, side);
      };
      const dragTo = async (idx, side) => {
        const before = await readSlider(idx);
        if (!before || !before.track || !before.thumb) return null;
        if (process.env.MATRIX_DEBUG) {
          const hit = await evaluate(`(() => { const el = document.elementFromPoint(${before.thumb.cx}, ${before.thumb.cy}); return el ? (el.className || el.tagName) : "none"; })()`);
          console.log(`  [dbg] drag[${idx}] ${side} thumb=(${before.thumb.cx},${before.thumb.cy}) track=${JSON.stringify(before.track)} hit=${hit}`);
        }
        const y = before.thumb.cy;
        const x0 = before.thumb.cx;
        // Overshoot slightly past the endpoint so Vuetify's pixel rounding
        // lands exactly on min / max (pointer coordinates are clamped).
        const x1 = side === "min" ? before.track.l - 8 : before.track.r + 8;
        await S("Input.dispatchMouseEvent", { type: "mousePressed", x: x0, y, button: "left", buttons: 1, clickCount: 1 });
        await S("Input.dispatchMouseEvent", { type: "mouseMoved", x: (x0 + x1) / 2, y, button: "left", buttons: 1 });
        await S("Input.dispatchMouseEvent", { type: "mouseMoved", x: x1, y, button: "left", buttons: 1 });
        await S("Input.dispatchMouseEvent", { type: "mouseReleased", x: x1, y, button: "left", buttons: 0, clickCount: 1 });
        await sleep(100);
        return waitAtEdge(idx, side);
      };
      const suite = [];
      for (const idx of indices) {
        await evaluate(`[...document.querySelectorAll(".settings-body .v-slider")][${idx}]?.scrollIntoView({ block: "center" }); void 0;`);
        await sleep(120);
        await evaluate(`[...document.querySelectorAll(".settings-body .v-slider")][${idx}]?.querySelector(".v-slider-thumb")?.focus(); void 0;`);
        const before = await readSlider(idx);
        const kbMin = await key(idx, "Home", 36, "min");
        const kbMax = await key(idx, "End", 35, "max");
        let dragMin = null;
        let dragMax = null;
        if (step.deep) {
          dragMin = await dragTo(idx, "min");
          dragMax = await dragTo(idx, "max");
        }
        if (process.env.MATRIX_DEBUG) {
          console.log(`  [dbg] slider[${idx}] before=${before?.value} kbMin=${kbMin?.value} kbMax=${kbMax?.value} dragMin=${dragMin?.value} dragMax=${dragMax?.value} track=${JSON.stringify(kbMin?.track)}`);
        }
        suite.push({ idx, before, kbMin, kbMax, dragMin, dragMax });
      }
      log.checks.push({ at: `${sc.name}/${step.label}`, geom: await geom(), sliderDeep: Boolean(step.deep), sliderSuite: suite });
      continue;
    }
    if (step.measure) { await measureStep(step); continue; }
    if (step.patchConfig) {
      const patch = JSON.stringify(step.patchConfig);
      const ok = await evaluate(`(async () => {
        const app = document.querySelector("#app").__vue_app__;
        const pinia = app?.config?.globalProperties?.$pinia;
        const store = pinia?._s?.get("settings");
        if (!store) return false;
        Object.assign(store.config, ${patch});
        if (typeof store.saveConfig === "function") await store.saveConfig();
        return true;
      })()`);
      if (!ok) log.failures.push(`${sc.name}/${step.label || "patchConfig"}: settings store unavailable`);
      if (step.patchLang) {
        await evaluate(`document.querySelector("#app").__vue_app__?.config?.globalProperties?.$pinia?._s?.get("layout")?.setLangValue(${JSON.stringify(step.patchLang)}); void 0;`);
      }
      await sleep(step.settle ?? 450);
      continue;
    }
    if (step.mouseJS) {
      const centre = await evaluate(step.mouseJS);
      if (Array.isArray(centre)) {
        await S("Input.dispatchMouseEvent", { type: "mousePressed", x: centre[0], y: centre[1], button: "left", clickCount: 1 });
        await S("Input.dispatchMouseEvent", { type: "mouseReleased", x: centre[0], y: centre[1], button: "left", clickCount: 1 });
        await sleep(step.settle ?? 600);
      } else if (!step.optional) {
        log.failures.push(`${sc.name}/${step.label || "mouseJS"}: target point missing`);
      }
      continue;
    }
    if (step.keyPress) {
      const vk = step.keyPress === "Escape" ? 27 : 0;
      await S("Input.dispatchKeyEvent", { type: "keyDown", key: step.keyPress, code: step.keyPress, windowsVirtualKeyCode: vk });
      await S("Input.dispatchKeyEvent", { type: "keyUp", key: step.keyPress, code: step.keyPress, windowsVirtualKeyCode: vk });
      await sleep(step.settle ?? 500);
      continue;
    }
    if (step.assertEval) {
      const value = await evaluate(step.assertEval);
      if (!value) log.failures.push(`${sc.name}/${step.label}: assertion failed ${step.assertEval}`);
      continue;
    }
    if (step.wheelSliderDrag) {
      await assertState(`${sc.name}/${step.label}`);
      const read = `(() => {
        const s = document.querySelector(".wheel-slider-bottom .v-slider");
        if (!s) return null;
        const track = s.querySelector(".v-slider-track__background") || s.querySelector(".v-slider-track");
        const thumb = s.querySelector(".v-slider-thumb");
        const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: +r.left.toFixed(1), r: +r.right.toFixed(1), cx: +(r.left + r.width / 2).toFixed(1), cy: +(r.top + r.height / 2).toFixed(1) }; };
        return { track: rect(track), thumb: rect(thumb) };
      })()`;
      const before = await evaluate(read);
      if (!before?.track || !before?.thumb) {
        log.failures.push(`${sc.name}/${step.label}: wheel slider track/thumb missing`);
        continue;
      }
      const y = before.thumb.cy;
      const x0 = before.thumb.cx;
      const x1 = before.track.r + 10;
      await S("Input.dispatchMouseEvent", { type: "mousePressed", x: x0, y, button: "left", buttons: 1, clickCount: 1 });
      await S("Input.dispatchMouseEvent", { type: "mouseMoved", x: (x0 + x1) / 2, y, button: "left", buttons: 1 });
      await S("Input.dispatchMouseEvent", { type: "mouseMoved", x: x1, y, button: "left", buttons: 1 });
      await S("Input.dispatchMouseEvent", { type: "mouseReleased", x: x1, y, button: "left", buttons: 0, clickCount: 1 });
      // ZING-51 AB: the thumb's CSS transition (0.3s) and any responsive layout
      // settle must finish before judging its endpoint; poll until it reaches
      // the track edge (same assertion below) instead of a fixed 220ms sleep.
      let after = null;
      for (let wait = 0; wait < 20; wait += 1) {
        after = await evaluate(read);
        if (after?.thumb && after?.track && Math.abs(after.thumb.cx - after.track.r) <= 2.5) break;
        await sleep(100);
      }
      log.checks.push({
        at: `${sc.name}/${step.label}`,
        geom: await geom(),
        side: step.side || null,
        wheelSliderTrackBefore: [{ l: before.track.l, r: before.track.r, txt: "wheel-track" }],
        wheelSliderThumbBefore: [{ l: before.thumb.l, r: before.thumb.r, txt: "wheel-thumb-min", cx: before.thumb.cx, cy: before.thumb.cy }],
        wheelSliderThumbAfter: after?.thumb ? [{ l: after.thumb.l, r: after.thumb.r, txt: "wheel-thumb-max", cx: after.thumb.cx, cy: after.thumb.cy }] : [],
        hit_wheelThumbAfter: await evaluate(`window.__z48.hit(".wheel-slider-bottom .v-slider-thumb")`),
      });
      continue;
    }
    if (step.shot) {
      const r = await S("Page.captureScreenshot", { format: "png" });
      const file = `${sc.name}-${step.shot}.png`;
      writeFileSync(SHOTS + file, Buffer.from(r.data, "base64"));
      log.shots.push(file);
      continue;
    }
  }

  // Shot distinctness inside a scenario (the delivery round shipped two
  // byte-identical PNGs for different steps).
  const hashes = new Map();
  for (const shot of log.shots) {
    const h = createHash("sha256").update(readFileSync(SHOTS + shot)).digest("hex");
    if (hashes.has(h)) log.failures.push(`duplicate screenshot ${shot} == ${hashes.get(h)}`);
    hashes.set(h, shot);
  }
  for (const url of foreignRequests) log.failures.push(`${sc.name}: foreign-origin request blocked (${url})`);
  for (const w of unexpectedWrites) log.failures.push(`${sc.name}: unexpected non-GET write intercepted (${w})`);
  if (sc.skipLogin && authPostCount !== 0) log.failures.push(`${sc.name}: unexpected login POST on a skipLogin scenario`);

  } finally {
    // Always clean up the scenario's target, even when a step throws, while
    // the caller still owns/disposes the browser context in its own finally.
    await send("Target.closeTarget", { targetId }).catch(() => {});
  }
  return log;
}

// ---------------------------------------------------------------------------
function assertScenario(log, sc) {
  for (const c of log.checks) {
    const g = c.geom;
    const seamL = g.L;
    const seamR = g.L + g.gap;
    const crosses = (r) => g.occluded && g.gap > 0 && r.l < seamR - 0.5 && r.r > seamL + 0.5;
    if (sc.rootOverflowCheck) {
      if (g.scrollW > g.vw + 1) log.failures.push(`${log.name}/${c.at}: root horizontal overflow scrollW=${g.scrollW} > clientW=${g.vw}`);
      if (g.bodyScrollW > g.vw + 1) log.failures.push(`${log.name}/${c.at}: body horizontal overflow scrollW=${g.bodyScrollW} > clientW=${g.vw}`);
      if (Math.abs(g.scrollX || 0) > 0.1) log.failures.push(`${log.name}/${c.at}: scrollX=${g.scrollX} shifted horizontally (overflow masked by scrollIntoView)`);
    }
    const wrap = c.tabsWrapper && c.tabsWrapper[0];
    const wrapClips = Boolean(wrap && wrap.r <= seamL + 0.5);
    for (const [key, list] of Object.entries(c)) {
      if (!Array.isArray(list) || key === "geom" || key.startsWith("hit_") || key === "sliders" ||
          key === "sliderSuite" || key === "sliderDeep" || key === "side" || key === "fieldValues" ||
          key === "feedGrid" || key === "five") continue;
      if (list.length === 0) {
        log.failures.push(`${log.name}/${c.at}: ${key} returned an EMPTY measurement`);
        continue;
      }
      for (const r of list) {
        if (key === "tabs" && wrapClips) continue;
        if (!sc?.crossingAllowed && crosses(r)) log.failures.push(`${log.name}/${c.at}: ${key} "${r.txt}" [${r.l},${r.r}] crosses band [${seamL},${seamR}]`);
        if (key === "textLines" && r.clipped && !(r.truncate && !r.clipBy)) {
          log.failures.push(`${log.name}/${c.at}: ${key} "${r.txt}" [${r.l},${r.r}] CLIPPED${r.clipBy ? ` by ${r.clipBy}` : ""} (scrollW=${r.scrollW} clientW=${r.clientW})`);
        }
      }
    }
    for (const [k, v] of Object.entries(c)) {
      if (k.startsWith("hit_")) {
        if (!Array.isArray(v) || v.length === 0) log.failures.push(`${log.name}/${c.at}: ${k} missing hit result ${JSON.stringify(v)}`);
        else if (v.some((x) => x !== true)) log.failures.push(`${log.name}/${c.at}: ${k} inner-edge miss ${JSON.stringify(v)}`);
      }
    }
    // Sheet / drawer side contract: whatever carries a --left/--right modifier
    // must sit wholly inside that screen.
    for (const key of [
      "filterContent", "tagMenu", "sortContent", "drawer", "secondary", "displayMenu", "phoneSearch", "quickSearchContent", "imageSearchContent",
      // ZING-49 wide-panel contract keys
      "wheel", "wheelClip", "wheelSlider", "wheelTrack", "wheelThumb", "wheelProgress", "wheelCurrent", "wheelActive", "wheelThumbMax",
      "wheelSliderTrackBefore", "wheelSliderThumbBefore", "wheelSliderThumbAfter",
      "topbar", "title", "qsTrigger", "qsPanel", "qsMenu", "qsLabels", "qsFields", "qsMenuItems", "loadCard", "loadBtn", "loadText",
      "leftDoublePage", "rightDoublePage",
      "endHint", "endBtn", "endRecs", "endRail", "endTitle", "endInline", "inlineHint", "inlineRecs", "inlineBtn",
      "continuousRetry",
      "lpSheet", "lpReturn", "lpField", "lpButtons", "lpResults", "lpCard", "lpItems",
      "previewModal", "previewCard", "previewActions", "previewButtons", "previewFields",
      "loginCard", "loginFields", "loginButtons", "loginAlerts", "loginLabels", "loginText",
      "wizardSafe", "wizardArrow", "wizardWelcome", "wizardTexts", "wizardFields", "wizardLabels", "wizardButtons", "wizardSwitches", "recoveryCodes",
      "toolsPage", "toolsCards", "toolsControls", "toolsFields", "toolsLabels", "toolsButtons", "toolsTexts", "toolsHit",
      "toolsModal", "toolsModalFields", "toolsModalButtons", "toolsModalLabels", "toolsModalTexts",
      "uploadModal", "uploadCard", "uploadTable", "uploadButtons", "uploadFields", "uploadTexts", "uploadDrop",
      "changelogModal", "changelogCard", "changelogBody", "changelogButtons", "changelogTitle", "changelogItems",
      "xpPage", "xpCards", "xpControls", "xpFields", "xpLabels", "xpButtons", "xpTexts", "xpChart", "xpTable", "xpDendro",
      "auditPager", "auditPagerBtns", "auditButtons", "auditFields", "auditLabels", "auditTexts", "logView", "logHeader", "logInput", "logButtons", "auditTable",
      "fileControls", "fileFields", "fileButtons", "fileLabels", "fileBreadcrumbs", "fileListTitles", "fileListSubs", "fileText",
      "metaControls", "metaFields", "metaLabels", "metaButtons", "metaTexts", "metaTableWrap", "metaTable", "metaPager", "metaBulkControls",
      "inlineMenu", "inlineMenuItems", "inlineMenuText",
      "taskControls", "taskFields", "taskLabels", "taskButtons", "taskTexts",
      "topbarMenu", "topbarList", "topbarItems", "topbarButtons", "topbarTitleText", "toast", "toastText",
    ]) {
      const side = c.side;
      if (!side) continue;
      for (const r of c[key] || []) {
        if (side === "left" && r.r > seamL + 0.5) log.failures.push(`${log.name}/${c.at}: ${key} [${r.l},${r.r}] not inside left screen [0,${seamL}]`);
        if (side === "right" && r.l < seamR - 0.5) log.failures.push(`${log.name}/${c.at}: ${key} [${r.l},${r.r}] not inside right screen [${seamR},${g.vw}]`);
      }
    }
    for (const key of ["filterKids", "sortKids", "quickKids", "imageKids"]) {
      const side = c.side;
      if (!side) continue;
      for (const r of c[key] || []) {
        if (side === "left" && (r.l < -0.5 || r.r > seamL + 0.5)) log.failures.push(`${log.name}/${c.at}: ${key} "${r.txt}" [${r.l},${r.r}] not inside left screen [0,${seamL}]`);
        if (side === "right" && (r.l < seamR - 0.5 || r.r > g.vw + 0.5)) log.failures.push(`${log.name}/${c.at}: ${key} "${r.txt}" [${r.l},${r.r}] not inside right screen [${seamR},${g.vw}]`);
      }
    }
    // ZING-50 review: visible input values must fit their own control (no
    // silent scroll clipping), stay inside the single screen, and never be
    // covered by a wrapped field label.
    if (Array.isArray(c.fieldValues)) {
      for (const v of c.fieldValues) {
        if (g.occluded && v.r > seamL + 0.5) log.failures.push(`${log.name}/${c.at}: input value "${v.val}" [${v.l},${v.r}] leaves left screen [0,${seamL}]`);
        if (v.val && v.scrollW > v.clientW + 1) log.failures.push(`${log.name}/${c.at}: input value "${v.val}" clipped (scrollW=${v.scrollW} clientW=${v.clientW})`);
        if (g.occluded && v.labelBottom !== null && v.labelBottom > v.t + 0.5) log.failures.push(`${log.name}/${c.at}: label "${v.labelText}" bottom ${v.labelBottom} overlaps input of "${v.val}" top ${v.t}`);
      }
    }
    // Slider contract: every slider keeps a real track, its label line clear of
    // the band and its thumb inside the track.
    if (c.sliders) {
      if (c.sliders.length !== 19) log.failures.push(`${log.name}/${c.at}: expected 19 sliders, found ${c.sliders ? c.sliders.length : 0}`);
      for (const s of c.sliders) {
        if (!s.track || s.track[1] - s.track[0] < 60) log.failures.push(`${log.name}/${c.at}: slider "${s.label}" track width ${s.track ? s.track[1] - s.track[0] : 0} < 60`);
        if (s.labelRect && crosses({ l: s.labelRect[0], r: s.labelRect[1] })) log.failures.push(`${log.name}/${c.at}: slider label "${s.label}" [${s.labelRect[0]},${s.labelRect[1]}] crosses band`);
        // The thumb's CENTRE rides the track endpoints (the glyph overhangs
        // both ends by half its width by design).
        if (s.track && s.thumb) {
          const centre = (s.thumb[0] + s.thumb[1]) / 2;
          if (centre < s.track[0] - 1 || centre > s.track[1] + 1) {
            log.failures.push(`${log.name}/${c.at}: slider thumb centre ${centre} outside track [${s.track[0]},${s.track[1]}]`);
          }
        }
      }
    }
    if (c.sliderSuite) {
      if (!Array.isArray(c.sliderSuite) || c.sliderSuite.length === 0) {
        log.failures.push(`${log.name}/${c.at}: sliderSuite returned EMPTY`);
      } else {
        if (c.sliderDeep && c.sliderSuite.length !== 19) {
          log.failures.push(`${log.name}/${c.at}: deep slider suite expected 19 sliders, found ${c.sliderSuite.length}`);
        }
        for (const s of c.sliderSuite) {
          const track = s.kbMin && s.kbMin.track;
          if (!track || !s.kbMin || !s.kbMax || !s.kbMin.thumb || !s.kbMax.thumb) {
            log.failures.push(`${log.name}/${c.at}: slider[${s.idx}] lost track/thumb during keyboard check`);
            continue;
          }
          if (track.r - track.l < 60) log.failures.push(`${log.name}/${c.at}: slider[${s.idx}] track ${track.r - track.l} < 60`);
          const near = (thumb, x) => Math.abs(thumb.cx - x) <= 2.5;
          if (!near(s.kbMin.thumb, track.l)) log.failures.push(`${log.name}/${c.at}: slider[${s.idx}] Home thumb cx ${s.kbMin.thumb.cx} not at track left ${track.l}`);
          if (!near(s.kbMax.thumb, track.r)) log.failures.push(`${log.name}/${c.at}: slider[${s.idx}] End thumb cx ${s.kbMax.thumb.cx} not at track right ${track.r}`);
          if (Math.abs(Number(s.kbMin.value) - Number(s.kbMin.min)) > 1e-6) log.failures.push(`${log.name}/${c.at}: slider[${s.idx}] Home value ${s.kbMin.value} != min ${s.kbMin.min}`);
          if (Math.abs(Number(s.kbMax.value) - Number(s.kbMax.max)) > 1e-6) log.failures.push(`${log.name}/${c.at}: slider[${s.idx}] End value ${s.kbMax.value} != max ${s.kbMax.max}`);
          if (c.sliderDeep) {
            if (!s.dragMin || !s.dragMax || !s.dragMin.thumb || !s.dragMax.thumb) {
              log.failures.push(`${log.name}/${c.at}: slider[${s.idx}] drag endpoints missing`);
              continue;
            }
            if (!near(s.dragMin.thumb, track.l)) log.failures.push(`${log.name}/${c.at}: slider[${s.idx}] drag-min thumb cx ${s.dragMin.thumb.cx} not at ${track.l}`);
            if (!near(s.dragMax.thumb, track.r)) log.failures.push(`${log.name}/${c.at}: slider[${s.idx}] drag-max thumb cx ${s.dragMax.thumb.cx} not at ${track.r}`);
            if (Math.abs(Number(s.dragMin.value) - Number(s.kbMin.min)) > 1e-6) log.failures.push(`${log.name}/${c.at}: slider[${s.idx}] drag-min value ${s.dragMin.value} != min ${s.kbMin.min}`);
            if (Math.abs(Number(s.dragMax.value) - Number(s.kbMax.max)) > 1e-6) log.failures.push(`${log.name}/${c.at}: slider[${s.idx}] drag-max value ${s.dragMax.value} != max ${s.kbMax.max}`);
          }
        }
      }
    }
    if (c.sliderKeys) {
      const [min, max] = c.sliderKeys;
      for (const step of [min, max]) {
        if (!step.track || !step.thumb) { log.failures.push(`${log.name}/${c.at}: slider keyboard step lost thumb/track`); continue; }
        const centre = (step.thumb[0] + step.thumb[1]) / 2;
        if (centre < step.track[0] - 1 || centre > step.track[1] + 1) {
          log.failures.push(`${log.name}/${c.at}: keyboard thumb centre ${centre} outside track [${step.track[0]},${step.track[1]}]`);
        }
      }
      if (min && max && !(max.thumb[0] > min.thumb[0])) {
        log.failures.push(`${log.name}/${c.at}: keyboard adjustment did not move the thumb (${min.thumb} -> ${max.thumb})`);
      }
    }
    // ZING-49 wheel slider: track and both draggable endpoints stay inside the
    // docked screen, the drag actually moves the thumb, and the thumb is hit.
    if (c.wheelSliderTrackBefore && c.wheelSliderThumbBefore && c.wheelSliderThumbAfter) {
      const track = c.wheelSliderTrackBefore[0];
      const before = c.wheelSliderThumbBefore[0];
      const after = c.wheelSliderThumbAfter[0];
      if (!track || !before || !after) {
        log.failures.push(`${log.name}/${c.at}: wheel slider endpoints missing`);
      } else {
        if (track.r - track.l < 60) log.failures.push(`${log.name}/${c.at}: wheel slider track width ${track.r - track.l} < 60`);
        if (Math.abs(before.cx - track.l) > 2.5) log.failures.push(`${log.name}/${c.at}: wheel slider min thumb cx ${before.cx} not at track left ${track.l}`);
        if (Math.abs(after.cx - track.r) > 2.5) log.failures.push(`${log.name}/${c.at}: wheel slider max thumb cx ${after.cx} not at track right ${track.r}`);
        if (!(after.cx > before.cx)) log.failures.push(`${log.name}/${c.at}: wheel slider drag did not move thumb (${before.cx} -> ${after.cx})`);
      }
    }
    // ZING-51 AB: a declared feedGrid measurement must exist; missing, hidden
    // or card-less grids all fail instead of being silently skipped (the
    // previous `if (c.feedGrid)` guard dropped an explicit null measurement).
    if (Object.prototype.hasOwnProperty.call(c, "feedGrid")) {
      const fg = c.feedGrid;
      const grid = fg && fg.grid;
      const cells = fg && fg.cells;
      if (!fg || !grid || !Array.isArray(cells) || cells.length === 0) {
        log.failures.push(`${log.name}/${c.at}: feedGrid returned EMPTY/missing (grid hidden or no cards)`);
      } else {
        if (grid.scrollW > grid.clientW + 1) log.failures.push(`${log.name}/${c.at}: feed grid horizontal overflow scrollW=${grid.scrollW} > clientW=${grid.clientW}`);
        for (const r of cells) {
          if (r.l < grid.l - 0.75 || r.r > grid.r + 0.75) {
            log.failures.push(`${log.name}/${c.at}: feed cell [${r.l},${r.r}] outside grid [${grid.l},${grid.r}]`);
          }
        }
        const byTop = new Map();
        for (const r of cells) {
          const key = Math.round(r.t);
          if (!byTop.has(key)) byTop.set(key, []);
          byTop.get(key).push(r);
        }
        const rows = [...byTop.values()].map((rs) => [...rs].sort((a, b) => a.l - b.l));
        const h = g.occluded ? g.gap : 0;
        const normalGap = parseFloat(grid.rowGap);
        if (process.env.MATRIX_DEBUG && rows[0]) {
          const row = rows[0];
          const pp = row.length / 2;
          const ordinary = pp === 2 ? (row[1].l - row[0].r) : normalGap;
          const centre = pp >= 1 ? (row[pp].l - row[pp - 1].r) : NaN;
          console.log(`  [feed] ${log.name}/${c.at} hinge=${h} normal=${normalGap} perPanel=${pp} ordinary=${ordinary} centre=${centre} delta=${centre - ordinary} cards=${row.length} template=${grid.template}`);
        }
        if (!(normalGap >= 0 && normalGap <= 32)) {
          log.failures.push(`${log.name}/${c.at}: feed grid row gap ${grid.rowGap} out of range`);
        }
        // ZING-51 AB: an explicitly declared row width (e.g. one-per-panel
        // positive fixture) must hold for every rendered row.
        const expectedRowCards = Number(c.__feedRowCards || 0);
        if (expectedRowCards > 0) {
          for (const row of rows) {
            if (row.length !== expectedRowCards) {
              log.failures.push(`${log.name}/${c.at}: feed row of ${row.length} cards expected ${expectedRowCards}`);
            }
          }
        }
        if (g.active && grid.columnGap === "0px" && h >= 0) {
          // Multi-panel duo grid: explicit card/gutter tracks, zero column-gap.
          for (const row of rows) {
            if (row.length !== 4 && row.length !== 2) {
              log.failures.push(`${log.name}/${c.at}: duo feed row of ${row.length} cards expected 4 (or 2) -- card count drifted`);
              continue;
            }
            const pp = row.length / 2;
            if (Math.abs(row[0].l - grid.l) > 1 || Math.abs(row[row.length - 1].r - grid.r) > 1) {
              log.failures.push(`${log.name}/${c.at}: duo row does not fill the grid content box [${row[0].l},${row[row.length - 1].r}] vs [${grid.l},${grid.r}]`);
            }
            // ZING-51 AB: with ONE card per panel there is no same-panel pair
            // to measure; the resolved ordinary gap (rowGap = 12) is the
            // baseline, never the sole centre gap. Two per panel measure the
            // real same-panel card gap instead.
            const ordinary = pp === 2 ? (row[1].l - row[0].r) : normalGap;
            const withinRight = pp === 2 ? (row[3].l - row[2].r) : normalGap;
            const centre = row[pp].l - row[pp - 1].r;
            if (pp === 2 && Math.abs(ordinary - normalGap) > 1) {
              log.failures.push(`${log.name}/${c.at}: ordinary card gap ${ordinary} != resolved ${normalGap}`);
            }
            if (pp === 2 && Math.abs(withinRight - normalGap) > 1) {
              log.failures.push(`${log.name}/${c.at}: ordinary right card gap ${withinRight} != resolved ${normalGap}`);
            }
            if (Math.abs(centre - (normalGap + h)) > 1) {
              log.failures.push(`${log.name}/${c.at}: centre edge gap ${centre} != ordinary ${normalGap} + effective hinge ${h}`);
            }
            const delta = centre - ordinary;
            if (Math.abs(delta - h) > 1) {
              log.failures.push(`${log.name}/${c.at}: centre ${centre} - ordinary ${ordinary} = ${delta} != effective hinge ${h}`);
            }
            if (h === 0 && Math.abs(centre - ordinary) > 1) {
              log.failures.push(`${log.name}/${c.at}: zero hinge has extra centre gap ${centre} vs ordinary ${ordinary}`);
            }
            if (h > 0) {
              const splitL = g.L;
              const splitR = g.L + h;
              if (row[pp - 1].r > splitL + 0.75) log.failures.push(`${log.name}/${c.at}: left centre card right ${row[pp - 1].r} presses past left screen ${splitL}`);
              if (row[pp].l < splitR - 0.75) log.failures.push(`${log.name}/${c.at}: right centre card left ${row[pp].l} presses past right screen ${splitR}`);
            }
          }
        } else if (g.active && grid.columnGap !== "0px") {
          // Preview open: one panel's plain equal columns, ordinary gap only.
          // The browser resolves `repeat(N, minmax(0,1fr))` to explicit equal
          // pixel tracks in computed style; count and equal-width check them.
          const trackWidths = grid.template.split(" ").map((v) => parseFloat(v)).filter((v) => Number.isFinite(v));
          const cols = trackWidths.length;
          if (cols < 1 || cols > 2) {
            log.failures.push(`${log.name}/${c.at}: preview grid columns ${cols} (${grid.template}) expected 1-2`);
          }
          if (cols > 1 && Math.max(...trackWidths) - Math.min(...trackWidths) > 1) {
            log.failures.push(`${log.name}/${c.at}: preview tracks are not equal columns (${grid.template})`);
          }
          for (const row of rows) {
            if (row.length < 1 || row.length > cols) {
              log.failures.push(`${log.name}/${c.at}: preview row of ${row.length} cards exceeds ${cols} columns`);
              continue;
            }
            for (let i = 1; i < row.length; i += 1) {
              const gap = row[i].l - row[i - 1].r;
              if (Math.abs(gap - normalGap) > 1) {
                log.failures.push(`${log.name}/${c.at}: preview ordinary gap ${gap} != resolved ${normalGap}`);
              }
            }
            if (h > 0 && g.occluded) {
              // Preview feed sits wholly inside one panel; no card touches the band.
              for (const r of row) {
                const inside = (r.r <= seamL + 0.75) || (r.l >= seamR - 0.75);
                if (!inside) log.failures.push(`${log.name}/${c.at}: preview card [${r.l},${r.r}] crosses band [${seamL},${seamR}]`);
              }
            }
          }
        }
      }
    }
    // ZING-51: five-card settings rows (UI template + grid density). When a
    // non-zero band occludes, ALL five options stay on the settings side
    // (left screen) -- same side as every other setting -- wrapping/shrinking
    // by the available width; nothing on the right screen, no overflow. With
    // zero effective hinge the row keeps the original continuous responsive
    // layout: one 5-card line with 10px gaps at desktop/tablet widths, compact
    // <=2-per-line wrapping on phones. ZING-51 AB: an explicitly declared
    // measurement must contain the full expected group(s): single-row
    // measurements exactly 5 visible cards, the combined two-row selector
    // exactly 5 template + 5 density cards; missing/hidden/cards-less all fail.
    if (Object.prototype.hasOwnProperty.call(c, "five")) {
      const sel = String(c.__fiveSelector || "");
      const densityOnly = /:not\((?:\.vo-card-row--template|\.vo-card-row--pocket)\)/.test(sel);
      const templateOnly = /vo-card-row--template/.test(sel) && !densityOnly;
      const expectTemplate = !densityOnly;
      const expectDensity = !templateOnly;
      const allCards = Array.isArray(c.five) ? c.five : [];
      const hiddenCount = allCards.filter((r) => r.hidden).length;
      const cards = allCards.filter((r) => !r.hidden);
      const tCount = cards.filter((r) => r.rowGroup === "template").length;
      const dCount = cards.filter((r) => r.rowGroup === "density").length;
      if (!Array.isArray(c.five) || allCards.length === 0) {
        log.failures.push(`${log.name}/${c.at}: five returned an EMPTY/missing measurement`);
      } else {
        if (hiddenCount > 0) log.failures.push(`${log.name}/${c.at}: five-card measurement contains ${hiddenCount} hidden option(s)`);
        if (expectTemplate && tCount !== 5) log.failures.push(`${log.name}/${c.at}: template five-card group has ${tCount} cards expected exactly 5`);
        if (expectDensity && dCount !== 5) log.failures.push(`${log.name}/${c.at}: density five-card group has ${dCount} cards expected exactly 5`);
        const unknown = cards.length - tCount - dCount;
        if (unknown > 0) log.failures.push(`${log.name}/${c.at}: ${unknown} five-card option(s) outside template/density groups`);
      }
      const lines = rowsOf(cards);
      if (g.occluded) {
        for (const r of cards) {
          if (r.r > seamL + 1) log.failures.push(`${log.name}/${c.at}: five-card option [${r.l},${r.r}] leaves settings side [0,${seamL}]`);
          if (r.l < -0.5) log.failures.push(`${log.name}/${c.at}: five-card option [${r.l},${r.r}] has negative scroll overflow`);
        }
        if (g.scrollW > g.vw + 1) log.failures.push(`${log.name}/${c.at}: occluded settings overflow ${g.scrollW} > ${g.vw}`);
        if (process.env.MATRIX_DEBUG) {
          const minL = cards.length ? Math.min(...cards.map((r) => r.l)) : NaN;
          const maxR = cards.length ? Math.max(...cards.map((r) => r.r)) : NaN;
          console.log(`  [five] ${log.name}/${c.at} cards=${cards.length} groups=${tCount}+${dCount} hidden=${hiddenCount} lines=${lines.map((l) => l.length).join("+")} bounds=[${minL},${maxR}] settingsSide=[0,${seamL}] scrollW=${g.scrollW} clientW=${g.vw} layoutLeft=${g.layoutLeft}`);
        }
      } else if (g.vw < 600) {
        for (const line of lines) {
          if (line.length > 2) log.failures.push(`${log.name}/${c.at}: phone line of ${line.length} cards expected <=2`);
        }
        if (g.scrollW > g.vw + 1) log.failures.push(`${log.name}/${c.at}: phone overflow ${g.scrollW} > ${g.vw}`);
      } else {
        for (const line of lines) {
          if (line.length !== 5) {
            log.failures.push(`${log.name}/${c.at}: unoccluded line of ${line.length} cards expected 5`);
            continue;
          }
          const inner = line.slice(1).map((r, i) => Math.round(r.l - line[i].r));
          for (const gap of inner) if (Math.abs(gap - 10) > 2) log.failures.push(`${log.name}/${c.at}: zero-gap inner gap ${gap} != 10`);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
test("the CDP hinge matrix keeps text, controls and sheets off the band", { skip: SKIP }, async () => {
  // ZING-50 review: configured but unreachable/timed-out must fail, never skip.
  if (configured && !reachable) {
    assert.fail(`ZINGLIB_CDP_URL is configured but the CDP browser is unreachable at ${CDP_HOST}`);
  }
  mkdirSync(SHOTS, { recursive: true });
  await openClient();
  const summary = [];
  let ctx = null;
  try {
    for (const sc of selectedScenarios) {
      // One isolated browser context per scenario: no cookie, storage or
      // service-worker state leaks from the previous matrix cell.
      ctx = await send("Target.createBrowserContext", { disposeOnDetach: true });
      try {
        const log = await runScenario(sc, ctx.browserContextId);
        if (!log.checks.length) throw new Error(`${sc.name}: produced 0 checks (empty measurement must fail)`);
        assertScenario(log, sc);
        summary.push(`${log.name}: ${log.checks.length} checks, ${log.shots.length} shots${log.failures.length ? ", FAIL" : ""}`);
        for (const f of log.failures) console.log(`  PROBLEM ${f}`);
      } finally {
        await send("Target.disposeBrowserContext", { browserContextId: ctx.browserContextId });
        ctx = null;
      }
    }
  } finally {
    if (ctx) await send("Target.disposeBrowserContext", { browserContextId: ctx.browserContextId }).catch(() => {});
    ws.close();
  }
  console.log(summary.join("\n"));
  assert.equal(
    summary.filter((s) => s.includes("FAIL")).length,
    0,
    `scenarios with failures:\n${summary.filter((s) => s.includes("FAIL")).join("\n")}`,
  );
});
