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
import { createRenderer, h, nextTick, ref, Transition } from "vue";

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
];

// The REAL close trigger: Vue unmounts the pane subtree synchronously when the
// parent's `v-if` flips (the leave transition only delays the DOM removal), so
// the component's `onBeforeUnmount` body IS the close-window cancel. Slice it
// out of the SFC and run it in the harness to prove what the close actually
// does -- no dead `active`-prop path involved.
const UNMOUNT_BODY = SRC.match(/onBeforeUnmount\(\(\) => \{([\s\S]*?)\n\}\);/)[1];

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
    // ZING-22: the unmount entry also clears the edit-mode flag.
    editMode: ref(false),
    // ZING-47 review #3: the unmount entry also disconnects the row's fit
    // observer; the harness mirrors the module-level handle.
    actionsFitRo: null,
  };
  const env = {
    props,
    ...refs,
    placeholderCount: 20,
    // ZING-19: the strip moved to the reader wheel's cheap thumb mode -- the
    // harness mirrors the component constant so the URL shape below is real.
    THUMB_PAGE_QUALITY: "thumb",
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
  let ratingTimer = 0;
  Object.defineProperty(env, "loadGeneration", { get: () => generation, set: (v) => { generation = v; }, configurable: true, enumerable: true });
  Object.defineProperty(env, "warmLoadTimer", { get: () => timer, set: (v) => { timer = v; }, configurable: true, enumerable: true });
  Object.defineProperty(env, "thumbCancelled", { get: () => cancelled, set: (v) => { cancelled = v; }, configurable: true, enumerable: true });
  Object.defineProperty(env, "thumbAbort", { get: () => abort, set: (v) => { abort = v; }, configurable: true, enumerable: true });
  Object.defineProperty(env, "ratingPaintTimer", { get: () => ratingTimer, set: (v) => { ratingTimer = v; }, configurable: true, enumerable: true });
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
    `(() => { ${NAMES.map((n) => sliceFn(SRC, n)).join("\n")}\n function onBeforeUnmountEntry() {${UNMOUNT_BODY}}\n return { ${NAMES.join(", ")}, onBeforeUnmountEntry }; })()`,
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
  assert.match(computed.slice(0, 220), /isSidePanePreview \? 240 : 200/);
  // Only the mobile pane defers: the desktop hover ghost passes nothing, so
  // the component default (0 = immediate) stands.
  assert.equal((DASH.match(/:defer-thumb-load-ms="/g) || []).length, 1, "only the mobile pane defers");
  assert.match(SRC, /deferThumbLoadMs: \{ type: Number, default: 0 \}/);
  // The cover stays the first-frame priority: eager, high priority, async decode.
  assert.match(SRC, /class="preview-cover"[\s\S]{0,220}decoding="async"[\s\S]{0,80}fetchpriority="high"/);
});
// --- ZING-18: the close-window cancel, on its REAL trigger path -------------
// Review round 1 proved the `active`-prop path was dead code: when the parent's
// `v-if` flips to false, Vue runs the subtree's unmount hooks SYNCHRONOUSLY
// (the leave transition only delays the DOM removal), so `onBeforeUnmount` --
// not a prop watcher -- is the close-window cancel. These tests pin that path:
// the sliced `onBeforeUnmount` body (timer clear + generation bump + manifest
// abort + late-answer drop), the runtime lifecycle itself (hooks at the flip,
// DOM at leave end), and the absence of the dead prop path.

test("the real unmount entry cancels every close-window load (timer, manifest, late answers)", () => {
  // (a) a pending defer timer at the close flip
  const h1 = makeHarness({ deferThumbLoadMs: 240 });
  h1.fns.armThumbLoad.call(null);
  const pending = h1.state.timers[0];
  const gen = h1.generation;
  h1.fns.onBeforeUnmountEntry.call(null);
  assert.equal(pending.cleared, true, "the pending defer timer dies at the close flip");
  assert.ok(h1.generation > gen, "the generation bumps: late answers are dropped");
  assert.equal(h1.refs.deferLoadingActive.value, false);
  assert.equal(h1.refs.thumbItems.value.length, 0);
  assert.equal(h1.refs.renderedCount.value, 0);

  // (b) an in-flight manifest request at the close flip
  const h2 = makeHarness({ deferThumbLoadMs: 240, item: { source: "works", arcid: "c9", page_count: 0 } });
  h2.state.manifestImpl = () => new Promise((resolve) => { h2.state.resolveManifest = resolve; });
  h2.fns.armThumbLoad.call(null);
  h2.state.timers[0].cb(); // the defer timer fires: the manifest fallback starts
  return tick().then(() => {
    assert.equal(h2.state.manifestCalls.length, 1);
    const signal = h2.state.lastManifestConfig?.signal;
    assert.ok(signal, "the manifest request carries an abort signal");
    h2.fns.onBeforeUnmountEntry.call(null);
    assert.equal(signal.aborted, true, "the in-flight manifest request is retired at the close flip");
    h2.state.resolveManifest({ page_count: 7 }); // the late answer lands on the closed pane
    return tick();
  }).then(() => {
    assert.equal(h2.refs.thumbItems.value.length, 0, "the stale generation drops the late answer");
    assert.equal(h2.refs.renderedCount.value, 0);
    assert.equal(h2.refs.initialThumbLoading.value, false);
  });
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

test("the dead `active`-prop path is gone; both exit entries cancel through cancelThumbLoad", () => {
  assert.doesNotMatch(SRC, /active: \{ type: Boolean/, "no dead prop left");
  assert.doesNotMatch(SRC, /onActiveChange/, "no dead handler left");
  assert.doesNotMatch(DASH, /:active="/, "the pane forwards no open-state prop");
  // The close/exit entries that DO run: unmount and KeepAlive deactivate.
  assert.match(SRC, /onBeforeUnmount\(\(\) => \{\s*cancelThumbLoad\(\)/);
  assert.match(SRC, /onDeactivated\(\(\) => \{\s*cancelThumbLoad\(\)/);
  assert.match(SRC, /thumbAbort\.abort\(\)/);
});

test("Vue runs the pane's unmount hooks at the v-if flip; the leave transition only delays the DOM removal", async () => {
  // The runtime fact behind the whole close-window design: when the parent's
  // `v-if` flips to false inside a <transition>, runtime-core unmounts the
  // child subtree SYNCHRONOUSLY (beforeUnmount/unmounted run in that patch);
  // only the element's DOM removal waits for the leave hook. That is why the
  // SFC's `onBeforeUnmount -> cancelThumbLoad` is the real close trigger.
  if (!globalThis.requestAnimationFrame) {
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16);
  }
  if (!globalThis.getComputedStyle) {
    globalThis.getComputedStyle = () => ({
      transitionDelay: "", transitionDuration: "", transitionProperty: "", transitionTimingFunction: "",
      animationDelay: "", animationDuration: "", animationName: "", animationTimingFunction: "",
      getPropertyValue: () => "",
    });
  }
  const doc = { body: { offsetHeight: 0 } };
  const makeNode = (tag) => ({
    tag, children: [], parent: null, class: "", ownerDocument: doc,
    classList: { add() {}, remove() {}, contains: () => false },
  });
  const nodeOps = {
    createElement: (tag) => makeNode(tag),
    createText: (text) => ({ ...makeNode("#text"), text }),
    createComment: (text) => ({ ...makeNode("#comment"), text }),
    setText: (node, text) => { node.text = text; },
    setElementText: (node, text) => { node.text = text; node.children = []; },
    insert: (child, parent, anchor) => {
      child.parent = parent;
      const i = anchor ? parent.children.indexOf(anchor) : -1;
      if (i >= 0) parent.children.splice(i, 0, child);
      else parent.children.push(child);
    },
    remove: (child) => {
      const p = child.parent;
      if (p) {
        const i = p.children.indexOf(child);
        if (i >= 0) p.children.splice(i, 1);
        child.parent = null;
      }
    },
    parentNode: (node) => node.parent,
    nextSibling: (node) => {
      const p = node.parent;
      if (!p) return null;
      return p.children[p.children.indexOf(node) + 1] || null;
    },
    querySelector: () => null,
    setScopeId: () => {},
    // generic host patch: class/style/attrs land directly on the node object
    patchProp: (el, key, prev, next) => { el[key] = next; },
  };
  const renderer = createRenderer(nodeOps);
  const events = [];
  const Child = {
    beforeUnmount() { events.push("beforeUnmount"); },
    unmounted() { events.push("unmounted"); },
    render() { return h("div", { class: "pane-child" }, "child"); },
  };
  const open = ref(true);
  const Root = {
    render() {
      return h(Transition, { name: "pane", duration: 240 }, {
        default: () => (open.value ? [h(Child, { key: "c" })] : [h("span", { key: "s" }, "s")]),
      });
    },
  };
  const rootEl = makeNode("root");
  renderer.createApp(Root).mount(rootEl);
  const findByClass = (node, cls) => {
    if (node.class === cls) return node;
    for (const child of node.children || []) {
      const hit = findByClass(child, cls);
      if (hit) return hit;
    }
    return null;
  };
  assert.ok(findByClass(rootEl, "pane-child"), "the pane is mounted");
  open.value = false;
  await nextTick();
  assert.deepEqual(events, ["beforeUnmount", "unmounted"],
    "the unmount hooks run in the flip's own patch -- not at leave end");
  assert.ok(findByClass(rootEl, "pane-child"), "the leave transition keeps the DOM until it ends");
  await new Promise((r) => setTimeout(r, 400)); // the 240ms leave completes
  assert.equal(findByClass(rootEl, "pane-child"), null, "the DOM removal lands at leave end");
});

// --- ZING-19: the strip shares the reader wheel's thumb cache ----------------

test("ZING-19: the strip builds on the wheel's thumb mode and pins the revision", async () => {
  // (a) A feed row carries the shared gallery revision: every built URL pins
  // it, so the strip and the reader wheel hit ONE browser cache key.
  const h = makeHarness({ deferThumbLoadMs: 240, item: { source: "works", arcid: "d4", page_count: 3, revision: "rev-4" } });
  h.fns.armThumbLoad.call(null);
  h.state.timers[0].cb();
  await tick();
  const items = h.refs.thumbItems.value;
  assert.equal(items.length, 3);
  for (const entry of items) {
    assert.match(entry.src, /\?mode=thumb(&|$)/, "the wheel's cheap mode, shared with ReaderNavWheel");
    assert.ok(entry.src.endsWith("&v=rev-4"), "the row revision pins the cache key");
  }

  // (b) The manifest fallback carries the manifest's revision too.
  const h2 = makeHarness({ deferThumbLoadMs: 240, item: { source: "works", arcid: "e5", page_count: 0 } });
  h2.state.manifestImpl = () => ({ page_count: 2, revision: "rev-5" });
  h2.fns.armThumbLoad.call(null);
  h2.state.timers[0].cb();
  await tick();
  assert.equal(h2.refs.thumbItems.value.length, 2);
  assert.ok(h2.refs.thumbItems.value[0].src.endsWith("&v=rev-5"), "the manifest revision pins the fallback URLs");

  // (c) No revision (an old row / old manifest): the revalidating shape --
  // the version never gates correctness, only the cache header.
  const h3 = makeHarness({ deferThumbLoadMs: 240, item: { source: "works", arcid: "f6", page_count: 2 } });
  h3.fns.armThumbLoad.call(null);
  h3.state.timers[0].cb();
  await tick();
  assert.doesNotMatch(h3.refs.thumbItems.value[0].src, /&v=/);
});

test("ZING-19: the preview card constant moved to the wheel's thumb tier", () => {
  assert.match(SRC, /const THUMB_PAGE_QUALITY = "thumb";/);
  assert.doesNotMatch(SRC, /const THUMB_PAGE_QUALITY = "low";/);
  // buildThumbItems takes the revision and appends the versioned query.
  assert.match(SRC, /function buildThumbItems\(n, revision = ""\) \{[\s\S]*?const revQuery = revision \? `&v=\$\{encodeURIComponent\(revision\)\}` : "";[\s\S]*?\$\{revQuery\}/);
  // loadThumbs feeds it from the row OR the manifest fallback.
  assert.match(SRC, /let revision = String\(it\.revision \|\| ""\)\.trim\(\);/);
  assert.match(SRC, /revision = String\(m\?\.revision \|\| ""\)\.trim\(\);/);
  assert.match(SRC, /buildThumbItems\(n, revision\);/);
});
