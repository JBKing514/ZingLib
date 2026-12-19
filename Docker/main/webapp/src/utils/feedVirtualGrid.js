/**
 * Row-based virtual grid for the dashboard's infinite feed (ZING-16).
 *
 * Why this module exists: `content-visibility: auto` skips layout for
 * off-screen cards, but every appended gallery still kept its DOM nodes,
 * VNodes and cover refs alive -- a 1,000-gallery feed held ~118,000 nodes
 * and the scroll storm returned as memory paging on low-end devices. This
 * engine decouples the MOUNTED window from the list length: given the
 * total item count, the current column count and the scroll position, it
 * answers which rows (and which global item indices) are visible, and what
 * top/bottom spacers stand in for the unmounted rows' share of the height.
 *
 * Everything is O(1) arithmetic -- no per-row accumulation -- so a column
 * change (window resize, wide/compact/list switch, duo 4<->2 preview)
 * re-derives the window, the total height and `rowTopForIndex()` instantly.
 * The only loops are the render-cap trim (bounded by the overscan rows) and
 * the visible-window slice (bounded by the cap itself).
 *
 * Plain module, no Vue imports: the Node contract tests import it directly.
 */

/** Rows of buffer mounted above and below the viewport window. */
export const FEED_VIRTUAL_DEFAULT_OVERSCAN_ROWS = 2;

/** Hard cap on the items the grid mounts at once (the DOM budget). */
export const FEED_VIRTUAL_MAX_RENDERED_ITEMS = 64;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const finite = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

/**
 * Compute the virtual window for one scroll position.
 *
 * @param {object} [options]
 * @param {number} options.totalItems       Full list length (negative/NaN -> 0).
 * @param {number} options.columns          Current column count (<=0 -> 1).
 * @param {number} options.scrollY          Window scroll offset (document coords).
 * @param {number} [options.listOffsetTop]  Document offset of the list content origin.
 * @param {number} options.viewportHeight   Viewport height (0 = first frame: the
 *                                          window falls back to one row so the
 *                                          document never collapses).
 * @param {number} [options.overscanRows]   Buffer rows above/below (>=0).
 * @param {number} options.estimatedRowHeight  Unmeasured single-row height (>0).
 * @param {number} [options.rowGap]         Row gap (>=0).
 * @param {Map|object} [options.rowHeightCache] Measured geometry per layout
 *                                          signature: key -> {rowHeight, rowGap}.
 *                                          A valid entry wins over the estimate.
 * @param {string} [options.cacheKey]       Current layout signature key.
 * @param {number} [options.maxRenderedItems] Hard item cap (Infinity = no cap).
 * @returns {object} The grid snapshot (see below).
 */
export function feedVirtualGrid({
  totalItems = 0,
  columns = 1,
  scrollY = 0,
  listOffsetTop = 0,
  viewportHeight = 0,
  overscanRows = FEED_VIRTUAL_DEFAULT_OVERSCAN_ROWS,
  estimatedRowHeight = 0,
  rowGap = 0,
  rowHeightCache = null,
  cacheKey = null,
  maxRenderedItems = Infinity,
} = {}) {
  const total = Math.max(0, Math.floor(finite(totalItems, 0)));
  const cols = Math.max(1, Math.floor(finite(columns, 1)));
  const offsetTop = Math.max(0, finite(listOffsetTop, 0));
  const viewport = Math.max(0, finite(viewportHeight, 0));
  const overscan = Math.max(0, Math.floor(finite(overscanRows, FEED_VIRTUAL_DEFAULT_OVERSCAN_ROWS)));

  // Row geometry: a measured cache entry wins over the caller's estimate, so
  // the first real paint refines the document height without the caller
  // having to track it. A cached gap of 0 is a measurement, not a miss.
  let rowHeight = finite(estimatedRowHeight, 0);
  let gap = Math.max(0, finite(rowGap, 0));
  if (rowHeightCache && cacheKey != null && cacheKey !== "") {
    const measured = rowHeightCache instanceof Map
      ? rowHeightCache.get(cacheKey)
      : rowHeightCache[cacheKey];
    if (measured && typeof measured === "object") {
      const measuredHeight = finite(measured.rowHeight, 0);
      if (measuredHeight > 0) rowHeight = measuredHeight;
      const measuredGap = finite(measured.rowGap, -1);
      if (measuredGap >= 0) gap = measuredGap;
    }
  }
  if (!(rowHeight > 0)) rowHeight = 1;

  const rowCount = Math.ceil(total / cols);
  const rowStride = rowHeight + gap;
  // Exact document height of the full list: n rows plus the n-1 gaps between
  // them. `topSpacer + visible natural height + bottomSpacer === totalHeight`
  // holds for every window, which is what keeps the sentinel and the anchor
  // math honest while rows come and go.
  const totalHeight = rowCount === 0 ? 0 : rowCount * rowHeight + (rowCount - 1) * gap;

  // Viewport rows: pure arithmetic. `contentTop/Bottom` are the viewport's
  // span in content coordinates; a scroll position outside the content
  // clamps to its edges.
  let viewStart = 0;
  let viewEnd = 0;
  if (rowCount > 0) {
    if (viewport <= 0) {
      // First frame before the viewport is measured: mount one row so the
      // document does not collapse to nothing before the real measurement.
      viewEnd = 1;
    } else {
      const contentTop = clamp(finite(scrollY, 0) - offsetTop, 0, totalHeight);
      const contentBottom = clamp(contentTop + viewport, 0, totalHeight);
      viewStart = clamp(Math.floor(contentTop / rowStride), 0, rowCount);
      viewEnd = clamp(Math.ceil(contentBottom / rowStride), viewStart, rowCount);
      if (viewEnd <= viewStart) viewEnd = Math.min(rowCount, viewStart + 1);
    }
  }

  // Overscan buffers, then the hard render cap: give the buffer rows back
  // symmetrically first (viewport rows survive), and only clip viewport rows
  // when the viewport itself outruns the cap -- then the leading rows win,
  // because scrolling reveals the rest from the top down.
  let startRow = Math.max(0, viewStart - overscan);
  let endRow = Math.min(rowCount, viewEnd + overscan);
  const cap = finite(maxRenderedItems, Infinity);
  if (Number.isFinite(cap) && cap > 0 && (endRow - startRow) * cols > cap) {
    while ((endRow - startRow) * cols > cap && startRow < viewStart && endRow > viewEnd) {
      startRow += 1;
      endRow -= 1;
    }
    while ((endRow - startRow) * cols > cap && startRow < viewStart) startRow += 1;
    while ((endRow - startRow) * cols > cap && endRow > viewEnd) endRow -= 1;
    const maxRows = Math.max(1, Math.floor(cap / cols));
    if (endRow - startRow > maxRows) endRow = startRow + maxRows;
  }

  // Index ranges are aligned to row starts (`visibleStartRow * columns`), so
  // a window-relative `localIndex = globalIndex - visibleStartIndex` keeps
  // the duo grid's column mapping and relative row numbers intact.
  const visibleStartIndex = Math.min(total, startRow * cols);
  const visibleEndIndex = Math.min(total, endRow * cols);

  return {
    columns: cols,
    rowCount,
    rowHeight,
    rowGap: gap,
    rowStride,
    totalHeightPx: totalHeight,
    // The viewport height this snapshot was built with (ZING-17): the
    // preview-landing helpers derive the NON-overscan viewport rows from the
    // snapshot alone, without a second geometry source.
    viewportHeightPx: viewport,
    visibleStartRow: startRow,
    visibleEndRow: endRow,
    visibleStartIndex,
    visibleEndIndex,
    visibleRowCount: endRow - startRow,
    visibleItemCount: visibleEndIndex - visibleStartIndex,
    topSpacerPx: startRow * rowStride,
    bottomSpacerPx: (rowCount - endRow) * rowStride,
    // Document offset of the row holding `index`, clamped into the list; an
    // empty list answers with the content origin. The anchor restore uses
    // this to re-derive an unmounted card's place from the row math alone.
    rowTopForIndex(index) {
      if (rowCount === 0) return offsetTop;
      const i = clamp(Math.floor(finite(index, 0)), 0, total - 1);
      return offsetTop + Math.floor(i / cols) * rowStride;
    },
  };
}

/**
 * The content origin a snapshot was built with -- `rowTopForIndex(0)` IS the
 * origin by definition (row 0 starts exactly there), so the ZING-17 helpers
 * can recover it from a bare snapshot without the caller threading it back.
 * Only an absent / non-numeric origin falls back to the snapshot: `Number(null)`
 * is 0 and finite, so a plain `isFinite` check would silently adopt 0 and
 * skew every derived offset by the grid's real origin (ZING-17 review #3).
 */
const gridOffsetTop = (grid, listOffsetTop) => {
  if (listOffsetTop != null && Number.isFinite(Number(listOffsetTop))) return Math.max(0, Number(listOffsetTop));
  const derived = Number(grid?.rowTopForIndex?.(0));
  return Number.isFinite(derived) ? Math.max(0, derived) : 0;
};

/**
 * ZING-17: the scroll offset that puts a captured card back at its viewport
 * place -- `rowTopForIndex(index) + inRowOffset - viewportTop`, pure O(1)
 * arithmetic against whatever row geometry the snapshot carries (the measured
 * cache when the signature has one, the estimate otherwise). No list walk,
 * no DOM: this is the whole "open the pane / close the pane without the
 * clicked card jumping" math. `viewportTop` may be negative (a card captured
 * partially above the viewport); the target clamps at 0 like every landing.
 */
export function feedVirtualAnchorTarget(grid, { itemIndex = 0, inRowOffset = 0, viewportTop = 0 } = {}) {
  const rowTop = Number(grid?.rowTopForIndex?.(itemIndex));
  const inRow = Number.isFinite(Number(inRowOffset)) ? Number(inRowOffset) : 0;
  const vpTop = Number.isFinite(Number(viewportTop)) ? Number(viewportTop) : 0;
  if (!Number.isFinite(rowTop)) return 0;
  return Math.max(0, rowTop + inRow - vpTop);
}

/**
 * ZING-17: the anchor describing WHERE THE USER IS RIGHT NOW while scrolling
 * a preview layout: the card at the viewport top. `itemIndex` is that row's
 * first item, `viewportTop` the row's viewport offset at `scrollY` -- negative
 * when the row is partially scrolled past, which is exactly the continuity the
 * close landing needs ("browsed with the pane open, then closed" must return
 * to the CURRENT card, not the one that was clicked 10 minutes ago). O(1):
 * one clamp and one floor, at most one row is located.
 */
export function feedVirtualBrowseAnchor(grid, { scrollY = 0, listOffsetTop = null } = {}) {
  const rowCount = Math.max(0, Math.floor(finite(grid?.rowCount, 0)));
  const cols = Math.max(1, Math.floor(finite(grid?.columns, 1)));
  const stride = Number(grid?.rowStride) || 0;
  const totalHeight = Math.max(0, Number(grid?.totalHeightPx) || 0);
  const offsetTop = gridOffsetTop(grid, listOffsetTop);
  const y = Number(scrollY) || 0;
  if (!rowCount || !(stride > 0)) {
    return { itemIndex: 0, rowIndex: 0, inRowOffset: 0, viewportTop: offsetTop - y };
  }
  const contentTop = clamp(y - offsetTop, 0, totalHeight);
  const rowIndex = Math.min(rowCount - 1, Math.max(0, Math.floor(contentTop / stride)));
  const itemIndex = rowIndex * cols;
  const rowTop = Number(grid?.rowTopForIndex?.(itemIndex));
  const viewportTop = (Number.isFinite(rowTop) ? rowTop : offsetTop + rowIndex * stride) - y;
  return { itemIndex, rowIndex, inRowOffset: 0, viewportTop };
}

/**
 * ZING-17: the NON-overscan rows the viewport actually covers -- the release
 * set for a freshly mounted virtual window's covers (the landing's first
 * frame must show real covers, not the placeholder). Same clamped arithmetic
 * as the engine's viewport rows, without the buffer: O(1), no loops.
 * `endIndex` is the row-aligned window end (it may overshoot a partial last
 * row; callers pair it with the mounted cards, which stop at the list end).
 */
export function feedVirtualViewportRowRange(grid, scrollY = 0, listOffsetTop = null) {
  const rowCount = Math.max(0, Math.floor(finite(grid?.rowCount, 0)));
  const cols = Math.max(1, Math.floor(finite(grid?.columns, 1)));
  const stride = Number(grid?.rowStride) || 0;
  const totalHeight = Math.max(0, Number(grid?.totalHeightPx) || 0);
  const viewport = Math.max(0, Number(grid?.viewportHeightPx) || 0);
  const offsetTop = gridOffsetTop(grid, listOffsetTop);
  if (!rowCount || !(stride > 0)) {
    return { startRow: 0, endRow: 0, startIndex: 0, endIndex: 0 };
  }
  const y = Number(scrollY) || 0;
  const contentTop = clamp(y - offsetTop, 0, totalHeight);
  const contentBottom = clamp(contentTop + (viewport > 0 ? viewport : stride), 0, totalHeight);
  const startRow = Math.min(rowCount - 1, Math.max(0, Math.floor(contentTop / stride)));
  const endRow = Math.min(rowCount, Math.max(startRow + 1, Math.ceil(contentBottom / stride)));
  return { startRow, endRow, startIndex: startRow * cols, endIndex: endRow * cols };
}

/**
 * The mounted window of the feed: `items[start, end)` paired with the GLOBAL
 * item index, so the long-press picker and the anchor fallback see the real
 * list position instead of a slice-local one.
 */
export function sliceFeedVirtualItems(items, grid) {
  const list = Array.isArray(items) ? items : [];
  const start = clamp(Math.floor(finite(grid?.visibleStartIndex, 0)), 0, list.length);
  const end = clamp(Math.max(start, Math.floor(finite(grid?.visibleEndIndex, 0))), 0, list.length);
  const out = [];
  for (let i = start; i < end; i += 1) {
    out.push({ item: list[i], itemIndex: i });
  }
  return out;
}