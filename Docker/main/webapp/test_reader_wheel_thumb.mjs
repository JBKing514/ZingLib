// v1.0.3: the nav wheel must not be able to starve the page it is navigating to.
//
// Three separate faults stacked into the same symptom ("jump far and the page
// takes forever"):
//   1. the thumbnails were built from `pageImageUrl`, i.e. a full read-quality
//      transform per thumbnail;
//   2. `wheelPages` re-rendered on every slider tick, so a flick through 30 pages
//      created ~30 <img> requests for pages the user never stopped on;
//   3. on the server all of those ran through the reader session's page cache,
//      which both moved the session cursor and evicted the full-size neighbours
//      the session had already preloaded.
//
// Each layer is pinned separately, because a fix to one of them alone still
// leaves the others.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

test("the wheel asks for its own cheap mode, not the reader's quality", () => {
  const page = read("./src/views/ReaderPage.vue");
  // The original bug, verbatim: the thumbnail url *was* the page url.
  assert.doesNotMatch(page, /function pageThumbUrl\(page\) \{\s*return pageImageUrl\(page\);/);
  assert.match(page, /const WHEEL_THUMB_MODE = "thumb";/);
  assert.match(page, /function wheelThumbUrl\(page\) \{[\s\S]*?mode=\$\{WHEEL_THUMB_MODE\}/);
  // There is exactly ONE wheel url shape now: the stable gallery route. The
  // session-id branch is gone from image URLs, so wheel thumbs cache across
  // reader sessions exactly like the page images do.
  assert.equal((page.match(/\?mode=\$\{WHEEL_THUMB_MODE\}/g) || []).length, 1);
  assert.match(page, /function wheelThumbUrl\(page\) \{[\s\S]*?\/api\/reader\/\$\{encodeURIComponent\(arcid\.value\)\}\/page\/\$\{Number\(page \|\| 1\)\}/);
  assert.match(page, /function pageThumbUrl\(page\) \{\s*return wheelThumbUrl\(page\);/);
  // `thumb` must not be one of the reading modes -- the reader's own ladder is
  // unchanged, so switching quality still affects the page and nothing else.
  assert.match(page, /READER_IMAGE_QUALITY_MODE/);
});

test("a drag settles normally but recenters before it outruns the strip", () => {
  const page = read("./src/views/ReaderPage.vue");
  // The slider cursor and the strip cursor are two things now.
  assert.match(page, /const wheelStripPage = ref\(1\);/);
  assert.match(page, /const WHEEL_STRIP_SETTLE_MS = 150;/);
  assert.match(page, /function onWheelPreviewPage\(page\) \{[\s\S]*?wheelCursorPage\.value = clamped;[\s\S]*?armWheelStripSettle\(\);/);
  assert.match(page, /const recenterGap = Math\.max\(1, Number\(wheelRange\.value \|\| 4\) - 1\);/);
  assert.match(page, /Math\.abs\(clamped - Number\(wheelStripPage\.value \|\| 1\)\) >= recenterGap/);
  assert.match(page, /wheelStripPage\.value = clamped;/);
  assert.match(page, /wheelStripPage\.value = wheelCursorPage\.value;/);
  // And the strip is built from the settled cursor, not the live one.
  assert.match(page, /const center = Math\.max\(1, Math\.min\([\s\S]{0,160}?Number\(wheelStripPage\.value/);
  // The timer has to die with the view.
  assert.match(page, /clearWheelStripSettle\(\);/);
  assert.match(page, /function clearWheelStripSettle\(\) \{[\s\S]*?window\.clearTimeout\(wheelStripSettleTimer\);/);
});

test("global wheel paging stands down while the thumbnail wheel is visible", () => {
  const page = read("./src/views/ReaderPage.vue");
  assert.match(page, /wheelEnabled: wheelPagingEnabled\.value && !showUi\.value/);
  assert.match(page, /\[shortcutKeys, wheelPagingEnabled, wheelNatural, showUi\]/);
});

test("unloaded wheel thumbnails keep their own placeholder and optional haptics", () => {
  const page = read("./src/views/ReaderPage.vue");
  const wheel = read("./src/components/reader/ReaderNavWheel.vue");
  assert.doesNotMatch(page, /:fast-scrolling=/);
  assert.match(wheel, /class="wheel-thumb-placeholder"/);
  assert.doesNotMatch(wheel, /wheel-track\.is-seeking/);
  assert.match(wheel, /typeof navigator\.vibrate === "function"/);
  assert.match(wheel, /navigator\.vibrate\(12\)/);
  assert.match(wheel, /function triggerWheelHaptic\(page\)/);
  assert.match(wheel, /function emitPreviewPage\(page\)/);
});

test("thumb preloading is bounded to the strip on screen", () => {
  const page = read("./src/views/ReaderPage.vue");
  // It used to walk page 1..last_page -- one read-quality request per page of the
  // book, queued ahead of the page the reader was waiting for.
  assert.doesNotMatch(page, /for \(let p = 1; p <= max; p \+= 1\)/);
  assert.match(page, /const start = Math\.max\(1, center - range\);\s*const end = Math\.min\(max, center \+ range\);/);
  // Moving the strip re-runs it, which is also what drops the old strip's loads.
  assert.match(page, /watch\(wheelStripPage, \(\) => \{[\s\S]*?preloadWheelStripThumbs\(\);/);
  assert.match(page, /function resetWheelThumbPreload\(clearAspect = false\) \{[\s\S]*?img\.src = "";/);
});

/** Slice a top-level `function name(...) {...}` out of the SFC source. */
function sliceFn(source, name) {
  const at = new RegExp(`^function ${name}\\(`, "m").exec(source);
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

test("ZING-19: the wheel strip rebuild is differential -- overlapping loaders survive", () => {
  const page = read("./src/views/ReaderPage.vue");
  const resetSrc = sliceFn(page, "resetWheelThumbPreload");
  const preloadSrc = sliceFn(page, "preloadWheelStripThumbs");

  const loaders = new Map();
  const aspects = { value: {} };
  const images = [];
  class FakeImage {
    constructor() {
      this.src = "";
      this.onload = null;
      this.onerror = null;
      this.naturalWidth = 100;
      this.naturalHeight = 140;
      images.push(this);
    }
  }
  const env = {
    totalPages: { value: 20 },
    wheelRange: { value: 2 },
    wheelStripPage: { value: 5 },
    currentPage: { value: 5 },
    wheelThumbPreloadLoaders: loaders,
    wheelThumbAspectMap: aspects,
    pageThumbUrl: (p) => `/api/reader/g/page/${p}?mode=thumb`,
    Image: FakeImage,
    Number, Math, Set, Map,
  };
  const fns = runInNewContext(
    `(() => { ${resetSrc}\n${preloadSrc}\n return { resetWheelThumbPreload, preloadWheelStripThumbs }; })()`,
    env,
  );

  // Window 3..7 around center 5: one loader per page, each fetching.
  fns.preloadWheelStripThumbs();
  assert.equal(loaders.size, 5);
  for (const p of [3, 4, 5, 6, 7]) assert.ok(loaders.has(p));
  const loader6 = loaders.get(6);
  const loader5 = loaders.get(5);
  assert.ok(String(loader6.src).endsWith("/page/6?mode=thumb"));

  // Page 4 loads: its aspect is measured and its loader retires.
  const img4 = images.find((img) => String(img.src).endsWith("/page/4?mode=thumb"));
  img4.onload();
  assert.ok(aspects.value[4] > 0, "the measured aspect is kept");
  assert.ok(!loaders.has(4));

  // The strip moves to 6..10: pages 3 and 5 (out of the window) are CANCELLED,
  // the still-in-window loaders 6/7 are REUSED untouched, 8..10 are fresh.
  env.wheelStripPage.value = 8;
  env.currentPage.value = 8;
  fns.preloadWheelStripThumbs();
  assert.equal(loader5.src, "", "a loader that scrolled out is cancelled");
  assert.equal(loaders.get(3) === undefined, true, "the cancelled loader left the map");
  assert.equal(loaders.get(6), loader6, "the overlapping in-window loader survives untouched");
  for (const p of [8, 9, 10]) assert.ok(loaders.has(p), "the newly covered pages preload");
  assert.ok(aspects.value[4] > 0, "a strip move never drops the measured aspects");

  // A gallery switch / unmount is the ONE moment the aspects are cleared.
  fns.resetWheelThumbPreload(false);
  assert.equal(loaders.size, 0, "the reset retires every loader");
  assert.ok(aspects.value[4] > 0, "a plain reset keeps the aspects");
  fns.resetWheelThumbPreload(true);
  assert.equal(Object.keys(aspects.value).length, 0, "the gallery-switch reset clears them");
});

test("ZING-19: the wheel img drops native lazy and the look-ahead rides range + 4", () => {
  const page = read("./src/views/ReaderPage.vue");
  const wheel = read("./src/components/reader/ReaderNavWheel.vue");
  // The preload layer owns the fetches; the native lazy margin double-queued
  // them behind it and delayed the strip.
  assert.doesNotMatch(wheel, /class="wheel-thumb" loading="lazy"/);
  // A wider look-ahead keeps the settle rebuild warm -- bounded by the same
  // debounce and the same tail cap.
  assert.match(page, /const start = Math\.max\(1, center - range - 4\);/);
  assert.match(page, /const end = Math\.min\(max, center \+ range \+ 4\);/);
  assert.match(page, /const WHEEL_LOOK_AHEAD_DEBOUNCE_MS = 120;/);
  assert.match(page, /const WHEEL_LOOK_AHEAD_MAX = 64;/);
  // Only a gallery switch / unmount clears the measured aspects.
  assert.match(page, /manifestRevision\.value = String\(res\?\.revision \|\| ""\);[\s\S]*?resetWheelThumbPreload\(true\);/);
  assert.match(page, /clearWheelStripSettle\(\);\s*resetWheelThumbPreload\(true\);/);
});

test("a thumb request is read-only on the server", () => {
  const reader = read("../webapi/routers/reader.py");
  // Its own cache, so building thumbnails cannot evict the reader's pages.
  // The value carries the source mtime alongside the bytes so the thumb
  // routes can still emit Last-Modified / answer 304.
  assert.match(reader, /_reader_wheel_thumb_cache: dict\[tuple\[str, int, str\], tuple\[bytes, str, int\]\] = \{\}/);
  assert.match(reader, /_reader_wheel_thumb_max = 256/);
  assert.match(reader, /async def _reader_wheel_thumb_bytes\(arcid: str, page_path: str, page_no: int\)/);
  // The mode itself has to exist, and stay out of the reading ladder. `auto`
  // joined the set with feat-16 (auto resolution) but is handled before the
  // ladder: it never reaches this spec table.
  assert.match(reader, /"thumb": \(200, 55\),/);
  assert.match(reader, /return text if text in \{"thumb", "low", "mid", "high", "original", "auto"\} else "high"/);
  // A thumb moves neither the cursor nor the session cache.
  assert.match(reader, /is_thumb = safe_mode == "thumb"/);
  assert.match(reader, /if not is_thumb:\s*session\["cursor"\] = _reader_page\(idx, total\)/);
  assert.match(reader, /if is_thumb:\s*#[^\n]*\n\s*#[^\n]*\n\s*thumb, thumb_type, thumb_mtime = await _reader_wheel_thumb_bytes/);
  // A re-uploaded gallery reuses its path-derived arcid, so the wheel cache has
  // to be dropped with the session caches.
  assert.match(reader, /_reader_wheel_thumb_cache\.clear\(\)/);
});

test("the wheel strip is the only consumer of the thumb mode", () => {
  const page = read("./src/views/ReaderPage.vue");
  // `pageRenderUrl` / `continuousRenderUrl` are the正文 and must keep the reader's
  // chosen quality -- a regression here would silently make the page blurry.
  assert.match(page, /function pageRenderUrl\(page\) \{\s*return withNonce\(pageImageUrl\(page\)/);
  assert.match(page, /function continuousRenderUrl\(page\) \{\s*return withNonce\(pageImageUrl\(page\)/);
  assert.match(page, /const mode = encodeURIComponent\(String\(readerImageQualityMode\.value \|\| "auto"\)/);
});
