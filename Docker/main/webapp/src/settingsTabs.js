// ZING-25: the settings tabs and their route segments -- ONE ordered
// definition, with both direction maps derived from it.
//
// The bug this replaces: App.vue carried TWO hand-written maps (tab value ->
// path segment, and segment -> tab value) and the `api_keys` / `api-keys` pair
// was missing from both, so the route watcher fell an unknown segment back to
// `general` and the tab watcher pushed the click straight back -- the API Keys
// tab needed two clicks from any non-general settings page. The order here is
// the tab bar's display order (SettingsPage.vue); adding a tab means adding
// ONE row here, and the contract test (test_settings_tab_route_contract.mjs)
// fails until the page's tabs, the router's sub-routes and both map directions
// agree with it again.
export const SETTINGS_TABS = [
  { tab: "general", segment: "general" },
  { tab: "local_lib", segment: "local-lib" },
  { tab: "reader", segment: "reader" },
  { tab: "data_clean", segment: "data-clean" },
  { tab: "search", segment: "search" },
  { tab: "api_keys", segment: "api-keys" },
  { tab: "other", segment: "other" },
];

/** tab value -> route segment (ordered like the tab bar). */
export const settingsPathMap = Object.freeze(
  Object.fromEntries(SETTINGS_TABS.map(({ tab, segment }) => [tab, segment])),
);

/** route segment -> tab value. */
export const pathSettingsMap = Object.freeze(
  Object.fromEntries(SETTINGS_TABS.map(({ tab, segment }) => [segment, tab])),
);