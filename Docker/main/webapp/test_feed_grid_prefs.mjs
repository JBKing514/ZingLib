// ZING-29: the browser-local gallery display preferences -- the pure module
// (`utils/feedGridPrefs.js`) that owns the record both settings entries share.
//
// The contract in one paragraph: ONE record per browser (view mode + density
// preset + column / gap + the last custom pick) persists to localStorage under
// a single key, normalized FIELD BY FIELD so a corrupt or hand-edited record
// degrades per field instead of blanking the grid; refused storage degrades to
// session-only instead of an error. The server's three FEED_GRID_* keys are
// the ONE-TIME migration source only -- an upgraded browser with no local
// record inherits its old density once (a pre-existing custom pair seeds the
// custom memory), and the interaction helpers keep ZING-28's panel semantics
// (named presets collapse the custom area and remember the effective pair,
// custom restores it, explicit picks flip the preset and keep the area open).
// Everything here is storage-injectable: the suite drives empty, corrupt and
// throwing storages without a DOM, and two independent storages model two
// browsers.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applyFeedGridExplicitToPrefs,
  applyFeedGridPresetToPrefs,
  defaultFeedGridPrefs,
  FEED_GRID_PREFS_STORAGE_KEY,
  FEED_VIEW_MODES,
  migrateFeedGridPrefsFromServerConfig,
  normalizeFeedGridCustomMemory,
  normalizeFeedGridPrefs,
  normalizeFeedGridViewMode,
  readFeedGridPrefs,
  writeFeedGridPrefs,
} from "./src/utils/feedGridPrefs.js";

/**
 * A fake localStorage. `raw` is the stored string (or null); `opts.throwGet` /
 * `opts.throwSet` model a context that refuses access; `opts.noSetItem` drops
 * the method entirely. `_writes` collects every setItem for assertions.
 */
function fakeStorage(raw = null, opts = {}) {
  const writes = [];
  return {
    _writes: writes,
    _raw: raw,
    getItem(key) {
      if (opts.throwGet) throw new Error("storage refused");
      if (key !== FEED_GRID_PREFS_STORAGE_KEY) return null;
      return raw;
    },
    setItem(key, value) {
      if (opts.throwSet) throw new Error("storage refused");
      if (opts.noSetItem) return;
      writes.push({ key, value });
      raw = value;
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Defaults and view-mode normalization
// ---------------------------------------------------------------------------

test("the default record is the pre-ZING-29 behaviour: wide view, all-auto density, no memory", () => {
  assert.deepEqual(defaultFeedGridPrefs(), {
    viewMode: "wide",
    preset: "auto",
    columns: "auto",
    gap: "auto",
    customMemory: null,
  });
});

test("view-mode normalization: known values pass, anything else falls back to wide", () => {
  for (const mode of FEED_VIEW_MODES) {
    assert.equal(normalizeFeedGridViewMode(mode), mode);
    assert.equal(normalizeFeedGridViewMode(` ${mode.toUpperCase()} `), mode, "trimmed + case-insensitive");
  }
  assert.equal(normalizeFeedGridViewMode(undefined), "wide", "missing -> the pre-ZING-29 store default");
  assert.equal(normalizeFeedGridViewMode(""), "wide");
  assert.equal(normalizeFeedGridViewMode("grid"), "wide", "unknown value -> wide");
  assert.equal(normalizeFeedGridViewMode(42), "wide");
  assert.equal(normalizeFeedGridViewMode(null), "wide");
});

// ---------------------------------------------------------------------------
// 2. Per-field normalization of a stored record
// ---------------------------------------------------------------------------

test("record normalization falls back FIELD BY FIELD: one bad field never blanks the rest", () => {
  // A fully valid record passes through untouched (except normalization).
  const good = { viewMode: "compact", preset: "roomy", columns: "3", gap: "tight", customMemory: { columns: "5", gap: "roomy" } };
  assert.deepEqual(normalizeFeedGridPrefs(good), good);
  // Every field independently degrades to its own default.
  assert.deepEqual(normalizeFeedGridPrefs({
    viewMode: "hundred",          // unknown view mode -> wide
    preset: "huge",               // unknown preset -> auto
    columns: "9",                 // out of range -> clamped to 5
    gap: "20",                    // pixel figure snaps to the nearest tier (16 = roomy)
    customMemory: "nope",         // garbage memory -> null
  }), {
    viewMode: "wide",
    preset: "auto",
    columns: "5",
    gap: "roomy",
    customMemory: null,
  });
  // A missing / null / non-object record is all defaults.
  assert.deepEqual(normalizeFeedGridPrefs(undefined), defaultFeedGridPrefs());
  assert.deepEqual(normalizeFeedGridPrefs(null), defaultFeedGridPrefs());
  assert.deepEqual(normalizeFeedGridPrefs("corrupt"), defaultFeedGridPrefs());
  // Column clamping and gap snapping match the density resolver's rules.
  assert.equal(normalizeFeedGridPrefs({ columns: "0" }).columns, "1");
  assert.equal(normalizeFeedGridPrefs({ columns: "auto" }).columns, "auto");
  assert.equal(normalizeFeedGridPrefs({ gap: "abc" }).gap, "auto");
});

test("custom-memory normalization: a pair keeps its normalized values, garbage collapses to null", () => {
  assert.deepEqual(normalizeFeedGridCustomMemory({ columns: "2", gap: "tight" }), { columns: "2", gap: "tight" });
  // An auto/auto pair survives (the panel's restore is a no-op on it, exactly
  // like the in-page memory ZING-28 carried).
  assert.deepEqual(normalizeFeedGridCustomMemory({ columns: "auto", gap: "auto" }), { columns: "auto", gap: "auto" });
  // Out-of-range / pixel figures normalize through the resolver's rules.
  assert.deepEqual(normalizeFeedGridCustomMemory({ columns: "7", gap: "3px" }), { columns: "5", gap: "tight" });
  assert.equal(normalizeFeedGridCustomMemory(null), null);
  assert.equal(normalizeFeedGridCustomMemory(undefined), null);
  assert.equal(normalizeFeedGridCustomMemory("pair"), null);
  assert.deepEqual(normalizeFeedGridCustomMemory({}), { columns: "auto", gap: "auto" });
});

// ---------------------------------------------------------------------------
// 3. Storage read / write: corrupt, empty, throwing
// ---------------------------------------------------------------------------

test("read: no record, empty string or corrupt JSON all answer null (arming the migration + defaults)", () => {
  assert.equal(readFeedGridPrefs(fakeStorage(null)), null, "nothing stored");
  assert.equal(readFeedGridPrefs(fakeStorage("")), null, "empty string");
  assert.equal(readFeedGridPrefs(fakeStorage("{not json")), null, "corrupt JSON");
  assert.equal(readFeedGridPrefs(fakeStorage("[1,2,3]")), null, "an array is not a record");
  assert.equal(readFeedGridPrefs(fakeStorage(null, { throwGet: true })), null, "refused storage");
  assert.equal(readFeedGridPrefs(fakeStorage(null, { noSetItem: true })), null);
  // A recordless storage object (no getItem) is the same as nothing stored.
  assert.equal(readFeedGridPrefs({}), null);
  assert.equal(readFeedGridPrefs(undefined), null, "undefined falls back to the browser storage (none in Node)");
});

test("write: the record round-trips normalized; a refused write returns false without throwing", () => {
  const storage = fakeStorage(null);
  assert.equal(writeFeedGridPrefs({ viewMode: "list", preset: "custom", columns: "2", gap: "tight", customMemory: { columns: "2", gap: "tight" } }, storage), true);
  assert.equal(storage._writes.length, 1, "exactly one write under the shared key");
  assert.equal(storage._writes[0].key, FEED_GRID_PREFS_STORAGE_KEY);
  const readBack = readFeedGridPrefs(storage);
  assert.deepEqual(readBack, {
    viewMode: "list",
    preset: "custom",
    columns: "2",
    gap: "tight",
    customMemory: { columns: "2", gap: "tight" },
  });
  // The write normalizes on the way out: a garbage field cannot poison the
  // record that a later read (or another tab) picks up.
  const dirty = fakeStorage(null);
  writeFeedGridPrefs({ viewMode: "hundred", preset: "huge", columns: "99", gap: "junk" }, dirty);
  assert.deepEqual(readFeedGridPrefs(dirty), {
    viewMode: "wide",
    preset: "auto",
    columns: "5",
    gap: "auto",
    customMemory: null,
  });
  // A refused write degrades to session-only: false, no throw.
  assert.equal(writeFeedGridPrefs(defaultFeedGridPrefs(), fakeStorage(null, { throwSet: true })), false);
  assert.equal(writeFeedGridPrefs(defaultFeedGridPrefs(), {}), false, "a storage without setItem");
  assert.equal(writeFeedGridPrefs(defaultFeedGridPrefs(), undefined), false, "no browser storage in Node");
});

test("a corrupt stored record reads as null, so the one-time migration can still seed it", () => {
  // Corrupt text is NOT a valid record: read answers null (the migration
  // trigger stays armed) instead of half-normalizing garbage.
  const corrupt = fakeStorage("{oops");
  assert.equal(readFeedGridPrefs(corrupt), null);
  // ... and the next write replaces it wholesale.
  writeFeedGridPrefs({ viewMode: "compact", preset: "standard" }, corrupt);
  assert.deepEqual(readFeedGridPrefs(corrupt), {
    viewMode: "compact",
    preset: "standard",
    columns: "auto",
    gap: "auto",
    customMemory: null,
  });
});

// ---------------------------------------------------------------------------
// 4. The one-time migration from the old server config
// ---------------------------------------------------------------------------

test("migration: an old custom pair carries over AND seeds the custom memory", () => {
  const migrated = migrateFeedGridPrefsFromServerConfig({
    FEED_GRID_DENSITY: "custom",
    FEED_GRID_COLUMNS: "2",
    FEED_GRID_GAP: "tight",
  });
  assert.deepEqual(migrated, {
    preset: "custom",
    columns: "2",
    gap: "tight",
    customMemory: { columns: "2", gap: "tight" },
  });
  // A named preset with auto/auto keys carries the preset, no memory.
  assert.deepEqual(migrateFeedGridPrefsFromServerConfig({
    FEED_GRID_DENSITY: "compact",
    FEED_GRID_COLUMNS: "auto",
    FEED_GRID_GAP: "auto",
  }), {
    preset: "compact",
    columns: "auto",
    gap: "auto",
    customMemory: null,
  });
  // An explicit pair under ANY preset seeds the memory (the panel's custom
  // restore finds it -- the ZING-28 review blocker 1 case).
  assert.deepEqual(migrateFeedGridPrefsFromServerConfig({
    FEED_GRID_DENSITY: "roomy",
    FEED_GRID_COLUMNS: "3",
    FEED_GRID_GAP: "compact",
  }), {
    preset: "roomy",
    columns: "3",
    gap: "compact",
    customMemory: { columns: "3", gap: "compact" },
  });
});

test("migration: garbage, missing keys and an empty config all fall back to the defaults", () => {
  const base = { preset: "auto", columns: "auto", gap: "auto", customMemory: null };
  assert.deepEqual(migrateFeedGridPrefsFromServerConfig({}), base, "empty config");
  assert.deepEqual(migrateFeedGridPrefsFromServerConfig(undefined), base, "no config at all");
  assert.deepEqual(migrateFeedGridPrefsFromServerConfig(null), base);
  assert.deepEqual(migrateFeedGridPrefsFromServerConfig({
    FEED_GRID_DENSITY: "  STANDARD ",  // trimmed + case-insensitive
    FEED_GRID_COLUMNS: "huh",          // garbage -> auto
    FEED_GRID_GAP: "999px",            // pixel figure snaps to the nearest tier
  }), {
    preset: "standard",
    columns: "auto",
    gap: "roomy",
    // The explicit gap makes the old pair a custom pick: it seeds the memory.
    customMemory: { columns: "auto", gap: "roomy" },
  });
  // Out-of-range columns clamp exactly like the resolver's.
  assert.equal(migrateFeedGridPrefsFromServerConfig({ FEED_GRID_COLUMNS: "42" }).columns, "5");
});

// ---------------------------------------------------------------------------
// 5. The interaction helpers (ZING-28's panel semantics on the record)
// ---------------------------------------------------------------------------

test("preset selection: custom expands and restores; a named preset remembers and collapses", () => {
  // custom expands the fine-tune area; with no memory yet it stays auto/auto.
  let current = { preset: "auto", columns: "auto", gap: "auto", customMemory: null };
  let r = applyFeedGridPresetToPrefs(current, "custom");
  assert.equal(r.customOpen, true, "custom expands the fine-tune area");
  assert.equal(r.prefs.columns, "auto");
  assert.equal(r.prefs.gap, "auto");
  assert.equal(r.prefs.preset, "custom");
  current = r.prefs;

  // explicit picks are applied (the store commits them through the same helpers).
  r = applyFeedGridExplicitToPrefs(current, { columns: "3" });
  assert.equal(r.customOpen, true, "an explicit pick keeps the area open");
  assert.equal(r.prefs.preset, "custom");
  assert.equal(r.prefs.columns, "3");
  current = r.prefs;
  r = applyFeedGridExplicitToPrefs(current, { gap: "compact" });
  assert.equal(r.prefs.gap, "compact");
  assert.equal(r.prefs.customMemory.columns, "3", "every pick is remembered");
  assert.equal(r.prefs.customMemory.gap, "compact");
  current = r.prefs;

  // a named preset paints its own geometry and collapses the area; the
  // effective custom pair is remembered on the way out.
  r = applyFeedGridPresetToPrefs(current, "roomy");
  assert.equal(r.customOpen, false, "a preset collapses the custom area");
  assert.equal(r.prefs.preset, "roomy");
  assert.equal(r.prefs.columns, "auto", "the preset resets the explicit keys");
  assert.equal(r.prefs.gap, "auto");
  assert.deepEqual(r.prefs.customMemory, { columns: "3", gap: "compact" }, "the effective pair is remembered");
  current = r.prefs;

  // switching back to custom restores the remembered pick.
  r = applyFeedGridPresetToPrefs(current, "custom");
  assert.equal(r.customOpen, true);
  assert.equal(r.prefs.columns, "3", "custom restores the last columns");
  assert.equal(r.prefs.gap, "compact", "custom restores the last gap");
  assert.equal(r.prefs.preset, "custom");
});

test("preset selection: an auto/auto state never clobbers the memory; both-back-to-auto collapses", () => {
  // A named preset picked from an auto/auto state keeps an existing memory.
  let current = { preset: "roomy", columns: "auto", gap: "auto", customMemory: { columns: "3", gap: "compact" } };
  let r = applyFeedGridPresetToPrefs(current, "compact");
  assert.deepEqual(r.prefs.customMemory, { columns: "3", gap: "compact" }, "auto/auto leaves keep the memory");
  current = r.prefs;
  r = applyFeedGridPresetToPrefs(current, "custom");
  assert.equal(r.prefs.columns, "3", "the untouched memory still restores");

  // Review blocker 2: one value back to auto keeps custom (and the area
  // open); BOTH back to auto puts the preset back to auto AND collapses it --
  // the open state follows the linked preset, highlight and area never
  // disagree.
  current = { preset: "custom", columns: "3", gap: "compact", customMemory: { columns: "3", gap: "compact" } };
  r = applyFeedGridExplicitToPrefs(current, { columns: "auto" });
  assert.equal(r.prefs.preset, "custom", "one explicit value left = still custom");
  assert.equal(r.customOpen, true, "the area stays open while an explicit value remains");
  current = r.prefs;
  r = applyFeedGridExplicitToPrefs(current, { gap: "auto" });
  assert.equal(r.prefs.preset, "auto", "both back to auto returns the preset");
  assert.equal(r.customOpen, false, "both back to auto collapses the custom area");
});

test("preset selection: a PRE-EXISTING migrated custom pair survives a named-preset round trip", () => {
  // The migration seeded the memory from the old server config; the first
  // named-preset click must remember the server-loaded pair (no session pick
  // yet) and a later custom click restores it.
  const migrated = migrateFeedGridPrefsFromServerConfig({
    FEED_GRID_DENSITY: "custom",
    FEED_GRID_COLUMNS: "2",
    FEED_GRID_GAP: "tight",
  });
  let current = { viewMode: "wide", ...migrated };
  let r = applyFeedGridPresetToPrefs(current, "roomy");
  assert.equal(r.customOpen, false);
  assert.deepEqual(r.prefs.customMemory, { columns: "2", gap: "tight" }, "the pre-existing pair is remembered");
  current = r.prefs;
  r = applyFeedGridPresetToPrefs(current, "custom");
  assert.equal(r.prefs.columns, "2", "pre-existing custom columns restored");
  assert.equal(r.prefs.gap, "tight", "pre-existing custom gap restored");
});

// ---------------------------------------------------------------------------
// 6. Persistence round trip and cross-browser independence
// ---------------------------------------------------------------------------

test("the record survives a store round trip: pick -> persist -> read back identical", () => {
  const storage = fakeStorage(null);
  // Simulate the browser lifecycle: session 1 picks values, session 2 reads.
  let current = defaultFeedGridPrefs();
  let r = applyFeedGridPresetToPrefs(current, "custom");
  current = r.prefs;
  r = applyFeedGridExplicitToPrefs(current, { columns: "5", gap: "tight" });
  current = r.prefs;
  r = applyFeedGridPresetToPrefs(current, "compact"); // leave custom: memory kept
  current = r.prefs;
  assert.equal(writeFeedGridPrefs(current, storage), true);
  // A reload reads exactly what was written -- view mode, preset, keys and
  // the custom memory all come back.
  const reloaded = readFeedGridPrefs(storage);
  assert.deepEqual(reloaded, current);
  // And the memory restores through a custom click after the reload.
  const restored = applyFeedGridPresetToPrefs(reloaded, "custom");
  assert.equal(restored.prefs.columns, "5", "the last custom columns survive the reload");
  assert.equal(restored.prefs.gap, "tight");
  assert.equal(restored.customOpen, true);
});

test("two browsers (two storages) stay independent: neither read nor migration touches the other", () => {
  const browserA = fakeStorage(null);
  const browserB = fakeStorage(null);
  // Browser A picks compact; browser B keeps the defaults.
  const a = applyFeedGridPresetToPrefs(defaultFeedGridPrefs(), "compact").prefs;
  writeFeedGridPrefs(a, browserA);
  assert.equal(readFeedGridPrefs(browserA).preset, "compact");
  assert.equal(readFeedGridPrefs(browserB), null, "B has no record of its own");
  // A's migration seed never leaks into B: B migrates from ITS server config.
  const bMigrated = { viewMode: "wide", ...migrateFeedGridPrefsFromServerConfig({ FEED_GRID_DENSITY: "roomy" }) };
  writeFeedGridPrefs(bMigrated, browserB);
  assert.equal(readFeedGridPrefs(browserB).preset, "roomy");
  assert.equal(readFeedGridPrefs(browserA).preset, "compact", "A is untouched by B's migration");
  // A local record wins over a later server value: re-migrating A's config
  // (e.g. the server moved to standard) cannot overwrite A's own pick --
  // the record is only seeded when read answers null.
  assert.ok(readFeedGridPrefs(browserA) !== null, "the adoption gate stays closed once a record exists");
});

test("an unavailable storage degrades safely: reads answer null, writes answer false", () => {
  // The Node realm has no window.localStorage: both helpers must answer
  // without throwing (the store keeps the in-memory choice either way).
  assert.equal(readFeedGridPrefs(undefined), null);
  assert.equal(writeFeedGridPrefs(defaultFeedGridPrefs(), undefined), false);
  const refused = fakeStorage(null, { throwGet: true, throwSet: true });
  assert.equal(readFeedGridPrefs(refused), null);
  assert.equal(writeFeedGridPrefs(defaultFeedGridPrefs(), refused), false);
});