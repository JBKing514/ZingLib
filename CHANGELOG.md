# Changelog

All notable changes to ZingLib are recorded here.

This file is maintained by `scripts/bump_version.py`, which inserts the new
section at every version bump. The format follows Keep a Changelog, and the
versions follow Semantic Versioning:

* `major` -- a change that needs user action, or breaks stored data
* `minor` -- new behaviour, no action needed
* `patch` -- fixes only

## [1.3.1-beta] - 2027-01-01

- deps(python): full runtime and test dependency refresh on top of v1.3.0 -- `fastapi` 0.165.0 -> 0.170.9, `uvicorn[standard]` 0.54.0 -> 0.58.0, `psycopg[binary]` 3.3.9 -> 3.3.11, `psycopg-pool` 3.3.3 -> 3.3.4, `apscheduler` 3.11.3 -> 3.11.4, `scikit-learn` 1.9.1 -> 1.10.0, `numpy` 2.5.5 -> 2.6.0, `python-multipart` 0.0.34 -> 0.0.37, `cryptography` 50.0.2 -> 51.0.1 (major; Fernet/HKDF secret-encryption path re-verified), test-only `httpx2` 2.16.2 -> 2.18.4; `requests`, `scipy` and `Pillow` were already at their latest pins.
- deps(webui): WebUI dependency refresh -- `vue` -> 3.5.49, `vue-router` -> 5.7.7, `vuetify` -> 4.4.3, `pinia` -> 4.1.1, `axios` -> 1.23.0, `plotly.js-dist-min` -> 4.4.0, `vite` -> 8.4.6 and `@vitejs/plugin-vue` -> 6.1.2; vite 8 bundles with rolldown, so the `esbuild@0.28.2` install-script approval (`allowScripts`) is retired together with esbuild leaving the tree.
- ci(dependabot): `.github/dependabot.yml` now pins `target-branch: "agent-dev"` for the `github-actions`, `npm` and `pip` ecosystems -- Dependabot had been opening PRs against the lagging default branch `main`, where `check_version_consistency.py` failed every `-beta` tag line (`tag v1.3.0-beta > package 1.2.6`); the ten stale `dependabot/*` PRs (#57-#66) and branches are superseded by this refresh and get closed/removed at release time.

## [1.3.0] - 2027-01-01

- fix(webapp): gallery centre spacing and one-side settings options (ZING-51) -- `duoFeedGrid.js` paints explicit card/gutter tracks with zero CSS `column-gap`, so the centre two-card edge gap is exactly the ordinary card gap plus the effective hinge width: zero hinge stays visually continuous without a double gap around a zero-width hinge track, every other gap matches the resolved density, and cards pin to explicit odd tracks for one or two cards per panel. `DashboardScopePage.vue` reads the effective hinge raw (explicit `duo_hinge=0` never falls back to 27) and adds it to the virtual row-height layout key so same-window `0 -> 27 -> 54 -> 0` switches invalidate the measured cache; paged and virtual grids share the style, preview-open keeps plain equal columns, and handedness/long-press geometry is unchanged. Under `html.duo-occluded` the settings UI-template and grid-density five-card rows no longer escape across the seam: both groups wrap/shrink inside the settings side by available width, while zero hinge keeps the continuous responsive layout.
- fix(webapp): reader, tools, XP and global hinge avoidance (ZING-49) -- `useOcclusionDock` and shared `occludedDockSide` dock reader surfaces (page wheel, progress slider/endpoints, top bar, quick settings and menus, long-press search, retry/end panels), toolbox dialogs and tables (file manager, metadata inline selects pinned to the trigger side while scrolling, tasks/logs), XP charts/tables, login/recovery/wizard, changelog, uploads, top-bar menus and toasts to one usable screen; double-page spreads use measured left/right segment widths.
- fix(webapp): generalized dual-pane layout and handedness fixes (ZING-47) -- `utils/dualPaneLayout.js` is the single resolver for Duo 900px/27px geometry, unfolded-foldable 700px/gap-0 detection, the manual dual-pane choice and legacy `zinglib.duoMode` compatibility, shared by the shell probe, dashboard preview and settings Auto hint; the UI template row gains the fifth Dual-pane card with a live Auto hint, quick actions dock by the measured gallery zone, preview action rows compact by measured width, and the tablet left drawer follows the occupied sidebar width.
- fix(webapp): the physical hinge band became its own layout question (ZING-50) -- `utils/dualPaneLayout.js` resolves `occluded` / `occlusionGap` / `occlusionLeftWidth` / `occlusionRightWidth` INDEPENDENT of the dual-pane split (measured `getWindowSegments` and the Duo / `?duo=1` calibration win over the fallback 27px; a foldable's gap-0 seam and a folded posture never occlude; the layout's fallback 27px with no confirmed geometry is never a band), published as `html.duo-occluded` + the `--hinge-*` variables from a probe that now starts at the app root so the login gate and setup wizard see it too; settings, sheets and dialogs keep clear of the band (five-card rows shrink to ONE line at zero gap instead of stacking or leaving a 331px hole, 3+2 across the seam with one, tab strip and form rows capped to one screen, dialogs parked per hand with the display menu following its trigger's screen, the TagExplore drawer spanning the preview screen's real width and the mobile sort/filter joining the duo grid tracks at 900-959px), plus the pure `screenBounds` / `screenForRect` / `placeSidePane` / `handednessSide` helpers for the next ticket's popovers. Review round: the settings safe area became a per-page `.settings-safe` container (symmetric 40px margins, Vuetify-internal overflow tamed: wrapping slider labels, field labels parked above their control and wrapped, wrapped option-card titles/subtitles and chips, and occluded Vuetify grid columns stacked full width), the occluded sheet side reads the RAW `REC_PREVIEW_DRAWER_SIDE` preference (the desktop template no longer forces every sheet right) including the TagExplore desktop shell, and the whole acceptance matrix became a committed regression (`test_cdp_hinge_matrix.mjs`, `npm run test:cdp-hinge`) whose autosave writes are intercepted so a run never touches the persistent database.
- feat(api): API Key stateless authentication and OpenAPI normalization (ZING-9) -- migration `0002` adds `api_keys` (per-installation random salt + optional pepper hash, display prefix, JSONB scopes `read`/`opds`/`write`/`admin`, expiry and revocation; plaintext shown once at creation with plain-HTTP copy fallback); `auth_guard` accepts `Authorization: Bearer` / `X-API-Key` with cookie+CSRF exempt, mixed-credential identity isolation, parameterised self-service key deletion, throttled synchronous `last_used_at`, unified `{detail, request_id}` validation errors, and redacted logs; OpenAPI reads version from `version.json`, splits tags into stable-external and management surfaces, registers security schemes, and gates `/docs`, `/redoc` and `/openapi.json` behind session/key auth unless an admin enables `DATA_UI_DOCS_ANONYMOUS`. Adds Settings -> API Keys tab and `API.md` / `API_EN.md`.
- feat(opds): OPDS 1.2 + OPDS-PSE 1.0 + OpenSearch catalog under `/opds` (ZING-10, ZING-37) -- read-only navigation and acquisition feeds (all works, recent updates, recently read, favorites, categories, tags, folder hierarchy with unified file-manager classification, and search), paginated self/first/previous/next links on raw percent-encoded paths, IRI-encoded dynamic feed/entry IDs, Atom 1.0 author & content fields, 0-based PSE page streaming (`image/jpeg` with invalidation-aware derivative cache), shared thumb covers, and streaming `.cbz`/`.zip` downloads. Gates on HTTP Basic (account credentials or `opds`/`read` API Key) plus Bearer / `X-API-Key`, adds admin-controlled `OPDS_ENABLED` toggle (404 before auth when off), and displays a concise OPDS access card on the API Keys settings page (service description, copyable origin-derived URL, enable switch and auth/progress note).
- feat(webapp): unified local upload dialog and single-row gallery toolbar (ZING-13, ZING-32) -- reusable `LocalUploadDialog` opened from the gallery toolbar, file manager, empty-library CTA and setup wizard; supports drag-and-drop archives, recursive directory trees and grouped loose images with client-side validation, path normalisation, selection memory and skipped-item explanations, plus explicit file/folder buttons on touch devices. Gallery toolbar merges switches, tonal display-settings entry and upload action into one height-unified row with narrow-width responsive wrapping.
- feat(webapp): PreviewCard in-place edit mode and unified handedness rules (ZING-21, ZING-22, ZING-36, ZING-37) -- replaces the quick-add tag dialog with an in-place edit variant (custom title with restore, category select with clear, namespace-aware tag editing and suggest composer) that diffs and patches only changed fields via `POST /api/local-lib/meta/batch-update` and merges back into the feed and open panes without losing scroll position. Layout layer computes one `effectiveHandedness`: phone sheets, tablet drawers and duo panes dock the action row on the thumb side (right-handed mirrored right-docked, left-handed left-aligned; DOM/Tab order unchanged; narrow-phone compaction prevents clipping), while desktop hover previews always use the standard layout.
- feat(webapp): gallery Display Settings, per-browser grid density and card refinements (ZING-23, ZING-24, ZING-28, ZING-29, ZING-30) -- merges view mode (Full / Simple / List) and grid density (presets + 1–5 columns + 4–16px gaps) into one Display Settings popover synced with General Settings via `utils/feedGridPrefs.js` in `localStorage` (one-time migration from server keys, zero `PUT /api/config` writes); CSS Grid drives both paged and virtual windows with duo track safety and width-proportional covers; list view gains coloured category badges at fixed row height; Full and List subtitles drop redundant source/category text; progress and category capsules keep fixed dimensions with narrow-card staggering.
- feat(webapp): visual option cards across Settings and empty-reader Thumbnail Wheel tuning (ZING-34, ZING-35, ZING-36, ZING-37) -- shared `VisualOptionCard` / `VisualOptionArt` 8px-rectangle primitive with compact left-aligned wrapping rows, five theme-token states and unified schematic geometry across General Settings (UI templates without redundant explainer, handedness with scope caption, grid density + pocket popover row), Appearance (fixed-palette Light/Dark/System mini-window cards, OLED toggle, 8 live-repainted palette cards adding Lavender / Rose / Crimson, and a draft-based custom colour dialog committed on Apply) and Reader Settings (reading mode, direction with continuous-mode lock, contain/width/height fit, spread mode). Collapses five duplicated wheel controls into a single `/reader-wheel-setup` entry that opens the real `ReaderPage` + `ReaderNavWheel` on 20 local SVG sample pages with zero backend requests and live auto-saved tuning.
- feat(webapp): upgrade changelog dialog and monochrome UI consistency (ZING-31, ZING-33) -- reads live `/version.json` (`version#build`) with `cache: "no-store"` and pops a scrollable, theme-aware zh/en `ChangelogDialog` once after login when upgrading from a previously seen build, paired with a Settings -> Runtime "Changelog" button; replaces the top-bar language trigger with a monochrome `mdi-web` globe inheriting `currentColor` and pins main-UI buttons to the 8px small-radius rectangle convention.
- fix(webapp): desktop hover preview viewport clamping and one-click settings tab routing (ZING-25, ZING-27) -- PreviewCard declares explicit `presentation-mode` (`desktop-popover` vs `mobile-panel`) and shares `resolveDesktopHoverPosition` so the hover preview scrolls internally inside viewport bounds at every width (`<=960px` included); centralises settings tab/route mapping in `src/settingsTabs.js` so clicking API Keys lands in one click from any tab.
- fix(webapi): stop undecryptable secrets from wiping config fallbacks (ZING-26) -- prevents failed secret decryption from clobbering fallback passwords and isolates `app_config` encryption keys across backend test runs.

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
