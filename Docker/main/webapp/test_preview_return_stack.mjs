// ZING-19: the return-to-top / scroll-restoration contracts that the preview
// return stack rides on. The behavior half (push once, replace inside the
// pane, back-pops-on-close, refine on card-switch close) lives in
// test_feed_anchor_restore.mjs's VM harness; this file pins the surrounding
// wiring: the router / entry scroll-restoration takeover, the virtual-window
// immediate cover admission, the moved-window cover release and the
// store's long-distance return-to-top.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("ZING-19: native scroll restoration is owned by the app, not the browser", () => {
  const router = read("./src/router/index.js");
  // The router answers EVERY navigation with "keep the scroll where it is":
  // the feed's anchor / pixel memory is the single source of the list's place.
  assert.match(router, /scrollBehavior: \(\) => false,/);
  const main = read("./src/main.js");
  // The browser's OWN history scroll restoration is switched off before the
  // app mounts (guarded for non-window environments), so an Android Back onto
  // a `?pv=` / dashboard entry never restores a stale pixel offset.
  assert.match(main, /if \(typeof window !== "undefined" && window\.history && "scrollRestoration" in window\.history\) \{/);
  assert.match(main, /window\.history\.scrollRestoration = "manual";/);
  // The mount happens AFTER the takeover.
  assert.ok(main.indexOf("scrollRestoration") < main.indexOf('mount("#app")'));
});

test("ZING-19: the virtual window admits in-viewport covers immediately", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  // The registration gate: a card whose GLOBAL row falls inside the visible
  // row range registers `immediate` (real thumb_url from the first frame);
  // the judgment is pure row math, no DOM reads.
  assert.match(dash, /registerFeedCard\(el, item, globalIndex = -1\) \{/);
  assert.match(dash, /const range = this\._feedViewportRowRange\(\);/);
  assert.match(dash, /immediate = rowIdx >= range\.startRow && rowIdx < range\.endRow;/);
  assert.match(dash, /this\._feedCoverWindow\?\.register\(this\.previewItemKey\(item\), node, item, \{ immediate \}\);/);
  // The shared row-range helper feeds BOTH the registration gate and the
  // release pass -- one definition of "visible rows".
  assert.match(dash, /_feedViewportRowRange\(\) \{[\s\S]*?feedVirtualViewportRowRange\(grid, this\.feedVirtualScrollY, this\.feedVirtualListOffsetTop\);/);
  // The virtual list template carries the global index into the ref callback.
  assert.match(dash, /registerFeedCard\(el, item, itemIndex\)/);
  // FeedCard emits its global index with the registration (the paged branch
  // ignores it -- the gate stands down whenever `feedPaged` is true).
  const card = read("./src/components/dashboard/FeedCard.vue");
  assert.match(card, /\$emit\("register-card", el, this\.item, this\.itemIndex\)/);
});

test("ZING-19: a moved virtual window releases the new viewport's covers", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  // `updated()` runs the stamp-guarded release after every patch: one pass
  // per row window, never per re-render. Overscan cards that scroll INTO the
  // viewport without remounting get their covers released through it.
  assert.match(dash, /updated\(\) \{[\s\S]*?this\._maybeReleaseVirtualViewportCovers\(\);/);
  assert.match(dash, /_maybeReleaseVirtualViewportCovers\(\) \{[\s\S]*?stamp === this\._feedVirtualCoverReleaseStamp[\s\S]*?this\._releaseVirtualViewportCovers\(\);/);
  // The release itself stays bounded by the mounted window and idempotent
  // (markNear on a released record is a no-op).
  assert.match(dash, /_releaseVirtualViewportCovers\(\) \{[\s\S]*?win\.markNearKeys\(keys\);/);
});

test("ZING-19: a long return-to-top jumps synchronously, a short one stays smooth", () => {
  const store = read("./src/stores/dashboardStore.js");
  const at = store.indexOf("function scrollToTop() {");
  assert.ok(at > 0, "scrollToTop exists");
  let depth = 0;
  let end = -1;
  for (let i = at; i < store.length; i += 1) {
    const c = store[i];
    if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  const src = store.slice(at, end);
  const run = (scrollY, innerHeight) => {
    const calls = [];
    runInNewContext(`(() => { ${src}\n return scrollToTop; })()`, {
      window: { scrollY, innerHeight, scrollTo: (o) => calls.push(o) },
    })();
    return calls[0];
  };
  // Far beyond two viewport heights: a synchronous jump -- a `smooth` sweep
  // would fire a cover request for every row it passes and fill the 6-connection
  // pool with covers nobody sees.
  assert.equal(run(5000, 800).behavior, "auto");
  assert.equal(run(5000, 800).top, 0);
  // Exactly at the threshold stays smooth.
  assert.equal(run(1600, 800).behavior, "smooth");
  // A short distance keeps the smooth animation.
  assert.equal(run(900, 800).behavior, "smooth");
  // No measurable viewport: the smooth default stands (never NaN-compare).
  assert.equal(run(5000, 0).behavior, "smooth");
});