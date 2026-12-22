<template>
  <!--
    Calibration overlay. The hinge width is a constant we cannot measure (the
    browser sees one continuous surface), so the only way to get it right is to
    look at the device with a marked band and compare it with the physical
    hinge. Enabled with `?duo=1`, removed once the number is settled.
  -->
  <div v-if="(dual.state.active || dual.state.occluded) && debugOn" class="duo-marker" aria-hidden="true">
    <div class="duo-marker__band" :style="{ left: `${band.left}px`, width: `${band.width}px` }" />
    <div class="duo-marker__edge" :style="{ left: `${band.left}px` }" />
    <div
      class="duo-marker__edge"
      :style="{ left: `${band.left + band.width}px` }"
    />
    <div class="duo-marker__label">
      {{ label }}
      <template v-if="debugOn">
        <br />
        {{ debugInfo }}
        <br />
        {{ dialogInfo }}
      </template>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useDualScreen } from "../composables/useDualScreen";

const dual = useDualScreen();

// ZING-48: the marked band follows the OCCLUSION geometry when the window
// really crosses the hinge (the dual pane can be off -- a manual tablet pick
// on a Duo -- and the band is still there), and the active split otherwise.
const band = computed(() => {
  const s = dual.state;
  if (s.occluded) {
    return { left: s.occlusionLeftWidth, width: s.occlusionGap };
  }
  return { left: s.leftWidth, width: s.gap };
});

// `?duo_debug=1` prints what the browser actually computed for the feed grid.
// Reading pixels off a screenshot has cost more time than this will.
const debugInfo = ref("");
const dialogInfo = ref("");
let readoutTimer;
// Tied to `?duo=1` because the router rewrites the URL and drops unknown
// parameters, while `duo` survives -- it is read by the composable too.
const debugOn = computed(
  () => Boolean(dual.state.debug)
    || (typeof window !== "undefined"
      && new URLSearchParams(window.location.search).get("duo") === "1")
);

function readFeed() {
  if (!debugOn.value) return;
  // Measure only the active dashboard dialog, not the first overlay in the DOM.
  const overlay = document.querySelector(".home-filter-overlay.v-overlay--active");
  const content = overlay?.querySelector(".home-filter-content");
  const sheet = content?.querySelector(".home-filter-sheet");
  const sort = document.querySelector(".home-sort-overlay.v-overlay--active .home-sort-content");
  const picker = document.querySelector(".longpress-picker-host");
  const menu = document.querySelector(".home-filter-tag-menu");
  const bounds = (el) => {
    if (!el || !el.getClientRects().length) return "-";
    const r = el.getBoundingClientRect();
    return `${Math.round(r.left)}..${Math.round(r.right)} y${Math.round(r.top)}..${Math.round(r.bottom)}`;
  };
  dialogInfo.value = `filter ${bounds(content)} | sheet ${bounds(sheet)} | sort ${bounds(sort)} | menu ${bounds(menu)} | picker ${bounds(picker)}`;
  // The reader is its own full-bleed stage; measure whichever is on screen.
  const stage = document.querySelector(".reader-stage");
  const main = document.querySelector(".v-main");
  if (stage) {
    const sr = stage.getBoundingClientRect();
    const mr = main ? main.getBoundingClientRect() : null;
    const spread = document.querySelector(".paged-spread");
    const spr = spread ? spread.getBoundingClientRect() : null;
    const shots = Array.from(document.querySelectorAll(".paged-spread .reader-image"))
      .slice(0, 2)
      .map((el, i) => {
        const r = el.getBoundingClientRect();
        return `${i}:${Math.round(r.left)}+${Math.round(r.width)}`;
      })
      .join(" ");
    const mc = main ? getComputedStyle(main) : null;
    debugInfo.value =
      `stage ${Math.round(sr.left)}+${Math.round(sr.width)} | main ${mr ? Math.round(mr.left) + "+" + Math.round(mr.width) : "-"}` +
      ` | spread ${spr ? Math.round(spr.left) + "+" + Math.round(spr.width) : "-"}` +
      ` | imgs ${shots}` +
      (mc ? ` | main.w=${mc.width}` : "");
    return;
  }
  // ZING-24 review AB (incidental): the feed row is a `.feed-grid` div now
  // (the `.v-row` ladder is gone) -- querying only `.v-row` left the debug
  // overlay permanently on "no feed row".
  const row = document.querySelector(".dashboard-page-shell .feed-grid, .dashboard-page-shell .v-row");
  if (!row) { debugInfo.value = "no feed row"; return; }
  const cs = getComputedStyle(row);
  const cells = Array.from(row.children).slice(0, 6).map((el, i) => {
    const r = el.getBoundingClientRect();
    return `${i}:${Math.round(r.left)}+${Math.round(r.width)}`;
  });
  debugInfo.value = `row ${Math.round(row.getBoundingClientRect().width)} cols=${cs.gridTemplateColumns || "-"} | ${cells.join(" ")}`;
}

onMounted(() => {
  watch(debugOn, (on) => {
    clearInterval(readoutTimer);
    if (!on) return;
    readFeed();
    readoutTimer = setInterval(readFeed, 1200);
  }, { immediate: true });
});

onUnmounted(() => clearInterval(readoutTimer));

const label = computed(() => {
  const s = dual.state;
  return [
    // ZING-47: the debug readout uses the generalised terminology.
    `双面板 ${s.reason || "-"}`,
    // ZING-48: the occlusion readout -- the band the settings/menus avoid.
    s.occluded
      ? `遮挡 ${s.occlusionGap}px 左 ${s.occlusionLeftWidth} 右 ${s.occlusionRightWidth}`
      : "遮挡 -",
    s.model ? `型号 ${s.model}` : (s.secure ? "型号未知" : "非安全上下文"),
    // The split basis is the layout content width (clientWidth), not the
    // window width -- a classic scrollbar would otherwise skew the readout.
    `内容宽 ${s.viewport}`,
    `铰链 ${s.gap}`,
    `左 ${s.leftWidth}`,
    `右 ${s.rightWidth}`,
    s.measured ? "实测分段" : "常量",
  ]
    .filter(Boolean)
    .join(" · ");
});
</script>

<style scoped>
.duo-marker {
  position: fixed;
  inset: 0;
  z-index: 100000;
  pointer-events: none;
}

.duo-marker__band {
  position: absolute;
  top: 0;
  bottom: 0;
  background: rgba(255, 64, 96, 0.28);
  border-left: 2px solid rgba(255, 64, 96, 0.9);
  border-right: 2px solid rgba(255, 64, 96, 0.9);
}

.duo-marker__edge {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: rgba(64, 200, 255, 0.8);
}

.duo-marker__label {
  position: absolute;
  top: 6px;
  left: 8px;
  padding: 4px 8px;
  border-radius: 6px;
  background: rgba(10, 14, 20, 0.86);
  color: #ffd9df;
  font: 12px/1.3 ui-monospace, monospace;
  max-width: calc(var(--duo-left-width) - 16px);
  white-space: normal;
}
</style>
