// ZING-17: the PreviewCard thumbnail strip defers past the transition's
// first frame. The pane's first frame must keep ONLY the cover, the title,
// the action buttons and the tags -- the strip (skeletons included) waits
// for its timer, then builds from the inline `page_count` with no manifest
// round trip. A card switch retires the old timer and generation; the
// manifest fallback keeps the minimal loading state until it lands.
//
// The component's thumb functions are sliced out of the SFC and run in a VM
// with real Vue refs and stubbed props/timers -- only the browser is fake.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { ref } from "vue";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const SRC = read("./src/components/dashboard/PreviewCard.vue");
const DASH = read("./src/views/DashboardScopePage.vue");

/** Slice a top-level `(async )function name(...) {...}` out of the component. */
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

const NAMES = [
  "armThumbLoad", "cancelThumbLoad", "scheduleWarmLoadTimer",
  "warmLoadInBackground", "loadThumbs", "buildThumbItems", "clearWarmLoadTimer",
  "onActiveChange",
];

/** Let every queued microtask run (the async load paths await promises). */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function makeHarness({ deferThumbLoadMs = 240, item = { source: "works", arcid: "a1", page_count: 12 } } = {}) {
  const state = { timers: [], manifestCalls: [], lastManifestConfig: null, manifestImpl: null, resolveManifest: null };
  const props = { item, deferThumbLoadMs, active: true };
  const refs = {
    thumbItems: ref([]),
    renderedCount: ref(0),
    thumbLoading: ref(false),
    initialThumbLoading: ref(false),
    deferLoadingActive: ref(false),
  };
  const env = {
    props,
    ...refs,
    placeholderCount: 20,
    THUMB_PAGE_QUALITY: "low",
    AbortController,
    getReaderManifest: async (arcid, config) => {
      state.manifestCalls.push(arcid);
      state.lastManifestConfig = config || null;
      return state.manifestImpl ? state.manifestImpl(arcid, config) : { page_count: 7 };
    },
    setTimeout: (cb, ms) => {
      const id = state.timers.length + 1;
      state.timers.push({ id, cb, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = state.timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    Promise, encodeURIComponent, Number, String, Math, Object, Array, JSON,
  };
  // The component's mutable module-scope lets: the sliced functions read and
  // write them as free variables, so the VM globals need accessors.
  let generation = 0;
  let timer = null;
  let cancelled = false;
  let abort = null;
  Object.defineProperty(env, "loadGeneration", { get: () => generation, set: (v) => { generation = v; }, configurable: true, enumerable: true });
  Object.defineProperty(env, "warmLoadTimer", { get: () => timer, set: (v) => { timer = v; }, configurable: true, enumerable: true });
  Object.defineProperty(env, "thumbCancelled", { get: () => cancelled, set: (v) => { cancelled = v; }, configurable: true, enumerable: true });
  Object.defineProperty(env, "thumbAbort", { get: () => abort, set: (v) => { abort = v; }, configurable: true, enumerable: true });
  const globals = {};
  for (const key of Object.keys(env)) {
    // Both directions: the sliced functions ASSIGN the mutable lets
    // (warmLoadTimer / loadGeneration / thumbCancelled) through these.
    Object.defineProperty(globals, key, {
      get: () => env[key],
      set: (v) => { env[key] = v; },
      configurable: true,
    });
  }
  const fns = runInNewContext(
    `(() => { ${NAMES.map((n) => sliceFn(SRC, n)).join("\n")}\n return { ${NAMES.join(", ")} }; })()`,
    globals,
  );
  return {
    fns, state, props, refs,
    get generation() { return generation; },
    get cancelled() { return cancelled; },
  };
}

test("the deferred strip keeps the first frame free of thumbnail nodes", async () => {
  const h = makeHarness({ deferThumbLoadMs: 240 });
  h.fns.armThumbLoad.call(null);
  // First frame: no skeletons, no loading flag -- only the defer mark.
  assert.equal(h.refs.deferLoadingActive.value, true);
  assert.equal(h.refs.initialThumbLoading.value, false);
  assert.equal(h.refs.renderedCount.value, 0);
  assert.equal(h.refs.thumbItems.value.length, 0);
  assert.equal(h.state.timers.length, 1);
  assert.equal(h.state.timers[0].ms, 240);
  // The timer fires: the strip builds from the inline page_count -- no
  // manifest round trip -- and a bounded first batch mounts.
  h.state.timers[0].cb();
  assert.equal(h.refs.deferLoadingActive.value, false);
  await tick();
  assert.equal(h.refs.thumbItems.value.length, 12);
  assert.equal(h.refs.renderedCount.value, 12, "min(18, page count)");
  assert.equal(h.state.manifestCalls.length, 0, "the inline count needs no manifest");
  assert.equal(h.state.timers.length, 1, "no second timer");
});

test("the immediate path (no delay) keeps the historic skeleton behaviour", async () => {
  const h = makeHarness({ deferThumbLoadMs: 0 });
  h.fns.armThumbLoad.call(null);
  assert.equal(h.refs.initialThumbLoading.value, true);
  assert.equal(h.refs.renderedCount.value, 20, "placeholder skeletons arm at once");
  assert.equal(h.refs.deferLoadingActive.value, false);
  assert.equal(h.state.timers.length, 0, "no timer on the immediate path");
  await tick();
  assert.equal(h.refs.thumbItems.value.length, 12);
  assert.equal(h.refs.renderedCount.value, 12);
});

test("a card switch retires the old timer and generation", async () => {
  const h = makeHarness({ deferThumbLoadMs: 240 });
  h.fns.armThumbLoad.call(null);
  const firstTimer = h.state.timers[0];
  // The item watcher: cancel then re-arm.
  h.fns.cancelThumbLoad.call(null);
  assert.equal(firstTimer.cleared, true, "the pending timer is cleared");
  assert.equal(h.refs.thumbItems.value.length, 0);
  assert.equal(h.refs.deferLoadingActive.value, false);
  h.props.item = { source: "works", arcid: "b2", page_count: 5 };
  h.fns.armThumbLoad.call(null);
  assert.equal(h.state.timers.length, 2);
  assert.equal(h.state.timers[1].ms, 240);
  h.state.timers[1].cb();
  await tick();
  assert.equal(h.refs.thumbItems.value.length, 5, "the NEW item's strip, not the old one");
  assert.equal(h.refs.renderedCount.value, 5);
});

test("the manifest fallback keeps a minimal loading state until it lands", async () => {
  const h = makeHarness({ deferThumbLoadMs: 240, item: { source: "works", arcid: "c3", page_count: 0 } });
  h.fns.armThumbLoad.call(null);
  h.state.timers[0].cb();
  await tick();
  assert.equal(h.state.manifestCalls.length, 1, "rows without a count ask the manifest");
  assert.equal(h.refs.thumbItems.value.length, 7);
  assert.equal(h.refs.renderedCount.value, 7);
  assert.equal(h.refs.initialThumbLoading.value, false);
});

test("armThumbLoad defers skeletons with the timer, not the first frame", () => {
  const arm = SRC.slice(SRC.indexOf("function armThumbLoad() {"), SRC.indexOf("// Immediate path"));
  assert.ok(arm.length > 0, "the arm function exists");
  assert.match(arm, /if \(delay > 0\) \{/);
  const deferBranch = arm.slice(arm.indexOf("if (delay > 0) {"));
  assert.doesNotMatch(deferBranch, /initialThumbLoading\.value = true/, "no loading flag on the deferred first frame");
  assert.doesNotMatch(deferBranch, /renderedCount\.value = placeholderCount/, "no skeleton burst on the deferred first frame");
  assert.match(deferBranch, /deferLoadingActive\.value = true/);
  assert.match(deferBranch, /scheduleWarmLoadTimer\(delay\)/);
  // The timer callback clears the defer mark BEFORE loading.
  const timer = SRC.slice(SRC.indexOf("function scheduleWarmLoadTimer("), SRC.indexOf("function spriteStyle("));
  const cbAt = timer.indexOf("warmLoadTimer = setTimeout(");
  assert.ok(cbAt > 0);
  const cb = timer.slice(cbAt, timer.indexOf("}, delay);", cbAt));
  assert.ok(cb.indexOf("deferLoadingActive.value = false") < cb.indexOf("warmLoadInBackground()"),
    "the defer mark clears before the strip loads");
});

test("the dashboard passes a positive defer to every real preview pane", () => {
  assert.match(DASH, /:defer-thumb-load-ms="previewThumbDeferMs"/, "the mobile pane binds the computed");
  const computed = DASH.slice(DASH.indexOf("previewThumbDeferMs() {"));
  assert.match(computed.slice(0, 220), /isTabletDrawerPreview \|\| this\.dualScreenActive \? 240 : 200/);
  // Only the mobile pane defers: the desktop hover ghost passes nothing, so
  // the component default (0 = immediate) stands.
  assert.equal((DASH.match(/:defer-thumb-load-ms="/g) || []).length, 1, "only the mobile pane defers");
  assert.match(SRC, /deferThumbLoadMs: \{ type: Number, default: 0 \}/);
  // The cover stays the first-frame priority: eager, high priority, async decode.
  assert.match(SRC, /class="preview-cover"[\s\S]{0,220}decoding="async"[\s\S]{0,80}fetchpriority="high"/);
});
// --- ZING-18: the close-window hardening ------------------------------------
// The mobile pane unmounts only AFTER its 240ms leave transition, so the
// deferred strip timer and the manifest fallback could keep fetching behind a
// closing pane. The parent now forwards the pane's open state (`active`);
// `false` cancels at the close itself and the in-flight manifest request is
// aborted, not just its late answer retired.

test("active=false soft-cancels at the close itself: loads stop, the strip waits for unmount", () => {
  const h = makeHarness({ deferThumbLoadMs: 240 });
  h.fns.armThumbLoad.call(null);
  const pending = h.state.timers[0];
  const genBefore = h.generation;
  h.fns.onActiveChange.call(null, false);
  assert.equal(pending.cleared, true, "the pending defer timer is cleared on close");
  assert.ok(h.generation > genBefore, "the close bumps the generation: late answers are dropped");
  assert.equal(h.cancelled, true, "the grid is marked cancelled -- no re-arm until active returns");
  // The leaving pane keeps its mounted strip: emptying it inside the close
  // landing's own frame cost the duo N=1,000 close rAF2 ~79ms (probed), so
  // the removal patch waits for the unmount -- which still zeroes it.
  assert.equal(h.refs.deferLoadingActive.value, true, "the leaving pane keeps its shimmer");
  h.fns.cancelThumbLoad.call(null); // the onBeforeUnmount path
  assert.equal(h.refs.deferLoadingActive.value, false);
  assert.equal(h.refs.thumbItems.value.length, 0);
  assert.equal(h.refs.renderedCount.value, 0);
  assert.equal(h.refs.initialThumbLoading.value, false);
});

test("active=false aborts the in-flight manifest at the close", async () => {
  const h = makeHarness({ deferThumbLoadMs: 240, item: { source: "works", arcid: "c9", page_count: 0 } });
  h.state.manifestImpl = () => new Promise((resolve) => { h.state.resolveManifest = resolve; });
  h.fns.armThumbLoad.call(null);
  h.state.timers[0].cb(); // the defer timer fires: the manifest fallback starts
  await tick();
  assert.equal(h.state.manifestCalls.length, 1);
  const signal = h.state.lastManifestConfig?.signal;
  assert.ok(signal, "the manifest request carries an abort signal");
  h.fns.onActiveChange.call(null, false);
  assert.equal(signal.aborted, true, "the close retires the in-flight request itself");
  h.state.resolveManifest({ page_count: 7 }); // the late answer lands on the soft-cancelled pane
  await tick();
  assert.equal(h.refs.thumbItems.value.length, 0, "the stale generation drops the late answer");
});

test("active=true re-arms a soft-cancelled grid from a clean loading state", () => {
  const h = makeHarness({ deferThumbLoadMs: 240 });
  h.fns.armThumbLoad.call(null);
  h.fns.onActiveChange.call(null, false); // soft cancel: flags may be mid-flight
  h.fns.onActiveChange.call(null, true);  // re-open before the unmount
  assert.equal(h.state.timers.length, 2, "re-opening re-arms the deferred strip");
  assert.equal(h.state.timers[1].ms, 240);
  assert.equal(h.cancelled, false);
  assert.equal(h.refs.deferLoadingActive.value, true);
  assert.equal(h.refs.initialThumbLoading.value, false, "the re-arm starts from clean flags");
});

test("cancelThumbLoad aborts the in-flight manifest REQUEST, not just its answer", async () => {
  const h = makeHarness({ deferThumbLoadMs: 240, item: { source: "works", arcid: "c9", page_count: 0 } });
  h.state.manifestImpl = () => new Promise((resolve) => { h.state.resolveManifest = resolve; });
  h.fns.armThumbLoad.call(null);
  h.state.timers[0].cb(); // the defer timer fires: the manifest fallback starts
  await tick();
  assert.equal(h.state.manifestCalls.length, 1);
  const signal = h.state.lastManifestConfig?.signal;
  assert.ok(signal, "the manifest request carries an abort signal");
  h.fns.cancelThumbLoad.call(null);
  assert.equal(signal.aborted, true, "the close retires the in-flight request itself");
  h.state.resolveManifest({ page_count: 7 }); // the late answer still lands
  await tick();
  assert.equal(h.refs.thumbItems.value.length, 0, "the stale generation drops the late answer");
  assert.equal(h.refs.renderedCount.value, 0);
  assert.equal(h.refs.initialThumbLoading.value, false);
});

test("the component watches `active` and the mobile pane binds it", () => {
  assert.match(SRC, /watch\(\(\) => props\.active, \(next\) => onActiveChange\(next\)\)/);
  assert.match(SRC, /active: \{ type: Boolean, default: true \}/);
  assert.match(DASH, /:active="showMobilePreview"/);
  // The desktop hover ghost keeps the default (immediate, no late unmount).
  const ghost = DASH.slice(DASH.indexOf("desktop-hover-ghost"), DASH.indexOf("<transition"));
  assert.doesNotMatch(ghost, /:active=/);
});
