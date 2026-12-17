// ZING-8: the reader's image URLs must be STABLE across reader sessions.
//
// The old URLs embedded the per-open `session_id`, so every reader close/reopen
// minted brand-new image URLs and the browser's strong cache missed every
// single time -- a 400-page gallery re-downloaded its already-served pages on
// every revisit. The image URLs now ride the stable gallery route with the
// manifest revision as the only version component: same gallery + same page +
// same quality => byte-identical URL => cache hit; invalidated gallery => new
// revision => new URLs => no stale image can linger.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

test("image URLs no longer carry the session id", () => {
  const page = read("./src/views/ReaderPage.vue");
  // The session still exists -- it drives prefetch and progress -- but neither
  // URL builder may read it any more.
  const pageImageUrl = page.match(/function pageImageUrl\(page\) \{[\s\S]*?\n\}/)?.[0] || "";
  const wheelThumbUrl = page.match(/function wheelThumbUrl\(page\) \{[\s\S]*?\n\}/)?.[0] || "";
  assert.ok(pageImageUrl, "pageImageUrl must exist");
  assert.ok(wheelThumbUrl, "wheelThumbUrl must exist");
  assert.doesNotMatch(pageImageUrl, /localReaderSessionId/);
  assert.doesNotMatch(wheelThumbUrl, /localReaderSessionId/);
  // Both go to the stable gallery route, never to the session route.
  assert.match(pageImageUrl, /\/api\/reader\/\$\{encodeURIComponent\(arcid\.value\)\}\/page\//);
  assert.match(wheelThumbUrl, /\/api\/reader\/\$\{encodeURIComponent\(arcid\.value\)\}\/page\//);
  assert.doesNotMatch(pageImageUrl, /\/api\/reader\/session\//);
  assert.doesNotMatch(wheelThumbUrl, /\/api\/reader\/session\//);
});

test("the manifest revision is the URL's only version component", () => {
  const page = read("./src/views/ReaderPage.vue");
  assert.match(page, /const manifestRevision = ref\(""\);/);
  // Appended as `v=`, URL-encoded, and absent when there is no revision yet
  // (the server then falls back to the revalidating cache header).
  assert.match(page, /const revQuery = manifestRevision\.value \? `&v=\$\{encodeURIComponent\(manifestRevision\.value\)\}` : "";/);
  assert.match(page, /\$\{resQuery\}\$\{revQuery\}/);
  // loadManifest clears the revision before loading and stores the server's
  // token after a successful load -- the two ends of the invalidation loop.
  const loadManifest = page.match(/async function loadManifest\(\) \{[\s\S]*?\n\}/)?.[0] || "";
  assert.ok(loadManifest, "loadManifest must exist");
  assert.match(loadManifest, /manifestRevision\.value = "";/);
  assert.match(loadManifest, /manifestRevision\.value = String\(res\?\.revision \|\| ""\);/);
});

test("the reader session is told the quality context it should prefetch", () => {
  const page = read("./src/views/ReaderPage.vue");
  // Session start and cursor updates both carry mode + res, so the background
  // worker pre-encodes neighbours in exactly the form the page URLs request.
  const openCall = page.match(/openReaderSession\(arcid\.value, \{[\s\S]*?\}\);/)?.[0] || "";
  assert.match(openCall, /mode: readerImageQualityMode\.value/);
  assert.match(openCall, /res: readerResParam\(readerImageQualityMode\.value\)/);
  const cursorCall = page.match(/updateReaderSessionCursor\(sid, \{[\s\S]*?\}\)\.catch/)?.[0] || "";
  assert.match(cursorCall, /mode: readerImageQualityMode\.value/);
  assert.match(cursorCall, /res: readerResParam\(readerImageQualityMode\.value\)/);
  // A quality switch re-syncs the cursor so the worker rebuilds its window.
  assert.match(page, /watch\(\(\) => readerImageQualityMode\.value, \(\) => \{[\s\S]*?syncLocalReaderCursor\(currentPage\.value\);/);
});
