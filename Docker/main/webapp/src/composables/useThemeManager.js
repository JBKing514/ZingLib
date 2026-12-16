import { watch } from "vue";
import { useTheme } from "vuetify";
import { asBool } from "../utils/helpers.js";
import {
  buildCustomThemes,
  buildOledTheme,
  CUSTOM_THEME_DEFAULT_COLORS,
  normalizeHexColor,
} from "../utils/themePalette.js";

/**
 * Resolve the saved UI-theme config into the live Vuetify theme.
 *
 * `themeInstance` exists for the contract tests: it lets a test inject a fake
 * Vuetify theme (plus a fake `document`/`window`) and drive the whole
 * preset x mode x OLED x private-mode matrix without mounting an app. In the
 * real app it stays null and `useTheme()` provides the instance.
 */
export function useThemeManager(configRef, privateModeRef = null, themeInstance = null) {
  const theme = themeInstance || useTheme();

  let stopThemeWatch = null;
  let prefersDarkMedia = null;
  let prefersDarkListener = null;

  function switchTheme(targetName) {
    // `theme.change` is the Vuetify 4 API; assigning `global.name.value`
    // still works but logs a deprecation. Either way the target must exist
    // in `themes` first, or `change()` warns and keeps the previous theme.
    if (typeof theme.change === "function") {
      theme.change(targetName);
    } else {
      theme.global.name.value = targetName;
    }
  }

  /**
   * Mirror the resolved theme onto `<html>` so plain CSS can react to it
   * (reader OLED pure-black rules, light-mode selectors, teleported dialogs
   * and menus that live outside the Vuetify theme class). Vuetify's own
   * `v-theme--*` class lands on the `.v-application` element and its name is
   * the *preset* theme name, so app-level selectors had no reliable hook.
   */
  function syncSemanticState(dark, oled, preset, targetName) {
    if (typeof document === "undefined" || !document.documentElement) return;
    const root = document.documentElement;
    root.classList.toggle("zgl-theme-light", !dark);
    root.classList.toggle("zgl-theme-dark", dark);
    root.classList.toggle("zgl-theme-oled", oled);
    root.dataset.themeMode = dark ? "dark" : "light";
    root.dataset.themePreset = String(preset || "");
    root.dataset.themeOled = oled ? "1" : "0";
    root.dataset.themeName = String(targetName || "");
  }

  function applyTheme() {
    const config = configRef?.value || {};
    const modeSetting = String(config.DATA_UI_THEME_MODE || "system");
    const systemDark = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)").matches : false;
    // This changes only the resolved runtime theme, never the saved setting.
    // Disabling private mode therefore restores light/dark/system immediately.
    const dark = privateModeRef?.value === true || modeSetting === "dark" || (modeSetting === "system" && systemDark);
    const preset = String(config.DATA_UI_THEME_PRESET || "modern");
    const themes = theme.themes.value;
    const useCustom = preset === "custom";

    if (useCustom) {
      const primary = normalizeHexColor(config.DATA_UI_THEME_CUSTOM_PRIMARY, CUSTOM_THEME_DEFAULT_COLORS.primary);
      const secondary = normalizeHexColor(config.DATA_UI_THEME_CUSTOM_SECONDARY, CUSTOM_THEME_DEFAULT_COLORS.secondary);
      const accent = normalizeHexColor(config.DATA_UI_THEME_CUSTOM_ACCENT, CUSTOM_THEME_DEFAULT_COLORS.accent);
      const built = buildCustomThemes({ primary, secondary, accent });
      // Assign *fresh objects* on every evaluation: Vuetify 4's
      // `computedThemes` -> `styles` -> `<style id="vuetify-theme-stylesheet">`
      // pipeline is reactive on object identity, so mutating an entry in place
      // (or only writing the entry that happens to be active) would leave the
      // stylesheet stale while the user sits on customLight/customDark.
      themes.customLight = built.customLight;
      themes.customDark = built.customDark;
      themes.customDarkOled = buildOledTheme(built.customDark);
    }

    const mode = dark ? "Dark" : "Light";
    const baseName = `${preset}${mode}`;
    const fallbackName = `modern${mode}`;
    const resolvedBaseName = themes[baseName] ? baseName : fallbackName;
    const oled = dark && asBool(config.DATA_UI_THEME_OLED);

    if (oled) {
      const oledName = `${resolvedBaseName}Oled`;
      if (!themes[oledName]) {
        themes[oledName] = buildOledTheme(themes[resolvedBaseName]);
      }
      switchTheme(oledName);
      syncSemanticState(true, true, preset, oledName);
      return;
    }

    switchTheme(resolvedBaseName);
    syncSemanticState(dark, false, preset, resolvedBaseName);
  }

  function initTheme() {
    if (!stopThemeWatch) {
      stopThemeWatch = watch(
        () => [
          configRef?.value?.DATA_UI_THEME_MODE,
          configRef?.value?.DATA_UI_THEME_PRESET,
          configRef?.value?.DATA_UI_THEME_OLED,
          configRef?.value?.DATA_UI_THEME_CUSTOM_PRIMARY,
          configRef?.value?.DATA_UI_THEME_CUSTOM_SECONDARY,
          configRef?.value?.DATA_UI_THEME_CUSTOM_ACCENT,
          privateModeRef?.value,
        ],
        () => applyTheme(),
        { deep: true, immediate: true },
      );
    }

    if (typeof window !== "undefined" && window.matchMedia && !prefersDarkMedia) {
      prefersDarkMedia = window.matchMedia("(prefers-color-scheme: dark)");
      prefersDarkListener = () => applyTheme();
      if (typeof prefersDarkMedia.addEventListener === "function") {
        prefersDarkMedia.addEventListener("change", prefersDarkListener);
      } else if (typeof prefersDarkMedia.addListener === "function") {
        prefersDarkMedia.addListener(prefersDarkListener);
      }
    }
  }

  function stopTheme() {
    if (stopThemeWatch) {
      stopThemeWatch();
      stopThemeWatch = null;
    }
    if (prefersDarkMedia && prefersDarkListener) {
      if (typeof prefersDarkMedia.removeEventListener === "function") {
        prefersDarkMedia.removeEventListener("change", prefersDarkListener);
      } else if (typeof prefersDarkMedia.removeListener === "function") {
        prefersDarkMedia.removeListener(prefersDarkListener);
      }
    }
    prefersDarkMedia = null;
    prefersDarkListener = null;
  }

  return {
    initTheme,
    stopTheme,
    applyTheme,
  };
}