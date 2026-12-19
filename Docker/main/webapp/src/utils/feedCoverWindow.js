export const FEED_THUMB_PLACEHOLDER =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

export function createFeedCoverWindow({
  createObserver = typeof IntersectionObserver === "function"
    ? (callback) => new IntersectionObserver(callback, { rootMargin: "1200px 0px" })
    : null,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  now = () => Date.now(),
  // ZING-19: the off-screen release grace period. A fast swipe-back must find
  // its covers still loaded inside the window -- 400ms released a cover the
  // instant a card left the viewport, so a return swipe re-queued every cover
  // behind a fresh round trip. The wider window keeps the release cheap
  // (still ONE shared timer) without the empty-wait bounce.
  releaseDelay = 800,
  onDeferredChange = () => {},
} = {}) {
  const records = new Map();
  const byNode = new Map();
  const pending = new Set();
  let timer = null;
  let active = true;
  let disposed = false;

  function defer(record, value) {
    record.deferred = value;
    onDeferredChange(record.key, value);
    if (Boolean(record.item._thumbDeferred) !== value) record.item._thumbDeferred = value;
  }

  function cancel(record) {
    pending.delete(record);
    if (!pending.size && timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  }

  function unregister(key) {
    const record = records.get(key);
    if (!record) return;
    cancel(record);
    observer?.unobserve(record.node);
    byNode.delete(record.node);
    records.delete(key);
    onDeferredChange(key, false);
  }

  function flush() {
    timer = null;
    if (!active || disposed) return;
    const at = now();
    let next = Infinity;
    for (const record of pending) {
      if (record.near || records.get(record.key) !== record) {
        pending.delete(record);
      } else if (!record.node.isConnected) {
        unregister(record.key);
      } else if (record.releaseAt > at) {
        next = Math.min(next, record.releaseAt);
      } else {
        pending.delete(record);
        defer(record, true);
      }
    }
    if (pending.size) timer = setTimer(flush, Math.max(0, next - at));
  }

  const observer = createObserver?.((entries) => {
    if (!active || disposed) return;
    for (const entry of entries) {
      const record = byNode.get(entry.target);
      if (!record) continue;
      record.near = entry.isIntersecting;
      if (record.near) {
        cancel(record);
        defer(record, false);
      } else if (!record.deferred) {
        record.releaseAt = now() + releaseDelay;
        pending.add(record);
      }
    }
    // Batch releases into one timer/render turn rather than one per card.
    if (pending.size && timer === null) timer = setTimer(flush, releaseDelay);
  });

  return {
    // `immediate` (ZING-19) admits a record ALREADY near the viewport: the
    // virtual window knows its own row geometry, so a card inside the visible
    // row range shows its real `thumb_url` from the first frame instead of
    // waiting for the observer's async report (the placeholder-then-swap flash
    // on fast scroll-back / return-to-top). The record still observes, so a
    // later离屏 release follows the same grace-period path as any other card.
    register(key, node, item, { immediate = false } = {}) {
      if (disposed) return;
      if (!node || node.nodeType !== 1 || !item?.thumb_url) {
        unregister(key);
        return;
      }
      if (!observer) {
        if (item._thumbDeferred) item._thumbDeferred = false;
        return;
      }
      const old = records.get(key);
      if (old?.node === node) {
        old.item = item;
        defer(old, old.deferred);
        return;
      }
      unregister(key);
      // Near-gated from the first frame: a fresh record starts deferred
      // (placeholder) and the window's own observer releases it as soon as
      // the card is reported near the viewport. Starting loaded made every
      // appended page fire ~24 cover fetches at once -- that burst queued
      // the next feed request behind it (the ZING-14 wall-clock tail);
      // `loading="lazy"` alone does not gate them, because the browser's
      // lazy margin is wider than this window's.
      const record = { key, node, item, near: immediate === true, deferred: immediate === true };
      records.set(key, record);
      byNode.set(node, record);
      defer(record, immediate === true ? false : true);
      if (active) observer.observe(node);
      else defer(record, immediate === true ? false : true);
    },
    // ZING-17: bounded near-release for a freshly mounted virtual window --
    // the rows INSIDE the viewport must show their real covers at the
    // landing's first frame instead of waiting for the observer's async
    // report. No layout reads, idempotent, and unknown / unregistered /
    // disposed keys are safe no-ops; a queued release of the same record is
    // cancelled so the cover cannot bounce back to the placeholder behind
    // the landing.
    markNear(key) {
      if (disposed) return;
      const record = records.get(key);
      if (!record) return;
      record.near = true;
      cancel(record);
      defer(record, false);
    },
    markNearKeys(keys) {
      if (disposed || !Array.isArray(keys)) return;
      for (const key of keys) this.markNear(key);
    },
    pause() {
      // ZING-19: pause STOPS the machinery (observer, release timer, pending
      // queue) but keeps every record's current loaded/deferred state: a
      // KeepAlive trip through the reader must not blank the current screen
      // into placeholders and reload it on return. The real releases still
      // happen through unregister / dispose / the grace-period timer while
      // active; a record that drifted off screen WHILE paused simply keeps
      // its cover until it is unregistered or the page disposes.
      if (disposed) return;
      active = false;
      observer?.disconnect();
      if (timer !== null) clearTimer(timer);
      timer = null;
      pending.clear();
    },
    resume() {
      if (disposed || active) return;
      active = true;
      for (const record of records.values()) observer?.observe(record.node);
    },
    dispose() {
      this.pause();
      disposed = true;
      records.clear();
      byNode.clear();
    },
    // ZING-18: read-only closure census for the long-session memory check --
    // the internal maps are closure-private, so the 1,000-gallery scroll
    // probe reads them here instead of the page exposing debug fields.
    stats() {
      return {
        records: records.size,
        byNode: byNode.size,
        pending: pending.size,
        active,
        disposed,
        hasTimer: timer !== null,
      };
    },
  };
}
