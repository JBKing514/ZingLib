/**
 * ZING-33: the version identity + upgrade-detection logic, browser-local only.
 *
 * The running build stamps itself into `public/version.json` (served
 * no-store, excluded from the PWA precache), so a fresh deploy is visible on
 * the next load. This module turns that payload into ONE version identity
 * (`version` + `build`), remembers which identity the user already confirmed
 * in `localStorage`, and answers "should the changelog dialog pop now?".
 *
 * Every failure mode is silent by design: private-mode browsers throw on
 * storage access, a hand-edited record can be any string, and the network can
 * fail -- none of them may block the app. The storage argument is injectable
 * (and every entry point tolerates `null`) so the Node tests can exercise the
 * degraded paths without a browser.
 */

/** localStorage key holding the last confirmed version identity. */
export const VERSION_STORAGE_KEY = "zgl_changelog_seen_version";

/** The build-time version baked in by vite's `define` ("" outside the bundle). */
export function embeddedVersion() {
  return typeof __APP_VERSION__ !== "undefined" ? String(__APP_VERSION__ || "").trim() : "";
}

/** Trim a raw /version.json payload down to the fields the dialog renders. */
export function normalizeVersionInfo(raw) {
  return {
    version: String(raw?.version || "").trim(),
    build: String(raw?.build ?? "").trim(),
    publishedAt: String(raw?.published_at || "").trim(),
  };
}

/**
 * The identity a confirmation is written under: a version change OR a build
 * change is a new upgrade, so both parts are part of the key.
 */
export function versionKeyOf(info) {
  const version = String(info?.version || "").trim();
  const build = String(info?.build || "").trim();
  return `${version}#${build}`;
}

/** What the dialog renders when /version.json could not be read at all. */
export function fallbackVersionInfo() {
  return { version: embeddedVersion(), build: "", publishedAt: "" };
}

/**
 * Fetch the live version stamp with `cache: "no-store"` (the PWA precache
 * ignores version.json, but a stale HTTP cache would still hide an upgrade).
 * Resolves `null` on any failure so the auto-detection can skip silently
 * while a manual open still renders the embedded fallback.
 */
export async function fetchVersionInfo(fetchImpl = fetch) {
  try {
    const res = await fetchImpl("/version.json", { cache: "no-store" });
    if (!res?.ok) return null;
    const data = await res.json();
    const info = normalizeVersionInfo(data);
    return info.version ? info : null;
  } catch {
    return null;
  }
}

/** `localStorage` when reachable, otherwise `null` (private-mode safe). */
export function defaultStorage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** The confirmed identity, or "" when there is none (or the record is junk). */
export function readSeenVersion(storage) {
  try {
    const raw = storage?.getItem?.(VERSION_STORAGE_KEY);
    return typeof raw === "string" && raw.trim() ? raw.trim() : "";
  } catch {
    return "";
  }
}

/** Persist the confirmed identity; false when storage is absent or refuses the write. */
export function writeSeenVersion(storage, key) {
  const value = String(key || "").trim();
  if (!value) return false;
  try {
    const setItem = storage?.setItem;
    if (typeof setItem !== "function") return false;
    setItem.call(storage, VERSION_STORAGE_KEY, value);
    return true;
  } catch {
    return false;
  }
}

/**
 * The auto-popup rule: only a PRIOR record that differs from the current
 * identity pops. A first-use browser (no record) records silently instead --
 * nobody is "upgraded" into a first session -- and so does an unknown
 * identity (nothing readable).
 */
export function shouldAutoOpen(seenKey, currentKey) {
  const seen = String(seenKey || "").trim();
  const current = String(currentKey || "").trim();
  return !!seen && !!current && seen !== current;
}