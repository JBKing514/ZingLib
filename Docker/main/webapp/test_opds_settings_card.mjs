// ZING-10: the OPDS access card on the API Keys settings page.
//
// "It built" cannot prove the card exists, that its switch rides the config
// auto-saver, that the root URL is derived from the visitor's origin (never
// a hardcoded host), or that both locales carry every key the template
// reads. This asserts all of that straight from the sources, in the same
// style as the other contract tests.
//
// ZING-37: the card's copy is trimmed to the service description, the
// address + copy button, the enable switch and ONE auxiliary line -- the
// third-party client names, the tutorial list and the HTTP status-code
// details are gone; the tests pin the new copy and the absence of the old.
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
  // The address + copy button structure stays on the card.
  assert.match(vue, /class="opds-root-url"/, "the root URL renders as code");
  assert.match(vue, /@click="copyOpdsRoot"/, "the copy button keeps its handler");
});

test("the switch writes through the settings auto-saver", () => {
  assert.match(vue, /settingsStore\.config\.OPDS_ENABLED = Boolean\(on\)/, "the switch mutates the stored config (auto-save path)");
});

test("ZING-37: the card keeps the trimmed structure -- no tutorial list, no switch hint", () => {
  // The guide list, the standalone progress note and the switch's 404 hint
  // are gone from the template; the auxiliary note is ONE line.
  assert.doesNotMatch(vue, /opds-guide-list/, "the guide list markup is removed");
  assert.doesNotMatch(vue, /opds\.guide_key/, "the credential-guide line is removed");
  assert.doesNotMatch(vue, /opds\.note_progress/, "the standalone progress note is removed");
  assert.doesNotMatch(vue, /opds\.switch_hint/, "the switch's HTTP-status hint is removed");
  assert.doesNotMatch(vue, /\.opds-guide-list/, "the dead guide-list style is removed");
  assert.match(vue, /t\('settings\.api_keys\.opds\.note'\)/, "the single auxiliary note renders");
});

test("both locales carry the new copy verbatim and nothing else OPDS", () => {
  // The service description and the auxiliary note, task-text verbatim.
  assert.equal(zh["settings.api_keys.opds.hint"], "通过 OPDS 1.2 + PSE 协议访问本地库，支持目录浏览、搜索及逐页阅读。");
  assert.equal(en["settings.api_keys.opds.hint"], "Access the local library via OPDS 1.2 + PSE, supporting catalog browsing, search, and page-by-page reading.");
  assert.equal(zh["settings.api_keys.opds.note"], "支持账号密码或具有 opds / read 权限的 API Key 认证，使用 Key 时将其填入密码栏。阅读进度不与 ZingLib 同步。");
  assert.equal(en["settings.api_keys.opds.note"], "Supports account credentials or an API Key with opds / read scope; when using a Key, enter it in the password field. Reading progress is not synced with ZingLib.");
  // The progress-sync caveat is a hard requirement of the task text.
  assert.match(String(zh["settings.api_keys.opds.note"]), /进度/, "the zh note states the no-progress-sync caveat");
  assert.match(String(en["settings.api_keys.opds.note"]), /progress/i, "the en note states the no-progress-sync caveat");
  // No third-party client names, no tutorial steps, no HTTP status-code
  // details survive anywhere in the OPDS copy (both locales).
  const zhKeys = Object.keys(zh).filter(k => k.startsWith("settings.api_keys.opds."));
  const enKeys = Object.keys(en).filter(k => k.startsWith("settings.api_keys.opds."));
  for (const key of zhKeys) {
    assert.doesNotMatch(String(zh[key]), /Tachiyomi|Mihon|Panels|KyBook|Moon\+/, `no client names in zh ${key}`);
    assert.doesNotMatch(String(zh[key]), /404/, `no HTTP status details in zh ${key}`);
  }
  for (const key of enKeys) {
    assert.doesNotMatch(String(en[key]), /Tachiyomi|Mihon|Panels|KyBook|Moon\+/, `no client names in en ${key}`);
    assert.doesNotMatch(String(en[key]), /404/, `no HTTP status details in en ${key}`);
  }
  // The old keys are cleaned from BOTH locales.
  for (const dead of ["switch_hint", "guide_key", "guide_tachiyomi", "guide_mihon", "guide_panels", "note_progress"]) {
    assert.equal(zh[`settings.api_keys.opds.${dead}`], undefined, `zh drops ${dead}`);
    assert.equal(en[`settings.api_keys.opds.${dead}`], undefined, `en drops ${dead}`);
  }
});

test("both locales carry every OPDS key the template reads, and no key drifts", () => {
  const used = new Set(
    [...vue.matchAll(/t\((["'])settings\.api_keys\.opds\.([^"']+)\1\)/g)].map(m => `settings.api_keys.opds.${m[2]}`),
  );
  // ZING-37: the trimmed card reads EXACTLY the seven kept keys -- title,
  // the service description, the copy button, the switch and the auxiliary
  // note in the template, plus the copy-result toasts in the script.
  assert.deepEqual(
    [...used].sort(),
    [
      "settings.api_keys.opds.copied",
      "settings.api_keys.opds.copy",
      "settings.api_keys.opds.copy_failed",
      "settings.api_keys.opds.hint",
      "settings.api_keys.opds.note",
      "settings.api_keys.opds.switch",
      "settings.api_keys.opds.title",
    ],
    "the OPDS card reads exactly the seven kept keys",
  );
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
});