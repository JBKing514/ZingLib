// ZING-14: the dashboard feed's page-count pipeline.
//
// The ZING-12 baseline measured the storm this file pins down: every card
// fired its own `/manifest`, and every answer replaced the whole
// `pageCountCache` object, so scrolling N cards cost O(N^2) requests and
// re-renders. The real store functions are sliced out of
// `dashboardStore.js` and exercised against a reactive Map, a counting
// manifest stub and the real preview-progress store -- not merely grepped.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { effect, reactive } from "vue";
import { createPinia, setActivePinia } from "pinia";

import { usePreviewProgressStore } from "./src/stores/previewProgressStore.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const storeSource = read("./src/stores/dashboardStore.js");

// The store module uses extensionless (Vite-style) imports, so node cannot
// import it directly -- the way every other dashboardStore test reads it.
// The concurrency cap is still asserted against the real source constant.
const CONCURRENCY_MATCH = /export const PAGE_COUNT_FETCH_CONCURRENCY = (\d+)/.exec(storeSource);
const PAGE_COUNT_FETCH_CONCURRENCY = Number(CONCURRENCY_MATCH && CONCURRENCY_MATCH[1]);

/** Slice a brace-balanced body, skipping any destructuring in the parameters. */
function sliceBody(source, start) {
  let parens = 0;
  let open = -1;
  for (let i = start; i < source.length; i += 1) {
    const c = source[i];
    if (c === "(") parens += 1;
    else if (c === ")") parens -= 1;
    else if (c === "{" && parens === 0) { open = i; break; }
  }
  if (open < 0) throw new Error(`no body at ${start}`);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced at ${start}`);
}

function extractCallable(source, name) {
  const decl = new RegExp(`function ${name}\\(`).exec(source);
  if (!decl) throw new Error(`not found: ${name}`);
  return sliceBody(source, decl.index);
}

/** Let every queued microtask (and the promise chains hanging off them) run. */
const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

class RecordingMap extends Map {
  constructor(...args) { super(...args); this.clearCount = 0; }
  clear() { this.clearCount += 1; return super.clear(); }
}

/**
 * Load the real page-count functions out of the store with stubbed
 * collaborators: a per-key reactive cache (the production shape), a counting
 * manifest stub in deferred mode, and the real preview-progress store behind
 * a publishing spy.
 */
function loadFeedCache() {
  setActivePinia(createPinia());
  const progress = usePreviewProgressStore();
  const published = [];
  const cache = reactive(new Map());
  const cacheLog = [];
  const results = new RecordingMap();
  const env = {
    showPageCount: true,
    manifestCalls: 0,
    inFlight: 0,
    maxInFlight: 0,
    deferred: [],
    impl: null,
  };
  env.getReaderManifest = (arcid) => {
    env.manifestCalls += 1;
    env.inFlight += 1;
    if (env.maxInFlight < env.inFlight) env.maxInFlight = env.inFlight;
    if (env.impl) {
      return Promise.resolve(env.impl(arcid)).then(
        (v) => { env.inFlight -= 1; return v; },
        (e) => { env.inFlight -= 1; throw e; },
      );
    }
    return new Promise((resolve, reject) => {
      env.deferred.push({
        arcid,
        resolve: (v) => { env.inFlight -= 1; resolve(v); },
        reject: (e) => { env.inFlight -= 1; reject(e); },
      });
    });
  };
  const context = {
    // The production cache is `reactive(new Map())`; the spy records writes
    // while delegating every read/write to the same reactive Map, so Vue
    // effect tracking below observes the real per-key behaviour.
    pageCountCache: {
      has: (k) => cache.has(k),
      get: (k) => cache.get(k),
      set: (k, v) => { cacheLog.push([k, v]); cache.set(k, v); },
    },
    pageCountPending: new Set(),
    pageCountActive: new Set(),
    pageCountResults: results,
    pageCountFlushScheduled: false,
    PAGE_COUNT_FETCH_CONCURRENCY,
    getReaderManifest: env.getReaderManifest,
    usePreviewProgressStore: () => ({
      publish: (payload) => { published.push(payload); progress.publish(payload); },
      progressPercent: (item) => progress.progressPercent(item),
    }),
    shouldShowPageCount: () => env.showPageCount !== false,
    queueMicrotask,
    Set,
    Map,
    Number,
    String,
    Math,
  };
  const names = [
    "inlinePageCount",
    "requestWorkPageCount",
    "schedulePageCountFlush",
    "flushPageCounts",
    "commitPageCountResults",
    "pageCount",
    "pageCountText",
    "itemProgressPercent",
  ];
  const bodies = names.map((n) => extractCallable(storeSource, n));
  const fns = runInNewContext(
    `(() => {\n${bodies.join("\n")}\nreturn { ${names.join(", ")} };\n})()`,
    context,
  );
  return { fns, env, state: { cache, cacheLog, results, published, progress } };
}

// --- inline page count ------------------------------------------------------

test("inlinePageCount reads every backend spelling and normalises to a positive int", () => {
  const { fns } = loadFeedCache();
  assert.equal(fns.inlinePageCount({ page_count: 24 }), 24);
  assert.equal(fns.inlinePageCount({ meta: { page_count: 12 } }), 12);
  assert.equal(fns.inlinePageCount({ raw: { page_count: 7 } }), 7);
  assert.equal(fns.inlinePageCount({ raw: { pagecount: 5 } }), 5);
  // Strings and floats normalise; 0/negatives fall through to the next shape.
  assert.equal(fns.inlinePageCount({ page_count: "9" }), 9);
  assert.equal(fns.inlinePageCount({ page_count: 8.7 }), 8);
  assert.equal(fns.inlinePageCount({ page_count: 0, raw: { pagecount: 3 } }), 3);
  assert.equal(fns.inlinePageCount({ page_count: -2 }), 0);
  assert.equal(fns.inlinePageCount({ page_count: "abc" }), 0);
  assert.equal(fns.inlinePageCount({}), 0);
  assert.equal(fns.inlinePageCount(null), 0);
  assert.equal(fns.inlinePageCount(undefined), 0);
});

test("pageCount serves inline counts without touching the cache or the network", () => {
  const { fns, env } = loadFeedCache();
  assert.equal(fns.pageCount({ source: "works", arcid: "a", page_count: 24 }), 24);
  assert.equal(fns.pageCountText({ source: "works", arcid: "a", page_count: 24 }), "24P");
  assert.equal(fns.pageCount({ source: "works", arcid: "b", meta: { page_count: 12 } }), 12);
  assert.equal(fns.pageCount({ source: "works", arcid: "c", raw: { page_count: 7 } }), 7);
  assert.equal(fns.pageCount({ source: "works", arcid: "d", raw: { pagecount: 5 } }), 5);
  assert.equal(env.manifestCalls, 0, "inline hits fire no manifest request");
  // Folders and the off switch never ask.
  assert.equal(fns.pageCount({ source: "folder", path: "x" }), 0);
  assert.equal(fns.pageCount({ source: "works", arcid: "" }), 0);
  env.showPageCount = false;
  assert.equal(fns.pageCount({ source: "works", arcid: "a", page_count: 24 }), 0);
  assert.equal(fns.pageCountText({ source: "works", arcid: "a", page_count: 24 }), "");
  assert.equal(env.manifestCalls, 0);
});

// --- fallback backfill -------------------------------------------------------

test("an unknown arcid queues one request shared by both render paths", async () => {
  const { fns, env, state } = loadFeedCache();
  const row = { source: "works", arcid: "b1" };
  // The list path and the progress path hit the same unknown gallery.
  fns.pageCount(row);
  fns.itemProgressPercent({ ...row, raw: { bookmark: 3 } });
  fns.pageCount(row);
  fns.itemProgressPercent({ ...row, raw: { bookmark: 3 } });
  await drain();
  assert.equal(env.manifestCalls, 1, "one queued request, not one per render");
  assert.equal(env.deferred.length, 1);

  env.deferred[0].resolve({ page_count: 30 });
  await drain();
  assert.equal(state.cache.get("b1"), 30);
  // (Field-by-field: the payload object is created inside the vm realm, so
  // deepStrictEqual would compare foreign prototypes.)
  assert.equal(state.published.length, 1,
    "the manifest total is published as the progress denominator");
  assert.equal(state.published[0].arcid, "b1");
  assert.equal(state.published[0].total, 30);
  assert.equal(fns.pageCount(row), 30);
  assert.equal(fns.pageCountText(row), "30P");
  assert.equal(fns.itemProgressPercent({ ...row, raw: { bookmark: 3 } }), 10);
  fns.pageCount(row);
  fns.itemProgressPercent({ ...row, raw: { bookmark: 3 } });
  await drain();
  assert.equal(env.manifestCalls, 1, "a cached answer is never refetched");
});

test("the fallback fetch stays inside the concurrency cap", async () => {
  const { fns, env, state } = loadFeedCache();
  assert.equal(PAGE_COUNT_FETCH_CONCURRENCY, 4, "the cap constant the test relies on");
  for (let i = 0; i < 100; i += 1) {
    fns.pageCount({ source: "works", arcid: `g${i}` });
  }
  await drain();
  assert.equal(env.deferred.length, 4, "only the cap worth of manifests is in flight");
  assert.equal(env.maxInFlight, 4);

  let resolved = 0;
  while (env.deferred.length > 0) {
    const batch = env.deferred.splice(0, env.deferred.length);
    for (const d of batch) d.resolve({ page_count: 12 });
    resolved += batch.length;
    await drain();
    assert.ok(env.maxInFlight <= 4, `in-flight peaked at ${env.maxInFlight}`);
  }
  assert.equal(resolved, 100, "every queued gallery eventually resolves");
  assert.equal(env.manifestCalls, 100);
  for (let i = 0; i < 100; i += 1) {
    assert.equal(state.cache.get(`g${i}`), 12);
    assert.equal(fns.pageCount({ source: "works", arcid: `g${i}` }), 12);
  }
});

test("answers landing in one window commit in a single batched flush", async () => {
  const { fns, env, state } = loadFeedCache();
  for (const arcid of ["c1", "c2", "c3"]) {
    fns.pageCount({ source: "works", arcid });
  }
  await drain();
  assert.equal(env.deferred.length, 3);
  // All three responses land before any flush runs.
  for (const d of env.deferred.splice(0, env.deferred.length)) d.resolve({ page_count: 15 });
  await drain();
  assert.equal(state.results.clearCount, 1, "one commit pass for three answers");
  assert.equal(state.cacheLog.length, 3);
  assert.equal(state.cache.get("c1"), 15);
  assert.equal(state.cache.get("c2"), 15);
  assert.equal(state.cache.get("c3"), 15);
  assert.equal(state.published.length, 3);
});

test("a failed lookup is negative-cached and never retried into a storm", async () => {
  const { fns, env, state } = loadFeedCache();
  env.impl = () => Promise.reject(new Error("boom"));
  fns.pageCount({ source: "works", arcid: "d1" });
  await drain();
  assert.equal(state.cache.get("d1"), 0, "the failure caches as 0");
  assert.equal(state.published.length, 0, "a failed lookup publishes no denominator");

  fns.pageCount({ source: "works", arcid: "d1" });
  fns.itemProgressPercent({ source: "works", arcid: "d1", raw: { bookmark: 2 } });
  await drain();
  assert.equal(env.manifestCalls, 1, "the negative cache stops re-fetching");

  // A list that now carries the inline count wins over the negative cache.
  assert.equal(fns.pageCount({ source: "works", arcid: "d1", page_count: 40 }), 40);
  assert.equal(
    fns.itemProgressPercent({ source: "works", arcid: "d1", raw: { bookmark: 2 }, page_count: 40 }),
    5,
  );
  assert.equal(env.manifestCalls, 1, "the inline count fires no manifest");
});

test("an inline count answers the progress capsule without any manifest", () => {
  const { fns, env } = loadFeedCache();
  const pct = fns.itemProgressPercent({
    source: "works", arcid: "e1", raw: { bookmark: 3 }, page_count: 12,
  });
  assert.equal(pct, 25);
  assert.equal(env.manifestCalls, 0);
  // Folders keep reporting null -- a container is not readable.
  assert.equal(fns.itemProgressPercent({ source: "folder", path: "x" }), null);
});

test("the preview store accepts the raw.pagecount alias as a denominator", () => {
  setActivePinia(createPinia());
  const s = usePreviewProgressStore();
  assert.equal(s.progressPercent({ arcid: "alias", raw: { bookmark: 3, pagecount: 12 } }), 25);
  assert.equal(s.progressPercent({ arcid: "alias2", raw: { bookmark: 1, page_count: "4" } }), 25);
});

// --- reactivity granularity ---------------------------------------------------

test("one gallery's backfill re-renders only its own reader", () => {
  const { state } = loadFeedCache();
  let a1Runs = 0;
  let a2Runs = 0;
  effect(() => { state.cache.get("a1"); a1Runs += 1; });
  effect(() => { state.cache.get("a2"); a2Runs += 1; });
  assert.equal(a1Runs, 1);
  assert.equal(a2Runs, 1);
  // Setting another key leaves a1's reader alone -- the whole point of the
  // reactive Map over the old whole-object replacement.
  state.cache.set("a2", 5);
  assert.equal(a1Runs, 1, "a2's answer does not re-render a1's card");
  assert.equal(a2Runs, 2);
  state.cache.set("a1", 7);
  assert.equal(a1Runs, 2, "a1's own answer re-renders a1's card");
  assert.equal(a2Runs, 2);
});

test("the store source keeps the anti-storm shapes", () => {
  assert.match(storeSource, /const pageCountCache = reactive\(new Map\(\)\)/);
  assert.match(storeSource, /export const PAGE_COUNT_FETCH_CONCURRENCY = 4/);
  assert.doesNotMatch(storeSource, /pageCountCache\.value = \{/,
    "no whole-cache-object replacement per manifest answer");
  assert.doesNotMatch(storeSource, /pageCountLoading\.value/,
    "the in-flight bookkeeping is closure state, never a replaced ref");
  assert.match(storeSource, /queueMicrotask\(flushPageCounts\)/,
    "fallback answers are coalesced through a microtask flush");
});

test("the preview card builds its thumb strip from the inline page count", () => {
  // Opening a preview used to cost its own manifest round trip just to size
  // the page-thumb strip; the feed row's page_count answers that now, and
  // the manifest stays the fallback for rows without a count. ZING-18: the
  // fallback request carries an abort signal so a closing pane retires it.
  const preview = read("./src/components/dashboard/PreviewCard.vue");
  assert.match(preview, /Math\.max\(0, Number\(it\.page_count \|\| 0\)\)/,
    "the inline count is read first");
  assert.match(preview, /if \(n <= 0\) \{[\s\S]{0,400}const m = await getReaderManifest\(arcid, controller \? \{ signal: controller\.signal \} : \{\}\)/,
    "the manifest is the fallback, not the first choice -- and cancellable");
});