# Changelog

All notable changes to ZingLib are recorded here.

This file is maintained by `scripts/bump_version.py`, which inserts the new
section at every version bump. The format follows Keep a Changelog, and the
versions follow Semantic Versioning:

* `major` -- a change that needs user action, or breaks stored data
* `minor` -- new behaviour, no action needed
* `patch` -- fixes only

## [1.3.0-beta] - 2026-12-19

- feat(api): API Key system for stateless access -- migration 0002 creates api_keys (peppered hash + display prefix, JSONB scopes read/opds/write/admin, expiry and revocation; plaintext shown exactly once at creation), auth_guard accepts Authorization: Bearer / X-API-Key with cookie+CSRF exempt, and one centralized (method, path) scope table gates every request: read/opds keys reach only the stable external GET surface, writes need write plus the existing admin gate, config/system/management need admin scope and an admin user; last_used_at updates are throttled to one write per key per minute (best-effort, synchronous).
- feat(api): OpenAPI normalization -- the schema version is read from version.json instead of a hardcoded 1.0.0, tags split the surface into stable-external (home/health/media/reader/search/xp/auth) and management (local-lib/settings/system/tasks/api-keys), BearerAuth and ApiKeyAuth security schemes are registered, core external endpoints document lenient response models and the unified {detail, request_id} error shape, and /docs, /redoc and /openapi.json require a session or a valid key unless an administrator opens DATA_UI_DOCS_ANONYMOUS.
- feat(webapp): the settings page grows an API Keys tab (zh/en) -- create with name, scope chips and optional expiry, one-time plaintext copy dialog, status/revocation management, admin all-users listing, and the docs-visibility switch.
- docs(api): new API.md / API_EN.md usage guides (auth, scope table, pagination conventions, error shape, curl and Python examples) linked from both READMEs; ROADMAP*.md untouched.
- fix(api): self-service key management matches parameterised paths -- `SELF_SERVICE_PATHS` carries the `/api/api-keys/{key_id}` template, but the guard compared concrete request paths, so an ordinary user's `DELETE /api/api-keys/<uuid>` answered 403 "administrator required"; the exemption now goes through one `is_self_service_path()` rule (exact entries plus the prefix up to a `{...}` parameter) used by both the cookie gate and the API-Key gate, and the route matrix exempts parameterised self-service routes the same way.
- fix(api): key hashes carry a persisted per-installation salt -- `DATA_UI_AUTH_PEPPER` is optional and unset on the delivered deployment, so `key_hash` degraded to the bare `sha256(plaintext)`; a random salt is now generated once per installation into `ui_meta` (cached per DSN, stable across restarts) and layered with the optional pepper, while `auth_pepper()` and the existing password hashes stay untouched. `DELETE /api/api-keys/<bad-id>` answers 400 instead of 500, and the settings docs-visibility switch shows for administrators only (its `PUT /api/config` write is admin-gated).
- fix(api): review round 2 -- the installation salt initializes atomically (`INSERT ... ON CONFLICT DO NOTHING` + read-back), so concurrent first-use callers no longer overwrite each other's salt and orphan the hashes they issued (8/8 concurrent keys resolve in-process and after a restart); a key-authenticated request keeps its identity against mixed credentials (`/api/auth/me` answers from the key even with a foreign or stale session cookie; `logout` / `csrf` under a key leave that session untouched); `RequestValidationError` now answers the unified `{detail, request_id}` shape with redacted echoed inputs and the OpenAPI 422 schema matches, and the app plus access log lines drop their query strings and mask key markers.
- fix(webapp): the one-time plaintext copy works on plain-HTTP entries -- `navigator.clipboard` is undefined outside a secure context, so the button falls back to a click-driven `document.execCommand("copy")` through a throwaway textarea, and a failed copy leaves the text selectable by hand.
- feat(opds): the OPDS 1.2 + OPDS-PSE 1.0 + OpenSearch catalog under `/opds` -- read-only navigation and acquisition feeds (all works / recently updated / recently read / favorites / categories / tags / folders with sub-directory navigation / title+tag search), `page`/`size` pagination with self/first/previous/next links that keep the feed's parameters, per-entry PSE stream link templates with an accurate `pse:count` served page by page through the reader's async pipeline with ETag/304 caching, cover + thumbnail links riding the shared thumb service, and acquisition downloads (`.cbz`/`.zip` archived streamed chunk by chunk; folder galleries packed into a temp `.cbz` one page at a time, bounded memory). `/opds/*` gates on HTTP Basic (an API Key with the `opds`/`read` scope as the password under its account username or the `opds` placeholder, or a `ui_users` username + password) plus Bearer / X-API-Key, answers `401` + `WWW-Authenticate` otherwise, refuses cookie-session bypass and write methods, and the new `OPDS_ENABLED` switch (default on) answers `404` before auth when off -- the settings page grows an OPDS access card (zh/en) with a copyable root URL, the credential guide and Tachiyomi / Mihon / Panels instructions; the catalog writes no `works` / `read_events` rows anywhere.
- fix(opds): review round 1 -- OPDS-PSE now follows the 1.0 spec end to end (pages numbered 0..N-1, and the stream link's `type` is `image/jpeg`, which is exactly what the page endpoint returns: JPEG sources pass through, other formats convert once into a bounded metadata-keyed derivative cache); EVERY feed including the navigation ones paginates with self/first/previous/next built on the requested path (`/opds/v1.2`'s self stays on /opds/v1.2, search keeps its `q`), and a folder feed's sub-folder entries and direct galleries form one paginated stream instead of repeating the nav batch per page; the folders root and every folder feed now list the folder's DIRECT galleries and archives too (root-level folder galleries and `.cbz`/`.zip` works are discoverable, downloadable and streamable); feeds and entries carry the Atom 1.0 author construct; tag / category / arcid routes accept values containing `/` (path-converter routes, quoted hrefs); `OPDS_ENABLED=false` answers 404 for every method BEFORE the read-only method gate; date-added orderings fall back through lastreadtime/eh_posted instead of tying every NULL row to 0.
- fix(opds): review round 2 (AB arbitration) -- the folder streams follow the file manager's classification exactly: a single-segment child is a direct gallery / archive of the WORKS stream, only a child whose path continues with `/` is a sub-folder navigation entry, so a "directory that is a gallery" appears once and the pagination totals stop double-counting it. Folders with sub-folders now serve a NAVIGATION feed (sub-folder entries whose `subsection` type matches the target feed's kind, plus a "works at this level" entry); folders without sub-folders serve the acquisition feed of their direct works directly; the two streams paginate independently and the works family lives at `/opds/works` / `/opds/works/{path}` (a `start` link points back to `/opds`). Every entry additionally carries meaningful `atom:content` text (RFC 4287), pagination self/first/previous/next links are built on the REQUEST's raw percent-encoded path (a tag's `%2F` / `%20` no longer deform on revisit) and dynamic ids are encoded legal IRIs; the PSE derivative cache key includes the reader's invalidation epoch (in-place archive rewrites no longer serve stale pages); root-level empty `local_dir` rows are excluded like the file manager does.
- fix(opds): AB final round -- every feed-level dynamic id (tag / category / folder feeds) now goes through the same IRI encoder as navigation-entry ids, so a tag with a space, `<>&"`, a literal `%2F` or a `/` never leaks a bare space / illegal character into `feed/id`; the `/opds` and `/opds/v1.2` roots' `rel="start"` now points to `/opds` with `kind=navigation` (the OPDS catalog root resource) while their self and search links stay unchanged. The unit suite covers index-entry ids, target feed ids, self revisits and later pages for all six encoded-name cases plus both root start links.
- feat(webapp): local-library upload is now one reusable dialog opened from the file manager, the empty-library CTA and the setup wizard. It accepts dropped archives, loose images and whole directory trees (recursive `webkitGetAsEntry` walk with relative paths), or an explicit "Upload files" / "Upload folder" pair of buttons for touch devices that cannot drag or pick directories. Archives and folders are labelled separately; `.cbr` stays visible with a reason; directly picked images are grouped into one gallery with an editable, validated name; and a collapsible panel explains every skipped item instead of dropping it silently. Multiple drops append and de-duplicate, rows can be removed, and the dialog cannot be closed mid-upload. Recognition is entirely client-side, so nothing is transferred before the user confirms; the existing two-stage staging, per-gallery commit and progress behaviour are unchanged.
- fix(webapp): review round 1 -- appending files or renaming the loose-image gallery no longer re-selects rows the user had unchecked (selection is keyed by row identity, so only genuinely new rows are default-selected); names with leading/trailing whitespace and path segments carrying stray spaces are rejected/normalised before staging, so `row.path`, `relative_paths` and the commit payload cannot disagree and 404; a loose name clashing with an existing gallery is refused instead of producing duplicate Vue keys.
- fix(webapp): AB round -- the dialog now explicitly imports the row-key helper it calls (the missing import was silently kept as an undeclared global by the bundler, so every checkbox / select-all click threw a ReferenceError and the confirmation list was unusable); the remembered checkbox state survives a loose row's transient invalid-name editing states and is explicitly forgotten when the user removes a row or clears the list (a cleared-and-re-added gallery comes back default-selected); picked paths are normalised segment-by-segment at the entry boundary before dedup, so space-variant duplicates collapse, removeRow matches, and `.` / `..` segments stay visible to the ignored-reasons panel; deleting the last row of a page no longer strands the dialog on a blank page; the empty-library upload CTA refreshes the feed after a successful import.
- feat(webapp): the Preview Card's action row follows the handedness setting -- `REC_PREVIEW_DRAWER_SIDE` (right/left, default right; no new config item) now drives the row's alignment through one shared mirror rule (`resolveActionsRowMirror`), and the row's DOM order (start reading -> resume at page N -> favorite -> [edit slot, feat 5/7] -> delete) never changes: the mirror flips only the visual order (`row-reverse`), so a later edit button inserted between favorite and delete adapts every layout automatically. Full-width contexts (phone sheet, desktop hover ghost) keep the historic left-aligned row for right hands and mirror it to the right edge for left hands; the edge-aligned panes (tablet drawer, duo right panel) dock the row at the screen edge with start reading closest to the thumb and delete kept inboard against mis-taps (right hands: right-aligned mirror; left hands: plain left-aligned, an exact mirror). The preview toolbar's `[←][⌂]` control group mirrors to the right edge for left hands (background, border and a11y untouched); narrow phones (viewport <=480px) compact the row (4px gap, 8px inline padding, 0.72rem font, `min-width: 0`) so 4-5 buttons stay visible without horizontal clipping -- the wrap utility remains the last-resort guard and the touch height is untouched. Embedders that pass neither new prop (tag-explore overlay, reader long-press search) keep the current appearance; pure CSS + props, no new dependency, no backend/schema change.
- feat(webapp): the Preview Card grows an in-place EDIT variant (feat 5/7) -- the dashed "+ quick add tags" chip and its dialog are gone, and a local work's action row gains an edit button between favorite and delete: the slot feat 4/7's mirror rules reserved, so it inherits the handedness flip, the edge docking and the narrow-phone compaction with no ordering work. Clicking it swaps the card into the edit form IN PLACE (cover, title and rating stay visible; the form subtree mounts only behind `v-if="editMode"`, so the browse state's first-frame node budget is untouched): the custom title with one-tap restore of the official title, the category select over built-in + custom definitions with an explicit no-category entry, every editable tag grouped by namespace with per-chip removal, and a namespace-first composer (`/api/local-lib/tags/suggest` hits or free text on Enter). Saving diffs the draft against the row it opened from and POSTs only the changed fields to the existing `POST /api/local-lib/meta/batch-update` (`add_user_tags` / `remove_user_tags`, `set_user_title` / `clear_user_title`, `set_category` / `clear_category`); the answer folds back through `mergeMetaEditIntoItem` into the feed row and every open pane (desktop hover ghost, phone sheet, tablet drawer, duo right panel, tag-explore overlay, reader long-press search) in place -- no whole-feed reset on the happy path, the scroll position survives. A card switch, a pane close or a KeepAlive deactivation drops the edit state and the draft, so one gallery's edits never bleed into the next card. `mergeMetaEditIntoItem` now treats the batch-update answer's own `category` field as authoritative, so `clear_category` empties the pill on the card instead of leaving the old category behind. zh/en keys added, the quick-add keys removed; no backend or schema change.
- fix(webapp): ZING-22 review round 1 -- the edit variant's category write-back now lands on the card: a category-only change travels as set/clear flags with EMPTY add/remove tag lists, so `mergeMetaEditIntoItem` re-derives the card's `category:*` tag from the answer's own `category` field (every old spelling goes, the new one re-enters as the single canonical tag; empty clears both pill and tag) instead of reading the pill off a stale `category:` tag the rewrite left behind. Tag identity became namespace-aware (`sameTag`, one shared rule): `female:眼镜` and `male:眼镜` are distinct tags (bare-value compatibility kept for legacy unprefixed spellings), so a cross-namespace add/remove is no longer silently dropped by the draft diff or the composer dedup. And `onPreviewMetaUpdated` skips the whole-feed rebuild when no on-screen row holds the edited gallery (an overlay's out-of-feed search result merged its own snapshot locally), keeping the background re-refresh and the scroll position out of that path.
- feat(webapp): the list view grows the category badge the grid cards already wear (feat 6/7) -- every list row now carries the same coloured category capsule the grid card overlays on its cover: `categoryLabel` + `categoryBadgeStyle` run in BOTH `<v-list>` branches (paged and virtual window) with identical subtitle templates, as one lightweight inline `<span>` beside the progress capsule -- the non-empty guard hides the badge on folders and uncategorised rows, the built-in and custom colour mapping comes from the same helpers, the badge never shrinks and caps its width so a long name truncates inside the badge instead of squeezing the row, and the row height stays put so the virtual window's measured stride does not move. The list subtitle drops its category segment -- the badge spells it out -- so `Local · time · page count` keeps the truncation budget on narrow screens instead of the clipped category text; `itemSubtitle` grew one optional flag for this, and the grid card, the tag-explore overlay and every other caller keep the old output verbatim. The reads stay in the page's own render effect (no new memo on the rows), so a PreviewCard in-place category edit still repaints the badge through the row patch. Pure front end: no schema, backend or route change.
- fix(webapp): ZING-23 review round 1 (AB arbitration) -- the list row's category capsule keeps its true colours and its row stops flickering. Vuetify 4's `.v-list-item-subtitle` ancestor opacity (0.6 light / 0.7 dark and OLED) multiplied down the `#subtitle` slot, washing every badge -- and the progress / rating badges riding beside them -- to grey while double-dimming the metadata text that already carries `text-medium-emphasis`; the gallery zone now resets that ancestor to `opacity: 1` (scoped to `.home-items-zone`, sidebar/settings lists untouched), restoring 1.0 effective opacity on the badges with the metadata row keeping exactly one medium-emphasis pass. And the list row's height no longer depends on pills: the cover/progress capsules render 20px while a plain caption line is 16px, so pill-less rows came out 4px shorter and the virtual window's measured stride crossed its 0.5px cache threshold on every switch -- both branches' metadata rows now carry `list-meta-row { min-height: 20px }` (one height with or without pills, and an in-place category clear cannot collapse the row either) and the cold-start `FEED_VIRTUAL_ROW_HEIGHT_ESTIMATES.list` estimate aligns to the measured 88px row.
- feat(webapp): the gallery grid grows a persisted density setting (feat 7/7) -- three text config keys (`FEED_GRID_DENSITY` / `FEED_GRID_COLUMNS` / `FEED_GRID_GAP`, all `auto` by default, `app_config` key/value storage, no schema change) replace the hardcoded viewport ladder with presets (auto / roomy 3-up / standard 4-up / compact 5-up / custom), explicit 1-5 column counts and four fixed gap tiers (4 / 8 / 12 / 16px), resolved by one pure module (`utils/feedGridDensity.js`) where explicit values win over presets and presets win over the breakpoints -- everything left on auto reproduces the pre-ZING-24 look EXACTLY (breakpoint columns, the 24px `.v-row` gap single-screen / 12px duo, the duo's 4-across / 2-with-preview geometry). The feed's `<v-col>` 12-span ladder (which could not split 5) becomes an explicit CSS Grid in BOTH presentation branches -- `grid-template-columns: repeat(N, minmax(0, 1fr))` with the resolved gap -- so every column count from 1 to 5 divides the row exactly and the cards / covers follow the track without overflow; the list view stays one column, and the duo folds to at most two cards per panel (its five-track hinge geometry and the ZING-17/18/19 performance envelope are the safety cap), halving to 1-2 columns while the preview pane narrows the feed to one panel. The virtual window reads the same resolved count (`feedVirtualColumns` / `homeGridColumns` / the long-press picker all delegate to one resolution), the row-gap estimate seeds the CONFIGURED gap instead of the hardcoded 24/12, and `feedVirtualLayoutKey` now carries the gap beside the column count -- a density switch isolates the row-height cache, so the total height, spacers and the preview open/close anchoring (|Δtop| ≤ 12px) stay exact. High column counts on narrow screens (estimated card width < 200px) flip a `feed-grid-dense` mode that tightens titles, captions, badges and padding and turns the cover box aspect-driven, so 4-5 columns on a phone never burst their cards; auto-mode breakpoints stay above the threshold and the default look is untouched. Entry points: a lightweight chip menu beside the view-mode toggle (hidden in list view, with a live "what this paints" readout) and a full three-select card on the General settings page, both writing the same auto-saved keys with real-time effect; zh/en i18n complete.
- fix(webapp): ZING-24 review round 1 -- the duo grid survives a LIVE density switch, and wide cards get proportional covers. The grid cells' `v-memo` now carries `feedGridDensity.duoPerPanel` as a scalar dep: the duo cell style pins `gridColumn` / `gridRow` to the per-panel track mapping, so switching density on `?duo=1` without a reload used to leave mounted cards pinned to the OLD tracks while the container re-tracked (stacked / half-screen columns in both presentation branches); the dep invalidates exactly on a per-panel flip and is the constant 2 off-duo, so the whole-table render budget is untouched. The cover box follows the card width under explicit / preset density -- the container publishes `--feed-cover-h` (a 4:3 landscape box, clamped 150-1400px, so the library's covers and screenshot assets fill it edge to edge uncropped while portrait art keeps the side-margin treatment the auto mode already uses) and `.cover-ph` reads it with the historic 190/220px fallbacks -- measured off a ResizeObserver on the feed zone itself (the window innerWidth missed the ~260px sidebar rail and overestimated every card width): a 1- or 2-column gallery gets a proportional cover instead of the 190px letterbox, while pure auto mode, the duo and the dense rule keep the exact historic geometry, and the virtual window's row-measurement stamp follows the cover height so stride / spacers / total height / anchoring stay exact.
- fix(webapp): ZING-24 review AB round -- phone rating badges fit, presets link both ways, pure auto stops densifying, and the layout key carries every synchronous row-height dimension. The dense rule missed the RATING badge (five 15px glyphs at the 12px pitch plus the score measure 87px against a ~51px inner box on phone 4-5 column cards): dense now shrinks the glyph pitch and the score type, and a new ultra-narrow tier (cards under 100px) shows ONE star plus the compact score -- ~28px, inside even a 65px card -- with the non-dense 15px / -3px geometry and the CardRatingBadge DOM budget untouched. The one-click presets now link both ways on BOTH surfaces (pure helpers in `utils/feedGridDensity.js`): a named preset resets columns / gap to auto so it really paints, an explicit column / gap flips the preset to `custom`, and returning both to auto from `custom` puts it back -- `custom` stops being a dead option and the hint text says so. Pure auto NEVER densifies (the compact lg tier measured ~158px cards at 1440 with the rail expanded and overpainted the 220px cover), and the shared card-width estimate no longer subtracts the container inset twice -- the observed zone width already sits inside the padding, only the viewport-width fallback pays it. `feedVirtualLayoutKey` gains three synchronous dimensions -- cover-height mode, dense flag and sidebar-rail state -- so pure auto vs explicit at identical columns / gap (rows 125px apart), a dense flip and a rail collapse (zone +224px at an unchanged viewport bucket) no longer share one row-height cache entry; no ResizeObserver pixel enters the key, so the ZING-17 same-tick anchor comparison holds. Incidental: the `?duo=1` debug overlay queried the gone `.v-row` and always read "no feed row" -- it reads `.feed-grid` now.
- fix(webapp): the API Keys tab is now reached in ONE click from any settings tab -- the tab bar's values and the router's segments were mirrored by TWO hand-written maps inside `App.vue` and the `api_keys` / `api-keys` pair was missing from both, so the route watcher fell the unknown segment back to `general` and the tab watcher pushed the click right back (the second click worked only because the mirror already held `general`). The mapping now lives in ONE ordered definition (`src/settingsTabs.js`, in tab-bar display order) with the reverse map derived from it and the dead `developer` entry -- no tab, no route, no label -- removed; the route watcher mirrors only segments the tabs know, the tab watcher still refuses to push when the target already is the current path (one click, one history entry), and a contract test pins the definition against `SettingsPage.vue`'s tabs, the router's sub-routes and both map directions, so a tab added without its mapping entry fails the suite. Default general page, recovery-mode restriction, existing routes and the auto-saver untouched; no backend or schema change.
- feat(webapp): ZING-28 -- the Dashboard's view toggle and density menu merge into ONE display-settings entry: a single grid-icon + chevron button opens a panel with three view-mode selection cards (Full / Simple / List -- 完整 / 简约 / 列表, `currentColor` illustrations, theme-tinted selected state) on top and equal-width rounded density segments (auto / roomy / standard / compact / custom) below, with the resolved column count and gap readout at the bottom; columns (auto / 1-5) and gap tiers (auto / 4 / 8 / 12 / 16px) expand ONLY under "custom" -- a named preset takes effect immediately and collapses the area, switching back to custom restores the last pick (in-page memory this stage; ZING-29 moves it to localStorage), and the entry stays visible in list view where the panel hides the grid options (returning to a grid view keeps the density). Esc / outside click close the panel with focus returned to the entry; Tab / Enter / Space and aria-pressed selection states throughout. The old pill-shaped toggle and its app.css rules are gone; the settings page's density card and the auto-saved config keys are untouched. zh/en i18n complete.

## [1.2.6] - 2026-12-19

- perf(reader): the reader's own caches now feed the preview strip and survive fast navigation -- the nav-wheel thumbnail preload became DIFFERENTIAL (a moving strip cancels only the loaders that scrolled out of the window and reuses the overlapping in-flight ones; the measured `wheelThumbAspectMap` is per-GALLERY and only a gallery switch / unmount clears it, so a drag no longer flickers the strip back to placeholder heights), the look-ahead window widened to `±(range + 4)` under the same debounce / tail caps, and the wheel's `<img>` dropped `loading="lazy"` (the preload layer already owns the fetches); `pageCommitQueue` gives every turn an `AbortController` and a superseding turn (or a route-enter `reset`) aborts the skipped page's `Image` load -- callbacks unbind and `src` clears, freeing the browser connection for the finally-stopped page -- while `preloadPageImage`'s ghost window widened (single mode `+3` ahead; double mode two spreads each way on wide screens, one on narrow phones so the decode memory does not regress); the continuous mode grew a bounded loading window around the reading position (in-window pages eager + `fetchpriority=high` on the current page, loaded pages keep their bytes, unloaded pages outside cancel their in-flight requests), long jumps land directly beyond two viewport heights with ONE post-load correction when the target's real image height shifts the offsets, and the PreviewCard's strip moved to the wheel's `mode=thumb` tier (200px/q55) pinned with the gallery's SHARED revision token -- feed rows, the reader manifest and the wheel URLs now carry one `v=` cache key, so a preview open hits the browser disk cache and the backend `_reader_wheel_thumb_cache` / derivative caches instead of re-encoding a third size.
- perf(reader): the continuous mode's out-of-window placeholder is a REMOVED src attribute (not an empty string): `src=""` fires a synthetic `error` event, which used to flip every out-of-window page into the retry overlay and storm hundreds of whole-state replacements on a 120-page gallery; a page that truly failed keeps the retry state, and a page re-entering the load window re-enters the loading state instead of painting a stale error while its new load is in flight.
- perf(feed): cover thumbnails became strong-cached content-versioned URLs -- `work_thumb_version(arcid, preset)` mints a lazy per-(gallery, preset) fingerprint that rotates with every cover invalidation (overwrite, rescan, delete, upload, explicit thumb-cache clear), `_item_from_work` pins it on `thumb_url` (`&v=`), and `/api/thumb/work/{arcid}` answers a matching `v` with `Cache-Control: private, max-age=86400, immutable` (200 AND 304 alike) while a missing / stale `v` keeps the `private, no-cache` + ETag/304 semantics, so virtual-window rollback, fast return-to-top and reader returns hit `fromDiskCache` instead of queueing a 304 and a SHA-256 re-encode per card; the feed's virtual window admits in-viewport covers IMMEDIATELY (the registration gate is pure row math against the synced scroll -- no placeholder-then-swap flash, no observer round trip), a moved window releases the new viewport's covers through a stamp-guarded `markNear` pass, `feedCoverWindow.pause()` keeps the loaded screen instead of blanking it (the KeepAlive trip through the reader no longer flashes the whole feed back to placeholders and re-queues it) with the off-screen release grace widened 400ms -> 800ms so a fast swipe-back finds its covers still loaded, and `scrollToTop` jumps synchronously beyond two viewport heights instead of smooth-sweeping hundreds of rows of pass-over covers through the 6-connection pool.
- fix(preview): the tablet / duo preview return stack no longer replays every preview card -- `openDetailCard` pushes ONE history entry on the first open and `replace`s it for every panel-internal card switch (A -> B -> C keeps a single preview record), `closeMobilePreview` / `closeAllOverlayPanels` funnel through one teardown that pops the entry this page owns (`router.back`, bounded 120ms `replace` fallback, sequence-guarded) and rewrites every entry nobody pushed (deep link, reload, reader-origin reopen), so one Android/browser Back closes the pane straight to the feed; the browser's native scroll restoration is owned by the app (`history.scrollRestoration = "manual"` + `scrollBehavior: () => false`), so a Back onto a `?pv=` / dashboard entry never yanks `window.scrollY` to the stale pixel the old history entry saved; and the close-after-card-switch landing runs its post-paint `refine` + rect check again -- the old `previewLayoutKey !== layoutKey` test was always false once a switch re-captured the anchor inside the preview layout, so the fix compares against the LIVE base signature (`previewLayoutKey !== feedVirtualLayoutKey`). The landing is now also EXACT at the 960-1144px / 840-959px viewports: `homeGridColumns` read the old 600/960/1280 breakpoints while Vuetify 4's grid switches at 600/840/1145, so the virtual window's row math disagreed with the painted grid by a whole column count (measured on the tablet probe: the card landed 308px off after three card switches); both now read Vuetify 4's thresholds (wide 2/3/4 per row, compact 3/4/6), and the probe measures |dtop| = 0 and |dscroll| = 0 on the switch-close. The owned-entry pop no longer chains onto `router.back()`'s return value (vue-router 5 answers `void` -- the chain threw a TypeError and skipped the bounded fallback): the pop is queued regardless, the landing is watched by a one-shot `popstate` listener (the router's own handler runs first) with the bounded 120ms `replace` fallback as the backstop, and both are `_previewCloseSeq`-guarded.
- fix(config): `_parse_dsn_components` decodes the DSN's user/password with `unquote_plus` -- `urlparse` returns them still encoded while `_build_dsn` quotes again on every resolve, so one config round trip added one `%25` layer and a password with any special character (`*` -> `%2A`, space -> `+`) stopped matching the server after the frontend's autosave wrote the DSN back (the long-lived `zinglib` never hit it: its password is alphanumeric). `unquote_plus` is the exact inverse of `quote_plus`, so parse -> build is now the identity for any password, spaces included.
- fix(lib): a gallery a scan marked `missing` RECOVERS on the next scan -- the tracked-directory skip protected every row that claimed a directory, `missing` rows included, so the walk never re-upserted them and the `recovered` path was unreachable: a directory that came back (a container restart against a freshly mounted volume, a remount race) left the row missing forever and the feed empty. Only rows the scan serves as `local` are tracked now; a truly absent directory still marks its row missing. The reader page route also VALIDATES the `v` revision token against the current manifest entry -- a stale token (a feed row built before a gallery update) revalidates instead of strong-caching a year of stale imagery.
- perf(app): the three background status endpoints (`/api/tasks`, `/api/local-lib/tags/reapply/status`, `/api/visual-task/status`) no longer poll unconditionally every 2.5s -- `src/utils/appBackgroundPoll.js` drives one adaptive channel per poll group: a hidden page pauses both (zero requests), coming back visible fires one immediate refresh and reschedules by the round's result, idle rounds back off 15s then 30s while `running`/`stopping`/`cancelling`/`processing` work holds the responsive 2.5s cadence, and a user-triggered task / tag re-apply / visual-worker toggle wakes the poll through `zgl-background-poll-wake` (one immediate round plus one high-frequency confirmation before backing off again). A failing endpoint counts as an idle round and never stops the channel; a channel started in a hidden tab sends no first-round burst. Measured on the Snapdragon 835 device: the idle 30s foreground window costs 3 status requests instead of the old ~36 (steady state 3, -91.7%), and `layoutStore`'s notices become idempotent -- an identical re-push keeps the notice object (stable id, no array rebuild, only the action closure refreshed in place) and unmatched dismissals return early, so idle poll rounds no longer re-render the notice center at all.
- fix(preview): closing the Preview Card cancels its thumbnail work at the close itself -- the mobile pane's `v-if` flip unmounts the card SYNCHRONOUSLY (Vue runs the unmount hooks immediately; only the DOM removal waits for the 240ms leave transition), so the existing `onBeforeUnmount` cancel is the real close trigger: it clears the deferred thumb timer, retires the in-flight `/manifest` fallback request through an `AbortController` (axios `signal`, threaded via `getReaderManifest(arcid, config)`) and retires late answers through the generation guard, while the already-mounted strip DOM leaves with the pane at the transition's end -- on the duo's 2753x1890 surface at N=1,000 zeroing the strip inside the close landing's own frame would cost the landing ~79ms, so the removal stays where ZING-17's gates measured it. The desktop hover ghost keeps the immediate path. `feedCoverWindow` grows a read-only `stats()` census so the long-session memory check can read its closure-private records.
- fix(feed): review-round hardening of the preview landings -- the reader origin now round-trips the browsed preview place (`previewBrowseY` snapshotted at `startReader`, a one-shot `previewOriginFrozen` marker on the payload anchor so an unscrolled detour returns to the clicked card and a scrolled one to the browsed row, cleared by the landing that consumes it), the browse-close grounds its viewport place in the PAINTED card and predicts the base layout's content origin from the base signature's last measurement, the refine's corrected scroll lands on `$nextTick` with its rect continuity check one tick further (on the re-sliced window), the duo overscan buffer is a stateless constant (one row in steady state AND transition -- the old transition-frame boolean leaked through the refine=false branch), and the PreviewCard's interactive rating mounts on a 180ms post-transition timer instead of a frame chain; a stale landing rAF can no longer clear the newer landing's in-flight flag, deep-linked captures join the preview-flow virtual branch, and `gridOffsetTop` no longer adopts `Number(null) = 0` over the snapshot origin. Measured on the Snapdragon 835 (`CB512F0SVS`, no screencast, 5 warm rounds, P50): duo open first-frame landing 100-120ms (<150ms gate), duo open/close true rAF2 125-179ms and browse-close P50 ~169ms (<180ms gate), phone open/close true rAF2 64-99 / 38-46ms (<150ms gate); every round keeps |dtop| = 0, zero cover placeholders at rAF2 and a painted opaque right pane.
- fix(feed): opening or closing the Preview Card on the duo / tablet no longer jumps the feed -- the clicked card is landed back at its viewport place through the virtual grid's O(1) row math (`feedVirtualAnchorTarget` / `feedVirtualBrowseAnchor` / `feedVirtualViewportRowRange`), BEFORE the DOM patch, with one bounded post-paint correction instead of the old clamp/settle retry window; closing after browsing with the pane open returns to the card the user is actually looking at (the viewport-top card's place), never the one clicked minutes ago, and the phone's fixed overlay -- which reflows nothing -- lands through the exact captured offset alone. The layout signature now separates the tablet drawer's reflow (side marker + content-width bucket), the duo preview's 2-column cache stays isolated from the base 4-column one, and the landing's first frame releases the viewport rows' covers (`markNear`) so no placeholder card is left behind.
- fix(feed): the preview pane opens with zero black screen -- every surface is opaque (the 0.98 alpha blend is gone), the pane is composited on its own layer, the enter transitions start docked and opaque instead of off-screen/transparent, OLED gets true `#000000` rules, and the PreviewCard thumbnail strip (skeletons included) defers past the transition's first frame on every real pane (240ms tablet/duo, 200ms phone) so cover, title, buttons and tags paint first; the desktop hover ghost keeps the immediate path.
- perf(feed): every works list exit (`/api/home/local|favorite|history`, `/api/local-lib/folder/list`, text/image/hybrid/NL search) now carries a positive integer `page_count` per row -- persisted into `works.raw` at scan/ingest time (merge-safe: `bookmark`/`user_meta`/`eh_raw` survive) and served from a lightweight in-memory index otherwise -- so a dashboard card no longer needs its own `/api/reader/<arcid>/manifest` round trip just to learn its page count (ZING-12 baseline: 504 cards -> 312 manifests, 127s on the test device).
- perf(feed): the page-count fallback backfill became a concurrency-capped queue (at most 4 in-flight manifests) whose answers land in one batched microtask flush as per-key reactive Map writes -- replacing the whole-cache-object replacement that re-rendered the entire feed for every single response (O(N^2) -> O(N)); rows that already carry `page_count` never touch the cache or the network, and a failed lookup is negative-cached instead of retried per render.
- perf(feed): `Intl.DateTimeFormat` is cached per `(kind, locale, timezone)` key and the default-timezone probe resolves once per process, so loading 500 cards plus opening/closing previews constructs at most 5 formatters instead of ~120,900 (34.4s of CPU on the baseline device); output, locale mapping, fallbacks and the invalid-timezone throw are unchanged.
- perf(feed): the grid feed cards carry a constrained `v-memo` (only the row, its index and the view/duo/preview layout state -- the card's slot content tracks language, config, category and progress updates inside the child components' own render effects), so an appended page patches only the new cards instead of every existing subtree, and one gallery's progress publish re-renders only that card; the PreviewCard thumb strip likewise builds from the inline `page_count` instead of a manifest round trip per preview open.
- perf(feed): the scroll sentinel is re-observed after every landed append, and fresh cover thumbnails stay near-gated until the viewport approaches them -- an append followed immediately by a scroll back could outrun the IntersectionObserver's exit delivery and leave the feed idle for seconds per page (the stall rounds), and every append used to burst ~24 cover fetches that queued the next feed request behind them.
- perf(feed): the read-only card rating became a pure display badge -- five aria-hidden glyph elements plus a pseudo-element numeric label replace Vuetify's 93-node interactive `<v-rating>` widget (78.8% of every rated card's DOM, half-star rendering and amber/caption styling unchanged), and the grid card moved into a `FeedCard` child component whose own render effect owns every per-key display read: toggling the Preview Card, hover state or dialogs patches no unchanged card any more, while language / config / progress updates still re-render exactly the card that reads them (rated card: 118 -> 28 DOM nodes; the interactive `<v-rating>` inside the Preview Card is untouched).
- perf(feed): the infinite feed became a row-based virtual grid -- `src/utils/feedVirtualGrid.js` answers the visible row window, the top/bottom spacers and the exact total height in O(1) arithmetic (measured row geometry cached per layout signature, estimates only seeding the first paint), and the dashboard mounts only the ~24-60 cards of the live window while padding carries the full document height: a 1,000-gallery feed now holds <= 64 `.home-card` nodes and < 2,500 DOM nodes total (down from ~118,000), with the long-press picker, the anchor restore (an unmounted card's place is re-derived from the anchor -- the exact offset when the layout signature still matches, the engine's `rowTopForIndex` row math when it changed), KeepAlive scroll memory, the sentinel append, the cover window and the duo five-track geometry all unchanged; paged mode keeps its full-list render.

## [1.2.5] - 2026-12-17

- fix(duo): the dual-screen dashboard grid no longer degrades into three misaligned columns -- the feed row becomes an explicit CSS Grid (two cards, hinge slot, two cards) with a fixed 12px gap instead of fighting Vuetify 4's `.v-row` gap model, so cards 0-3 share a row and 4-7 the next with neither panel's cards touching the physical hinge; the Preview Card open state keeps the left screen two columns side by side instead of collapsing to one, the bottom pager and pull affordances stay on the left panel, the sidebar drawer stays an overlay under the duo layout (the permanent desktop drawer shifted every duo track off the hinge; nav taps auto-close it, a duo cold start puts it away instead of painting a scrim over the feed, and the brand / feedback label / rail toggle read the effective rail state so duo never shows a control that changes nothing), the panel split now measures `documentElement.clientWidth` -- tracked with a `ResizeObserver` so a scrollbar appearing or disappearing mid-session re-splits the panels -- so classic desktop scrollbars no longer shift the content midline ~7.5px off the hinge.
- fix(feed): keep dashboard scroll and card anchor across Preview Card and reader returns
- fix(feed): coming back from the Preview Card or the reader no longer resets the feed and jumps the scroll up -- the 30s background refresh pauses with the page and only resets the feed from the top, so the appended pages survive a reading detour.
- fix(feed): the dashboard captures a scroll + card anchor before the Preview Card opens or the reader starts, and the close/return paths re-anchor the target card at its original viewport position (phone fullscreen, tablet drawers and the duo two-column grid all land within 2px), falling back to the exact offset when the card is gone and dropping the claim on a different list.
- fix(feed): the reader origin payload carries the pre-detour anchor, so a full reload or remount lands on the same place; the KeepAlive activation path folds it in without re-opening the preview behind the reader's Home button.
- perf(media): cover thumbnails and reader page images now carry `ETag` / `Last-Modified` / `Cache-Control` and answer `If-None-Match` / `If-Modified-Since` with `304 Not Modified`, so repeat visits transfer headers only instead of re-downloading every image.
- perf(reader): reader image URLs are stable across sessions -- the per-open `session_id` is gone from the page/thumbnail URLs and the manifest revision (`v`) is the only version component, so the browser's strong cache survives a reader close/reopen and an updated gallery invalidates by URL with no stale page left behind.
- perf(reader): reader derivatives are keyed on source file metadata (`arcid`, page path, source mtime/size, mode, resolution, quality) instead of a whole-page SHA-256, so a cache hit never re-reads or re-decodes the source image; same-stat overwrites are covered by an explicit invalidation epoch.
- perf(reader): all page I/O (DB lookup, zip/file reads, PIL encode, cache writes) moved off the event loop into worker threads, the session prefetch worker pre-encodes neighbouring pages in the reader's current quality (a cache hit no longer means an on-the-spot transcode), and WebP encoding dropped from libwebp's slowest `method=6` to `method=2` for covers and reader derivatives alike.
- perf(media): newly ingested galleries get their default-preset covers pre-warmed by a low-priority background thread after a scan or upload commit, and the reader derivative cache is bounded by a background LRU sweep (size + file-count caps) so long-term use cannot grow the disk cache without limit.

## [1.2.4] - 2026-12-16

- fix(theme): OLED pure-black mode no longer paints the reader grey -- the canvas, load card, navigation wheel, top bar, end panel, long-press search overlay and quick-settings menu all drop to true black under `html.zgl-theme-oled`, and `.v-main` loses its radial glow gradients in that mode (private mode keeps its own palette).
- fix(theme): every registered theme now carries the complete Vuetify 4 semantic set (`surface-variant`, `surface-light`, `surface-bright`, `on-*` and full `variables`), so dark/OLED cards, dialogs and menus no longer fall back to the default light-grey `#c8c8c8` surface-variant or the white elevation overlay.
- fix(theme): custom palettes derive through HSL contrast math instead of linear RGB shifts -- dark primary/secondary/accent reach WCAG 4.5:1 on the dark surface while keeping their hue, the light background keeps a soft tint instead of truncating to `#ffffff`, and `info` no longer gets overwritten by `accent`.
- fix(theme): the seven dead `.v-theme--light` selectors now key off `html.zgl-theme-light` (registered theme names never produced `.v-theme--light`), restoring light-mode styling for the auth gate, setup wizard and preview thumbnails; the theme manager also syncs `zgl-theme-light/dark/oled` classes and dataset attributes on `<html>` for teleported overlays.
- fix(settings): the general settings page keeps live store references (`storeToRefs`), so theme, preset, OLED and custom-colour controls survive a refresh on `/settings/general`; editing any custom colour normalises it, switches the preset to Custom, shows a live three-colour preview and auto-saves.
- fix(topbar): the theme button advances the mode once per click instead of skipping two steps.
- fix(setup): the setup wizard carries the three custom colours, backfills them from the saved config and shows the colour pickers when the Custom preset is chosen; `settingsStore` normalises custom colours to `#rrggbb` on load.
- docs(roadmap): the patch line moves to `1.2.x` and the next minor to `1.3.0`; the shipped `1.2.0` bucket and the merged dependency chore entry are removed, and the `1.2.0` changelog section loses its stale work-in-progress line.
- deps(ci): bump actions/setup-node to 7.2.0
- deps(py): bump fastapi, psycopg, numpy, python-multipart and httpx2
- deps(webui): bump axios, vue-router, @vitejs/plugin-vue, vuetify and vite

## [1.2.3] - 2026-12-15

- perf(feed): decode covers async so re-acquired thumbnails stay off the main thread
- perf(reader): pre-warm wheel thumbnails around the live drag cursor

## [1.2.2] - 2026-11-24

- Fixed the CSRF mismatch after a long-lived session is refreshed: /api/auth/csrf issues a new token, but auth_guard's post-route cookie refresh overwrote it with the old token from the request. The browser then held one token while the page sent another, so mutating requests such as PUT /api/config answered 403 (including over a Tailscale HTTPS proxy). The guard now keeps the token the route just issued, and the client reads the non-HttpOnly `zgl_csrf` cookie at request time so multiple tabs cannot send a stale in-memory token.
- Vuetify 4's cascade layers made unlayered app CSS outrank the `rounded` prop classes and the `color="surface"` bar. The top bar now uses the resolved theme surface instead of a hard-coded black override, and app buttons use rounded rectangles rather than pills/circles.
- Surface Duo auto-detection now falls back to the browser UA string when `userAgentData` is unavailable, so an HTTPS/Tailscale deployment can still enable the dual-screen layout instead of degrading to the single-panel mobile arrangement.
- Documented the workflow rules: merge only reviewed `in_review` changes into `agent-dev`, and bump the version / create a tag only when the task explicitly names a version or asks for a release.

## [1.2.1] - 2026-11-24

- Fixed the long-press gallery picker gesture conflict: pressing a card no longer re-renders the whole feed, a vertical pan cancels the 430ms hold before the picker opens, and body scrolling is locked only after the hold is confirmed.

## [1.2.0] - 2026-11-03

- Added Surface Duo layouts with hinge-aware gallery grids, right-panel previews and reader spreads, plus manual layout control and an optional geometry debug overlay.
- Filter and local-library sort dialogs stay within the left panel on dual screens. Filter categories wrap into compact text-sized buttons, keeping the default menu visible without scrolling on the tested Duo 2 landscape viewport.
- Long-press gallery pickers keep all galleries from the current row and open within the screen where the press began, keeping selection controls clear of the hinge.
- Reader page turns are buffered: the visible page only changes once the target has decoded, a burst of turns commits only its last target, spreads commit as a pair, and the swap cross-fades so the previous page stays on screen instead of leaving a gap.
- Removed application-level page zoom and its gesture coordinate compensation. Existing saved zoom preferences are ignored; browser zoom and device DPI control overall scaling.
- Long feeds skip offscreen card layout/paint and detach distant cover sources in grid and list views. Cover releases are batched, canceled on re-entry, and cleaned up when rows or KeepAlive pages leave. Image children track visibility independently of raw metadata and the full grid; placeholder loads no longer reset real-image retries, and ordinary successful loads avoid retry-state writes.
- XP feeds continue into unranked database galleries, including when the recommendation ranking ends on an exact page boundary.
- Resetting a feed during an append now supersedes that request and reloads page one, instead of dropping the reset and losing the first page.

## [1.1.5] - 2026-10-25

- Dependency refresh: psycopg-pool 3.3.3, uvicorn 0.54.0 and cryptography 50.0.2 (patch/minor only), plus the vue runtime at 3.5.44. No behaviour change is intended; the guard suite, the container test suite and the HTTP regression were re-run against the rebuilt image.
- Corrected the publishing guide: the verification command read `/app/webapp/static/version.json`, a path that does not exist in the image (the built SPA lands in `/app/webapi/static/`), and it claimed CI produced no SBOM while the publish job has been attaching SBOM and provenance attestations all along.

## [1.1.4] - 2026-10-24

- ComicInfo.xml and the rebuilt .cbz are now replaced atomically: the new bytes are written to a sibling temp file, flushed, and renamed over the original. A full disk, a lost permission or a killed process therefore leaves the previous file intact instead of a truncated one, and no .tmp is left beside the gallery.
- A metadata batch edit now reports galleries whose database row was updated but whose file write failed, as `file_write_failed` on the row and in the response. Previously the return value of the ComicInfo and sidecar writes was discarded, so a stale copy on disk was reported as a clean success and the next scan could silently revert the edit.
- Metadata write-back, metadata batch update and metadata restore now record their success / skipped / failed counts in the shared operation history (Settings -> audit), so a half-finished job stays visible after the HTTP response is gone.
- Added tests for atomic replacement under injected disk and fsync failures, for the recovery session's endpoint boundary, and CSRF coverage across every mutating route.
- Logs and error responses now redact credentials. A DSN password, a `PASSWORD=...` / `API_KEY=...` pair and a bearer token are masked at the boundary, so a driver error quoted by a route or a child process's stderr cannot put a password into a log file or into the body the browser shows.
- `rebuild-database` writes a JSONL snapshot of every recoverable `works` row before it deletes them, and refuses to run when that snapshot cannot be written. The file is downloadable next to the restore logs, so a hand-edited title, tag or bookmark survives a rebuild instead of being silently dropped.
- GitHub Actions are pinned to commit SHAs (with the release tag kept as a comment) and Dependabot keeps them, plus npm and pip, current. A floating major tag could otherwise run re-pointed code in CI with the publish token in scope.
- Deleting a gallery now requires `confirm: true` in the request body, checked before the row is even looked up. The route can unlink the gallery's files from disk, and a confirmation dialog in the client is not a guard on the server; both UI delete paths send the flag.
- Documented where the truth lives when the database and the files disagree — which direction writes first, what `file_write_failed` means, which repair to use, and what cannot happen — and documented how to verify a published image by digest and generate an SBOM.
- Error responses no longer carry a Python traceback by default. Failures now return a short `request_id` that also appears in the server log alongside the full traceback, and Settings -> Other gains an "Expose error details" switch for local debugging.
- The session cookie is marked `Secure` whenever the request arrived over HTTPS, so a TLS deployment cannot accidentally ship a plaintext cookie. The existing explicit switch still forces it on.
- Added an automated admin-gate matrix: every mutating route is exercised with a non-admin session and must answer 403, so a new write endpoint cannot be shipped without a role check.
- Docker Compose pins the pgvector database image by digest and defaults to a versioned application image instead of `latest`.

## [1.1.3] - 2026-09-28

- _No notes recorded._

## [1.1.2] - 2026-09-27

- _No notes recorded._

## [1.1.1] - 2026-09-26

- Fixed progress capsules missing from newly loaded compact dashboard cards by decoupling manifest page-count lookup from subtitle rendering.

## [1.1.0] - 2026-09-26

- Reader end-screen recommendations now open the selected gallery in the dashboard PreviewCard instead of starting it immediately.
- The thumbnail wheel gives short haptic feedback where supported and shows a lightweight placeholder while a fast drag settles, avoiding unnecessary thumbnail churn.
- Removed the redundant manual dashboard refresh control; stale feeds continue to refresh automatically.
- Mobile dashboard sort and filter actions now use the same compact icon controls as desktop.
- Compact-card progress capsules sit above the title gradient, and completed galleries use a darker treatment.
- Added configurable keyboard and damped mouse-wheel page turning, plus private reading mode that suppresses history and bookmark writes.
- Reader image quality gains an **Auto** tier, now the default: every page request carries the reader's screen size (`devicePixelRatio` capped at 2), and pages **larger** than the screen are Lanczos-downsampled server-side to a contain-fit of it before transfer, while pages that already fit -- and any request without a usable size hint -- are served as their original bytes. Auto can therefore only save bandwidth and decode cost, never reduce source detail; oversized animations pass through untouched rather than being flattened. Derivatives are cached on disk keyed by source hash and screen size, so each page is transformed once per size.
- Reader page derivatives are cached on disk per tier, so a page is only transformed once per quality.
- The reader's quick settings are grouped by purpose (layout / quality / wheel) in a two-column grid, instead of one full-width control per row taking over the screen on mobile. The panel's height follows the actual screen (capped at 80dvh, so ~20% stays visible underneath) instead of a fixed pixel cap that forced scrolling on tall displays, the fit-mode toggle is icon-only, and every option label is shortened to fit its half-width cell without wrapping.
- Private mode now recolours the application palette instead of applying a filter to the app root. The filter also colour-corrected every gallery cover and reader canvas underneath it; the theme-variable route leaves image, video and canvas pixels alone.
- Removed the reader's volume-key paging. No browser hands the hardware volume keys to a page, so the channel could never work and its settings row was noise.

## [1.0.4] - 2026-09-26

- The sidebar edge gesture works at any page zoom. The edge zone was measured in unzoomed CSS pixels while the pointer was read in zoomed ones, so at anything other than 100% the reachable zone was the wrong width and the travel threshold was scaled with it; both sides are normalised against the live zoom now.
- The mobile long-press gallery picker stays open. The touch that summoned it also reported its own release, which committed a selection before the picker had been seen; a short opening grace period distinguishes that release from a real pick.
- A gallery long-press is no longer contested by the browser or the sidebar, at any page zoom. The press used to be fought over three ways: the browser's own long-press text selection cancelled the touch and closed the picker the instant it appeared (90% zoom), and the drawer's edge swipe opened the sidebar out from under the finger mid-hold (130% zoom). The card claims the touch from pointerdown for the whole press, the shell does not track a press that starts on a card at all, and a cancelled opening touch leaves the picker up for a fresh one -- tapping the backdrop is the explicit exit.
- On a left-docked tablet preview pane the feed now makes room for it, the same as the right-docked one. The left side floated over the first column of cards while the right side pushed them aside, so the same feature looked like two different ones depending on which hand you used.
- Closing the preview pane no longer brings back the previous gallery's card. The close went through router history and a fixed delay, so a route that still carried the old preview key could be re-resolved mid-teardown; the pane is now torn down from local state first and the URL is corrected with a replace.
- Editing a gallery's metadata refreshes the open preview card in place. The hydration handler opened with a call to a method that exists nowhere in the tree, so it threw before its merge ran and the card kept the tags the user had just changed.
- A quick metadata edit from a preview card refreshes only that card. The edit used to rebuild the entire feed, which dropped the scroll position and flickered every other row for a change that touched one gallery; the server's answer is now folded into the row already on screen, with a full refresh kept as the fallback for a refused edit.
- Long-pressing on the reader's end screen no longer opens an empty rabbit-hole overlay. The overlay is seeded from the current page's own vector and tags, and the virtual page past the last one has neither.
- A reading started from a rabbit-hole suggestion is now recorded in history. The read-event throttle was keyed to the component rather than the gallery, so the first event of the next gallery fell inside a window that had already been used.
- Search results survive a trip into a gallery and back. The search offset was remembered against the list it was measured on; it is invalidated when the result set is replaced, and a slow first load no longer discards it.

## [1.0.3] - 2026-09-25

- Danger-zone database settings no longer auto-save; a connection test must pass before they can be written
- Account rename now requires the current password
- Removed the unused OpenAI health check and its config key
- The unlock switch and the account panel sit with the danger zone they belong to: the switch is glued to the zone's top edge, and the account (which keeps its own per-flow password gate) moved below it. The account panel had gone missing entirely, because a template binding was never returned from `setup()`.
- A forgotten password can be recovered with a one-time recovery code. Tick "forgot password" in the change-password dialog to swap the current-password field for a recovery code; the code is burned on use and the password is rewritten without the old one, revoking the account's other sessions.
- The reader's double-page spread opens on the side the reading direction starts from. Right-to-left used to draw the pair left-to-right (page 3 beside page 2 instead of page 4), because the two halves were laid out in page order rather than by side.
- The page-turn animation follows the reading direction: a forward turn in right-to-left reading slides in from the left, opposite to left-to-right, instead of both directions using the left-to-right slide.

## [1.0.2] - 2026-09-25

- Fix mobile gallery controls, page scaling, reader wheel tracking, sidebar gestures, and feedback access.

## [1.0.1] - 2026-09-24

- Galleries under a folder named `migrated` are scanned and listed again. The name was skipped as a legacy import graveyard that nothing in the code creates any more, so real galleries under it were neither scanned nor shown in the file manager, with nothing on screen to explain the absence.
- Settings -> Local Library can write the database's metadata back to disk, from the backup area: `ComicInfo.xml` plus the per-gallery `.zinglib_meta` sidecar, with a preview before anything is written. For a library imported by another tool, this is what puts the metadata onto the files.
- The metadata editor's tag suggestions also search the uploaded word list, so a library with no tags yet still gets suggestions.
- A backup restore suspends the visual-embedding watcher and restarts the container afterwards to hand it back.
- Model and dependency downloads can use a mainland-China mirror (DOWNLOAD_MIRROR=cn).
- Database name and host defaults now match the compose template (zinglib_library on zinglib-db).
- Saving settings on the setup screen no longer reports a failure while no database is connected.
- A too-short admin password returns a localised message instead of a raw developer string.
- The local-library setup step explains where uploading lives, and an empty home page offers it.
- The default-credential banner only appears while the shipped database credentials are really in use.
- Reading a gallery right after ingestion no longer claims its tags have not been recomputed against the current word list.
- The XP map renders its panels independently, so one figure that cannot be drawn (the PCA scatter or the dendrogram) no longer leaves the others blank.
- Four surfaces that had nothing left behind them are gone: the always-empty thumbnail-cache chip in Settings -> General, the "refetch metadata" action, the metadata-gap card (the metadata manager in the toolbox does the same job), and "flatten"/"flatten gaps".
- Opening the settings pages no longer throws: app startup still called a settings action that this release removes.

## [1.0.0] - 2026-09-23

First version carried under version-number iteration. The application had been
feature-complete for some time; what made 1.0.0 the right line was the release
engineering below, which is what lets later versions be upgraded into place.

ZingLib manages a comic library that is already on your own disk. It reads those
files and nothing else: there is no online content source, no external
credentials, no remote media proxy and no telemetry.

### Added

#### Home and browsing

- The local library is the home page. The rail's *Local library*, *Favorites*
  and *History* entries share one route and are told apart by a `homeTab`, which
  is mirrored into the URL as `?local_tab=` so a bookmark reopens the same feed.
- Two feed display modes: infinite scroll (the default) and paged, with a page
  size of 10..100 and an optional "another page" pull at the bottom of the feed.
  The feed is rebuilt in place when the mode changes.
- Each feed remembers where it was scrolled to. The offset is held outside the
  component, and restoring it does not write to the store, so passing through a
  shorter page on the way back cannot leave the feed at the top.

#### Reading

- An end screen, presented as a virtual final page: it offers the next gallery
  in the current sort order and a "guess you like" strip. The strip is ranked
  from the gallery's own visual embedding and its tags, both normalised onto one
  scale before they are mixed; it is not derived from page imagery, and it can
  be switched off.
- Reading progress is published from the reader as a session-level overlay, so
  the history list and the preview cards stay in step without a reload. With no
  session to overlay, the stored bookmark is used.
- Preview cards are patched in place after reading instead of reloading the
  feed, so the reader's exit does not lose the scroll position.

#### Local library

- Tags are stored as `namespace:tag` everywhere. The old `user:` marker is
  retired (legacy values are still read), and the manual-tag protection list
  lives in `raw.user_meta.tags`, so re-fetching metadata or re-applying a word
  list cannot silently drop tags.
- Category tags come from the source metadata on both read paths, and the
  built-in category pills are deliberately left untranslated.
- A tag-translation word list, plus `POST /api/local-lib/tags/reapply` to replay
  it across the library with progress and a cancel.
- Tag suggestions come from the library *and* the uploaded word list. A tag the
  library already uses always ranks first; the word list fills the rest, so a
  user who has not tagged anything yet still gets suggestions instead of an
  empty box. Suggestions are emitted in the stored `namespace:tag` shape.
- A metadata editor and a two-column quick-tag composer (pick a namespace, then
  a tag), with every tag namespace shown as a column and localised headers.
- Uploads run as staging -> review -> per-gallery import, and the toolbox file
  manager can hold one gallery per session with 50 rows per page.
- Metadata edits are written back to `ComicInfo.xml`: created when absent,
  overwritten whole when present, and rewritten member by member inside archives.

#### Per-gallery metadata backup and restore

- Every vector that cost compute to produce is banked next to the gallery, in
  `<local library>/.zinglib_meta/<arcid>_zinglib_metadata.json` -- the SigLIP
  visual vector, an optional text vector, the reading history and ZingLib's own
  metadata. `.zinglib_meta` is skipped by the scanner and hidden from the file
  manager, so it is not something that can be deleted by accident.
- Writes happen at three moments: after an embedding is committed, after a
  metadata edit, and after a read. None of them may fail the operation they are
  attached to, and the read path only refreshes a file that already exists.
- `POST /api/local-lib/metadata/restore` restores them, with a dry run first.
  Galleries are matched by relative path before arcid, because arcid is a hash
  of the path and moving a library changes every one of them. Restore fills only
  the vectors that are missing (the database is always the newer copy), inserts
  history with `ON CONFLICT DO NOTHING`, and merges the metadata key by key
  rather than replacing it. A backup belonging to no gallery is reported as an
  orphan instead of failing the run; when a move leaves two backups for one
  gallery, the newest wins and the older one is reported as a duplicate.
- A real restore writes a line-delimited JSON log: a header naming the log
  schema, one line per gallery, and a closing summary. Every line says what
  happened (`status`), whether that is a failure (`ok`), why in plain words
  (`reason`), and which gallery (`gallery`, `arcid`, `local_dir`) -- "no backup"
  is information, not a failure. The newest 20 logs are kept, and the completion
  dialog offers to download the one just written. See `BACKUP.md`.

#### Settings

- Settings save as you edit them; there is no save button. Values are compared
  per schema type (so `20` and `"20"` are not a change), and overlapping edits
  are serialised, so a dragged slider cannot put two requests out of order.
- An XP map view, with the clustering ported to a local service
  (`GET /api/xp-map`).

#### Release engineering

- Versioned, re-entrant database migrations. The schema now lives in
  `Docker/main/textIngest/migrations/` and is applied on every container start,
  with the applied set recorded in the database's `schema_version` table.
  A pre-migration snapshot of the application tables is written to
  `/app/runtime/backups/` before anything is applied.
- `scripts/bump_version.py`, which treats `package.json` as the single source of
  truth and derives `/version.json` and this file from it.
- Guards for release state: `check_version_consistency.py`,
  `check_migrations.py`, `check_deps_pinned.py`.
- `BACKUP.md` / `BACKUP_EN.md`, describing the three places data lives, what a
  sidecar contains, and what restore does and does not touch.

### Changed

- The database bootstrap no longer runs once and remembers that in a file. The
  old marker lived in the persisted `/app/runtime` bind mount, so it survived
  image upgrades and silently skipped every schema change after the first
  start -- an upgrade shipped new code against an unmodified database.
  `DB_INIT_FAIL_HARD` now defaults to 1: a failed migration refuses to start
  instead of continuing on a half-migrated database.
- Account and session tables (`ui_users`, `ui_sessions`, `ui_meta`) are owned by
  the versioned database baseline, so there is one schema source instead of two.
- Python dependencies are pinned with `==`, and both base images are pinned by
  digest, so a given version builds to the same contents later.
- Favourites toggle optimistically: the card flips first and the request
  follows, rolling back if it fails. This covers the hover card and the mobile
  long-press dialog as well.
- Leaving a gallery from the end screen needs a second, explicit forward action,
  so a stray page-turn at the end does not drop the reader somewhere else.
- The licence is **MIT** (see `LICENSE`). The README was cut back to what the app
  does and how to run it: the model section now says plainly that nothing has to
  be configured, and that SigLIP approximate search on its own is enough; the
  contributing section says plainly that this is a hobby project.

### Fixed

- Stored metadata (`raw`) is merged key by key everywhere instead of being
  written wholesale; a wholesale write had been silently erasing the stored
  bookmark.
- Uploads: every file entry carries the relative path the panel sends, and an
  archive submission keeps its file extension. Either one being lost made the
  whole upload fail rather than importing fewer files.
- Restore now really restores `category`, the arcid fallback no longer queries a
  path as if it were an arcid, and duplicate backups after a move no longer
  inflate the match count past the number of galleries.
- Switching the feed display mode no longer leaves the list blank, and returning
  to a feed no longer lands at the top of it.
- The reader's end screen no longer swallows clicks meant for paging, and a
  gallery opened from a bare URL hides the "next gallery" entry point instead of
  offering one that has no queue behind it.
- Thumbnail loading can no longer hold up the reader: cancellation points, a
  generation counter, low-resolution thumbnails and low-priority lazy images.
- A sidecar carrying an unknown schema is refused rather than half-applied.

### Removed

- The legacy one-shot schema bootstrap and its compatibility tombstone are gone;
  startup now uses only the numbered migration runner.
- The plugin and developer surface, and the residue of the online service the
  library used to talk to.
- Internal regression notes and the compose files that pointed at a private
  network, along with documentation links to a third-party runtime bundle.

### Security

- Rollback guard: a database whose schema is newer than the image is refused at
  startup rather than run against. Override with `DB_INIT_ALLOW_DOWNGRADE=1`.
