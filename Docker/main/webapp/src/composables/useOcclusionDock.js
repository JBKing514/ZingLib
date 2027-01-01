/**
 * ZING-49: the shared dock-side helper for the reader, toolbox, XP map and
 * pre-login / global surfaces. It reads the SAME singleton dual-screen probe
 * App.vue starts at the root, so it works before MainLayout / the library is
 * mounted, and never duplicates device detection.
 */
import { computed } from "vue";
import { useDualScreen } from "./useDualScreen";
import { useSettingsStore } from "../stores/settingsStore";
import { occludedDockSide, screenBounds } from "../utils/dualPaneLayout";

export function useOcclusionDock(options = {}) {
  const {
    defaultSide = "left",
    followHand = true,
  } = options || {};
  const dual = useDualScreen();
  const settingsStore = useSettingsStore();
  const occluded = computed(() => Boolean(dual.state.occluded));
  const geometry = computed(() => ({
    gap: dual.state.occlusionGap,
    leftWidth: dual.state.occlusionLeftWidth,
    rightWidth: dual.state.occlusionRightWidth,
    viewport: dual.state.viewport,
  }));
  const side = computed(() => {
    if (!followHand) return occludedDockSide("", defaultSide);
    const pref = settingsStore.config?.REC_PREVIEW_DRAWER_SIDE;
    return occludedDockSide(pref, defaultSide);
  });
  const bounds = computed(() => screenBounds(geometry.value, side.value));
  const dockClass = computed(() => (occluded.value ? `occ-dock-${side.value}` : ""));
  return { dual, settingsStore, occluded, geometry, side, bounds, dockClass };
}
