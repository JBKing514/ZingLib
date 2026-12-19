import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createFeedCoverWindow, FEED_THUMB_PLACEHOLDER } from "./src/utils/feedCoverWindow.js";
import { markRaw, reactive, effect } from "vue";

test("cover visibility belongs to image children, not the full dashboard render", () => {
  const page = readFileSync(new URL("./src/views/DashboardScopePage.vue", import.meta.url), "utf8");
  const card = readFileSync(new URL("./src/components/dashboard/FeedCard.vue", import.meta.url), "utf8");
  const image = readFileSync(new URL("./src/components/FeedCoverImage.vue", import.meta.url), "utf8");
  // ZING-15: the grid card moved into FeedCard.vue -- the list cover stays on
  // the dashboard page, the grid cover moves with the card. ZING-16: the
  // dashboard page now renders the list row in BOTH presentation branches
  // (paged + virtual), hence two usage sites there.
  assert.equal((page.match(/<FeedCoverImage\b/g) || []).length, 2);
  assert.equal((card.match(/<FeedCoverImage\b/g) || []).length, 1);
  assert.doesNotMatch(page, /feedDeferredKeys\.has\(/);
  assert.doesNotMatch(card, /deferredKeys\.has\(/);
  assert.match(image, /deferredKeys\.has\(coverKey\)/);
  const keys = reactive(new Set());
  let first = 0;
  let second = 0;
  const a = effect(() => { keys.has("a"); first++; });
  const b = effect(() => { keys.has("b"); second++; });
  keys.add("a");
  assert.equal(first, 2);
  assert.equal(second, 1);
  a.effect.stop();
  b.effect.stop();
});

test("raw feed rows update cover sources through independent reactive visibility", () => {
  let receive;
  const deferred = reactive(new Set());
  const item = markRaw({ thumb_url: "/thumb/a" });
  let rendered;
  let renders = 0;
  const runner = effect(() => { rendered = deferred.has("a") ? FEED_THUMB_PLACEHOLDER : item.thumb_url; renders++; });
  const window = createFeedCoverWindow({
    createObserver(callback) { receive = callback; return { observe() {}, unobserve() {}, disconnect() {} }; },
    onDeferredChange(key, value) { if (value) deferred.add(key); else deferred.delete(key); },
  });
  const node = { nodeType: 1, isConnected: true };
  window.register("a", node, item);
  window.pause();
  assert.equal(rendered, FEED_THUMB_PLACEHOLDER);
  window.resume();
  receive([{ target: node, isIntersecting: true }]);
  assert.equal(rendered, "/thumb/a");
  assert.equal(renders, 3);
  window.dispose();
  runner.effect.stop();
});

function harness() {
  let time = 0;
  let sequence = 0;
  let receive;
  let observeCalls = 0;
  const timers = new Map();
  const observed = new Set();
  const window = createFeedCoverWindow({
    createObserver(callback) {
      receive = callback;
      return {
        observe(node) { observed.add(node); observeCalls++; },
        unobserve: node => observed.delete(node),
        disconnect: () => observed.clear(),
      };
    },
    now: () => time,
    setTimer(callback, delay) {
      const id = ++sequence;
      timers.set(id, { callback, at: time + delay });
      return id;
    },
    clearTimer: id => timers.delete(id),
  });
  return {
    window, observed, timers,
    get observeCalls() { return observeCalls; },
    add(key) {
      const node = { nodeType: 1, isConnected: true, getBoundingClientRect() { throw Error("unexpected layout read"); } };
      const item = { thumb_url: `/thumb/${key}` };
      window.register(key, node, item);
      return { key, node, item };
    },
    emit(node, isIntersecting) { receive([{ target: node, isIntersecting }]); },
    advance(ms) {
      const end = time + ms;
      for (;;) {
        const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        time = next[1].at;
        timers.delete(next[0]);
        next[1].callback();
      }
      time = end;
    },
  };
}

test("distant covers release after the grace period without synchronous layout reads", () => {
  const h = harness();
  const { node, item } = h.add("a");
  // A fresh record is near-gated from the first frame: it stays deferred
  // (placeholder) until the window's observer reports the card near.
  assert.equal(Boolean(item._thumbDeferred), true);
  h.emit(node, true);
  assert.equal(Boolean(item._thumbDeferred), false);
  // Once loaded, a card that drifts far gets the grace period before its
  // release -- and returns to loading at once when it comes back near.
  // ZING-19 widened the grace to 800ms: a fast swipe-back must find the
  // covers it just passed still loaded, not re-queued behind a round trip.
  h.emit(node, false);
  h.advance(799);
  assert.equal(Boolean(item._thumbDeferred), false);
  h.advance(1);
  assert.equal(item._thumbDeferred, true);
  h.emit(node, true);
  assert.equal(item._thumbDeferred, false);
});

test("returning to the preload margin cancels a stale release even before the card is visible", () => {
  const h = harness();
  const { node, item } = h.add("a");
  h.emit(node, false);
  h.advance(200);
  h.emit(node, true);
  h.advance(1000);
  assert.equal(Boolean(item._thumbDeferred), false);
  assert.equal(h.timers.size, 0);
});

test("a thousand releases share one timer and preserve individual deadlines", () => {
  const h = harness();
  const rows = Array.from({ length: 1000 }, (_, i) => h.add(String(i)));
  // Near-gated fresh records only queue a release after they have loaded;
  // a thousand such releases still share ONE timer.
  rows.forEach(({ node }) => h.emit(node, true));
  rows.forEach(({ node }) => h.emit(node, false));
  assert.equal(h.timers.size, 1);
  h.advance(200);
  const later = h.add("later");
  h.emit(later.node, true);
  h.emit(later.node, false);
  h.advance(599); // t=799: inside the 800ms grace -- nothing released yet
  assert.ok(rows.every(({ item }) => !item._thumbDeferred));
  assert.ok(!later.item._thumbDeferred, "a release still inside its own grace period stays loaded");
  assert.equal(h.timers.size, 1);
  h.advance(1); // t=800: the first batch's deadline hits
  assert.ok(rows.every(({ item }) => item._thumbDeferred));
  assert.ok(!later.item._thumbDeferred, "the later deadline is still pending");
  assert.equal(h.timers.size, 1);
  h.advance(200); // t=1000: the later deadline hits
  assert.equal(later.item._thumbDeferred, true);
  assert.equal(h.timers.size, 0);
});

test("null refs unobserve removed cards and cancel their queued releases", () => {
  const h = harness();
  const { node, item } = h.add("a");
  // Load it, queue its release, then remove the card: the queued release is
  // cancelled and the loaded state survives.
  h.emit(node, true);
  h.emit(node, false);
  h.window.register("a", null, item);
  assert.equal(h.observed.size, 0);
  assert.equal(h.timers.size, 0);
  h.emit(node, false);
  h.advance(1000);
  assert.equal(Boolean(item._thumbDeferred), false);
});

test("rebinding a row snapshot preserves deferred state without observing the same node twice", () => {
  const h = harness();
  const { node, item } = h.add("a");
  h.emit(node, false);
  h.advance(400);
  const replacement = { thumb_url: "/thumb/new-a" };
  h.window.register("a", node, replacement);
  assert.equal(replacement._thumbDeferred, true);
  assert.equal(h.observeCalls, 1);
  h.emit(node, true);
  assert.equal(replacement._thumbDeferred, false);
  assert.equal(item._thumbDeferred, true, "late updates must not mutate the old row snapshot");
});

test("replacing a node prevents old observer entries from affecting the new card", () => {
  const h = harness();
  const old = h.add("a");
  h.emit(old.node, false);
  const next = h.add("a");
  h.emit(old.node, false);
  h.advance(1000);
  assert.equal(Boolean(next.item._thumbDeferred), true, "a fresh record stays near-gated until its own node is reported near");
  h.emit(next.node, true);
  assert.equal(Boolean(next.item._thumbDeferred), false);
  assert.deepEqual([...h.observed], [next.node]);
});

test("KeepAlive pause releases covers and resume restores only near cards", () => {
  const h = harness();
  const first = h.add("a");
  h.emit(first.node, false);
  h.window.pause();
  assert.equal(h.observed.size, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(first.item._thumbDeferred, true);
  h.emit(first.node, true);
  assert.equal(first.item._thumbDeferred, true, "callbacks queued before pause are ignored");
  const second = h.add("b");
  assert.equal(second.item._thumbDeferred, true);
  h.window.resume();
  assert.equal(h.observed.size, 2);
  h.emit(first.node, true);
  assert.equal(first.item._thumbDeferred, false);
  assert.equal(second.item._thumbDeferred, true);
});

test("ZING-19: pause keeps the loaded screen and resume never flashes placeholders", () => {
  const h = harness();
  const first = h.add("a");
  const second = h.add("b");
  // Load both, then let ONE of them drift off screen (a queued release).
  h.emit(first.node, true);
  h.emit(second.node, true);
  h.emit(second.node, false);
  h.advance(200); // second's release is pending inside its grace period
  assert.equal(h.timers.size, 1);
  // The KeepAlive trip through the reader: pause stops the machinery but
  // keeps BOTH covers -- the current screen must not blank into placeholders.
  h.window.pause();
  assert.equal(h.observed.size, 0);
  assert.equal(h.timers.size, 0, "the release timer dies with the pause");
  assert.equal(Boolean(first.item._thumbDeferred), false, "the loaded cover survives the pause");
  assert.equal(Boolean(second.item._thumbDeferred), false, "even a pending release does not fire while paused");
  // Resume re-observes; the covers stay loaded -- no flash, no re-queue.
  h.window.resume();
  assert.equal(h.observed.size, 2);
  assert.equal(Boolean(first.item._thumbDeferred), false);
  assert.equal(Boolean(second.item._thumbDeferred), false);
  h.window.dispose();
});

test("ZING-19: an immediate registration shows the real cover from the first frame", () => {
  const changes = [];
  let time = 0;
  let sequence = 0;
  let receive;
  const timers = new Map();
  const observed = new Set();
  const window = createFeedCoverWindow({
    createObserver(callback) {
      receive = callback;
      return {
        observe(node) { observed.add(node); },
        unobserve: (node) => observed.delete(node),
        disconnect: () => observed.clear(),
      };
    },
    now: () => time,
    setTimer(callback, delay) { const id = ++sequence; timers.set(id, { callback, at: time + delay }); return id; },
    clearTimer: (id) => timers.delete(id),
    onDeferredChange: (key, deferred) => changes.push([key, deferred]),
  });
  const node = { nodeType: 1, isConnected: true };
  const item = { thumb_url: "/thumb/a" };
  // A virtual-window card inside the visible row range: registered immediate,
  // it starts LOADED (no placeholder frame) and still observes, so a later
  // off-screen report releases it through the same grace-period path.
  window.register("a", node, item, { immediate: true });
  assert.equal(Boolean(item._thumbDeferred), false);
  assert.deepEqual(changes, [["a", false]], "the immediate admit reports the released state");
  assert.equal(observed.has(node), true, "the record still observes for later releases");
  receive([{ target: node, isIntersecting: false }]);
  time += 800;
  for (let guard = 0; guard < 5; guard += 1) {
    const due = [...timers.entries()].filter(([, t]) => t.at <= time);
    if (!due.length) break;
    for (const [id] of due) timers.delete(id);
    for (const [, t] of due) t.callback();
  }
  assert.equal(item._thumbDeferred, true, "an immediate card releases like any other once it drifts off");
  // The default registration keeps the near-gated first-frame behaviour.
  const gated = { thumb_url: "/thumb/b" };
  window.register("b", { nodeType: 1, isConnected: true }, gated);
  assert.equal(Boolean(gated._thumbDeferred), true);
  window.dispose();
});

test("disposal clears observers and timers and cannot be revived by late callbacks", () => {
  const h = harness();
  const { node, item } = h.add("a");
  h.emit(node, false);
  h.window.dispose();
  h.window.resume();
  h.emit(node, true);
  h.advance(1000);
  assert.equal(item._thumbDeferred, true);
  assert.equal(h.observed.size, 0);
  assert.equal(h.timers.size, 0);
});

test("an unavailable IntersectionObserver leaves real thumbnails usable", () => {
  const window = createFeedCoverWindow({ createObserver: null });
  const item = { thumb_url: "/thumb/a", _thumbDeferred: true };
  window.register("a", { nodeType: 1, isConnected: true }, item);
  assert.equal(item._thumbDeferred, false);
  window.pause();
  window.resume();
  window.dispose();
});

test("ordinary cover loads do not write reactive retry state, while retry successes still reset it", () => {
  const source = readFileSync(new URL("./src/views/DashboardScopePage.vue", import.meta.url), "utf8");
  const body = source.match(/onFeedImageLoaded\(item, event\) \{([\s\S]*?)\n    \},/)[1];
  const load = runInNewContext(`(function(item, event) {${body}})`, { FEED_THUMB_PLACEHOLDER });
  const reset = [];
  const receiver = { onImageLoaded: item => reset.push(item) };
  const ordinary = Object.freeze({ thumb_url: "/thumb/a" });
  load.call(receiver, ordinary, { target: { getAttribute: () => "/thumb/a" } });
  assert.equal(reset.length, 0, "successful first loads should not invalidate the whole gallery feed");
  const retrying = { _is_retrying: true, _retries: 3 };
  load.call(receiver, retrying, { target: { getAttribute: () => FEED_THUMB_PLACEHOLDER } });
  assert.equal(reset.length, 0, "placeholder success must not clear a real image's retry state");
  load.call(receiver, retrying, { target: { getAttribute: () => "/thumb/a" } });
  assert.deepEqual(reset, [retrying]);
});

test("markNear releases only the target keys, cancels queued releases, no layout reads", () => {
  const h = harness();
  const a = h.add("a");
  const b = h.add("b");
  // Fresh records are deferred; markNear releases the target key only.
  h.window.markNear("a");
  assert.equal(Boolean(a.item._thumbDeferred), false);
  assert.equal(Boolean(b.item._thumbDeferred), true, "untouched keys stay deferred");
  // A queued release of the same record is cancelled: the cover cannot bounce
  // back to the placeholder behind a landing.
  h.emit(a.node, true);
  h.emit(a.node, false);
  h.window.markNear("a");
  h.advance(1000);
  assert.equal(Boolean(a.item._thumbDeferred), false);
  assert.equal(h.timers.size, 0, "no timer survives the cancellation");
  // Idempotent and safe for unknown keys; the batch form skips them too.
  h.window.markNear("a");
  h.window.markNearKeys(["a", "nope"]);
  h.window.markNearKeys(null);
  // Disposal retires it.
  h.window.dispose();
  h.window.markNear("b");
  h.window.markNearKeys(["b"]);
});

test("ZING-18: stats() is a read-only census of the closure-private maps", () => {
  const h = harness();
  const a = h.add("a");
  const b = h.add("b");
  let stats = h.window.stats();
  assert.equal(stats.records, 2);
  assert.equal(stats.byNode, 2);
  assert.equal(stats.pending, 0);
  assert.equal(stats.disposed, false);
  // A queued release shows up in `pending` -- the virtual-unmount probe reads
  // exactly this census to prove no record accumulates across scroll passes.
  // (Fresh records start near-gated: release them first, then let them drift.)
  h.emit(a.node, true);
  h.emit(b.node, true);
  h.emit(a.node, false);
  h.emit(b.node, false);
  h.advance(200); // inside the 800ms grace period: both releases pending
  stats = h.window.stats();
  assert.equal(stats.pending, 2);
  h.advance(800);
  assert.equal(h.window.stats().pending, 0, "the flush drains pending");
  // The null-ref unmount path retires the record from every map.
  h.window.register("a", null, a.item);
  stats = h.window.stats();
  assert.equal(stats.records, 1);
  assert.equal(stats.byNode, 1);
  // Disposal zeroes the whole closure.
  h.window.dispose();
  stats = h.window.stats();
  assert.equal(stats.records, 0);
  assert.equal(stats.byNode, 0);
  assert.equal(stats.pending, 0);
  assert.equal(stats.disposed, true);
  assert.equal(stats.hasTimer, false);
});

test("ZING-19 review S2: the keep-alive census stays bounded across long trips and unmounts", () => {
  const h = harness();
  const rows = Array.from({ length: 64 }, (_, i) => h.add(String(i)));
  rows.forEach(({ node }) => h.emit(node, true));
  // A long KeepAlive session: pause/resume cycles stop the machinery but
  // never grow the census (records keep their loaded state, no timers).
  for (let trip = 0; trip < 5; trip += 1) {
    h.window.pause();
    h.window.resume();
  }
  let stats = h.window.stats();
  assert.equal(stats.records, 64);
  assert.equal(stats.byNode, 64);
  assert.equal(stats.pending, 0);
  assert.equal(stats.hasTimer, false);
  // The virtual window's real release path: null refs retire every record.
  for (const { key, item } of rows) h.window.register(key, null, item);
  stats = h.window.stats();
  assert.equal(stats.records, 0, "unmounted cards leave no record behind");
  assert.equal(stats.byNode, 0);
  assert.equal(stats.pending, 0);
  h.window.dispose();
  stats = h.window.stats();
  assert.equal(stats.disposed, true);
});
