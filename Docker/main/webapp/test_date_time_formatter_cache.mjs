// ZING-14: the date/time formatters must not construct an
// `Intl.DateTimeFormat` per call. The 500-card feed used to construct
// ~120k of them (34.4s of CPU on the ZING-12 baseline device); the cached
// implementation constructs one per (kind, locale, timezone) key plus one
// default-timezone probe per process. Everything else -- output, locale
// mapping, fallbacks, throwing on an invalid timezone -- must be
// character-for-character what the inline construction produced.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  __resetDateTimeFormatterCache,
  formatDateTime,
  formatDateMinute,
  resolveTimezone,
} from "./src/utils/helpers.js";

const RealDateTimeFormat = Intl.DateTimeFormat;

// A counting spy swapped over the global `Intl` at call time: helpers.js
// resolves `Intl` through the global scope on every construction, so no
// module reload is needed to observe construction counts.
let constructions = 0;
function SpyDateTimeFormat(locale, options) {
  constructions += 1;
  return new RealDateTimeFormat(locale, options);
}
function installSpy() {
  constructions = 0;
  const spyIntl = Object.assign({}, Intl);
  spyIntl.DateTimeFormat = SpyDateTimeFormat;
  globalThis.Intl = spyIntl;
}
function restoreIntl() {
  globalThis.Intl = Object.assign({}, Intl, { DateTimeFormat: RealDateTimeFormat });
}

const SAMPLE = "2026-12-17T08:30:45Z";

function expectedMinute(lang, tz) {
  return new RealDateTimeFormat(lang === "zh" ? "zh-CN" : "en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(SAMPLE));
}

function expectedDateTime(lang, tz) {
  return new RealDateTimeFormat(lang === "zh" ? "zh-CN" : "en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(SAMPLE));
}

test("500 formatDateMinute calls on one (lang, tz) construct the formatter once", () => {
  __resetDateTimeFormatterCache();
  installSpy();
  const expected = expectedMinute("zh", "Asia/Shanghai");
  for (let i = 0; i < 500; i += 1) {
    assert.equal(formatDateMinute(SAMPLE, "zh", "Asia/Shanghai"), expected);
  }
  assert.equal(constructions, 1, "one cache key, one construction");
  restoreIntl();
});

test("formatDateTime keeps its own cache and its own options (seconds)", () => {
  __resetDateTimeFormatterCache();
  installSpy();
  const expected = expectedDateTime("zh", "Asia/Shanghai");
  for (let i = 0; i < 100; i += 1) {
    assert.equal(formatDateTime(SAMPLE, "zh", "Asia/Shanghai"), expected);
  }
  assert.equal(constructions, 1, "dateTime is cached independently");
  // A different kind means different options: it gets its own single key.
  assert.equal(formatDateMinute(SAMPLE, "zh", "Asia/Shanghai"), expectedMinute("zh", "Asia/Shanghai"));
  assert.equal(constructions, 2, "dateMinute constructs once, never shares dateTime's formatter");
  restoreIntl();
});

test("a language or timezone change hits a new cache key, bounded", () => {
  __resetDateTimeFormatterCache();
  installSpy();
  formatDateMinute(SAMPLE, "zh", "Asia/Shanghai"); // key 1
  formatDateMinute(SAMPLE, "en", "Asia/Shanghai"); // locale change -> key 2
  formatDateMinute(SAMPLE, "zh", "America/New_York"); // tz change -> key 3
  formatDateMinute(SAMPLE, "zh", "Asia/Shanghai"); // back to key 1: cached
  formatDateMinute(SAMPLE, "en", "America/New_York"); // key 4
  formatDateMinute(SAMPLE, "en", "Asia/Shanghai"); // key 2 again
  assert.equal(constructions, 4, "four distinct keys, no rebuilds");
  restoreIntl();
});

test("the default timezone is resolved once per process", () => {
  __resetDateTimeFormatterCache();
  installSpy();
  const tz = resolveTimezone("");
  resolveTimezone("");
  resolveTimezone("");
  assert.ok(tz, "a usable default timezone is still reported");
  assert.equal(constructions, 1, "the empty-timezone probe is not repeated");
  // An explicit timezone never probes the default at all.
  __resetDateTimeFormatterCache();
  installSpy();
  assert.equal(resolveTimezone("UTC"), "UTC");
  assert.equal(resolveTimezone("Asia/Tokyo"), "Asia/Tokyo");
  assert.equal(constructions, 0);
  restoreIntl();
});

test("early returns and fallbacks are character-for-character the old ones", () => {
  assert.equal(formatDateTime("", "zh"), "-");
  assert.equal(formatDateTime("-", "zh"), "-");
  assert.equal(formatDateTime(null, "en"), "-");
  assert.equal(formatDateTime(undefined, "zh"), "-");
  // Unparseable input: the raw string back, no formatter involved.
  assert.equal(formatDateTime("not-a-date", "zh", "UTC"), "not-a-date");
  assert.equal(formatDateTime("not-a-date", "zh", ""), "not-a-date");
  assert.equal(formatDateMinute("", "zh"), "-");
  assert.equal(formatDateMinute("-", "en"), "-");
  const raw = "2026-12-17T08:30:45.123456garbage";
  assert.equal(formatDateMinute(raw, "zh", "UTC"), raw.slice(0, 16).replace("T", " "));
});

test("locale mapping and the seconds difference are unchanged", () => {
  const d = new Date(SAMPLE);
  const minuteZh = new RealDateTimeFormat("zh-CN", {
    timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(d);
  const minuteEn = new RealDateTimeFormat("en-US", {
    timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(d);
  const withSeconds = new RealDateTimeFormat("zh-CN", {
    timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).format(d);
  assert.equal(formatDateMinute(SAMPLE, "zh", "UTC"), minuteZh);
  assert.equal(formatDateMinute(SAMPLE, "en", "UTC"), minuteEn);
  assert.equal(formatDateMinute(SAMPLE, "fr", "UTC"), minuteEn, "non-zh maps to en-US");
  assert.equal(formatDateTime(SAMPLE, "zh", "UTC"), withSeconds);
  assert.notEqual(minuteZh, withSeconds, "the minute kind must not carry seconds");
});

test("an invalid timezone still throws and the failure is not cached", () => {
  __resetDateTimeFormatterCache();
  installSpy();
  assert.throws(() => formatDateMinute(SAMPLE, "zh", "Not/AZone"), RangeError);
  assert.throws(() => formatDateTime(SAMPLE, "zh", "Not/AZone"), RangeError);
  const before = constructions;
  assert.throws(() => formatDateMinute(SAMPLE, "zh", "Not/AZone"), RangeError);
  assert.ok(constructions > before, "a failed construction is retried, never cached");
  // The valid keys still work after the failed attempts.
  assert.equal(formatDateMinute(SAMPLE, "zh", "UTC"), expectedMinute("zh", "UTC"));
  restoreIntl();
});

test("a fixed-lang/tz feed flow stays within the 5-construction budget", () => {
  // The acceptance budget: 500 cards rendering both timestamp kinds with the
  // configured (possibly empty) timezone, plus preview/reader opens on the
  // same keys, must construct at most 5 formatters -- one default-timezone
  // probe plus one per (kind, locale, tz) key.
  __resetDateTimeFormatterCache();
  installSpy();
  for (let i = 0; i < 500; i += 1) {
    formatDateMinute(SAMPLE, "zh", "");
    formatDateTime(SAMPLE, "zh", "");
  }
  // Preview Card / reader opens reuse the same keys:
  formatDateTime(SAMPLE, "zh", "");
  formatDateMinute(SAMPLE, "zh", "");
  assert.ok(constructions <= 5, `expected <= 5 constructions, saw ${constructions}`);
  restoreIntl();
});