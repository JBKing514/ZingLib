/**
 * ZING-36: the empty reader's wheel-tuning mode -- locally generated sample
 * pages.
 *
 * Why this module exists: the "缩略图轮盘设置" entry reuses the REAL
 * ReaderPage + ReaderNavWheel + ReaderQuickSettings, but with ZERO backend
 * reads -- no manifest, no page images, no session, no progress. That only
 * works if the page and thumbnail URLs resolve to something local, so this
 * module generates lightweight vector sample pages (page number + pale paper
 * texture) as data-URI SVGs. It is a pure module with no Vue imports: the
 * Node contract tests import it directly.
 *
 * The sample page is a 3:4 portrait -- the aspect the reader's wheel already
 * assumes for manga pages (pageThumbData's 72x96 placeholder) -- so measured
 * thumb aspects land on the same geometry a real gallery would produce.
 */

/** How many sample pages the demo reader carries. */
export const WHEEL_DEMO_PAGE_COUNT = 20;

/**
 * The sample page artwork: pale paper background, an inner frame, ruled
 * lines for the paper texture and the page number as the centred mark.
 * Fixed 300x400 intrinsic size so `Image.naturalWidth / naturalHeight`
 * feeds the wheel's aspect measurement deterministically.
 */
function demoPageSvg(page) {
  const ruled = [];
  for (let i = 0; i < 5; i += 1) {
    const y = 252 + i * 22;
    ruled.push(
      `<line x1="60" y1="${y}" x2="240" y2="${y}" stroke="#b9ae97" stroke-width="3" stroke-linecap="round" opacity="0.35" />`
    );
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400" viewBox="0 0 300 400">` +
    `<rect width="300" height="400" fill="#f6f1e6" />` +
    `<rect x="6" y="6" width="288" height="388" rx="10" fill="none" stroke="#d9cfba" stroke-width="2" />` +
    ruled.join("") +
    `<text x="150" y="150" text-anchor="middle" font-family="sans-serif" font-size="72" font-weight="700" fill="#8a7f68">${page}</text>` +
    `<text x="150" y="196" text-anchor="middle" font-family="sans-serif" font-size="18" fill="#a89c82">ZingLib demo page</text>` +
    `</svg>`
  );
}

/**
 * The page image URL for sample page `page` (clamped to 1..N). A data URI,
 * so the demo reader issues ZERO network requests for its pages.
 */
export function demoPageSrc(page) {
  const count = Math.max(1, WHEEL_DEMO_PAGE_COUNT);
  // Review round 1 (non-blocking): a non-numeric argument must not leak a
  // `NaN` page number into the sample artwork -- fall back to page one.
  const n = Number(page);
  const p = Math.max(1, Math.min(count, Number.isFinite(n) ? Math.floor(n) : 1));
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(demoPageSvg(p))}`;
}

/**
 * The wheel thumbnail URL for sample page `page`. The wheel scales the image
 * down via CSS, so the same sample serves as both page and thumb -- one
 * generator, one cache identity, zero extra requests.
 */
export function demoThumbSrc(page) {
  return demoPageSrc(page);
}
