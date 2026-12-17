// ZING-18: the background status poll throttle for `App.vue`'s three
// server-state endpoints (`/api/tasks`, `/api/local-lib/tags/reapply/status`,
// `/api/visual-task/status`). The old monitors polled all three every 2.5s
// unconditionally -- ~36 requests per 30s on a page that usually has nothing
// running. This module turns that into one adaptive channel per poll group:
//
//   * page hidden        -> the channel pauses (zero requests);
//   * page visible       -> resume fires ONE immediate round, then schedules
//                           by the round's result;
//   * active work found  -> keep the responsive 2.5s cadence;
//   * idle rounds        -> back off 15s, then 30s (steady state);
//   * manual trigger     -> `requestBackgroundPollWake()` clears the idle
//                           timer, refreshes at once and confirms the new
//                           state at high frequency before backing off again.
//
// Pure JS: no Vue / DOM hard dependency (the visibility probe is injectable),
// so `node --test` drives it with fake timers.
export const BG_POLL_ACTIVE_MS = 2500;
export const BG_POLL_IDLE_FIRST_MS = 15000;
export const BG_POLL_IDLE_MS = 30000;
export const BG_POLL_WAKE_EVENT = "zgl-background-poll-wake";

// The statuses that mean "work is in flight". The backend today only produces
// `running` / `stopping` for tasks; `cancelling` / `processing` defensively
// cover the states the requirement lists (and any future producer).
export const TASK_ACTIVE_STATUSES = Object.freeze(["running", "stopping", "cancelling", "processing"]);

export function tasksHaveActive(data) {
  const tasks = Array.isArray(data?.tasks) ? data.tasks : [];
  return tasks.some((x) => TASK_ACTIVE_STATUSES.includes(String(x?.status || "")));
}

// Mirrors `services/tag_reapply_service.py`: the job is active while its
// status is `running` or `cancelling` (the cancel still drains in flight).
export function isTagReapplyActive(status) {
  const s = String(status?.status || "");
  return s === "running" || s === "cancelling";
}

// A started-but-idle visual worker (`running: true, phase: "idle"`) must NOT
// count as active -- otherwise enabling it once would pin the channel at high
// frequency forever. `stopped_by_user` is terminal until restarted.
export function isVisualTaskActive(status) {
  if (!status || status.stopped_by_user) return false;
  return Boolean(status.running) && String(status.phase || "") === "processing";
}

function defaultIsHidden() {
  return typeof document !== "undefined"
    && (document.hidden === true || document.visibilityState === "hidden");
}

/**
 * Fire the manual-wake event. Called after a user-triggered task / tag
 * re-apply / visual-worker mutation succeeds, so the background poll stops
 * waiting for its idle timer and confirms the new state immediately.
 * No-op outside a browser (tests, SSR).
 */
export function requestBackgroundPollWake(detail) {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  try {
    window.dispatchEvent(new CustomEvent(BG_POLL_WAKE_EVENT, { detail }));
  } catch {
    // A broken CustomEvent constructor must never break the caller.
  }
}

/**
 * One adaptive poll channel. `run()` returns a promise resolving to a boolean
 * ("is any watched work active?"); a throwing `run()` counts as an idle round
 * so one failed request can never stop the channel.
 *
 * Scheduling is a recursive `setTimeout` (never `setInterval`): the next round
 * is armed only after the current one settles, so a slow backend cannot stack
 * overlapping polls. Every state transition bumps `generation`, and a round
 * that settles under a stale generation is dropped -- a late answer from
 * before a pause / wake / stop / start can neither schedule nor reschedule.
 */
export function createBackgroundPollChannel({
  run,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  activeMs = BG_POLL_ACTIVE_MS,
  idleFirstMs = BG_POLL_IDLE_FIRST_MS,
  idleMs = BG_POLL_IDLE_MS,
  isHidden = defaultIsHidden,
} = {}) {
  let enabled = false;
  let paused = false;
  let timer = null;
  let generation = 0;
  let idleCount = 0;
  // A manual wake is pending confirmation: even if the wake's own round comes
  // back idle, one more high-frequency round follows before backing off --
  // the mutation the user triggered may not be visible in the first answer.
  let hot = false;

  function clearPending() {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  }

  function schedule(delay) {
    clearPending();
    if (!enabled || paused) return;
    const gen = generation;
    timer = setTimer(() => {
      timer = null;
      if (gen !== generation || paused || !enabled) return;
      tick();
    }, delay);
  }

  async function tick() {
    const gen = generation;
    let active = false;
    try {
      active = Boolean(await run());
    } catch {
      active = false;
    }
    if (gen !== generation || paused || !enabled) return; // stale round
    if (active) {
      idleCount = 0;
      hot = false;
      schedule(activeMs);
      return;
    }
    if (hot) {
      // Confirmation round for a manual wake: stay responsive once more.
      hot = false;
      schedule(activeMs);
      return;
    }
    idleCount = Math.min(2, idleCount + 1);
    schedule(idleCount <= 1 ? idleFirstMs : idleMs);
  }

  return {
    start() {
      enabled = true;
      idleCount = 0;
      hot = false;
      generation += 1;
      clearPending();
      if (isHidden()) {
        // Hidden at start (e.g. the app boots in a background tab): no
        // first-round request burst -- the visibilitychange resume takes over.
        paused = true;
        return;
      }
      paused = false;
      tick();
    },
    stop() {
      enabled = false;
      paused = false;
      idleCount = 0;
      hot = false;
      generation += 1;
      clearPending();
    },
    pause() {
      paused = true;
      generation += 1;
      clearPending();
    },
    resume() {
      // Only a RUNNING channel resumes from a paused state: a channel that
      // never started (login/auth gate still up) or was stopped (logout) must
      // not fire a round when the page turns visible again -- the request
      // goes out inside `tick()` before the enabled check could bite, and an
      // unauthenticated poll would answer 401 and re-trigger the auth gate.
      // Repeated visible events on a running, non-paused channel stay no-ops
      // so they cannot stack refresh rounds.
      if (!enabled || !paused) return;
      paused = false;
      idleCount = 0;
      hot = false;
      generation += 1;
      clearPending();
      tick();
    },
    wake() {
      // Hidden / stopped: the resume / start path already refreshes on
      // re-entry, so a wake here would only leak a timer.
      if (!enabled || paused) return;
      generation += 1;
      clearPending();
      idleCount = 0;
      hot = true;
      tick();
    },
  };
}