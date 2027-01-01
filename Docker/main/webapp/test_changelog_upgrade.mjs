// ZING-33: the version-upgrade changelog contract -- the pure upgrade
// detection (old -> new pops, same version silent, first-use records
// silently, broken / disabled storage degrades silently, manual open ignores
// the read state), the structured digest staying aligned with package.json /
// version.json / CHANGELOG.md, the dialog + settings-button SFC wiring, and
// the zh/en key coverage. House style: pure-logic modules under test directly,
// SFCs pinned as source-text contracts the CDP run measures in a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createPinia, setActivePinia } from "pinia";
import {
  VERSION_STORAGE_KEY,
  fetchVersionInfo,
  normalizeVersionInfo,
  readSeenVersion,
  shouldAutoOpen,
  versionKeyOf,
  writeSeenVersion,
} from "./src/utils/appVersion.js";
import { CHANGELOG_GROUP_KEYS, CHANGELOG_RELEASES } from "./src/utils/changelogData.js";
import { useChangelogDialogStore } from "./src/stores/changelogDialogStore.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    dump: () => Object.fromEntries(map),
  };
}

// --- pure upgrade-detection logic ------------------------------------------

test("the version identity combines version AND build; either change is an upgrade", () => {
  assert.deepEqual(
    normalizeVersionInfo({ version: " 1.3.0-beta ", build: 20261220, published_at: "2026-12-20T07:39:44Z" }),
    { version: "1.3.0-beta", build: "20261220", publishedAt: "2026-12-20T07:39:44Z" },
  );
  assert.equal(versionKeyOf({ version: "1.3.0-beta", build: "20261220" }), "1.3.0-beta#20261220");

  // same version, new build -> pops once
  assert.equal(shouldAutoOpen("1.3.0-beta#20261219", "1.3.0-beta#20261220"), true);
  // version bump -> pops once
  assert.equal(shouldAutoOpen("1.2.6#20261219", "1.3.0-beta#20261220"), true);
  // identical identity -> silent
  assert.equal(shouldAutoOpen("1.3.0-beta#20261220", "1.3.0-beta#20261220"), false);
  // nothing recorded / nothing readable -> silent
  assert.equal(shouldAutoOpen("", "1.3.0-beta#20261220"), false);
  assert.equal(shouldAutoOpen("1.2.6#20261219", ""), false);
});

test("a first-use browser records silently; confirming the dialog is what silences the pop", () => {
  const storage = fakeStorage();
  const current = "1.3.0-beta#20261220";
  // first use: no record, so no pop -- and the check records the identity
  assert.equal(readSeenVersion(storage), "");
  assert.equal(shouldAutoOpen(readSeenVersion(storage), current), false);
  assert.equal(writeSeenVersion(storage, current), true);
  assert.equal(storage.dump()[VERSION_STORAGE_KEY], current);
  // ... and the same version refreshes silently afterwards
  assert.equal(shouldAutoOpen(readSeenVersion(storage), current), false);
  // a later upgrade pops until confirmed
  assert.equal(shouldAutoOpen(readSeenVersion(storage), "1.3.1-beta#20261221"), true);
});

test("broken or disabled storage degrades silently instead of throwing", () => {
  // disabled / private-mode storage: the getter itself throws
  const throwing = {
    getItem() { throw new Error("denied"); },
    setItem() { throw new Error("quota"); },
  };
  assert.equal(readSeenVersion(throwing), "");
  assert.equal(writeSeenVersion(throwing, "1.3.0-beta#20261220"), false);
  // null storage (no localStorage at all)
  assert.equal(readSeenVersion(null), "");
  assert.equal(writeSeenVersion(null, "x#1"), false);
  // junk record: a non-string or blank value reads as "no record"
  assert.equal(readSeenVersion(fakeStorage({ [VERSION_STORAGE_KEY]: 42 })), "");
  assert.equal(readSeenVersion(fakeStorage({ [VERSION_STORAGE_KEY]: "   " })), "");
  // an empty key is never written
  assert.equal(writeSeenVersion(fakeStorage(), "  "), false);
});

test("fetchVersionInfo reads the live stamp no-store and degrades to null", async () => {
  const calls = [];
  const ok = {
    ok: true,
    json: async () => ({ version: "1.3.0-beta", build: 20261220, published_at: "2026-12-20T07:39:44Z" }),
  };
  const info = await fetchVersionInfo(async (url, opts) => {
    calls.push([url, opts]);
    return ok;
  });
  assert.deepEqual(calls, [["/version.json", { cache: "no-store" }]]);
  assert.deepEqual(info, { version: "1.3.0-beta", build: "20261220", publishedAt: "2026-12-20T07:39:44Z" });

  // !ok, a thrown network error and a payload without a version all -> null
  assert.equal(await fetchVersionInfo(async () => ({ ok: false })), null);
  assert.equal(await fetchVersionInfo(async () => { throw new Error("offline"); }), null);
  assert.equal(await fetchVersionInfo(async () => ({ ok: true, json: async () => ({}) })), null);
});

// --- digest data integrity --------------------------------------------------

test("the digest's top release IS the running version, pinned to every manifest", () => {
  const pkg = JSON.parse(read("./package.json"));
  const vj = JSON.parse(read("./public/version.json"));
  const changelog = read("../../../CHANGELOG.md");
  const top = CHANGELOG_RELEASES[0];

  assert.equal(top.version, pkg.version);
  assert.equal(top.version, vj.version);
  const section = changelog.match(/^## \[([^\]]+)\](?:\s*-\s*(\d{4}-\d{2}-\d{2}))?/m);
  assert.equal(section[1].trim(), pkg.version);
  assert.equal(section[2], top.releasedAt);
  assert.equal(String(vj.published_at).slice(0, 10), top.releasedAt);
  assert.equal(vj.build, Number(top.releasedAt.replace(/-/g, "")));
});

test("every release carries at least one group of complete zh/en highlights, newest first", () => {
  const tuple = (v) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] || "~"] : [0, 0, 0, "~"];
  };
  const cmp = (a, b) => {
    for (let i = 0; i < 4; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
    return 0;
  };
  assert.ok(CHANGELOG_RELEASES.length >= 2, "current release plus history to browse");
  for (let i = 0; i < CHANGELOG_RELEASES.length; i += 1) {
    const rel = CHANGELOG_RELEASES[i];
    assert.match(rel.version, /^\d+\.\d+\.\d+/, `release ${i} version`);
    assert.match(rel.releasedAt, /^\d{4}-\d{2}-\d{2}$/, `release ${i} date`);
    // Mirrors ChangelogDialog's own filter: a release renders whatever groups
    // it carries, so a release needs AT LEAST ONE non-empty group -- but every
    // entry inside a non-empty group must have complete zh AND en copy.
    let nonEmptyGroups = 0;
    for (const key of CHANGELOG_GROUP_KEYS) {
      const items = rel.groups?.[key];
      if (Array.isArray(items) && items.length > 0) {
        nonEmptyGroups += 1;
        for (const item of items) {
          assert.ok(String(item?.zh || "").trim(), `release ${rel.version} ${key} zh text`);
          assert.ok(String(item?.en || "").trim(), `release ${rel.version} ${key} en text`);
        }
      }
    }
    assert.ok(nonEmptyGroups >= 1, `release ${rel.version} must carry at least one non-empty group`);
    if (i > 0) {
      assert.ok(cmp(tuple(rel.version), tuple(CHANGELOG_RELEASES[i - 1].version)) < 0,
        `release ${rel.version} must trail ${CHANGELOG_RELEASES[i - 1].version}`);
    }
  }
});

// --- the open-state store ---------------------------------------------------

test("the changelog store opens with or without info and clears the pending info on close", () => {
  setActivePinia(createPinia());
  const store = useChangelogDialogStore();
  const info = { version: "1.3.0-beta", build: "20261220", publishedAt: "2026-12-20T07:39:44Z" };

  store.openDialog(info);
  assert.equal(store.open, true);
  assert.deepEqual(store.consumePendingInfo(), info);
  assert.equal(store.consumePendingInfo(), null, "pending info is consumed exactly once");

  // manual open (settings button) carries no info: the dialog fetches it
  store.openDialog();
  assert.equal(store.open, true);
  assert.equal(store.consumePendingInfo(), null);

  store.closeDialog();
  assert.equal(store.open, false);
});

// --- SFC wiring contracts ---------------------------------------------------

test("App.vue mounts the dialog once and checks the upgrade only behind the gates", () => {
  const app = read("./src/App.vue");
  assert.match(app, /import ChangelogDialog from "\.\/components\/ChangelogDialog\.vue";/);
  assert.match(app, /import \{ useChangelogDialogStore \} from "\.\/stores\/changelogDialogStore";/);
  assert.match(app, /<changelog-dialog \/>/);
  // the check fires only once the user is on the main interface: auth ready,
  // gate closed AND wizard closed -- never over AuthGate / SetupWizard
  assert.match(app, /\(\) => \[authGateOpen\.value, showSetupWizard\.value, authReady\.value\]/);
  assert.match(app, /if \(!ready \|\| gateOpen \|\| wizardOpen\) return;/);
  // first use records silently; a differing prior identity opens the dialog
  // WITH the fetched info (the dialog then never re-fetches it)
  assert.match(app, /if \(!seenKey\) \{\s*writeSeenVersion\(storage, currentKey\);\s*return;/);
  assert.match(app, /if \(shouldAutoOpen\(seenKey, currentKey\)\) \{\s*changelogDialogStore\.openDialog\(info\);/);
  // a failed fetch skips silently instead of blocking or erroring
  assert.match(app, /const info = await fetchVersionInfo\(\);[\s\S]{0,120}if \(!info\) return;/);
});

test("the settings Runtime card grows a non-pill changelog button beside Version:", () => {
  const page = read("./src/views/settings/GeneralSettingsPage.vue");
  const row = page.slice(page.indexOf('<div class="runtime-version-line">'), page.indexOf("</v-btn>", page.indexOf("runtime-version-line")));
  // the button lives in the SAME wrapping row as the version stamp
  assert.match(row, /Version: \{\{ appVersion \|\| '-' \}\}/);
  assert.match(row, /@click="openChangelogDialog"/);
  assert.match(row, /:title="t\('settings\.runtime\.changelog'\)"/);
  assert.match(row, /size="small"[\s\S]*variant="outlined"[\s\S]*color="primary"/);
  // 8px-radius rectangle, never a pill (app.css `.v-btn` is the enforcement)
  assert.doesNotMatch(row, /pill/);
  assert.match(read("./src/styles/app.css"), /\.v-btn \{[\s\S]*?border-radius: 8px/);
  // the row wraps on narrow phones instead of overflowing
  assert.match(page, /\.runtime-version-line \{[\s\S]*?flex-wrap: wrap/);
  // the handler funnels through the shared store; the version stamp reads the
  // SAME shared source as the upgrade check
  const handler = page.slice(page.indexOf("function openChangelogDialog() {"));
  assert.match(handler.slice(0, 200), /changelogDialogStore\.openDialog\(\)/);
  assert.match(page, /import \{ embeddedVersion, fetchVersionInfo \} from "\.\.\/\.\.\/utils\/appVersion";/);
  assert.match(page, /const info = await fetchVersionInfo\(\);\s*appVersion\.value = info\?\.version \|\| embeddedVersion\(\);/);
  assert.match(page, /return \{[\s\S]*?openChangelogDialog,[\s\S]*?\};[\s\S]*?\n<\/script>/);
});

test("the dialog scrolls internally, closes on button / Esc and writes the seen identity", () => {
  const dialog = read("./src/components/ChangelogDialog.vue");
  assert.match(dialog, /<v-dialog[\s\S]*?scrollable[\s\S]*?@update:model-value="onModelUpdate"/);
  // height-capped body with its own smooth scrolling
  assert.match(dialog, /\.changelog-body \{[\s\S]*?max-height:[\s\S]*?overflow-y: auto/);
  // Esc / scrim / close button all funnel through close(), which records the
  // shown identity as seen before hiding
  const closeFn = dialog.slice(dialog.indexOf("function close() {"), dialog.indexOf("function onModelUpdate"));
  assert.match(closeFn, /writeSeenVersion\(defaultStorage\(\), versionKeyOf\(displayedInfo\.value\)\)/);
  assert.match(closeFn, /dialog\.closeDialog\(\)/);
  assert.match(dialog, /function onModelUpdate\(value\) \{\s*if \(value === false\) close\(\);/);
  // groups render from the shared key list; history is everything after the top
  assert.match(dialog, /CHANGELOG_GROUP_KEYS\.filter\(/);
  assert.match(dialog, /CHANGELOG_RELEASES\.slice\(1\)/);
  // long entries wrap instead of bursting a 390px phone
  assert.match(dialog, /\.changelog-list li \{[\s\S]*?overflow-wrap: anywhere/);
});

test("every changelog i18n key exists and is non-empty in zh AND en", () => {
  const zh = JSON.parse(read("./src/i18n/zh.json"));
  const en = JSON.parse(read("./src/i18n/en.json"));
  const sources = [read("./src/components/ChangelogDialog.vue"), read("./src/views/settings/GeneralSettingsPage.vue")].join("\n");
  const staticKeys = new Set();
  for (const m of sources.matchAll(/t\(\s*(['"])(changelog\.[a-z_.]+|settings\.runtime\.changelog)\1/g)) {
    staticKeys.add(m[2]);
  }
  // the dynamically templated group labels
  for (const key of CHANGELOG_GROUP_KEYS) staticKeys.add(`changelog.group.${key}`);
  assert.ok(staticKeys.size >= 10, `expected the full key set, saw ${staticKeys.size}`);
  for (const key of staticKeys) {
    assert.ok(String(zh[key] || "").trim(), `zh missing ${key}`);
    assert.ok(String(en[key] || "").trim(), `en missing ${key}`);
  }
});
