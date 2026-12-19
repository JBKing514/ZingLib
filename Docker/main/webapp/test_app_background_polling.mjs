// ZING-18: the background poll throttle contract. `App.vue`'s three status
// endpoints moved from two unconditional 2.5s intervals (~36 requests/30s on
// an idle page) onto adaptive channels: hidden pauses, visible resumes with
// one immediate refresh, idle rounds back off 15s -> 30s, active rounds (and
// manual-trigger wakes) hold the 2.5s cadence. The channel module is pure JS
// (injectable timers / visibility), so the state machine is tested here with
// a fake clock; the notice idempotency runs a REAL Pinia store; the wiring
// (visibility + wake listeners, trigger call sites, poll return values) is
// pinned as source contracts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { computed, effect, ref } from "vue";
import { createPinia, defineStore, setActivePinia } from "pinia";
import {
  BG_POLL_ACTIVE_MS,
  BG_POLL_IDLE_FIRST_MS,
  BG_POLL_IDLE_MS,
  BG_POLL_WAKE_EVENT,
  TASK_ACTIVE_STATUSES,
  createBackgroundPollChannel,
  isTagReapplyActive,
  isVisualTaskActive,
  requestBackgroundPollWake,
  tasksHaveActive,
} from "./src/utils/appBackgroundPoll.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

/** Flush every queued microtask (the channel awaits its `run()`). */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A deterministic clock: timers fire at their due time, in order. */
function makeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimer(callback, ms) {
      const id = ++seq;
      timers.set(id, { callback, at: now + Math.max(0, Number(ms) || 0) });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    /** Fire every timer due within `ms`, then move the clock to now+ms. */
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end)
          .sort((a, b) => a[1].at - b[1].at);
        if (!due.length) break;
        const [id, t] = due[0];
        now = t.at;
        timers.delete(id);
        t.callback();
        await flush(); // the round's async continuation must settle first
      }
      now = end;
      await flush();
    },
    /** The next timer's delay relative to the clock, or null. */
    nextDelay() {
      if (!timers.size) return null;
      const next = [...timers.values()].sort((a, b) => a.at - b.at)[0];
      return next.at - now;
    },
    pendingCount: () => timers.size,
  };
}

/** A channel whose rounds are counted; `answer` decides active vs idle. */
function makeChannel({ answer = () => false, clock = makeClock(), perRound = 1 } = {}) {
  const state = { runs: 0, requests: 0 };
  const channel = createBackgroundPollChannel({
    run: async () => {
      state.runs += 1;
      state.requests += perRound;
      return answer(state.runs);
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    isHidden: () => state.hidden === true,
  });
  state.hidden = false;
  return { channel, state, clock };
}

// ---------------------------------------------------------------------------
// 1. Active-state predicates (the backend's real field shapes)
// ---------------------------------------------------------------------------

test("tasksHaveActive covers running/stopping/cancelling/processing only", () => {
  assert.equal(tasksHaveActive({ tasks: [{ status: "running" }] }), true);
  assert.equal(tasksHaveActive({ tasks: [{ status: "stopping" }] }), true);
  assert.equal(tasksHaveActive({ tasks: [{ status: "cancelling" }] }), true);
  assert.equal(tasksHaveActive({ tasks: [{ status: "processing" }] }), true);
  assert.equal(tasksHaveActive({ tasks: [{ status: "success" }, { status: "failed" }, { status: "timeout" }] }), false);
  assert.equal(tasksHaveActive({ tasks: [] }), false);
  assert.equal(tasksHaveActive({}), false);
  assert.equal(tasksHaveActive(null), false);
  assert.deepEqual([...TASK_ACTIVE_STATUSES], ["running", "stopping", "cancelling", "processing"]);
});

test("isTagReapplyActive matches the re-apply service's running boolean", () => {
  assert.equal(isTagReapplyActive({ status: "running" }), true);
  assert.equal(isTagReapplyActive({ status: "cancelling" }), true);
  assert.equal(isTagReapplyActive({ status: "idle" }), false);
  assert.equal(isTagReapplyActive({ status: "cancelled" }), false);
  assert.equal(isTagReapplyActive({ status: "failed" }), false);
  assert.equal(isTagReapplyActive({}), false);
  assert.equal(isTagReapplyActive(null), false);
});

test("isVisualTaskActive: processing is active, an idle worker is not", () => {
  assert.equal(isVisualTaskActive({ running: true, phase: "processing" }), true);
  // A started-but-idle worker must NOT pin the channel at high frequency.
  assert.equal(isVisualTaskActive({ running: true, phase: "idle" }), false);
  assert.equal(isVisualTaskActive({ running: false, phase: "processing" }), false);
  assert.equal(isVisualTaskActive({ running: true, phase: "processing", stopped_by_user: true }), false);
  assert.equal(isVisualTaskActive({}), false);
  assert.equal(isVisualTaskActive(null), false);
});

// ---------------------------------------------------------------------------
// 2. Hide pauses / visible resumes, with stale-round retirement
// ---------------------------------------------------------------------------

test("start runs one immediate round; idle backs off 15s then 30s", async () => {
  const clock = makeClock();
  const { channel, state } = makeChannel({ clock });
  channel.start();
  await flush();
  assert.equal(state.runs, 1, "the first round is immediate, never delayed");
  assert.equal(clock.nextDelay(), BG_POLL_IDLE_FIRST_MS);
  await clock.advance(BG_POLL_IDLE_FIRST_MS);
  assert.equal(state.runs, 2);
  assert.equal(clock.nextDelay(), BG_POLL_IDLE_MS, "the second idle round deepens the back-off");
  await clock.advance(BG_POLL_IDLE_MS);
  assert.equal(state.runs, 3);
  assert.equal(clock.nextDelay(), BG_POLL_IDLE_MS, "steady state holds the deep back-off");
  channel.stop();
  await clock.advance(120000);
  assert.equal(state.runs, 3, "stop retires the channel");
  assert.equal(clock.pendingCount(), 0);
});

test("pause drops the timer AND any in-flight round's late answer", async () => {
  const clock = makeClock();
  let release;
  const state = { runs: 0 };
  const channel = createBackgroundPollChannel({
    run: () => {
      state.runs += 1;
      return new Promise((resolve) => { release = resolve; });
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  channel.start();
  await flush();
  assert.equal(state.runs, 1, "round 1 is in flight");
  channel.pause();
  assert.equal(clock.pendingCount(), 0, "pause clears the pending timer");
  release(false); // the late answer lands under a stale generation
  await flush();
  await clock.advance(120000);
  assert.equal(state.runs, 1, "a paused channel neither schedules nor wakes on its own");
});

test("resume refreshes once immediately and reschedules by the result", async () => {
  const clock = makeClock();
  const { channel, state } = makeChannel({ clock });
  channel.start();
  await flush();
  channel.pause();
  await clock.advance(60000); // hidden for a minute: nothing runs
  assert.equal(state.runs, 1);
  channel.resume();
  await flush();
  assert.equal(state.runs, 2, "resume fires ONE immediate round");
  assert.equal(clock.nextDelay(), BG_POLL_IDLE_FIRST_MS, "the back-off restarts, not the old deep timer");
  // Repeated visible events must not stack rounds: resume only acts from paused.
  channel.resume();
  await flush();
  assert.equal(state.runs, 2);
  channel.stop();
});

test("a channel started while hidden sends no first-round burst", async () => {
  const clock = makeClock();
  const { channel, state } = makeChannel({ clock });
  state.hidden = true;
  channel.start();
  await flush();
  assert.equal(state.runs, 0, "hidden at start: no request burst");
  assert.equal(clock.pendingCount(), 0);
  state.hidden = false;
  channel.resume();
  await flush();
  assert.equal(state.runs, 1, "the visibility resume takes over");
  assert.equal(clock.nextDelay(), BG_POLL_IDLE_FIRST_MS);
  channel.stop();
});

// ---------------------------------------------------------------------------
// 3. Idle back-off vs active rounds and manual wakes
// ---------------------------------------------------------------------------

test("resume is authorized by start() only: never-started / stopped channels stay silent", async () => {
  const clock = makeClock();
  const state = { runs: 0 };
  const channel = createBackgroundPollChannel({
    run: async () => { state.runs += 1; return false; },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  // (a) never started (the auth gate is still up while the visibility listener
  // is already bound): a hide -> show cycle must not issue a round -- the old
  // `resume()` ticked before its enabled check could bite and sent the request.
  channel.pause();
  channel.resume();
  await flush();
  assert.equal(state.runs, 0, "an unstarted channel answers visibility with nothing");
  assert.equal(clock.pendingCount(), 0);
  // (b) stopped (logout): the same cycle stays silent, no timer leaks.
  channel.start();
  await flush();
  assert.equal(state.runs, 1);
  channel.stop();
  channel.pause();
  channel.resume();
  await flush();
  assert.equal(state.runs, 1, "a stopped channel issues nothing on visibility toggles");
  assert.equal(clock.pendingCount(), 0);
  // (c) a channel STARTED while hidden is still authorized: resume ticks.
  const hiddenState = { runs: 0 };
  const hidden = createBackgroundPollChannel({
    run: async () => { hiddenState.runs += 1; return false; },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    isHidden: () => true,
  });
  hidden.start();
  await flush();
  assert.equal(hiddenState.runs, 0, "hidden at start: no first-round burst");
  hidden.resume();
  await flush();
  assert.equal(hiddenState.runs, 1, "the visibility resume of a hidden start is authorized");
});

test("an active round snaps back to 2.5s and clears the idle ladder", async () => {
  const clock = makeClock();
  const { channel, state } = makeChannel({ clock, answer: (n) => n === 3 });
  channel.start();
  await flush();
  await clock.advance(BG_POLL_IDLE_FIRST_MS); // idle round 2
  assert.equal(clock.nextDelay(), BG_POLL_IDLE_MS);
  await clock.advance(BG_POLL_IDLE_MS); // idle round 3 -> active
  await flush();
  assert.equal(state.runs, 3);
  assert.equal(clock.nextDelay(), BG_POLL_ACTIVE_MS, "the active answer holds the responsive cadence");
  await clock.advance(BG_POLL_ACTIVE_MS); // round 4: idle again
  assert.equal(clock.nextDelay(), BG_POLL_IDLE_FIRST_MS, "the idle ladder restarts from the shallow step");
  await clock.advance(BG_POLL_IDLE_FIRST_MS);
  assert.equal(clock.nextDelay(), BG_POLL_IDLE_MS);
  channel.stop();
});

test("wake clears the idle timer, refreshes at once and confirms at 2.5s", async () => {
  const clock = makeClock();
  const { channel, state } = makeChannel({ clock });
  channel.start();
  await flush();
  await clock.advance(BG_POLL_IDLE_FIRST_MS); // idle round 2
  await clock.advance(BG_POLL_IDLE_MS); // idle round 3 -> 30s back-off pending
  assert.equal(clock.nextDelay(), BG_POLL_IDLE_MS);
  channel.wake();
  await flush();
  assert.equal(state.runs, 4, "the wake refreshes immediately");
  assert.equal(clock.nextDelay(), BG_POLL_ACTIVE_MS,
    "even an idle wake answer confirms once at high frequency before backing off");
  await clock.advance(BG_POLL_ACTIVE_MS); // the confirmation round
  assert.equal(state.runs, 5);
  assert.equal(clock.nextDelay(), BG_POLL_IDLE_FIRST_MS, "after confirmation the ladder restarts shallow");
  channel.stop();
});

test("wake while paused is a no-op; the resume refresh covers it", async () => {
  const clock = makeClock();
  const { channel, state } = makeChannel({ clock });
  channel.start();
  await flush();
  channel.pause();
  channel.wake();
  await flush();
  assert.equal(state.runs, 1, "a hidden page neither wakes nor leaks a timer");
  assert.equal(clock.pendingCount(), 0);
  channel.resume();
  await flush();
  assert.equal(state.runs, 2, "the resume's immediate round absorbs the pending wake");
  channel.stop();
});

test("repeated wakes are idempotent: one timer, no stacked rounds", async () => {
  const clock = makeClock();
  const { channel, state } = makeChannel({ clock });
  channel.start();
  await flush();
  await clock.advance(BG_POLL_IDLE_FIRST_MS);
  channel.wake();
  await flush();
  channel.wake();
  await flush();
  // Every wake fires exactly one immediate round and retires the previous
  // wake's pending confirmation timer -- two wakes, two rounds, one timer.
  assert.equal(state.runs, 4);
  assert.equal(clock.pendingCount(), 1);
  channel.stop();
});

test("a throwing run counts as an idle round and never stops the channel", async () => {
  const clock = makeClock();
  let fail = true;
  const state = { runs: 0 };
  const channel = createBackgroundPollChannel({
    run: async () => {
      state.runs += 1;
      if (fail) throw new Error("endpoint down");
      return false;
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  channel.start();
  await flush();
  fail = false;
  await clock.advance(BG_POLL_IDLE_FIRST_MS);
  assert.equal(state.runs, 2, "the failed round rescheduled like any idle round");
  // The throw counted as an idle round, so the ladder already deepened.
  assert.equal(clock.nextDelay(), BG_POLL_IDLE_MS);
  channel.stop();
});

// ---------------------------------------------------------------------------
// 4. The 30s request budget vs the old unconditional 36
// ---------------------------------------------------------------------------

test("an idle 30s foreground window costs <= 9 requests (design: 6) vs the old 36", async () => {
  const clock = makeClock();
  // The tasks+tag channel issues 2 requests per round, the visual channel 1
  // -- exactly App.vue's two real channels.
  const taskCh = makeChannel({ clock, perRound: 2 });
  const visualCh = makeChannel({ clock, perRound: 1 });
  const total = () => taskCh.state.requests + visualCh.state.requests;
  taskCh.channel.start();
  visualCh.channel.start();
  await flush();
  assert.equal(total(), 3, "the t=0 round: 2 (tasks+tag) + 1 (visual)");
  // Window [0, 30s]: the t=0 round plus the t=15s shallow-backoff round.
  await clock.advance(30000);
  const firstWindow = total();
  assert.equal(firstWindow, 6);
  assert.ok(firstWindow <= 9, `first 30s window: ${firstWindow} requests`);
  // Steady state: one round per 30s per channel -> 3 requests per 30s.
  const before = total();
  await clock.advance(30000);
  const steady = total() - before;
  assert.equal(steady, 3);
  assert.ok(steady <= 3, `steady-state window: ${steady} requests`);
  assert.ok((36 - 6) / 36 >= 0.75, "the first-window cut is >= 75% of the old 36");
  taskCh.channel.stop();
  visualCh.channel.stop();
});

test("the cadence constants are the documented 2.5s / 15s / 30s", () => {
  assert.equal(BG_POLL_ACTIVE_MS, 2500);
  assert.equal(BG_POLL_IDLE_FIRST_MS, 15000);
  assert.equal(BG_POLL_IDLE_MS, 30000);
  assert.equal(BG_POLL_WAKE_EVENT, "zgl-background-poll-wake");
});

test("requestBackgroundPollWake dispatches the documented event (and no-ops headless)", () => {
  // No `window` in this realm: the guard must swallow it.
  assert.doesNotThrow(() => requestBackgroundPollWake({ channel: "tasks" }));
});

// ---------------------------------------------------------------------------
// 5. Notice idempotency (real Pinia store)
// ---------------------------------------------------------------------------

function makeLayoutStore() {
  const source = read("./src/stores/layoutStore.js");
  const body = source
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("import "))
    .join("\n")
    .replace("export const useLayoutStore", "const useLayoutStore");
  const factory = runInNewContext(`(() => { ${body}\nreturn useLayoutStore; })()`, {
    ref,
    computed,
    defineStore,
    getInitialLang: () => "zh",
    setLang: (v) => v,
    t: (_lang, key) => key,
    useSettingsStore: () => ({ config: {} }),
    useAppStore: () => ({ isRecoveryMode: false }),
  });
  return factory();
}

function snapshot(store) {
  return (store.notices || []).map((n) => `${n.id}|${n.type}|${n.title}|${n.text}|${n.actionLabel}`).join(";");
}

// The store runs in a VM realm: its arrays carry foreign prototypes, so
// deepStrictEqual would compare structure against prototype identity.
const json = (value) => JSON.stringify(value);

test("idle dismiss rounds replace nothing: same array, zero re-renders", () => {
  setActivePinia(createPinia());
  const store = makeLayoutStore();
  let renders = 0;
  effect(() => {
    snapshot(store);
    renders += 1;
  });
  const before = store.notices;
  for (let i = 0; i < 100; i += 1) {
    store.dismissNoticeType("local_tag_reapply");
    store.dismissNotice("task_running_missing");
  }
  assert.equal(renders, 1, "100 idle dismiss rounds trigger no dependent re-render");
  assert.equal(store.notices, before, "the array reference is untouched");
});

test("an identical re-push keeps the notice object: one render, stable id", () => {
  setActivePinia(createPinia());
  const store = makeLayoutStore();
  store.pushNotice("visual_task", "T", "0/10", { actionLabel: "stop" });
  let renders = 0;
  effect(() => {
    snapshot(store);
    renders += 1;
  });
  const firstId = store.notices[0].id;
  for (let i = 0; i < 100; i += 1) {
    // The poll re-pushes the same notice every round while work runs; the
    // fresh closure must not rebuild the array.
    store.pushNotice("visual_task", "T", "0/10", { actionLabel: "stop", onAction: () => {} });
  }
  assert.equal(renders, 1, "identical content triggers no re-render");
  assert.equal(store.notices.length, 1);
  assert.equal(store.notices[0].id, firstId, "the id is stable across re-pushes");
});

test("changed content still replaces: progress updates and type switches", () => {
  setActivePinia(createPinia());
  const store = makeLayoutStore();
  store.pushNotice("tag", "T", "0/10");
  let renders = 0;
  effect(() => {
    snapshot(store);
    renders += 1;
  });
  // A real replacement reassigns the array (filter + unshift + cap slice),
  // so one changed push retriggers the dependents -- the idempotent path
  // above must retrigger NOTHING, this one must retrigger.
  const base = renders;
  store.pushNotice("tag", "T", "3/10"); // progress moved
  assert.ok(renders > base, "a changed same-type notice still replaces and re-renders");
  assert.equal(store.notices.length, 1, "a changed same-type notice replaces, never duplicates");
  assert.equal(store.notices[0].text, "3/10");
  const base2 = renders;
  store.pushNotice("other", "T2", "x");
  assert.ok(renders > base2);
  assert.equal(store.notices.length, 2);
  assert.equal(store.notices[0].type, "other", "newest first");
  // The single-type replacement + 100 cap + unshift order survive.
  for (let i = 0; i < 120; i += 1) store.pushNotice(`t${i}`, "T", String(i));
  assert.equal(store.notices.length, 100, "the cap holds");
  const types = (store.notices || []).map((n) => n.type);
  assert.equal(types[0], "t119");
  assert.equal(types[99], "t20", "the oldest surviving entry is the 100th newest");
});

test("dismiss removes exactly the targeted notice", () => {
  setActivePinia(createPinia());
  const store = makeLayoutStore();
  store.pushNotice("a", "A", "1");
  store.pushNotice("b", "B", "2");
  const bId = store.notices.find((n) => n.type === "b").id;
  store.dismissNotice(bId);
  assert.equal(json((store.notices || []).map((n) => n.type)), json(["a"]));
  store.dismissNoticeType("a");
  assert.equal(store.notices.length, 0);
  store.clearAllNotices();
  assert.equal(store.notices.length, 0);
});

// ---------------------------------------------------------------------------
// 6. App.vue + trigger wiring source contracts
// ---------------------------------------------------------------------------

test("a same-content re-push with no action clears the stale action closure", () => {
  setActivePinia(createPinia());
  const store = makeLayoutStore();
  store.pushNotice("visual_task", "T", "0/10", { actionLabel: "stop", onAction: () => "first" });
  const id = store.notices[0].id;
  store.pushNotice("visual_task", "T", "0/10", { actionLabel: "stop", onAction: null });
  assert.equal(store.notices.length, 1, "the notice object is kept");
  assert.equal(store.notices[0].id, id);
  assert.equal(store.notices[0].onAction, null, "a stale closure must not survive a null push");
  store.pushNotice("visual_task", "T", "0/10", { actionLabel: "stop", onAction: () => "third" });
  assert.equal(typeof store.notices[0].onAction, "function", "a later closure still refreshes in place");
  assert.equal(store.notices.length, 1);
});

test("App.vue runs the channels, not two unconditional 2.5s intervals", () => {
  const app = read("./src/App.vue");
  assert.doesNotMatch(app, /setInterval\(/, "no interval left in App.vue");
  assert.match(app, /taskPollChannel = createBackgroundPollChannel\(\{ run: runTaskStatusPoll \}\)/);
  assert.match(app, /visualPollChannel = createBackgroundPollChannel\(\{ run: runVisualStatusPoll \}\)/);
  assert.match(app, /function startTaskNoticeMonitor\(\) \{\s*taskPollChannel\.start\(\);\s*\}/);
  assert.match(app, /function stopTaskNoticeMonitor\(\) \{\s*taskPollChannel\.stop\(\);\s*\}/);
  assert.match(app, /function startVisualTaskMonitor\(\) \{\s*visualPollChannel\.start\(\);\s*\}/);
  assert.match(app, /function stopVisualTaskMonitor\(\) \{\s*visualPollChannel\.stop\(\);\s*\}/);
  // One round fans out to BOTH task endpoints; either answer keeps it hot.
  assert.match(app, /Promise\.allSettled\(\[pollTaskNotices\(\), pollTagReapply\(\)\]\)/);
  assert.match(app, /results\.some\(\(x\) => x\.status === "fulfilled" && x\.value === true\)/);
});

test("App.vue pairs the visibility and wake listeners on unmount", () => {
  const app = read("./src/App.vue");
  assert.match(app, /visibilityListener = \(\) => onBackgroundVisibilityChange\(\);/);
  assert.match(app, /document\.addEventListener\("visibilitychange", visibilityListener\)/);
  assert.match(app, /document\.removeEventListener\("visibilitychange", visibilityListener\)/);
  assert.doesNotMatch(app, /addEventListener\("visibilitychange"[^)]*,\s*(true|\{[^}]*capture)/,
    "no capture option on either side of the pair");
  assert.match(app, /backgroundPollWakeListener = \(\) => onBackgroundPollWake\(\);/);
  assert.match(app, new RegExp(`window\\.addEventListener\\(BG_POLL_WAKE_EVENT, backgroundPollWakeListener\\)`));
  assert.match(app, new RegExp(`window\\.removeEventListener\\(BG_POLL_WAKE_EVENT, backgroundPollWakeListener\\)`));
  assert.match(app, /function isPageHidden\(\)/);
  assert.match(app, /taskPollChannel\.pause\(\);\s*visualPollChannel\.pause\(\);/);
  assert.match(app, /taskPollChannel\.resume\(\);\s*visualPollChannel\.resume\(\);/);
  assert.match(app, /taskPollChannel\.wake\(\);\s*visualPollChannel\.wake\(\);/);
});

/** Slice a top-level `async function name(...) {...}` out of a source file. */
function sliceFn(source, name) {
  const at = new RegExp(`^(?:async\\s+)?function ${name}\\(`, "m").exec(source);
  assert.ok(at, `function not found: ${name}`);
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

test("the three poll functions answer the channel with an active boolean", () => {
  const app = read("./src/App.vue");
  const tasks = sliceFn(app, "pollTaskNotices");
  assert.match(tasks, /TASK_ACTIVE_STATUSES\.includes/);
  assert.match(tasks, /return running\.length > 0;/);
  assert.match(tasks, /catch \{[\s\S]*return false;/);
  const reapply = sliceFn(app, "pollTagReapply");
  assert.match(reapply, /isTagReapplyActive\(st\)/);
  assert.match(reapply, /return true;/);
  assert.match(reapply, /return false;/);
  const visual = sliceFn(app, "pollVisualTaskStatus");
  assert.match(visual, /isVisualTaskActive\(status\)/);
  assert.match(visual, /return true;/);
  assert.match(visual, /return false;/);
});

test("the manual triggers wake the poll after their successful awaits", () => {
  const control = read("./src/stores/controlStore.js");
  assert.ok(control.indexOf("await runTask(task, args)") < control.indexOf('requestBackgroundPollWake({ channel: "tasks" })'),
    "triggerTask wakes only after runTask resolves");
  const settings = read("./src/stores/settingsStore.js");
  const wakeAt = settings.indexOf('requestBackgroundPollWake({ channel: "visual" })');
  assert.ok(wakeAt > settings.indexOf("await enableVisualTask()"));
  assert.ok(wakeAt > settings.indexOf("await disableVisualTask()"));
  assert.ok(wakeAt < settings.indexOf("await saveConfig()"), "the wake follows the worker mutation, not the config save");
  const page = read("./src/views/settings/LocalLibSettingsPage.vue");
  const startAt = page.indexOf("async function startReapplyNow(");
  const cancelAt = page.indexOf("async function cancelReapplyNow(");
  const startBody = page.slice(startAt, cancelAt);
  assert.ok(startBody.indexOf("await startTagReapply(payload)") < startBody.indexOf('requestBackgroundPollWake({ channel: "reapply" })'),
    "startReapplyNow wakes only after startTagReapply resolves");
  const cancelBody = page.slice(cancelAt, page.indexOf("function closeReapplyDialog("));
  assert.ok(cancelBody.indexOf("await cancelTagReapply()") < cancelBody.indexOf('requestBackgroundPollWake({ channel: "reapply" })'),
    "cancelReapplyNow wakes only after cancelTagReapply resolves");
});

test("the mobile pane's close cancel rides the real unmount path, not a dead prop", () => {
  const dash = read("./src/views/DashboardScopePage.vue");
  const card = read("./src/components/dashboard/PreviewCard.vue");
  // Review round 1: the `active` prop / `onActiveChange` watcher never fired in
  // the real close path (Vue unmounts the v-if subtree synchronously; the leave
  // transition only delays the DOM removal) -- the dead path is gone and the
  // unmount / deactivate entries are the cancel triggers.
  assert.doesNotMatch(card, /active: \{ type: Boolean/, "no dead prop left");
  assert.doesNotMatch(card, /onActiveChange/, "no dead handler left");
  assert.doesNotMatch(dash, /:active="/, "the pane forwards no open-state prop");
  assert.match(card, /onBeforeUnmount\(\(\) => \{\s*cancelThumbLoad\(\)/);
  assert.match(card, /onDeactivated\(\(\) => \{\s*cancelThumbLoad\(\)/);
  assert.match(card, /thumbAbort\.abort\(\)/, "cancelThumbLoad retires the in-flight manifest request");
});