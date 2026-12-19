/**
 * ZING-19: the bounded loading window of the continuous reader mode.
 *
 * The continuous stage used to render EVERY page's `<img loading="lazy">` at
 * once: a fast drag queued the whole book's images behind each other and the
 * page the user was heading for arrived last. The window keeps the full list
 * (refs / offset layout / current-page sync all still walk it) but only the
 * pages around the reading position carry a real `src`:
 *
 *   - inside the window   -> real URL (the current page first, `high`
 *                            fetch priority);
 *   - outside, loaded     -> keep the URL (the decoded bytes and the measured
 *                            height survive; no re-request);
 *   - outside, not loaded -> empty src, which cancels any in-flight request
 *                            and never starts one.
 *
 * Pure arithmetic so the unit tests can pin the window without a browser.
 */

export const CONTINUOUS_WINDOW_BEFORE = 1;
export const CONTINUOUS_WINDOW_AFTER = 4;

/** The inclusive page range `[start, end]` around `currentPage`, clamped. */
export function continuousLoadWindow(currentPage, totalPages, opts = {}) {
  const total = Math.max(1, Math.floor(Number(totalPages || 1)));
  const current = Math.max(1, Math.min(total, Math.floor(Number(currentPage || 1))));
  const before = Math.max(0, Math.floor(Number(opts?.before ?? CONTINUOUS_WINDOW_BEFORE)));
  const after = Math.max(0, Math.floor(Number(opts?.after ?? CONTINUOUS_WINDOW_AFTER)));
  return {
    start: Math.max(1, current - before),
    end: Math.min(total, current + after),
  };
}

/** True when `page` falls inside the inclusive `[start, end]` window. */
export function continuousPageInWindow(page, window) {
  const p = Math.floor(Number(page || 0));
  const w = window && typeof window === "object" ? window : null;
  if (!w) return false;
  return p >= Number(w.start) && p <= Number(w.end);
}