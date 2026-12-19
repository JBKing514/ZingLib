// ZING-25: the settings tab <-> route segment contract.
//
// The bug: clicking "API Keys" from any settings tab except general needed
// TWO clicks. The tab bar's values (`SettingsPage.vue`) and the router's
// sub-routes (`router/index.js`) were mirrored by TWO hand-written objects in
// `App.vue`, and the `api_keys` / `api-keys` pair was missing from both. The
// route watcher fell the unknown segment back to `general`, and the tab
// watcher then pushed the click straight back -- the second click worked only
// because the mirror already held `general` by then.
//
// The fix keeps ONE ordered definition (`src/settingsTabs.js`, in the tab
// bar's display order) as the single source, with both direction maps derived
// from it. These tests pin the definition against the three surfaces that must
// agree with it -- the page's tabs, the router's sub-routes and App.vue's
// wiring -- plus the two properties the bug broke: every tab mirrors back from
// its OWN segment (no `general` fallback), and the tab watcher's target is
// exactly the path it landed on (no push, no extra history entry).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  SETTINGS_TABS,
  pathSettingsMap,
  settingsPathMap,
} from "./src/settingsTabs.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

/** Slice a brace-balanced block that starts at the first `marker`. */
function sliceBalanced(source, marker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `marker not found: ${marker}`);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced: ${marker}`);
}

test("the single definition is duplicate-free and both derived maps are exact mutual inverses", () => {
  const tabs = SETTINGS_TABS.map((entry) => entry.tab);
  const segments = SETTINGS_TABS.map((entry) => entry.segment);
  assert.equal(new Set(tabs).size, tabs.length, "two tabs share a value");
  assert.equal(new Set(segments).size, segments.length, "two tabs share a segment");

  // The derived maps carry exactly the definition's pairs, in order...
  assert.deepEqual(Object.keys(settingsPathMap), tabs);
  assert.deepEqual(Object.keys(pathSettingsMap), segments);
  for (const { tab, segment } of SETTINGS_TABS) {
    assert.equal(settingsPathMap[tab], segment);
    assert.equal(pathSettingsMap[segment], tab);
  }

  // ...and they are mutual inverses in both directions, so neither map can
  // drift away from the definition (the pre-fix hand-written pair had already
  // drifted once: `api_keys` / `api-keys` was missing from both).
  for (const { tab, segment } of SETTINGS_TABS) {
    assert.equal(pathSettingsMap[settingsPathMap[tab]], tab);
    assert.equal(settingsPathMap[pathSettingsMap[segment]], segment);
  }

  // The definition holds exactly the seven tabs the page renders -- and the
  // stale `developer` entry (no tab, no route, no label anywhere) is gone.
  assert.deepEqual(tabs, [
    "general",
    "local_lib",
    "reader",
    "data_clean",
    "search",
    "api_keys",
    "other",
  ]);
  assert.ok(!("developer" in settingsPathMap), "the dead developer tab survived the forward map");
  assert.ok(!("developer" in pathSettingsMap), "the dead developer tab survived the reverse map");
});

test("the page's tabs and the router's sub-routes agree with the definition, one to one", () => {
  const page = read("./src/views/SettingsPage.vue");
  const routerSrc = read("./src/router/index.js");

  // Every tab the page renders, in display order: its value and its route name.
  const pageTabs = [...page.matchAll(/<v-tab\s+value="(\w+)"\s+:to="\{\s*name:\s*'([\w-]+)'\s*\}"/g)]
    .map((m) => ({ tab: m[1], routeName: m[2] }));
  assert.equal(pageTabs.length, SETTINGS_TABS.length, "the tab bar and the definition disagree on size");
  assert.deepEqual(
    pageTabs.map((t) => t.tab),
    SETTINGS_TABS.map((e) => e.tab),
    "the definition's order IS the tab bar's display order -- a new tab starts there",
  );
  for (const { tab, routeName } of pageTabs) {
    const entry = SETTINGS_TABS.find((e) => e.tab === tab);
    assert.ok(entry, `tab ${tab} is rendered but not defined`);
    assert.equal(routeName, `settings-${entry.segment}`,
      `tab ${tab} points at ${routeName}, expected settings-${entry.segment}`);
  }

  // The router registers exactly the definition's segments under /settings,
  // each named settings-<segment>. (The bare "" child redirects and the
  // non-settings routes carry different shapes, so they cannot match.)
  const settingsBlock = routerSrc.slice(routerSrc.indexOf('path: "settings"'));
  const routeEntries = [...settingsBlock.matchAll(/\{\s*path:\s*"([\w-]+)",\s*name:\s*"settings-([\w-]+)"/g)]
    .map((m) => ({ segment: m[1], suffix: m[2] }));
  assert.deepEqual(
    routeEntries.map((r) => r.segment).sort(),
    SETTINGS_TABS.map((e) => e.segment).sort(),
    "the router's sub-routes and the definition disagree",
  );
  for (const r of routeEntries) {
    assert.equal(r.suffix, r.segment, `route path ${r.segment} is named settings-${r.suffix}`);
  }
  // The bare /settings entry still redirects to the general page.
  assert.match(settingsBlock, /\{\s*path:\s*"",\s*redirect:\s*\{\s*name:\s*"settings-general"\s*\}\s*\}/);
});

test("switching from any settings tab lands in ONE click: the segment mirrors back and the target never needs a push", () => {
  for (const { tab, segment } of SETTINGS_TABS) {
    // The tab link navigates to /settings/<segment>...
    const routePath = `/settings/${segment}`;
    // ...and App.vue's route watcher mirrors the segment back into settingsTab.
    // A missing entry used to fall back to `general` -- exactly the ZING-25
    // bug: from any other tab the changed mirror re-pushed general, and the
    // click landed one history entry further on than it should.
    const mirrored = pathSettingsMap[routePath.split("/")[2] || "general"];
    assert.equal(mirrored, tab,
      `${segment} must mirror back to ${tab}; falling back to general is the bug`);
    // ...and the settingsTab watcher derives its target from the mirror: it is
    // exactly the path we landed on, so the `route.path !== target` guard
    // skips the push and the history keeps one entry per click.
    const target = `/settings/${settingsPathMap[mirrored] || "general"}`;
    assert.equal(target, routePath, `tab ${tab} must resolve back to ${routePath}`);
  }
});

test("App.vue drives both directions from the shared module and keeps its guards", () => {
  const app = read("./src/App.vue");

  // Both maps come from the module -- one definition, no hand-written copy...
  assert.match(app, /import \{[^}]*\bsettingsPathMap\b[^}]*\} from "\.\/settingsTabs";/);
  assert.match(app, /import \{[^}]*\bpathSettingsMap\b[^}]*\} from "\.\/settingsTabs";/);
  assert.doesNotMatch(app, /const settingsPathMap = \{/);
  assert.doesNotMatch(app, /const pathSettingsMap = \{/);
  assert.doesNotMatch(app, /\bdeveloper\b/, "the stale developer entry is gone");

  // The route watcher: login/reader stay skipped, the sidebar tab still syncs,
  // and the mirror is written ONLY for a segment the tabs know -- an unknown
  // segment no longer drags settingsTab (and the click that caused it) back.
  assert.match(app, /if \(String\(pathname \|\| ""\)\.startsWith\("\/login"\)\) return;/);
  assert.match(app, /if \(String\(pathname \|\| ""\)\.startsWith\("\/reader"\)\) return;/);
  assert.match(app, /if \(layoutStore\.tab !== nextTab\) layoutStore\.tab = nextTab;/);
  const routeWatcher = sliceBalanced(app, "() => route.path,");
  assert.match(routeWatcher, /const knownTab = pathSettingsMap\[seg\];/);
  assert.match(routeWatcher, /if \(knownTab\) settingsTab\.value = knownTab;/);
  assert.doesNotMatch(routeWatcher, /settingsTab\.value = pathSettingsMap\[seg\] \|\| "general";/,
    "the unconditional general fallback is the bug's first half");

  // The tab watcher: the sidebar guard and the no-push-when-same-path rule stay
  // -- together they are what keeps a single click free of extra history.
  const tabWatcher = sliceBalanced(app, "watch(settingsTab, (next) => {");
  assert.match(tabWatcher, /if \(layoutStore\.tab !== "settings"\) return;/);
  assert.match(tabWatcher, /const seg = settingsPathMap\[next\] \|\| "general";/);
  assert.match(tabWatcher, /if \(route\.path !== target\) router\.push\(target\)\.catch\(\(\) => null\);/);
});

test("the default tab, the sidebar's settings entry and the recovery gate stay put", () => {
  const store = read("./src/stores/settingsStore.js");
  assert.match(store, /const settingsTab = ref\("general"\);/, "the mirror starts on general");

  const layout = read("./src/stores/layoutStore.js");
  assert.match(layout, /settings:\s*"\/settings\/general"/, "the sidebar's settings entry lands on general");

  const page = read("./src/views/SettingsPage.vue");
  assert.match(page, /if \(isRecovery && route\.name !== "settings-general"\) \{\s*router\.replace\(\{ name: "settings-general" \}\);/,
    "recovery mode still forces the general page");
});

test("every tab's label exists in both locales", () => {
  const en = JSON.parse(read("./src/i18n/en.json"));
  const zh = JSON.parse(read("./src/i18n/zh.json"));
  for (const { tab } of SETTINGS_TABS) {
    assert.ok(en[`settings.tab.${tab}`], `en.json is missing settings.tab.${tab}`);
    assert.ok(zh[`settings.tab.${tab}`], `zh.json is missing settings.tab.${tab}`);
  }
});