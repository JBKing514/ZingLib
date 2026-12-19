import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createPageCommitQueue } from "./src/utils/pageCommitQueue.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

/** A loader whose every call is resolved by hand, so a test can decide the order. */
function manualLoader() {
  const calls = [];
  const load = (url) => new Promise((resolve) => {
    calls.push({ url, resolve });
  });
  return { load, calls };
}

const flush = () => new Promise((r) => setImmediate(r));

test("a page reaches the screen only after its bytes have decoded", async () => {
  const { load, calls } = manualLoader();
  const committed = [];
  const q = createPageCommitQueue({ load, onCommit: (k) => committed.push(k) });

  q.request("s:2", ["/page/2"]);
  await flush();
  assert.deepEqual(committed, [], "nothing on screen while the page is still loading");

  calls[0].resolve(true);
  await flush();
  assert.deepEqual(committed, ["s:2"]);
});

test("a burst of turns commits only the last target", async () => {
  const { load, calls } = manualLoader();
  const committed = [];
  const q = createPageCommitQueue({ load, onCommit: (k) => committed.push(k) });

  q.request("s:2", ["/page/2"]);
  q.request("s:3", ["/page/3"]);
  q.request("s:4", ["/page/4"]);
  await flush();

  // The middle turn finishing first must not paint over the newer target.
  calls[1].resolve(true);
  await flush();
  assert.deepEqual(committed, [], "a superseded turn commits nothing");

  calls[0].resolve(true);
  await flush();
  assert.deepEqual(committed, [], "a stale turn commits nothing either");

  calls[2].resolve(true);
  await flush();
  assert.deepEqual(committed, ["s:4"]);
});

test("a spread commits as a pair, never half of one", async () => {
  const { load, calls } = manualLoader();
  const committed = [];
  const q = createPageCommitQueue({ load, onCommit: (k) => committed.push(k) });

  q.request("d:7", ["/page/7", "/page/8"]);
  await flush();
  assert.equal(calls.length, 2);

  calls[0].resolve(true);
  await flush();
  assert.deepEqual(committed, [], "the left half alone is not a spread");

  calls[1].resolve(true);
  await flush();
  assert.deepEqual(committed, ["d:7"]);
});

test("a broken page still commits so the error state can be shown", async () => {
  const { load, calls } = manualLoader();
  const committed = [];
  const q = createPageCommitQueue({ load, onCommit: (k, info) => committed.push([k, info.ready]) });

  q.request("s:9", ["/page/9"]);
  await flush();
  calls[0].resolve(false);
  await flush();
  assert.deepEqual(committed, [["s:9", false]], "staying on the previous page forever is worse");
});

test("a stalled request does not hold the reader hostage", async () => {
  const { load } = manualLoader();
  const committed = [];
  const timers = [];
  const q = createPageCommitQueue({
    load,
    onCommit: (k, info) => committed.push([k, info.ready]),
    timeoutMs: 50,
    schedule: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    cancel: () => {},
  });

  q.request("s:11", ["/page/11"]);
  await flush();
  assert.deepEqual(committed, []);

  timers[0]();
  assert.deepEqual(committed, [["s:11", false]], "timed out, still show something");
});

test("asking for the page already on screen does not reload it", async () => {
  const { load, calls } = manualLoader();
  const committed = [];
  const q = createPageCommitQueue({ load, onCommit: (k) => committed.push(k) });

  q.request("s:2", ["/page/2"]);
  await flush();
  calls[0].resolve(true);
  await flush();

  await q.request("s:2", ["/page/2"]);
  assert.equal(calls.length, 1, "no second request for the same page");
  assert.deepEqual(committed, ["s:2"]);
});

// --- ZING-19: cancellation of superseded page turns --------------------------

test("a superseding request aborts the previous in-flight loads", async () => {
  const signals = [];
  const load = (url, opts) => new Promise((resolve) => {
    signals.push({ url, signal: opts?.signal, resolve });
  });
  const committed = [];
  const q = createPageCommitQueue({ load, onCommit: (k) => committed.push(k) });

  q.request("s:2", ["/page/2"]);
  q.request("s:3", ["/page/3"]);
  await flush();

  assert.equal(signals.length, 2);
  assert.equal(signals[0].signal.aborted, true, "the skipped page's load is cancelled");
  assert.equal(signals[1].signal.aborted, false, "the newest request keeps its connection");
  // The aborted loader resolves false (ReaderPage clears src on abort); the
  // queue's token drops it either way -- only the final target commits.
  signals[0].resolve(false);
  signals[1].resolve(true);
  await flush();
  assert.deepEqual(committed, ["s:3"]);
});

test("reset() aborts the in-flight request too", async () => {
  const signals = [];
  const load = (url, opts) => new Promise((resolve) => {
    signals.push({ url, signal: opts?.signal, resolve });
  });
  const q = createPageCommitQueue({ load, onCommit: () => {} });

  q.request("s:4", ["/page/4"]);
  await flush();
  assert.equal(signals[0].signal.aborted, false);
  q.reset("s:9");
  assert.equal(signals[0].signal.aborted, true, "the route-enter reset retires the request");
  signals[0].resolve(true);
  await flush();
});

test("a loader without signal support keeps the historic behaviour", async () => {
  // An old-style loader ignores the optional second argument entirely.
  const calls = [];
  const load = (url) => new Promise((resolve) => {
    calls.push({ url, resolve });
  });
  const committed = [];
  const q = createPageCommitQueue({ load, onCommit: (k) => committed.push(k) });

  q.request("s:2", ["/page/2"]);
  q.request("s:3", ["/page/3"]);
  await flush();
  assert.equal(calls.length, 2, "both requests still run to completion");
  calls[0].resolve(true);
  calls[1].resolve(true);
  await flush();
  assert.deepEqual(committed, ["s:3"], "the token drop is unchanged");
});

test("ZING-19: ReaderPage's page preload honours the abort signal", () => {
  const page = read("./src/views/ReaderPage.vue");
  // The loader takes the queue's `{ signal }`, unbinds its callbacks and
  // clears `src` on abort -- freeing the browser connection the skipped
  // page was holding for the finally-stopped page.
  assert.match(page, /function preloadPageImage\(url, opts = \{\}\) \{/);
  assert.match(page, /const signal = opts && typeof opts === "object" \? opts\.signal : null;/);
  assert.match(page, /signal\.addEventListener\("abort", onAbort, \{ once: true \}\);/);
  assert.match(page, /const onAbort = \(\) => \{[\s\S]*?img\.onload = null;[\s\S]*?img\.src = "";/);
  // The queue itself is wired to pass the signal through.
  const queue = read("./src/utils/pageCommitQueue.js");
  assert.match(queue, /load\(url, loadOptions\)/);
  assert.match(queue, /const controller = typeof AbortController === "function" \? new AbortController\(\) : null;/);
  assert.match(queue, /function abortInFlight\(\)/);
});
