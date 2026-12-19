export function asBool(v) {
  return String(v).toLowerCase() === "true" || String(v) === "1";
}

export function ensureHexColor(value, fallback) {
  const s = String(value || "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s : fallback;
}

export function shiftHex(hex, delta) {
  const clean = String(hex || "").replace("#", "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
  const num = Number.parseInt(clean, 16);
  const r = Math.max(0, Math.min(255, ((num >> 16) & 255) + delta));
  const g = Math.max(0, Math.min(255, ((num >> 8) & 255) + delta));
  const b = Math.max(0, Math.min(255, (num & 255) + delta));
  return `#${[r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

// --- date/time formatting ---------------------------------------------------
//
// The feed renders one timestamp per card and the whole card text is a
// computed, so a 500-card scroll used to construct ~120k `Intl.DateTimeFormat`
// instances (ZING-12: 34.4s of CPU on a Snapdragon 835). Formatters depend
// only on (kind, locale, timezone), so they are cached per key and reused;
// the default-timezone probe behind an empty setting is resolved once per
// process. Output is character-for-character what the inline construction
// produced -- same locale mapping, same options, same fallbacks -- and a
// language/timezone change simply hits a different cache key.

let _cachedDefaultTimezone = "";
const _formatterCache = new Map();

function _localeForLang(lang) {
  return lang === "zh" ? "zh-CN" : "en-US";
}

function _defaultTimezone() {
  if (!_cachedDefaultTimezone) {
    try {
      _cachedDefaultTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      _cachedDefaultTimezone = "UTC";
    }
  }
  return _cachedDefaultTimezone;
}

export function resolveTimezone(timezoneValue) {
  const tz = String(timezoneValue || _defaultTimezone() || "UTC");
  return tz || "UTC";
}

function _getFormatter(kind, locale, tz) {
  const key = `${kind}|${locale}|${tz}`;
  let formatter = _formatterCache.get(key);
  if (!formatter) {
    // The two kinds deliberately keep separate option sets: `formatDateTime`
    // carries seconds, `formatDateMinute` does not. An invalid timezone throws
    // here exactly where the old inline construction threw, and a failed
    // construction is not cached.
    const options = kind === "dateTime"
      ? {
          timeZone: tz,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        }
      : {
          timeZone: tz,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        };
    formatter = new Intl.DateTimeFormat(locale, options);
    _formatterCache.set(key, formatter);
  }
  return formatter;
}

export function formatDateTime(value, lang, timezoneValue) {
  if (!value || value === "-") return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return _getFormatter("dateTime", _localeForLang(lang), resolveTimezone(timezoneValue)).format(d);
}

export function formatDateMinute(value, lang, timezoneValue) {
  if (!value || value === "-") return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 16).replace("T", " ");
  return _getFormatter("dateMinute", _localeForLang(lang), resolveTimezone(timezoneValue)).format(d);
}

/** Test-only: drop the formatter and default-timezone caches. */
export function __resetDateTimeFormatterCache() {
  _formatterCache.clear();
  _cachedDefaultTimezone = "";
}

export function parseCookie(raw) {
  const out = { ipb_member_id: "", ipb_pass_hash: "", sk: "", igneous: "" };
  String(raw || "").split(";").forEach((part) => {
    const i = part.indexOf("=");
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k in out) out[k] = v;
  });
  return out;
}

export function buildCookie(parts) {
  return ["ipb_member_id", "ipb_pass_hash", "sk", "igneous"]
    .map((k) => (parts[k] ? `${k}=${parts[k]}` : ""))
    .filter(Boolean)
    .join("; ");
}

export function parseCsv(raw) {
  return String(raw || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}
