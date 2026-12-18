// ZING-19: the bounded continuous-scroll loading window. The continuous stage
// used to render EVERY page's <img> at once: a fast drag queued the whole
// book behind each other and the target page arrived last. The window keeps
// the full list (refs / offset layout / current-page sync walk it) but only
// the pages around the reading position carry a real src.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { ref, nextTick } from "vue";
import {
  CONTINUOUS_WINDOW_AFTER,
  CONTINUOUS_WINDOW_BEFORE,
  continuousLoadWindow,
  continuousPageInWindow,
} from "./src/utils/readerContinuousWindow.js";
import { useContinuousScroll } from "./src/composables/useContinuousScroll.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the continuous load window is a bounded, clamped, current-centered range", () => {
  // Defaults: one page before, four after (ZING-19 plan).
  assert.equal(CONTINUOUS_WINDOW_BEFORE, 1);
  assert.equal(CONTINUOUS_WINDOW_AFTER, 4);
  const mid = continuousLoadWindow(10, 100);
  assert.deepEqual(mid, { start: 9, end: 14 });
  // Clamped at both ends; never out of range.
  assert.deepEqual(continuousLoadWindow(1, 100), { start: 1, end: 5 });
  assert.deepEqual(continuousLoadWindow(100, 100), { start: 99, end: 100 });
  assert.deepEqual(continuousLoadWindow(1, 1), { start: 1, end: 1 });
  // Garbage input degrades to page 1 of a one-page book, not NaN.
  const junk = continuousLoadWindow(undefined, undefined);
  assert.deepEqual(junk, { start: 1, end: 1 });
  // A custom depth stays inside the same contract.
  assert.deepEqual(continuousLoadWindow(50, 100, { before: 3, after: 2 }), { start: 47, end: 52 });
});

test("continuousPageInWindow is inclusive on both edges", () => {
  const w = { start: 9, end: 14 };
  assert.equal(continuousPageInWindow(9, w), true);
  assert.equal(continuousPageInWindow(14, w), true);
  assert.equal(continuousPageInWindow(8, w), false);
  assert.equal(continuousPageInWindow(15, w), false);
  assert.equal(continuousPageInWindow(14, null), false);
});

test("the reader wires the window into the continuous template", () => {
  const page = read("./src/views/ReaderPage.vue");
  // The src comes from the window: in-window pages get the real URL, loaded
  // pages keep theirs, unloaded pages outside get "" (cancel + never start).
  assert.match(page, /const continuousLoadRange = computed\(\(\) => continuousLoadWindow\(currentPage\.value, totalPages\.value\)\);/);
  assert.match(page, /function continuousSrc\(page\) \{[\s\S]*?if \(continuousInWindow\(p\)\) return continuousRenderUrl\(p\);[\s\S]*?return loaded \? continuousRenderUrl\(p\) : "";[\s\S]*?\n\}/);
  // The template binds the windowed src; in-window pages load eagerly and
  // the current page gets the high fetch priority.
  assert.match(page, /:src="continuousSrc\(page\)"/);
  assert.match(page, /:loading="continuousInWindow\(page\) \? 'eager' : 'lazy'"/);
  assert.match(page, /:fetchpriority="page === Number\(currentPage \|\| 1\) \? 'high' : 'auto'"/);
  // The full list still renders (refs / offset layout keep walking it).
  assert.match(page, /v-for="page in continuousPages"/);
  // A loaded target page corrects the landing once (the real image height
  // shifts the offsets below it).
  assert.match(page, /function onContinuousImageLoad\(page\) \{[\s\S]*?noteContinuousImageLoaded\(p\);/);
});

test("a long continuous jump lands directly; the post-load correction runs once", async () => {
  const scrolls = [];
  const root = {
    clientHeight: 800,
    scrollTop: 0,
    scrollTo: (o) => { scrolls.push(o); root.scrollTop = o.top; },
    getBoundingClientRect: () => ({ top: 0 }),
  };
  const continuousRootRef = ref(root);
  const currentPage = ref(1);
  const {
    setContinuousPageRef, scrollToContinuousPage, noteContinuousImageLoaded,
  } = useContinuousScroll({
    continuousRootRef,
    currentPageRef: currentPage,
    onPageChange: (p) => { currentPage.value = p; },
  });
  // 50 pages, 1000px each: page N sits at (N-1) * 1000.
  const pageEls = [];
  for (let i = 0; i < 50; i += 1) {
    const el = { offsetTop: i * 1000 };
    pageEls.push(el);
    setContinuousPageRef(el, i);
  }

  // A SHORT hop keeps the smooth animation.
  scrollToContinuousPage(2);
  await nextTick();
  assert.deepEqual(scrolls.at(-1), { top: 1000, behavior: "smooth" });

  // A LONG jump (29 pages = 28000px >> 2 viewports) lands DIRECTLY -- the
  // smooth sweep would fire every passed page's image request.
  scrollToContinuousPage(30);
  await nextTick();
  assert.deepEqual(scrolls.at(-1), { top: 29000, behavior: "auto" });

  // The target's image finishes loading and its real height shifts the
  // offsets: ONE bounded correction re-lands at the new offset.
  pageEls[29].offsetTop = 29500;
  noteContinuousImageLoaded(30);
  await nextTick();
  assert.deepEqual(scrolls.at(-1), { top: 29500, behavior: "auto" });

  // The correction is one-shot: a second load event on the same page does
  // not scroll again; an unrelated page never armed a correction.
  noteContinuousImageLoaded(30);
  await nextTick();
  assert.equal(scrolls.length, 3, "no further correction without a new jump");
  noteContinuousImageLoaded(7);
  await nextTick();
  assert.equal(scrolls.length, 3);

  // A new jump re-arms the correction (and a long one lands directly again).
  root.scrollTop = 29500;
  scrollToContinuousPage(45);
  await nextTick();
  assert.deepEqual(scrolls.at(-1), { top: 44000, behavior: "auto" });
  pageEls[44].offsetTop = 44200;
  noteContinuousImageLoaded(45);
  await nextTick();
  assert.deepEqual(scrolls.at(-1), { top: 44200, behavior: "auto" });
});
