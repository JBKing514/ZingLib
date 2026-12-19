// ZING-10: the OPDS access card on the API Keys settings page.
//
// "It built" cannot prove the card exists, that its switch rides the config
// auto-saver, that the root URL is derived from the visitor's origin (never
// a hardcoded host), or that both locales carry every key the template
// reads. This asserts all of that straight from the sources, in the same
// style as the other contract tests.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

const vue = read("src/views/settings/ApiKeySettingsPage.vue");
const zh = JSON.parse(read("src/i18n/zh.json"));
const en = JSON.parse(read("src/i18n/en.json"));

test("the OPDS card renders for every role, its switch only for administrators", () => {
  assert.ok(vue.includes("settings.api_keys.opds.title"), "the card reads the OPDS title key");
  // The card itself is ungated; only the switch writes config (admin-gated).
  const cardStart = vue.indexOf("settings.api_keys.opds.title");
  assert.ok(cardStart >= 0, "the OPDS title anchor exists");
  const switchIdx = vue.indexOf("setOpdsEnabled", cardStart);
  assert.ok(switchIdx > cardStart, "the switch handler is wired on the page");
  const gatedBlock = vue.slice(Math.max(0, switchIdx - 400), switchIdx);
  assert.match(gatedBlock, /v-if="isAdmin"/, "the OPDS switch shows for administrators only");
});

test("the root URL is derived from the visitor's origin, never hardcoded", () => {
  assert.ok(vue.includes("opdsRootUrl"), "the page exposes the root URL computed");
  assert.match(vue, /window\.location\.origin.*\/opds/s, "the URL is origin + /opds");
  assert.ok(!/127\.0\.0\.1/.test(vue), "no hardcoded 127.0.0.1 host on the page");
  assert.ok(vue.includes("copyOpdsRoot"), "the copy action exists");
  assert.match(vue, /legacyCopy\(text\)/, "the copy rides the plain-HTTP fallback like the plaintext key");
});

test("the switch writes through the settings auto-saver", () => {
  assert.match(vue, /settingsStore\.config\.OPDS_ENABLED = Boolean\(on\)/, "the switch mutates the stored config (auto-save path)");
});

test("both locales carry every OPDS key the template reads, and no key drifts", () => {
  const used = new Set(
    [...vue.matchAll(/t\((["'])settings\.api_keys\.opds\.([^"']+)\1\)/g)].map(m => `settings.api_keys.opds.${m[2]}`),
  );
  assert.ok(used.size >= 8, `the template reads at least 8 OPDS keys (found ${used.size})`);
  const zhKeys = Object.keys(zh).filter(k => k.startsWith("settings.api_keys.opds."));
  const enKeys = Object.keys(en).filter(k => k.startsWith("settings.api_keys.opds."));
  for (const key of used) {
    assert.ok(zhKeys.includes(key), `zh.json carries ${key}`);
    assert.ok(enKeys.includes(key), `en.json carries ${key}`);
  }
  assert.deepEqual(
    zhKeys.slice().sort(),
    enKeys.slice().sort(),
    "zh.json and en.json carry the same OPDS key set",
  );
  for (const key of zhKeys) {
    assert.ok(String(zh[key]).trim().length > 0, `zh value non-empty: ${key}`);
    assert.ok(String(en[key]).trim().length > 0, `en value non-empty: ${key}`);
  }
  // The progress-sync caveat is a hard requirement of the task text.
  assert.match(String(zh["settings.api_keys.opds.note_progress"]), /进度/, "the zh note states the no-progress-sync caveat");
  assert.match(String(en["settings.api_keys.opds.note_progress"]), /progress/i, "the en note states the no-progress-sync caveat");
});